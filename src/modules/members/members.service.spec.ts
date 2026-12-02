import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import { MembersService } from "./members.service.js";
import type { MemberRepository, MemberRow } from "./members.repository.js";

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

  describe("list", () => {
    const ACTIVE_AT = new Date("2026-03-01T11:59:30.123Z");
    const ACTIVE_ROW: MemberRow = {
      id: MEMBER_ID,
      name: "Mina Lee",
      email: "mina@example.test",
      role: "admin",
      status: "active",
      lastActiveAt: ACTIVE_AT,
    };
    const INVITED_ROW: MemberRow = {
      id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
      name: "new@example.test",
      email: "new@example.test",
      role: "analyst",
      status: "invited",
      lastActiveAt: null,
    };
    const ROWS: MemberRow[] = [ACTIVE_ROW, INVITED_ROW];

    function serviceWith(total: number, rows: MemberRow[] = ROWS) {
      const count = vi.fn().mockResolvedValue(total);
      const listPage = vi.fn().mockResolvedValue(rows);
      const service = new MembersService({ count, listPage } as unknown as MemberRepository);
      return { service, count, listPage };
    }

    it("returns the envelope with the page numbers of the query", async () => {
      const { service, count, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(count).toHaveBeenCalledWith(WORKSPACE_ID);
      expect(listPage).toHaveBeenCalledWith(WORKSPACE_ID, { limit: 20, offset: 0 });
      expect(result).toEqual({
        items: [
          {
            id: MEMBER_ID,
            name: "Mina Lee",
            email: "mina@example.test",
            role: "admin",
            status: "active",
            lastActiveAt: "2026-03-01T11:59:30.123Z",
          },
          {
            id: "1d3c8a7e-5f55-4a0e-9f2b-3d7e6b1a4c22",
            name: "new@example.test",
            email: "new@example.test",
            role: "analyst",
            status: "invited",
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      });
    });

    it("leaves lastActiveAt out for an invited member even if a value is stored", async () => {
      const invited: MemberRow = { ...INVITED_ROW, lastActiveAt: ACTIVE_AT };
      const { service } = serviceWith(1, [invited]);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(result.items[0]).not.toHaveProperty("lastActiveAt");
    });

    it("skips the page query when the page is past the end", async () => {
      const { service, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, { page: 2, pageSize: 2 });

      expect(listPage).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 2, page: 2, pageSize: 2 });
    });

    it("skips the page query when the offset is not a safe integer", async () => {
      const { service, listPage } = serviceWith(2);

      const result = await service.list(WORKSPACE_ID, {
        page: Number.MAX_SAFE_INTEGER,
        pageSize: 500,
      });

      expect(listPage).not.toHaveBeenCalled();
      expect(result.items).toEqual([]);
      expect(result.total).toBe(2);
    });

    it("passes the offset of a later page", async () => {
      const { service, listPage } = serviceWith(45, []);

      await service.list(WORKSPACE_ID, { page: 3, pageSize: 20 });

      expect(listPage).toHaveBeenCalledWith(WORKSPACE_ID, { limit: 20, offset: 40 });
    });

    it("returns an empty page for an empty workspace", async () => {
      const { service, listPage } = serviceWith(0, []);

      const result = await service.list(WORKSPACE_ID, { page: 1, pageSize: 20 });

      expect(listPage).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
    });

    it("lets a repository failure through unchanged", async () => {
      const failure = new Error("count failed");
      const service = new MembersService({
        count: vi.fn().mockRejectedValue(failure),
      } as unknown as MemberRepository);

      await expect(service.list(WORKSPACE_ID, { page: 1, pageSize: 20 })).rejects.toBe(failure);
    });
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
