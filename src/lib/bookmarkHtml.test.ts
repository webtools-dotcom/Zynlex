import { expect, it } from "vitest";
import { bookmarksFromHtml } from "./bookmarkHtml";

it("reads a Chrome bookmarks export", () => {
  const r = bookmarksFromHtml(`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://a.dev/?x=1&amp;y=2" ADD_DATE="1700000000" ICON="data:x">A &amp; B</A>
        <DT><H3 ADD_DATE="1">Docs</H3>
        <DL><p>
            <DT><A HREF="https://b.dev/">B</A>
        </DL><p>
        <DT><H3>Empty</H3>
        <DL><p>
        </DL><p>
        <DT><A HREF="javascript:alert(1)">Let</A>
        <DT><A HREF="https://c.dev/">C</A>
    </DL><p>
</DL><p>`);
  expect(r.folders.map((f) => f.name)).toEqual(["Docs"]);
  expect(r.bookmarks.map((b) => [b.url, b.title, b.folderId])).toEqual([
    ["https://a.dev/?x=1&y=2", "A & B", null],
    ["https://b.dev/", "B", r.folders[0].id],
    ["https://c.dev/", "C", null],
  ]);
  expect(r.bookmarks[0].createdAt).toBe(1700000000000);
});
