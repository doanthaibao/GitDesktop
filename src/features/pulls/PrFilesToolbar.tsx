import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** One earlier point of a pull request the Files tab can compare the latest
 *  head against: a stored GitLab version, or an earlier commit elsewhere. */
export interface PrComparePoint {
  /** Full commit sha: the comparison's left side, and the option's value. */
  sha: string;
  label: string;
}

/** The select's value for the whole pull request (base → head). */
const ALL_CHANGES = "all";

/**
 * The Files tab's strip: which changes are shown (the whole pull request, or
 * only what changed since an earlier point of it), and how many files are
 * marked viewed. Renders nothing when it has neither to show.
 */
export function PrFilesToolbar({
  points,
  from,
  onFrom,
  viewedCount,
  fileCount,
}: {
  /** Newest first. Empty hides the picker (nothing earlier to compare against). */
  points: PrComparePoint[];
  /** The chosen point's sha, or null for all changes. */
  from: string | null;
  onFrom: (sha: string | null) => void;
  /** Files marked viewed out of `fileCount`; absent hides the progress. */
  viewedCount?: number;
  fileCount: number;
}) {
  const showProgress = viewedCount !== undefined && fileCount > 0;
  if (points.length === 0 && !showProgress) return null;
  // Base UI's Select.Value renders the raw value unless given value→label items.
  const items: Record<string, string> = {
    [ALL_CHANGES]: "All changes",
    ...Object.fromEntries(points.map((p) => [p.sha, p.label])),
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs">
      {points.length > 0 ? (
        <div className="flex min-w-0 items-center gap-2">
          <label htmlFor="pr-compare-from" className="text-muted-foreground">
            Showing
          </label>
          <Select
            items={items}
            value={from ?? ALL_CHANGES}
            onValueChange={(value) =>
              onFrom(value && value !== ALL_CHANGES ? value : null)
            }
          >
            <SelectTrigger
              id="pr-compare-from"
              size="sm"
              className="max-w-80"
              aria-label="Changes shown"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CHANGES}>All changes</SelectItem>
              {points.map((point) => (
                <SelectItem key={point.sha} value={point.sha}>
                  {point.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {showProgress ? (
        <p
          className="ml-auto text-muted-foreground tabular-nums"
          aria-live="polite"
        >
          {viewedCount} / {fileCount} files viewed
        </p>
      ) : null}
    </div>
  );
}
