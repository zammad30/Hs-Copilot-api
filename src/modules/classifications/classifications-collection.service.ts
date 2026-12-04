import { Injectable } from "@nestjs/common";
import { expiringRange, expiryCutoff } from "../../common/classification/classification-expiry.js";
import { AppError } from "../../common/errors/app-error.js";
import { buildListResponse, listResponseSchema, toOffset } from "../../common/http/pagination.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { buildSearchTerms } from "./classification-search.js";
import { ClassificationRepository } from "./classifications.repository.js";
import type { ClassificationFilter } from "./classifications.repository.js";
import {
  classificationResponseSchema,
  toClassificationResponse,
} from "./classifications.schemas.js";
import { requireWellFormedId } from "./classifications.service.js";
import type { ListClassificationsQuery } from "./classifications-collection.schemas.js";

const listResponse = listResponseSchema(classificationResponseSchema);

export type ClassificationListResponse = ReturnType<typeof listResponse.parse>;

// The routes on the collection: the list and the delete. Creating and reading one
// record are in ClassificationsService.
@Injectable()
export class ClassificationsCollectionService {
  constructor(
    private readonly repository: ClassificationRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly workspaces: WorkspacesService,
  ) {}

  // GET /classifications. Every filter is applied in the database, always with the
  // workspace first and the expiry cutoff of the workspace's current plan, so an
  // expired record is neither listed nor counted. The count comes first: a page
  // past the end (or one whose offset is too large to be a number) is an empty page
  // and never runs the page query. Count and page are two statements, not one
  // snapshot (accepted, like the members list). Items are summaries: no candidates,
  // no evidence, no audit trail and no path (contract, Lists).
  async list(
    user: AuthenticatedUser,
    query: ListClassificationsQuery,
    // Only the rows of this batch (GET /batches/:id/items). The caller has already
    // checked that the batch exists in the workspace.
    batchId?: string,
  ): Promise<ClassificationListResponse> {
    const now = this.clock.now();
    const { limits } = await this.workspaces.getPlanLimits(user.workspaceId);
    const retentionDays = limits.auditRetentionDays;
    const search = query.search === undefined ? undefined : buildSearchTerms(query.search);
    const filter: ClassificationFilter = {
      createdAfter: expiryCutoff(now, retentionDays),
      ...(batchId === undefined ? {} : { batchId }),
      ...(query.expiring ? { expiringUntil: expiringRange(now, retentionDays).expiringUntil } : {}),
      ...(query.status === undefined ? {} : { statuses: query.status }),
      ...(search === undefined ? {} : search),
      sort: query.sort,
    };

    const total = await this.repository.count(user.workspaceId, filter);
    const offset = toOffset(query.page, query.pageSize);
    const rows =
      offset === undefined || offset >= total
        ? []
        : await this.repository.listPage(user.workspaceId, filter, {
            limit: query.pageSize,
            offset,
          });
    return listResponse.parse(
      buildListResponse(
        rows.map((row) => toClassificationResponse({ row, auditTrail: undefined, retentionDays })),
        total,
        query,
      ),
    );
  }

  // DELETE /classifications/:id, a hard delete: the audit entries and the run go
  // with the record by cascade, and usage is never reduced (contract, Usage rules).
  // The row is locked first, so a delete and another delete (or, later, a decision)
  // of the same record queue, and the later one finds nothing and gets the same 404
  // as an unknown, expired or other workspace's record. The lock is on the record
  // only, never on the workspace row.
  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    requireWellFormedId(id);
    const now = this.clock.now();
    const { limits } = await this.workspaces.getPlanLimits(user.workspaceId);
    const cutoff = expiryCutoff(now, limits.auditRetentionDays);
    await this.runner.run(async (tx) => {
      const found = await this.repository.findById(
        user.workspaceId,
        id,
        { lock: true, createdAfter: cutoff },
        tx,
      );
      if (found === undefined) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      const deleted = await this.repository.deleteById(user.workspaceId, id, tx);
      if (deleted === 0) {
        throw new AppError(404, "not_found", "Resource not found");
      }
    });
  }
}
