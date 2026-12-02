import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import { WorkspacesService } from "./workspaces.service.js";
import type { WorkspaceRepository } from "./workspaces.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");

describe("WorkspacesService", () => {
  it("creates a workspace on the free plan with United States as the destination", async () => {
    const insert = vi.fn().mockResolvedValue(undefined);
    const service = new WorkspacesService({ insert } as unknown as WorkspaceRepository);
    const tx = openTransaction({} as Database);

    await service.createFree(WORKSPACE_ID, "Mina's workspace", NOW, tx);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(
      WORKSPACE_ID,
      {
        name: "Mina's workspace",
        defaultJurisdiction: "US_HTS",
        plan: "free",
        createdAt: NOW,
      },
      tx,
    );
  });

  it("lets a repository failure through unchanged", async () => {
    const failure = new Error("insert failed");
    const service = new WorkspacesService({
      insert: vi.fn().mockRejectedValue(failure),
    } as unknown as WorkspaceRepository);

    await expect(
      service.createFree(WORKSPACE_ID, "A", NOW, openTransaction({} as Database)),
    ).rejects.toBe(failure);
  });
});
