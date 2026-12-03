import { useMemo, useState } from "react";
import { DetailRail, DetailRailRow } from "@/components/detail-rail";
import { DiffStat } from "@/components/diff-stat";
import { PathText } from "@/components/path-text";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { offlinePendingMessage } from "@/features/conversations/remote-section-state";
import { DiffPlaceholder } from "@/features/diff/DiffPlaceholder";
import { DiffContent } from "@/features/diff/DiffSurfaceLazy";
import {
  FileSlots,
  keyedPaneView,
  placeholderPaneView,
  type SlotRead,
  useFileSlots,
  useSlotRead,
} from "@/features/diff/file-slot";
import { presentError } from "@/lib/error-summary";
import { sectionIsBinary, splitUnifiedDiff } from "@/lib/git/diff-split";
import { usePrRangeDiff } from "@/lib/git/queries";
import type { RemoteLens } from "@/lib/git/types";
import { listKeyboardNav } from "@/lib/list-keyboard-nav";
import { cn } from "@/lib/utils";
import { countChanges } from "./PrCommitDetail";

/**
 * The Files tab while it shows only what changed since an earlier point of the
 * pull request: the files that differ between `fromSha` and `toSha`, and the
 * selected file's diff. Read-only: review threads and drafts anchor to the
 * pull request's whole diff, whose line positions this range does not share.
 */
export function PrRangeCompare({
  repoPath,
  lens,
  fromSha,
  toSha,
  fromLabel,
  onShowAll,
}: {
  repoPath: string;
  lens: RemoteLens;
  fromSha: string;
  toSha: string;
  /** The chosen point as the picker names it ("Version 2 (abc1234)"). */
  fromLabel: string;
  onShowAll: () => void;
}) {
  const diff = usePrRangeDiff(repoPath, lens, fromSha, toSha);
  const sections = useMemo(
    () => splitUnifiedDiff(diff.data ?? "", { joinTypechanges: true }),
    [diff.data],
  );
  const files = useMemo(
    () =>
      [...sections.entries()].map(([path, section]) => ({
        path,
        ...countChanges(section),
        isBinary: sectionIsBinary(section),
      })),
    [sections],
  );
  const [picked, setPicked] = useState<string | null>(null);
  // The user's pick while this range still has it, else the first file
  // (derived, so no frame shows an empty selection).
  const openPath =
    picked !== null && sections.has(picked) ? picked : (files[0]?.path ?? null);
  // The file's diff swaps through the pane's two-slot hold, within this range;
  // another range re-targets the shown slot in place.
  const entity = `${lens}\0${fromSha}\0${toSha}`;
  const diffTarget = openPath
    ? keyedPaneView(repoPath, entity, openPath, openPath)
    : placeholderPaneView(entity);
  const diffSlots = useFileSlots(diffTarget);
  const onFilesKeyDown = listKeyboardNav({
    items: files,
    activeIndex: files.findIndex((f) => f.path === openPath),
    onActivate: (f) => setPicked(f.path),
    rowKey: (f) => f.path,
    rowAttr: "data-path",
  });

  const notice = (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
      <p className="min-w-0 flex-1">
        Changes from {fromLabel} to the latest. Comments and viewed marks are on
        All changes.
      </p>
      <Button size="xs" variant="outline" onClick={onShowAll}>
        Show all changes
      </Button>
    </div>
  );

  if (diff.data === undefined) {
    return (
      <>
        {notice}
        {diff.isError ? (
          <DiffPlaceholder
            message="Could not load this comparison"
            action={
              <div className="flex flex-col items-center gap-2">
                <p className="max-w-md text-center text-xs">
                  {presentError(diff.error).summary}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void diff.refetch()}
                >
                  Retry
                </Button>
              </div>
            }
          />
        ) : diff.isPaused ? (
          <DiffPlaceholder message={offlinePendingMessage("this comparison")} />
        ) : (
          <div className="space-y-3 p-4">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-32 w-full" />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {notice}
      {files.length === 0 ? (
        <DiffPlaceholder message="No changes between these two points" />
      ) : (
        <DetailRailRow>
          <DetailRail ariaLabel="Files changed in this comparison">
            <ScrollArea className="min-h-0 flex-1 overflow-hidden">
              <div onKeyDown={onFilesKeyDown}>
                {files.map((file) => (
                  <button
                    type="button"
                    key={file.path}
                    data-path={file.path}
                    aria-current={openPath === file.path || undefined}
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs",
                      openPath === file.path
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-muted/60",
                    )}
                    onClick={() => setPicked(file.path)}
                  >
                    <PathText path={file.path} className="flex-1 font-mono" />
                    <DiffStat
                      added={file.added}
                      deleted={file.deleted}
                      isBinary={file.isBinary}
                    />
                  </button>
                ))}
              </div>
            </ScrollArea>
          </DetailRail>
          <main className="min-w-0 flex-1">
            <FileSlots
              slots={diffSlots}
              target={diffTarget}
              busy={diffSlots.holding || diffSlots.read.loading}
            >
              {(view) =>
                view.kind === "file" ? (
                  <RangeFileDiffSlot
                    repoPath={repoPath}
                    lens={lens}
                    fromSha={fromSha}
                    toSha={toSha}
                    path={view.file}
                    section={sections.get(view.file)}
                    reportRead={diffSlots.reportRead}
                  />
                ) : (
                  <DiffPlaceholder message="Select a file to see its changes" />
                )
              }
            </FileSlots>
          </main>
        </DetailRailRow>
      )}
    </>
  );
}

/** One file's diff in the compare pane's slot: its section of the range's
 *  patch, so a held file keeps its own text while the next one prepares. */
function RangeFileDiffSlot({
  repoPath,
  lens,
  fromSha,
  toSha,
  path,
  section,
  reportRead,
}: {
  repoPath: string;
  lens: RemoteLens;
  fromSha: string;
  toSha: string;
  path: string;
  /** Absent once a refreshed range no longer changes the held file. */
  section: string | undefined;
  reportRead: (read: SlotRead) => void;
}) {
  // The patch is in memory, never a placeholder, and nothing here pends.
  useSlotRead(reportRead, { isPlaceholderData: false, isPending: false });
  return (
    <DiffContent
      filePath={path}
      data={
        section === undefined
          ? undefined
          : {
              filePath: path,
              text: section,
              isBinary: sectionIsBinary(section),
              isTruncated: false,
            }
      }
      isPending={false}
      isError={false}
      repoPath={repoPath}
      contentRevs={{ oldRev: fromSha, newRev: toSha }}
      forgePatch={{
        source: { lens },
        scope: `${lens}\0${fromSha}\0${toSha}`,
      }}
      anchorCommit={toSha}
    />
  );
}
