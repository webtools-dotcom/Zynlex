import type { Bookmark, BookmarkFolder } from "@/types";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e]);

/**
 * The bookmarks file Chrome, Edge, Firefox and Brave export, in the shape
 * `importWorkspace` takes. Folders are one level deep here, so a bookmark goes
 * in its innermost one; the bookmarks bar itself is the root.
 */
export function bookmarksFromHtml(html: string): {
  bookmarks: Partial<Bookmark>[];
  folders: Partial<BookmarkFolder>[];
} {
  const bookmarks: Partial<Bookmark>[] = [];
  const folders: Partial<BookmarkFolder>[] = [];
  const path: (string | null)[] = [];
  let next: string | null = null;
  const token = /<H3([^>]*)>([^<]*)<\/H3>|<A\s([^>]*)>([^<]*)<\/A>|<(\/?)DL>/gi;
  for (const [, h3, name, a, title, close] of html.matchAll(token)) {
    if (h3 !== undefined) {
      next = null;
      if (!/PERSONAL_TOOLBAR_FOLDER="true"/i.test(h3)) {
        next = `f${folders.length}`;
        folders.push({ id: next, name: decode(name) });
      }
    } else if (a !== undefined) {
      const url = decode(/HREF="([^"]*)"/i.exec(a)?.[1] ?? "");
      if (!/^(https?|file):/i.test(url)) continue;
      const added = Number(/ADD_DATE="(\d+)"/i.exec(a)?.[1]) * 1000;
      bookmarks.push({
        url,
        title: decode(title) || url,
        createdAt: added || Date.now(),
        folderId: path[path.length - 1] ?? null,
      });
    } else if (close) path.pop();
    else {
      path.push(next);
      next = null;
    }
  }
  const used = new Set(bookmarks.map((b) => b.folderId));
  return { bookmarks, folders: folders.filter((f) => used.has(f.id)) };
}
