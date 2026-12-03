import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullRequestsPanel } from "@/features/pulls/PullRequestsPanel";
import {
  forgePrListPage,
  forgePrReviewState,
  forgeStatus,
  gitRemotes,
} from "@/lib/git/api";
import type {
  ForgeImplemented,
  ForgeStatus,
  PrListPage,
  ReviewStatePage,
} from "@/lib/git/types";
import { dispatchAction } from "@/lib/hotkeys/hotkeys";
import { listLocalPrs } from "@/lib/pulls/local";
import { loadSettings } from "@/lib/settings/api";
import { DEFAULT_SETTINGS } from "@/lib/settings/heal";
import { useUiStore } from "@/lib/stores/ui";

vi.mock("@/lib/settings/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings/api")>()),
  loadSettings: vi.fn(),
}));
vi.mock("@/lib/git/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/git/api")>()),
  forgeStatus: vi.fn(),
  forgePrListPage: vi.fn(),
  forgePrReviewState: vi.fn(),
  gitRemotes: vi.fn(),
}));
vi.mock("@/lib/pulls/local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pulls/local")>()),
  listLocalPrs: vi.fn(),
}));

function forge(
  provider: "github" | "gitlab",
  implemented: Partial<ForgeImplemented>,
): ForgeStatus {
  return {
    provider,
    installed: true,
    authenticated: true,
    repo: "owner/repo",
    host: provider === "gitlab" ? "gitlab.com" : "github.com",
    login: "me",
    capabilities: {
      pullRequests: true,
      draftPrs: true,
      issues: true,
      labels: true,
      milestones: true,
      reactions: true,
      discussions: true,
      stars: true,
      ci: true,
      webhooks: true,
      approvals: true,
      securityFindings: true,
    },
    implemented: { pullRequests: true, ...implemented } as ForgeImplemented,
  };
}

const GITLAB = forge("gitlab", { mrApprovedMarks: true });

function row(number: number, title: string) {
  return {
    number,
    url: `https://gitlab.com/owner/repo/-/merge_requests/${number}`,
    title,
    baseRefName: "main",
    headRefName: `feat-${number}`,
    isDraft: false,
    state: "OPEN",
    author: null,
    labels: [],
    createdAt: "",
    headSha: "",
    stack: null,
    stackUnknown: false,
    crossRepository: false,
  } as PrListPage["rows"][number];
}

/** !7 is approved by the viewer; !8 is not. */
function approvedPage(truncated = false): ReviewStatePage {
  return {
    entries: {
      7: {
        lastReviewedAt: "2026-01-02T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
      },
    },
    truncated,
  };
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PullRequestsPanel repoPath="C:/repo" />
    </QueryClientProvider>,
  );
}

const approvedMark = () =>
  screen.queryAllByRole("img", { name: "You approved this merge request" });

describe("merge request list: approved by me", () => {
  beforeEach(() => {
    useUiStore.setState({ repoPath: "C:/repo", repoTab: "pulls" });
    vi.mocked(loadSettings).mockResolvedValue(DEFAULT_SETTINGS);
    vi.mocked(gitRemotes).mockResolvedValue(["origin"]);
    vi.mocked(listLocalPrs).mockResolvedValue([]);
    vi.mocked(forgeStatus).mockResolvedValue(GITLAB);
    vi.mocked(forgePrListPage).mockResolvedValue({
      rows: [row(7, "Approved one"), row(8, "Waiting one")],
      capped: false,
    });
    vi.mocked(forgePrReviewState).mockResolvedValue(approvedPage());
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("marks only the rows the viewer approved, in words", async () => {
    renderPanel();
    await screen.findByText("Waiting one");
    await waitFor(() => expect(approvedMark()).toHaveLength(1));
    // Text beside the glyph: the mark never rests on colour alone.
    expect(approvedMark()[0]).toHaveTextContent("Approved by you");
    expect(approvedMark()[0].closest("li, [data-row], div")).not.toBeNull();
    expect(screen.getByText("Approved one")).toBeInTheDocument();
  });

  it("reads no approval map and marks nothing where the forge has none", async () => {
    vi.mocked(forgeStatus).mockResolvedValue(forge("github", {}));
    renderPanel();
    await screen.findByText("Waiting one");
    expect(forgePrReviewState).not.toHaveBeenCalled();
    expect(approvedMark()).toHaveLength(0);
    // The palette actions are GitLab's: unregistered here.
    expect(dispatchAction("pr-filter-approved")).toBe(false);
    expect(dispatchAction("pr-filter-not-approved")).toBe(false);
  });

  it("hides approved rows under Not approved by me, and toggles back", async () => {
    renderPanel();
    await waitFor(() => expect(approvedMark()).toHaveLength(1));
    act(() => {
      expect(dispatchAction("pr-filter-not-approved")).toBe(true);
    });
    await waitFor(() =>
      expect(screen.queryByText("Approved one")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Waiting one")).toBeInTheDocument();
    // A client-side subtraction: the forge is never asked for it.
    for (const call of vi.mocked(forgePrListPage).mock.calls)
      expect(call[4] ?? null).toBeNull();
    act(() => {
      dispatchAction("pr-filter-not-approved");
    });
    expect(await screen.findByText("Approved one")).toBeInTheDocument();
  });

  it("sends Approved by me to the forge as a filter axis", async () => {
    renderPanel();
    await screen.findByText("Waiting one");
    act(() => {
      expect(dispatchAction("pr-filter-approved")).toBe(true);
    });
    await waitFor(() =>
      expect(
        vi
          .mocked(forgePrListPage)
          .mock.calls.some((call) => call[4]?.approvedByMe === true),
      ).toBe(true),
    );
  });

  it("keeps every row and says why when the approval map is incomplete", async () => {
    vi.mocked(forgePrReviewState).mockResolvedValue(approvedPage(true));
    renderPanel();
    // A present number is still approved, so its mark stays.
    await waitFor(() => expect(approvedMark()).toHaveLength(1));
    act(() => {
      dispatchAction("pr-filter-not-approved");
    });
    expect(
      await screen.findByText(/Couldn't check every approval/),
    ).toBeInTheDocument();
    expect(screen.getByText("Approved one")).toBeInTheDocument();
  });

  it("keeps every row and says why when the approval read fails", async () => {
    vi.mocked(forgePrReviewState).mockRejectedValue(new Error("HTTP 502"));
    renderPanel();
    await screen.findByText("Waiting one");
    act(() => {
      dispatchAction("pr-filter-not-approved");
    });
    expect(
      await screen.findByText(/Couldn't load your approvals/),
    ).toBeInTheDocument();
    expect(screen.getByText("Approved one")).toBeInTheDocument();
    expect(approvedMark()).toHaveLength(0);
  });
});
