import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import { MembersService } from "./members.service.js";
import type { MemberRepository } from "./members.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const MEMBER_ID = "7b0f3f3e-7a43-4c58-9f7c-0d1a5b1f2c11";
const NOW = new Date("2026-03-01T12:00:00.000Z");

describe("MembersService", () => {
  it("creates the first member as an admin with the given time", async () => {
    const insertActive = vi.fn().mockResolvedValue(undefined);
    const service = new MembersService({ insertActive } as unknown as MemberRepository);
    const tx = openTransaction({} as Database);

    await service.createFirstAdmin(
      WORKSPACE_ID,
      { memberId: MEMBER_ID, email: "mina@example.test" },
      NOW,
      tx,
    );

    expect(insertActive).toHaveBeenCalledTimes(1);
    expect(insertActive).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { id: MEMBER_ID, email: "mina@example.test", role: "admin", now: NOW },
      tx,
    );
  });

  it("lets a repository failure through unchanged", async () => {
    const failure = new Error("insert failed");
    const service = new MembersService({
      insertActive: vi.fn().mockRejectedValue(failure),
    } as unknown as MemberRepository);

    await expect(
      service.createFirstAdmin(
        WORKSPACE_ID,
        { memberId: MEMBER_ID, email: "a@example.test" },
        NOW,
        openTransaction({} as Database),
      ),
    ).rejects.toBe(failure);
  });
});
