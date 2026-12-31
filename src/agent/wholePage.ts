/**
 * In-page, for a whole-page shot of a page that doesn't scroll itself: the
 * largest element that scrolls on its own (a quarter of the window or more)
 * and its ancestors are let grow to their full height, fixed ones laid out in
 * the page, so the document is as tall as the content. Returns that element
 * as `tag.class`, "" if there's none; `__zynlexUngrow()` restores styles and
 * scroll positions.
 */
const GROW_SCROLLER = `(() => {
  const root = document.documentElement;
  if (root.scrollHeight > innerHeight + 1) return "";
  let best = null;
  let area = innerWidth * innerHeight * 0.25;
  for (const el of document.querySelectorAll("body *")) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const a = el.clientWidth * el.clientHeight;
    if (a >= area) { area = a; best = el; }
  }
  if (!best) return "";
  const saved = [];
  for (let el = best; el; el = el.parentElement) {
    saved.push([el, el.getAttribute("style"), el.scrollTop]);
    const pos = getComputedStyle(el).position;
    const s = el.style;
    s.setProperty("height", "auto", "important");
    s.setProperty("max-height", "none", "important");
    s.setProperty("overflow", "visible", "important");
    if (pos === "fixed") s.setProperty("position", "absolute", "important");
    if (pos === "fixed" || pos === "absolute") s.setProperty("bottom", "auto", "important");
  }
  window.__zynlexUngrow = () => {
    for (const [el, style] of saved) {
      if (style == null) el.removeAttribute("style"); else el.setAttribute("style", style);
    }
    for (const [el, , top] of saved) el.scrollTop = top;
    delete window.__zynlexUngrow;
  };
  const cls = typeof best.className === "string" ? best.className.trim().split(/\\s+/)[0] : "";
  return best.tagName.toLowerCase() + (best.id ? "#" + best.id : cls ? "." + cls : "");
})()`;

type Cdp = <T>(tabId: string, method: string, params?: object) => Promise<T>;

/**
 * Runs `shoot` with the page as tall as its content, then puts it back. An app
 * that scrolls inside its own container (Streamlit, dashboards) has a page no
 * taller than the window. `shoot` gets that container as `tag.class`, or "".
 */
export async function withWholePage(
  cdp: Cdp,
  tabId: string,
  shoot: (inner: string) => Promise<string>,
): Promise<string> {
  const run = (expression: string) =>
    cdp<{ result: { value?: unknown } }>(tabId, "Runtime.evaluate", {
      expression,
      returnByValue: true,
    }).catch(() => null);
  const grown = await run(GROW_SCROLLER);
  const inner = typeof grown?.result.value === "string" ? grown.result.value : "";
  try {
    return await shoot(inner);
  } finally {
    if (inner) await run("window.__zynlexUngrow?.()");
  }
}
