import { Inject, Injectable } from "@nestjs/common";
import { count, eq, inArray } from "drizzle-orm";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { DATABASE } from "../../database/database.tokens.js";
import type { Database } from "../../database/database.tokens.js";
import { classificationAuditEntries } from "../../database/schema/classification-audit-entries.table.js";
import { classifications } from "../../database/schema/classifications.table.js";
import { members } from "../../database/schema/members.table.js";
import { users } from "../../database/schema/users.table.js";
import { workspaces } from "../../database/schema/workspaces.table.js";
import { executorOf } from "../../database/transaction.js";
import type { Transaction } from "../../database/transaction.js";
import type { SeedMemberRow, SeedUserRow, SeedWorkspaceRow } from "./seed.plan.js";
import type { SeedAuditEntryRow, SeedClassificationRow } from "./seed.samples.js";
import type { FoundDemoData } from "./seed.state.js";

function toStatus(value: string): "active" | "invited" {
  if (value === "active" || value === "invited") {
    return value;
  }
  throw new Error("Unknown member status in the database");
}

// A tooling repository for the seed script, and a documented exception to "a
// module writes only its own tables" (docs/architecture.md section 4, rule 1):
// it inserts workspaces, members and users, because the demo data needs all
// three in one transaction and no production module offers a seed-only insert.
// Every write takes the workspace id. The one read has no workspaceId on purpose:
// it asks whether the demo emails exist in ANY workspace (users.email is unique
// across all of them), and it returns only emails, statuses, workspace ids and
// the workspace name, never a password hash or a token hash. The default review
// rules are written by ReviewRulesService, not here. Since task 5e it also writes
// the sample classifications and their audit entries of the demo workspace (the
// run rows go through AgentRunsService and the usage counters through
// UsageService), and counts the classifications of the demo workspace to decide
// whether the samples are needed. Used by the seed only.
@Injectable()
export class SeedRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findDemoData(emails: readonly string[], tx?: Transaction): Promise<FoundDemoData> {
    const executor = executorOf(this.db, tx);
    const memberRows = await executor
      .select({
        email: members.email,
        status: members.status,
        workspaceId: members.workspaceId,
        workspaceName: workspaces.name,
      })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(inArray(members.email, [...emails]));
    const userRows = await executor
      .select({ email: users.email, workspaceId: users.workspaceId })
      .from(users)
      .where(inArray(users.email, [...emails]));
    return {
      members: memberRows.map((row) => ({
        email: row.email,
        status: toStatus(row.status),
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
      })),
      users: userRows,
    };
  }

  // updated_at starts equal to created_at, so the time comes from the Clock.
  async insertWorkspace(workspace: SeedWorkspaceRow, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx).insert(workspaces).values({
      id: workspace.id,
      name: workspace.name,
      defaultJurisdiction: workspace.defaultJurisdiction,
      plan: workspace.plan,
      createdAt: workspace.createdAt,
      updatedAt: workspace.createdAt,
    });
  }

  async insertMember(
    workspaceId: WorkspaceId,
    member: SeedMemberRow,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(members).values({
      id: member.id,
      workspaceId,
      email: member.email,
      role: member.role,
      status: member.status,
      inviteTokenHash: member.inviteTokenHash,
      inviteExpiresAt: member.inviteExpiresAt,
      lastActiveAt: member.lastActiveAt,
      createdAt: member.createdAt,
      updatedAt: member.createdAt,
    });
  }

  // The member row must exist first (composite foreign key on workspace, id and
  // email). The hash is opaque here and never logged.
  async insertUser(workspaceId: WorkspaceId, user: SeedUserRow, tx?: Transaction): Promise<void> {
    await executorOf(this.db, tx).insert(users).values({
      id: user.id,
      workspaceId,
      email: user.email,
      name: user.name,
      passwordHash: user.passwordHash,
      createdAt: user.createdAt,
      updatedAt: user.createdAt,
    });
  }

  async countClassifications(workspaceId: WorkspaceId, tx?: Transaction): Promise<number> {
    const rows = await executorOf(this.db, tx)
      .select({ total: count() })
      .from(classifications)
      .where(eq(classifications.workspaceId, workspaceId));
    return rows[0]?.total ?? 0;
  }

  // Digits-only codes and a numeric(4,1) confidence, like the production insert.
  // The undo snapshot columns are all or nothing (a CHECK).
  async insertClassification(
    workspaceId: WorkspaceId,
    row: SeedClassificationRow,
    tx?: Transaction,
  ): Promise<void> {
    const { snapshot } = row;
    await executorOf(this.db, tx)
      .insert(classifications)
      .values({
        id: row.id,
        workspaceId,
        description: row.description,
        material: row.material,
        intendedUse: row.intendedUse,
        origin: row.origin,
        jurisdiction: row.jurisdiction,
        suggestedCode: row.suggestedCode,
        finalCode: row.finalCode,
        overridden: row.overridden,
        confidence: row.confidence.toFixed(1),
        status: row.status,
        candidates: [...row.candidates],
        evidence: [...row.evidence],
        path: row.path === null ? null : [...row.path],
        modelVersion: row.model.version,
        modelIsSample: row.model.isSample,
        createdBy: row.createdBy,
        prevStatus: snapshot?.status ?? null,
        prevFinalCode: snapshot?.finalCode ?? null,
        prevOverridden: snapshot === null ? null : snapshot.overridden,
        prevPath: snapshot === null || snapshot.path === null ? null : [...snapshot.path],
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
  }

  async insertAuditEntry(
    workspaceId: WorkspaceId,
    entry: SeedAuditEntryRow,
    tx?: Transaction,
  ): Promise<void> {
    await executorOf(this.db, tx).insert(classificationAuditEntries).values({
      id: entry.id,
      workspaceId,
      classificationId: entry.classificationId,
      at: entry.at,
      actor: entry.actor,
      action: entry.action,
      detail: entry.detail,
    });
  }
}
