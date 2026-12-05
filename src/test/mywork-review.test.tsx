import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MyWorkScreen } from "@/features/mywork/MyWorkScreen";
import { filterMyWork, myWorkCloneUrl } from "@/features/mywork/mywork-utils";
import { forgeClone, validateRepo } from "@/lib/git/api";
import type { ForgeProvider, MyWorkItem } from "@/lib/git/types";
import { useUiStore } from "@/lib/stores/ui";

const data = vi.hoisted(() => ({
  provider: "gitlab" as ForgeProvider,
  items: [] as MyWorkItem[],
}));
const openRecorded = vi.hoisted(() => vi.fn());

const answered = (items: MyWorkItem[] | undefined) => ({
  data: items === undefined ? undefined : { items, truncated: false },
  isPending: items === undefined,
  isSuccess: items !== undefined,
  isError: false,
  isPaused: false,
  isFetching: false,
  isPlaceholderData: false,
  error: null,
  refetch: vi.fn(),
});

vi.mock("@/lib/git/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/git/queries")>()),
  useMyWorkSources: () => ({
    data: {
      github: data.provider === "github",
      gitlab: data.provider === "gitlab",
      bitbucket: false,
    },
    isPending: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
  useForgeMyWork: (provider: string) =>
    answered(provider === data.provider ? data.items : undefined),
}));
// No clone of anything among the recents: every row is a remote one.
vi.mock("@/lib/settings/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings/queries")>()),
  useSettings: () => ({
    data: { recentRepos: [{ path: "/work/other", name: "other" }] },
  }),
}));
vi.mock("@/lib/git/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/git/api")>()),
  forgeClone: vi.fn(),
  validateRepo: vi.fn(),
}));
vi.mock("@/features/repository/useOpenRepoByPath", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/features/repository/useOpenRepoByPath")
  >()),
  useOpenRecordedRepo: () => openRecorded,
}));
// The opener plugin calls Tauri directly, past the test transport.
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const item = (
  number: number,
  isPullRequest: boolean,
  reviewedByMe = false,
  createdByMe = false,
): MyWorkItem => ({
  number,
  title: `${isPullRequest ? "request" : "issue"} ${number}`,
  isPullRequest,
  isDraft: false,
  reviewedByMe,
  createdByMe,
  repoFullName: "grp/sub/app",
  repoOwner: "sub",
  repoName: "app",
  host: "gitlab.example",
  url: `https://gitlab.example/grp/sub/app/-/${isPullRequest ? "merge_requests" : "issues"}/${number}`,
  updatedAt: `2026-01-0${number}T00:00:00Z`,
  provider: "gitlab",
});

const APPROVED = item(3, true, true);
const WAITING = item(2, true);
const ISSUE = item(1, false);
const MINE = item(4, true, false, true);

function renderScreen() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MyWorkScreen />
    </QueryClientProvider>,
  );
}

