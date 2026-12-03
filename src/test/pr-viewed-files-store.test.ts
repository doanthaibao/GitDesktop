import { beforeEach, describe, expect, it, vi } from "vitest";
import { listViewed, setViewed } from "@/lib/pulls/viewed-files";

// One in-memory map stands in for the store file and its cache; a reload runs
// `onReload` once, which is how a test plays another instance writing between
// this one's loads. Rollback restores the map as it was before the write.
const h = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  onReload: null as (() => void) | null,
  failSave: false,
}));

vi.mock("@/lib/plugin-store", () => {
  const store = {
    get: async (key: string) => structuredClone(h.data.get(key)),
    set: async (key: string, value: unknown) => {
      h.data.set(key, structuredClone(value));
    },
    save: async () => {
      if (h.failSave) throw new Error("disk full");
    },
  };
  return {
    memoizedStoreLoader: () => async () => store,
    reloadToleratingEmptyStore: async () => {
      const external = h.onReload;
      h.onReload = null;
      external?.();
    },
  };
});
vi.mock("@/lib/app-store-lock", () => ({
  withAppStoreLock: async (_file: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/plugin-store-rollback", () => ({
  writeWithRollback: async (_store: unknown, fn: () => Promise<unknown>) => {
    const before = new Map(h.data);
    try {
      return await fn();
    } catch (e) {
      h.data.clear();
      for (const [k, v] of before) h.data.set(k, v);
      throw e;
    }
  },
}));
// Two checkouts of one repository share an identity.
vi.mock("@/lib/git/repo-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/git/repo-identity")>()),
  repoIdentity: async (repo: string) =>
    repo.startsWith("C:/repos/demo") ? "C:/repos/demo/.git" : repo,
}));

const REPO = "C:/repos/demo";
const WORKTREE = "C:/repos/demo-wt";

beforeEach(() => {
  h.data.clear();
  h.onReload = null;
  h.failSave = false;
});

describe("viewed-files store", () => {
  it("reads no marks for a pull request nothing was marked on", async () => {
    expect(await listViewed(REPO, "origin", 7)).toEqual({});
  });

  it("marks and unmarks one file, leaving the others", async () => {
    await setViewed(REPO, "origin", 7, "src/a.ts", "aaaaaaaa");
    await setViewed(REPO, "origin", 7, "src/b.ts", "bbbbbbbb");
    expect(await listViewed(REPO, "origin", 7)).toEqual({
      "src/a.ts": "aaaaaaaa",
      "src/b.ts": "bbbbbbbb",
    });
    await setViewed(REPO, "origin", 7, "src/a.ts", null);
    expect(await listViewed(REPO, "origin", 7)).toEqual({
      "src/b.ts": "bbbbbbbb",
    });
    // Re-marking a changed file replaces its signature.
    await setViewed(REPO, "origin", 7, "src/b.ts", "cccccccc");
    expect(await listViewed(REPO, "origin", 7)).toEqual({
      "src/b.ts": "cccccccc",
    });
  });

  it("keeps each pull request and each lens apart, and shares a repo's worktrees", async () => {
    await setViewed(REPO, "origin", 7, "src/a.ts", "aaaaaaaa");
    expect(await listViewed(REPO, "origin", 8)).toEqual({});
    // A fork's upstream lens surfaces a different pull request under one number.
    expect(await listViewed(REPO, "upstream", 7)).toEqual({});
    expect(await listViewed(WORKTREE, "origin", 7)).toEqual({
      "src/a.ts": "aaaaaaaa",
    });
    expect(await listViewed("C:/repos/other", "origin", 7)).toEqual({});
  });

  it("keeps overlapping toggles: neither write drops the other's mark", async () => {
    await Promise.all([
      setViewed(REPO, "origin", 7, "src/a.ts", "aaaaaaaa"),
      setViewed(REPO, "origin", 7, "src/b.ts", "bbbbbbbb"),
      setViewed(REPO, "origin", 9, "src/c.ts", "cccccccc"),
    ]);
    expect(Object.keys(await listViewed(REPO, "origin", 7)).sort()).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(await listViewed(REPO, "origin", 9)).toEqual({
      "src/c.ts": "cccccccc",
    });
  });

  it("writes over what another instance saved since, not over a stale copy", async () => {
    await setViewed(REPO, "origin", 7, "src/a.ts", "aaaaaaaa");
    h.onReload = () => {
      h.data.set("C:/repos/demo/.git", {
        "origin#7": { "src/a.ts": "aaaaaaaa", "src/z.ts": "zzzzzzzz" },
      });
    };
    await setViewed(REPO, "origin", 7, "src/b.ts", "bbbbbbbb");
    expect(await listViewed(REPO, "origin", 7)).toEqual({
      "src/a.ts": "aaaaaaaa",
      "src/b.ts": "bbbbbbbb",
      "src/z.ts": "zzzzzzzz",
    });
  });

  it("rejects and leaves the marks as they were when the save fails", async () => {
    await setViewed(REPO, "origin", 7, "src/a.ts", "aaaaaaaa");
    h.failSave = true;
    await expect(
      setViewed(REPO, "origin", 7, "src/b.ts", "bbbbbbbb"),
    ).rejects.toThrow("disk full");
    h.failSave = false;
    expect(await listViewed(REPO, "origin", 7)).toEqual({
      "src/a.ts": "aaaaaaaa",
    });
    // The queue survives a failed write.
    await setViewed(REPO, "origin", 7, "src/c.ts", "cccccccc");
    expect(Object.keys(await listViewed(REPO, "origin", 7)).sort()).toEqual([
      "src/a.ts",
      "src/c.ts",
    ]);
  });
});
