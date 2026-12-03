import { describe, expect, it } from "vitest";
import { remoteListFilterKey } from "@/lib/git/types";
import { diffSignature, isFileViewed } from "@/lib/pulls/viewed-files";

describe("viewed-file marks", () => {
  it("signs a diff section stably and tells two sections apart", () => {
    const a = "diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new\n";
    expect(diffSignature(a)).toBe(diffSignature(a));
    expect(diffSignature(a)).toMatch(/^[0-9a-f]{8}$/);
    expect(diffSignature(a)).not.toBe(diffSignature(`${a}+more\n`));
    expect(diffSignature("")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("reads a mark as viewed only while the file's diff is the one marked", () => {
    const viewed = { "src/a.ts": "aaaaaaaa" };
    expect(isFileViewed(viewed, "src/a.ts", "aaaaaaaa")).toBe(true);
    // The file changed since: not viewed, with nothing written.
    expect(isFileViewed(viewed, "src/a.ts", "bbbbbbbb")).toBe(false);
    expect(isFileViewed(viewed, "src/b.ts", "aaaaaaaa")).toBe(false);
  });

  it("lets a mark stand while no diff is in hand, and reads no marks as none", () => {
    expect(
      isFileViewed({ "src/a.ts": "aaaaaaaa" }, "src/a.ts", undefined),
    ).toBe(true);
    expect(isFileViewed(undefined, "src/a.ts", "aaaaaaaa")).toBe(false);
    // An inherited member is not a mark.
    expect(isFileViewed({}, "toString", undefined)).toBe(false);
  });
});

describe("the approved-by-me filter axis", () => {
  it("keys the list cache apart from the unfiltered list", () => {
    expect(remoteListFilterKey({ approvedByMe: true })).toBe("approvedByMe");
    expect(remoteListFilterKey({ approvedByMe: false })).toBe("");
    expect(
      remoteListFilterKey({ assignedToMe: true, approvedByMe: true }),
    ).toBe("assignedToMe|approvedByMe");
  });
});