const rowOf = (it: MyWorkItem) => {
  const row = document.querySelector(`[data-my-work-url="${it.url}"]`);
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${it.url}`);
  return row;
};
const shown = () =>
  Array.from(document.querySelectorAll("[data-my-work-url]"), (el) =>
    el.getAttribute("data-my-work-url"),
  );

describe("filterMyWork's review axis", () => {
  const all = [APPROVED, WAITING, ISSUE];

  it("leaves every item under Any", () => {
    expect(filterMyWork(all, "all", "")).toEqual(all);
    expect(filterMyWork(all, "all", "", "any")).toEqual(all);
  });

  it("keeps only the reviewed requests under done, the rest under todo", () => {
    expect(filterMyWork(all, "all", "", "done")).toEqual([APPROVED]);
    expect(filterMyWork(all, "all", "", "todo")).toEqual([WAITING]);
  });

  it("composes with the tab and the text filter", () => {
    // A review state is a request's, so the Issues tab is empty under either.
    expect(filterMyWork(all, "issues", "", "todo")).toEqual([]);
    expect(filterMyWork(all, "prs", "!2", "todo")).toEqual([WAITING]);
    expect(filterMyWork(all, "prs", "!2", "done")).toEqual([]);
  });

  it("keeps only the viewer's requests under mine, the rest under others", () => {
    const all = [MINE, WAITING, ISSUE];
    expect(filterMyWork(all, "all", "", "any", "mine")).toEqual([MINE]);
    expect(filterMyWork(all, "all", "", "any", "others")).toEqual([WAITING]);
    // The default axis picks nothing: the filter is opt-in, like the review one.
    expect(filterMyWork(all, "all", "")).toEqual(all);
  });

  it("the author axis is a request's too, and composes with the review axis", () => {
    const all = [MINE, WAITING, ISSUE];
    expect(filterMyWork(all, "issues", "", "any", "mine")).toEqual([]);
    expect(filterMyWork(all, "all", "", "done", "mine")).toEqual([]);
    expect(filterMyWork(all, "all", "", "todo", "mine")).toEqual([MINE]);
  });

  it("builds the clone URL from the row's origin and full project path", () => {
    expect(myWorkCloneUrl(APPROVED)).toBe(
      "https://gitlab.example/grp/sub/app.git",
    );
    expect(myWorkCloneUrl({ ...APPROVED, url: "not a url" })).toBe("");
  });
});

// jsdom lays nothing out, so the virtualized list paints no row without a
// client size to size its viewport from.
describe("My work: review filter and reviewing a request with no clone", () => {
  const CLIENT_SIZE = { clientWidth: 800, clientHeight: 600 } as const;
  beforeAll(() => {
    for (const [k, v] of Object.entries(CLIENT_SIZE)) {
      Object.defineProperty(HTMLElement.prototype, k, {
        configurable: true,
        get: () => v,
      });
    }
  });
  afterAll(() => {
    for (const k of Object.keys(CLIENT_SIZE)) {
      Reflect.deleteProperty(HTMLElement.prototype, k);
    }
  });
  beforeEach(() => {
    data.provider = "gitlab";
    data.items = [APPROVED, WAITING, ISSUE];
    vi.mocked(openUrl).mockReset().mockResolvedValue(undefined);
    vi.mocked(forgeClone).mockReset();
    vi.mocked(validateRepo).mockReset();
    openRecorded.mockReset();
    useUiStore.setState({
      view: "mywork",
      repoPath: null,
      repoTab: "changes",
      selectedPr: null,
    });
  });
  afterEach(cleanup);

  it("narrows the list from the Review state menu, and back", async () => {
    // Base UI holds `pointer-events: none` on the page while its popup opens.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    expect(shown()).toEqual([APPROVED.url, WAITING.url, ISSUE.url]);
    const menu = screen.getByRole("combobox", { name: "Review state" });
    expect(menu).toHaveTextContent("Any review state");

    await user.click(menu);
    await user.click(
      await screen.findByRole("option", { name: "Not reviewed by me yet" }),
    );
    await waitFor(() => expect(shown()).toEqual([WAITING.url]));

    await user.click(menu);
    await user.click(
      await screen.findByRole("option", {
        name: "Reviewed or approved by me",
      }),
    );
    await waitFor(() => expect(shown()).toEqual([APPROVED.url]));

    await user.click(menu);
    await user.click(
      await screen.findByRole("option", { name: "Any review state" }),
    );
    await waitFor(() => expect(shown()).toHaveLength(3));
  });

  it("narrows the list from the Author menu", async () => {
    data.items = [MINE, WAITING, ISSUE];
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    const menu = screen.getByRole("combobox", { name: "Author" });
    expect(menu).toHaveTextContent("Any author");

    await user.click(menu);
    await user.click(
      await screen.findByRole("option", { name: "Created by me" }),
    );
    await waitFor(() => expect(shown()).toEqual([MINE.url]));

    await user.click(menu);
    await user.click(
      await screen.findByRole("option", { name: "Created by others" }),
    );
    await waitFor(() => expect(shown()).toEqual([WAITING.url]));

    await user.click(menu);
    await user.click(await screen.findByRole("option", { name: "Any author" }));
    await waitFor(() => expect(shown()).toHaveLength(3));
  });

  it("says so when the review state matches nothing", async () => {
    data.items = [WAITING, ISSUE];
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    await user.click(screen.getByRole("combobox", { name: "Review state" }));
    await user.click(
      await screen.findByRole("option", {
        name: "Reviewed or approved by me",
      }),
    );
    expect(await screen.findByText("No items match.")).toBeInTheDocument();
  });

  it("offers a clone for a request with none here, and the browser from there", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    fireEvent.click(rowOf(WAITING), { detail: 1 });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Clone app");
    expect(dialog).toHaveTextContent(
      "grp/sub/app isn't cloned on this computer.",
    );
    // The click itself opened nothing in the browser.
    expect(openUrl).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Open on GitLab" }));
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(WAITING.url);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps an issue with no clone a browser link", () => {
    renderScreen();
    fireEvent.click(rowOf(ISSUE), { detail: 1 });
    expect(openUrl).toHaveBeenCalledWith(ISSUE.url);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clones the repository and lands on the request in the app", async () => {
    vi.mocked(forgeClone).mockResolvedValue("/work/app");
    vi.mocked(validateRepo).mockResolvedValue({
      root: "/work/app",
      name: "app",
    });
    // The real open switches the app to the repository.
    openRecorded.mockImplementation(async (info: { root: string }) => {
      useUiStore.setState({ repoPath: info.root, view: "repo" });
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    fireEvent.click(rowOf(WAITING), { detail: 1 });
    await screen.findByRole("dialog");
    // The destination defaults beside the most recent repository.
    await waitFor(() =>
      expect(screen.getByLabelText("Local path")).toHaveValue("/work"),
    );
    await user.click(screen.getByRole("button", { name: "Clone" }));

    await waitFor(() => expect(openRecorded).toHaveBeenCalledTimes(1));
    expect(forgeClone).toHaveBeenCalledWith(
      "gitlab",
      "https://gitlab.example/grp/sub/app.git",
      "/work",
      "app",
      false,
    );
    await waitFor(() =>
      expect(useUiStore.getState().selectedPr).toEqual({
        kind: "remote",
        id: "2",
      }),
    );
    expect(useUiStore.getState().repoTab).toBe("pulls");
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("selects nothing when another navigation took over during the clone", async () => {
    vi.mocked(forgeClone).mockResolvedValue("/work/app");
    vi.mocked(validateRepo).mockResolvedValue({
      root: "/work/app",
      name: "app",
    });
    openRecorded.mockImplementation(async () => {
      useUiStore.setState({ repoPath: "/work/elsewhere", view: "repo" });
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderScreen();
    fireEvent.click(rowOf(WAITING), { detail: 1 });
    await screen.findByRole("dialog");
    await waitFor(() =>
      expect(screen.getByLabelText("Local path")).toHaveValue("/work"),
    );
    await user.click(screen.getByRole("button", { name: "Clone" }));
    await waitFor(() => expect(openRecorded).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useUiStore.getState().selectedPr).toBeNull();
    expect(useUiStore.getState().repoTab).toBe("changes");
  });
});
