import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrFilesToolbar } from "@/features/pulls/PrFilesToolbar";
import { PrRangeCompare } from "@/features/pulls/PrRangeCompare";
import { forgePrRangeDiff } from "@/lib/git/api";

vi.mock("@/lib/git/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/git/api")>()),
  forgePrRangeDiff: vi.fn(),
}));
// jsdom lays nothing out: a measured width keeps the file rail expanded.
vi.mock("@/lib/use-container-width", () => ({
  useContainerWidth: () => [() => undefined, 900],
}));
// The diff surface is its own lazy chunk; this suite is about which file's
// section the compare view hands it.
vi.mock("@/features/diff/DiffSurfaceLazy", async () => {
  const { useReportPaneSettled } = await import(
    "@/features/diff/diff-pane-hold"
  );
  function DiffContent({
    filePath,
    data,
    anchorCommit,
  }: {
    filePath: string;
    data?: { text: string };
    anchorCommit?: string | null;
  }) {
    // Settles at once, so a pick swaps the pane instead of holding the last file.
    useReportPaneSettled(true);
    return (
      <div data-testid="diff" data-path={filePath} data-anchor={anchorCommit}>
        {data?.text}
      </div>
    );
  }
  return { DiffContent };
});

// jsdom has no layout, so the keyboard walk's scroll-into-view is absent.
Element.prototype.scrollIntoView = vi.fn();

const FROM = "a".repeat(40);
const TO = "b".repeat(40);

const TWO_FILES = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1,2 @@",
  "-old a",
  "+new a",
  "+more a",
  "diff --git a/src/b.ts b/src/b.ts",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1 +1 @@",
  "-old b",
  "+new b",
  "",
].join("\n");

/** A file's rail row, by the path it carries (PathText splits the visible text). */
async function fileRow(path: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = document.querySelector<HTMLElement>(
      `button[data-path="${path}"]`,
    );
    if (row === null) throw new Error(`no row for ${path}`);
    return row;
  });
}

/** The pane on screen: a held slot is inert while the next file prepares. */
function shownDiff(): HTMLElement {
  const shown = Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="diff"]'),
  ).find((el) => el.closest("[inert]") === null);
  if (shown === undefined) throw new Error("no diff pane is shown");
  return shown;
}

function renderCompare(onShowAll = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PrRangeCompare
        repoPath="C:/repo"
        lens="origin"
        fromSha={FROM}
        toSha={TO}
        fromLabel="Version 1 (aaaaaaa)"
        onShowAll={onShowAll}
      />
    </QueryClientProvider>,
  );
  return onShowAll;
}

describe("PrRangeCompare", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists the files that differ and opens the first one's section", async () => {
    vi.mocked(forgePrRangeDiff).mockResolvedValue(TWO_FILES);
    renderCompare();
    const first = await fileRow("src/a.ts");
    expect(forgePrRangeDiff).toHaveBeenCalledWith(
      "C:/repo",
      "origin",
      FROM,
      TO,
    );
    expect(first).toHaveAttribute("aria-current", "true");
    await waitFor(() =>
      expect(shownDiff()).toHaveAttribute("data-path", "src/a.ts"),
    );
    expect(shownDiff()).toHaveTextContent("+new a");
    expect(shownDiff()).not.toHaveTextContent("+new b");
    // The range's head gates the binary-size lookups.
    expect(shownDiff()).toHaveAttribute("data-anchor", TO);
    expect(
      screen.getByText(/Changes from Version 1 \(aaaaaaa\) to the latest/),
    ).toBeInTheDocument();
  });

  it("opens another file on click and walks the list with the arrow keys", async () => {
    vi.mocked(forgePrRangeDiff).mockResolvedValue(TWO_FILES);
    const user = userEvent.setup();
    renderCompare();
    const second = await fileRow("src/b.ts");
    await user.click(second);
    expect(second).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(shownDiff()).toHaveTextContent("+new b"));
    await user.keyboard("{ArrowUp}");
    await waitFor(() =>
      expect(shownDiff()).toHaveAttribute("data-path", "src/a.ts"),
    );
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(shownDiff()).toHaveAttribute("data-path", "src/b.ts"),
    );
  });

  it("says so when the two points do not differ", async () => {
    vi.mocked(forgePrRangeDiff).mockResolvedValue("");
    renderCompare();
    expect(
      await screen.findByText("No changes between these two points"),
    ).toBeInTheDocument();
    expect(document.querySelector("[data-testid=diff]")).toBeNull();
  });

  it("offers a retry on a failed read, and the way back to all changes", async () => {
    vi.mocked(forgePrRangeDiff).mockRejectedValueOnce(new Error("HTTP 502"));
    const user = userEvent.setup();
    const onShowAll = renderCompare();
    expect(
      await screen.findByText("Could not load this comparison"),
    ).toBeInTheDocument();
    vi.mocked(forgePrRangeDiff).mockResolvedValue(TWO_FILES);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await fileRow("src/a.ts")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all changes" }));
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });
});

describe("PrFilesToolbar", () => {
  const points = [
    { sha: TO, label: "Version 2 (bbbbbbb)" },
    { sha: FROM, label: "Version 1 (aaaaaaa)" },
  ];

  it("renders nothing with no point to compare and no files to count", () => {
    const { container } = render(
      <PrFilesToolbar points={[]} from={null} onFrom={vi.fn()} fileCount={0} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the viewed progress without a picker when nothing is earlier", () => {
    render(
      <PrFilesToolbar
        points={[]}
        from={null}
        onFrom={vi.fn()}
        viewedCount={2}
        fileCount={5}
      />,
    );
    expect(screen.getByText("2 / 5 files viewed")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("names the chosen point and reports a pick, and All changes as null", async () => {
    const onFrom = vi.fn();
    // Base UI holds `pointer-events: none` on the page while its popup opens.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { rerender } = render(
      <PrFilesToolbar
        points={points}
        from={null}
        onFrom={onFrom}
        fileCount={3}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Changes shown" });
    expect(trigger).toHaveTextContent("All changes");
    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "Version 1 (aaaaaaa)" }),
    );
    expect(onFrom).toHaveBeenLastCalledWith(FROM);
    rerender(
      <PrFilesToolbar
        points={points}
        from={FROM}
        onFrom={onFrom}
        fileCount={3}
      />,
    );
    expect(trigger).toHaveTextContent("Version 1 (aaaaaaa)");
    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "All changes" }),
    );
    expect(onFrom).toHaveBeenLastCalledWith(null);
  });
});
