import { useQuery, useQueryClient } from "@tanstack/react-query";
import { withAppStoreLock } from "@/lib/app-store-lock";
import { repoIdentity } from "@/lib/git/repo-identity";
import type { RemoteLens } from "@/lib/git/types";
import {
  memoizedStoreLoader,
  reloadToleratingEmptyStore,
} from "@/lib/plugin-store";
import { writeWithRollback } from "@/lib/plugin-store-rollback";
import { useMutation } from "@/lib/started-mutation";
import { toastError } from "@/lib/toast";

/** The files of one PR/MR the viewer marked as viewed: path → the signature of
 *  the file's diff when it was marked. A file whose diff has changed since no
 *  longer matches and reads as not viewed, with no write. */
export type ViewedFiles = Record<string, string>;

/** Marks per PR/MR, keyed `${lens}#${number}`: a fork's two lenses surface
 *  different PRs under one number (the review drafts' rule). */
type PrViewed = Record<string, ViewedFiles>;

const viewedKey = (lens: RemoteLens, number: number) => `${lens}#${number}`;

// Personal app-data, keyed by the repo's worktree-stable identity → per-PR
// marks. Never written into the repo, and never sent to the forge.
const STORE_FILE = "pr-viewed-files.json";
const getStore = memoizedStoreLoader(STORE_FILE);

// One in-process queue for every read-modify-write, as in review-drafts.ts: two
// overlapping toggles would otherwise both reload the same snapshot and the
// later save would drop the earlier mark.
let opChain: Promise<unknown> = Promise.resolve();
function serialize<T>(op: () => Promise<T>): Promise<T> {
  const run = opChain.then(op, op);
  opChain = run.catch(() => undefined);
  return run;
}

/**
 * A short, stable signature of one file's diff section (FNV-1a over its UTF-16
 * units, hex). It only has to tell "this diff changed" from "it did not" for
 * one path, so 32 bits is ample and no bytes of the diff are stored.
 */
export function diffSignature(section: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < section.length; i++) {
    hash ^= section.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Whether `path` reads as viewed: marked, and its diff is the one marked. With
 *  no diff in hand (`signature` undefined) the mark stands, so a loading diff
 *  never flashes every row unviewed. */
export function isFileViewed(
  viewed: ViewedFiles | undefined,
  path: string,
  signature: string | undefined,
): boolean {
  if (viewed === undefined || !Object.hasOwn(viewed, path)) return false;
  return signature === undefined || viewed[path] === signature;
}

export async function listViewed(
  repo: string,
  lens: RemoteLens,
  number: number,
): Promise<ViewedFiles> {
  const store = await getStore();
  const all = (await store.get<PrViewed>(await repoIdentity(repo))) ?? {};
  return all[viewedKey(lens, number)] ?? {};
}

/** Mark `path` viewed at `signature`, or clear its mark with `null`. */
export async function setViewed(
  repo: string,
  lens: RemoteLens,
  number: number,
  path: string,
  signature: string | null,
): Promise<void> {
  return serialize(async () => {
    const identity = await repoIdentity(repo);
    await withAppStoreLock(STORE_FILE, async () => {
      const store = await getStore();
      await reloadToleratingEmptyStore(store);
      return writeWithRollback(store, async () => {
        // A new store: no record predates identity keying, so nothing to fold.
        const repoKey = identity;
        const all = (await store.get<PrViewed>(repoKey)) ?? {};
        const k = viewedKey(lens, number);
        const next = { ...(all[k] ?? {}) };
        if (signature === null) delete next[path];
        else next[path] = signature;
        await store.set(repoKey, { ...all, [k]: next });
        // Autosave is off for app stores: only this save persists the change.
        await store.save();
      });
    });
  });
}

const viewedFilesKey = (repo: string, lens: RemoteLens, number: number) =>
  ["repo", repo, "pr", lens, number, "viewed-files"] as const;

/** The persisted viewed marks for a PR/MR. */
export function useViewedFiles(
  repo: string,
  lens: RemoteLens,
  number: number | null,
) {
  return useQuery({
    queryKey: viewedFilesKey(repo, lens, number ?? 0),
    queryFn: () => listViewed(repo, lens, number ?? 0),
    enabled: number !== null,
    staleTime: Number.POSITIVE_INFINITY,
    // A local store read: react-query's default "online" mode would park it offline.
    networkMode: "always",
  });
}

/** Toggle one file's mark. The cache moves first, so the row answers the click;
 *  a failed write rolls it back and says so. */
export function useSetViewedFile(
  repo: string,
  lens: RemoteLens,
  number: number,
) {
  const queryClient = useQueryClient();
  const key = viewedFilesKey(repo, lens, number);
  return useMutation({
    mutationFn: (v: { path: string; signature: string | null }) =>
      setViewed(repo, lens, number, v.path, v.signature),
    networkMode: "always",
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ViewedFiles>(key);
      const next = { ...(previous ?? {}) };
      if (v.signature === null) delete next[v.path];
      else next[v.path] = v.signature;
      queryClient.setQueryData<ViewedFiles>(key, next);
      return { previous };
    },
    onError: (e, _v, context) => {
      queryClient.setQueryData(key, context?.previous);
      toastError(e);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
}
