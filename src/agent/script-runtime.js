// The `script` tool's runtime: a Playwright-style `page` the agent's script
// drives, run by QuickJS inside zynlex-mcp. Every page call becomes one `page`
// call to ZYNLEX (src/lib/agent.ts pageTool), where it uses the same real
// input, settling and dialog handling as `act`. The host gives four
// functions: __host(tool, argsJson) -> '{"ok":bool,"text":string}',
// __sleep(ms), __tab (the tab id or ""), and nothing else: no files, no network.
// Selectors are resolved in the page by src/agent/query.ts.
"use strict";
const __logs = [];
const __notes = [];
const __handlers = [];
// page.on() for what the page reports: handlers by event, and what they've had already.
const __listeners = {};
const __heard = {};
const __began = Date.now();
// Whether the script touched a page: only then does the reply end with its errors.
let __used = false;
// What the script did to the page, and the newest write before its first page
// call: a failure reply lists both, so a rerun knows what already took effect.
const __done = [];
let __writesFrom = null;
let __sized = false;
const __did = (s) => {
  const last = __done[__done.length - 1];
  if (last && last.s === s) last.n++;
  else __done.push({ s, n: 1 });
};
const FIND_WAIT = 10000;

const __call = (tool, args) => {
  const r = JSON.parse(__host(tool, JSON.stringify(args)));
  if (!r.ok) throw new Error(r.text);
  return r.text;
};
const __withTab = (args) => (__tab ? Object.assign({ tab: __tab }, args) : args);
// setViewportSize() before the script's first goto waits for it: goto may open
// a tab of its own, and the size belongs on that tab, not the one before.
let __went = false;
let __last = null;
let __size = null;
const __applySize = () => {
  const s = __size;
  __size = null;
  if (!s) return;
  __op("size", { width: s.width, height: s.height });
  __sized = true;
};
// addInitScript, route.abort and emulateMedia: the whole of it goes to the tab
// each time. Set before the first goto, it travels with that goto, so it's in
// place before the page's own code runs, on whichever tab the goto lands.
const __setup = { init: [], block: [], media: null };
let __setupDirty = false;
let __setupUsed = false;
let __mocked = false;
const __applySetup = () => {
  __setupDirty = false;
  __op("setup", { setup: __setup });
};
const __setupChanged = () => {
  __setupDirty = true;
  __setupUsed = true;
  if (__went) __applySetup();
};
const __op = (op, args) => {
  if (__writesFrom === null) {
    __writesFrom = -1;
    try {
      __writesFrom = JSON.parse(__call("page", { op: "writes" })).last;
    } catch {}
  }
  if (__size && op !== "goto") __applySize();
  if (__setupDirty && op !== "goto") __applySetup();
  __used = true;
  const text = __call("page", __withTab(Object.assign({}, args, { op })));
  let r;
  try {
    r = JSON.parse(text);
  } catch {
    throw new Error(text);
  }
  if (r.note) __notes.push(r.note);
  if (r.flags) __notes.push(r.flags);
  __pump();
  return r;
};
const __CONSOLE_EVENTS = ["console", "pageerror"];
const __NETWORK_EVENTS = ["request", "response", "requestfinished"];
/** A read for the runtime itself: unlike __op, it doesn't apply a pending viewport or setup to the tab. */
const __peek = (op, args) => JSON.parse(__call("page", __withTab(Object.assign({}, args, { op }))));
const __hears = (events) => events.some((e) => (__listeners[e] ?? []).length);
let __pumping = false;
/** Hands page.on() handlers what the page logged and answered since the last call. `skip`: only mark it as heard. */
const __pump = (skip) => {
  if (__pumping) return;
  __pumping = true;
  const emit = (event, value) => {
    if (!skip) for (const fn of (__listeners[event] ?? []).slice()) fn(value);
  };
  try {
    if (__hears(__CONSOLE_EVENTS)) {
      for (const e of __peek("console").list) {
        const before = __heard[e.id] ?? 0;
        __heard[e.id] = e.count;
        for (let i = before; i < e.count; i++) {
          if (e.source === "exception") {
            const [head, ...stack] = e.text.split("\n");
            const err = new Error(head.replace(/^(Uncaught )?\w*Error: /, ""));
            err.name = /^(?:Uncaught )?(\w*Error): /.exec(head)?.[1] ?? "Error";
            Object.defineProperty(err, "stack", { value: [head, ...stack].join("\n") });
            emit("pageerror", err);
          } else {
            emit("console", {
              type: () => e.level,
              text: () => e.text,
              location: () => ({ url: e.url, lineNumber: (e.line ?? 1) - 1, columnNumber: 0 }),
              args: () => [],
            });
          }
        }
      }
    }
    if (__hears(__NETWORK_EVENTS)) {
      const r = __peek("responses", { since: __heard.net ?? 0 });
      __heard.net = r.last;
      for (const e of r.list) {
        const res = __response(e);
        emit("request", res.request());
        emit("response", res);
        emit("requestfinished", res.request());
      }
    }
  } catch (e) {
    // No tab yet, or the page is between documents: the next call reads it.
    if (!/No tab|Lost the browser|loaded/.test(e.message)) throw e;
  } finally {
    __pumping = false;
  }
};
const __show = (v) => {
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};
const __q = (s) => JSON.stringify(s);
const __text = (t, exact) => (t instanceof RegExp ? `/${t.source}/${t.flags}` : exact ? __q(String(t)) : String(t));
/** A selector inside a selector, as one part: its own ">>" mustn't split the outer one. */
const __nested = (loc) => {
  const sel = loc._nth == null ? loc._sel : `${loc._sel} >> nth=${loc._nth}`;
  return __q(sel).replace(/>/g, "\\u003e");
};
/** ` >> has-text=…` and the like, for filter() and locator(sel, options). */
const __filters = (o = {}) =>
  (o.hasText != null ? ` >> has-text=${__text(o.hasText)}` : "") +
  (o.hasNotText != null ? ` >> has-not-text=${__text(o.hasNotText)}` : "") +
  (o.has ? ` >> has=${__nested(o.has)}` : "") +
  (o.hasNot ? ` >> has-not=${__nested(o.hasNot)}` : "") +
  (o.visible === true ? " >> visible" : "");
/**
 * A URL pattern as a test: `**` any characters, `*` any but "/", {a,b} either.
 * Without a wildcard, any URL that contains it.
 */
const __urlMatch = (want) => {
  if (want instanceof RegExp) return (u) => want.test(u);
  const s = String(want);
  if (!/[*{]/.test(s)) return (u) => u.includes(s);
  const re = s
    .replace(/[.+^$()|[\]\\?]/g, "\\$&")
    .replace(/\{([^}]*)\}/g, (_, list) => `(?:${list.split(",").join("|")})`)
    .replace(/\*\*\/?|\*/g, (m) => (m === "*" ? "[^/]*" : ".*"));
  const test = new RegExp(re);
  return (u) => test.test(u);
};

/** Answers dialogs an action opened: page.on("dialog") handlers, else dismiss (Playwright's default). */
async function __dialogs(r) {
  let guard = 0;
  while (r && r.dialog && guard++ < 5) {
    const d = r.dialog;
    let answer = null;
    const dlg = {
      type: () => d.type,
      message: () => d.message,
      defaultValue: () => "",
      accept: async (text) => {
        answer = { accept: true, text };
      },
      dismiss: async () => {
        answer = { accept: false };
      },
    };
    for (const h of __handlers.slice()) {
      if (h.once) __handlers.splice(__handlers.indexOf(h), 1);
      await h.fn(dlg);
      if (answer) break;
    }
    if (!answer) {
      answer = { accept: false };
      __notes.push(`Dismissed ${d.type} "${d.message}" (no page.on("dialog") handler).`);
    }
    r = __op("dialog", answer);
    __did(`${answer.accept ? "accepted" : "dismissed"} ${d.type} ${__q(String(d.message).slice(0, 40))}`);
  }
}

const __VERBS = { click: "clicked", dblclick: "double-clicked", rightclick: "right-clicked", hover: "hovered", type: "filled", insert: "typed into", select: "selected in" };
/** A locator as a failure reply names it: the selector's last 40 characters, and its index. */
const __target = (loc) => {
  const s = loc._sel.length > 40 ? `…${loc._sel.slice(-39)}` : loc._sel;
  return __q(s) + (loc._nth == null ? "" : `[${loc._nth}]`);
};
/** "clicked "#add"": what was done, never the text typed (it costs tokens and may be a password). */
const __actLabel = (action, loc, text) =>
  action === "press"
    ? `pressed ${text}${loc ? ` in ${__target(loc)}` : ""}`
    : action === "back" || action === "forward"
      ? `went ${action}`
      : loc
        ? `${__VERBS[action] ?? action} ${__target(loc)}`
        : "typed text";

async function __act(action, loc, text, o = {}) {
  const { delay, timeout, button, clickCount, modifiers, force, values } = o;
  const r = __op("act", {
    action, selector: loc ? loc._sel : null, nth: loc ? loc._nth : null, text,
    delay, timeout, button, clickCount, modifiers, force, values,
  });
  const how = action !== "click" ? action : button === "right" ? "rightclick" : clickCount === 2 ? "dblclick" : action;
  __did(__actLabel(how, loc, text));
  await __dialogs(r);
}

/** Runs fn(el, arg) on the locator's element in the page; waits for it to exist unless `noWait`. */
async function __read(loc, fn, arg, noWait) {
  const expr = `(() => {
    const els = __zq(${__q(loc._sel)});
    const nth = ${loc._nth == null ? "null" : loc._nth};
    if (nth == null && els.length > 1) throw new Error("strict mode violation: " + ${__q(loc._sel)} + " matches " + els.length + " elements. Use .first(), .nth(i) or a narrower selector.");
    const el = els.at(nth ?? 0);
    if (!el) throw new Error("No element matches " + ${__q(loc._sel)});
    return (${fn})(el, ${__q(arg ?? null)});
  })()`;
  const until = Date.now() + FIND_WAIT;
  for (;;) {
    try {
      return __op("eval", { expression: expr }).value;
    } catch (e) {
      if (noWait || !/No element matches/.test(e.message)) throw e;
      if (Date.now() > until) {
        const what = e.message.replace(/^Threw: Error: /, "").split("\n")[0];
        throw new Error(`${what}.${__op("hint").hint}`);
      }
      __sleep(100);
    }
  }
}
const __all = (sel, fn, arg) =>
  __op("eval", { expression: `(${fn})(__zq(${__q(sel)}), ${__q(arg ?? null)})` }).value;

/** A finished request as Playwright's Response (and its request()). */
function __response(e) {
  const request = { url: () => e.url, method: () => e.method };
  return {
    url: () => e.url,
    status: () => e.status,
    ok: () => e.status >= 200 && e.status < 300,
    request: () => request,
    headers: () => __op("body", { id: e.id }).headers,
    async text() {
      return __op("body", { id: e.id }).value;
    },
    async json() {
      return JSON.parse(__op("body", { id: e.id }).value);
    },
  };
}
const __urlTest = (want) =>
  typeof want === "function"
    ? want
    : ((test) => (r) => test(r.url()))(__urlMatch(want));

/**
 * waitForResponse/waitForRequest: the first finished request after the call
 * that `test` accepts. It yields once before polling, so the action next to it
 * in `Promise.all([page.waitForResponse(...), page.click(...)])` runs first.
 */
async function __waitNet(test, o = {}, what) {
  let since = __op("responses").last;
  await null;
  const until = Date.now() + (o.timeout ?? 30000);
  for (;;) {
    const r = __op("responses", { since });
    for (const e of r.list) {
      if (test(__response(e))) return __response(e);
    }
    since = r.last;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    __sleep(100);
  }
}

class Locator {
  constructor(sel, nth = null) {
    this._sel = sel;
    this._nth = nth;
  }
  _sub(sel) {
    // An index applies before going deeper.
    const base = this._nth == null ? this._sel : `${this._sel} >> nth=${this._nth}`;
    return new Locator(`${base} >> ${sel instanceof Locator ? sel._sel : sel}`);
  }
  locator(sel, o) {
    return this._sub(`${sel instanceof Locator ? sel._sel : sel}${__filters(o)}`);
  }
  or(other) {
    return new Locator(`${this._nth == null ? this._sel : `${this._sel} >> nth=${this._nth}`} >> or=${__nested(other)}`);
  }
  and(other) {
    return new Locator(`${this._nth == null ? this._sel : `${this._sel} >> nth=${this._nth}`} >> and=${__nested(other)}`);
  }
  contentFrame() {
    const base = this._nth == null ? this._sel : `${this._sel} >> nth=${this._nth}`;
    return __frame(`${base} >> frame >> `);
  }
  frameLocator(sel) {
    return this._sub(sel).contentFrame();
  }
  getByRole(role, o = {}) {
    return this._sub(__byRole(role, o));
  }
  getByText(t, o = {}) {
    return this._sub(`text=${__text(t, o.exact)}`);
  }
  getByLabel(t, o = {}) {
    return this._sub(`label=${__text(t, o.exact)}`);
  }
  getByPlaceholder(t, o = {}) {
    return this._sub(__attr("placeholder", t, o.exact));
  }
  getByTestId(t) {
    return this._sub(__attr("data-testid", t, true));
  }
  getByTitle(t, o = {}) {
    return this._sub(__attr("title", t, o.exact));
  }
  getByAltText(t, o = {}) {
    return this._sub(__attr("alt", t, o.exact));
  }
  filter(o = {}) {
    const sel = this._nth == null ? this._sel : `${this._sel} >> nth=${this._nth}`;
    return new Locator(sel + __filters(o));
  }
  first() {
    return new Locator(this._sel, 0);
  }
  last() {
    return new Locator(this._sel, -1);
  }
  nth(i) {
    return new Locator(this._sel, i);
  }
  async click(o) {
    await __act("click", this, undefined, o);
  }
  async dblclick(o) {
    await __act("click", this, undefined, Object.assign({}, o, { clickCount: 2 }));
  }
  async tap(o) {
    await __act("click", this, undefined, o);
  }
  async hover(o) {
    await __act("hover", this, undefined, o);
  }
  async fill(v, o) {
    await __act("type", this, String(v), o);
  }
  async clear(o) {
    await __act("type", this, "", o);
  }
  async type(v, o) {
    await __act("insert", this, String(v), o);
  }
  async pressSequentially(v, o) {
    await __act("insert", this, String(v), o);
  }
  async press(key, o) {
    await __act("press", this, key, o);
  }
  async check(o) {
    await this.setChecked(true, o);
  }
  async uncheck(o) {
    await this.setChecked(false, o);
  }
  async setChecked(v, o) {
    if ((await this.isChecked()) === !!v) return;
    await __act("click", this, undefined, o);
    // The click can redraw the element away; only one that's there and wrong is a failure.
    if (this._count() && (await this.isChecked()) !== !!v) {
      throw new Error(`Clicked ${__target(this)}, but it's still ${v ? "not checked" : "checked"}.`);
    }
  }
  async selectOption(v, o) {
    const values = (Array.isArray(v) ? v : [v]).map((x) =>
      String(x && typeof x === "object" ? (x.label ?? x.value) : x),
    );
    await __act("select", this, values[0], Object.assign({}, o, { values }));
    return values;
  }
  async setInputFiles(files) {
    const list = Array.isArray(files) ? files : [files];
    if (list.some((f) => typeof f !== "string")) {
      throw new Error("setInputFiles takes file paths here, not { name, buffer } objects. Write the file to disk and pass its absolute path.");
    }
    __op("act", { action: "upload", selector: this._sel, nth: this._nth, files: list });
    __did(`uploaded to ${__target(this)}`);
  }
  async dragTo(target) {
    const r = __op("act", { action: "drag", selector: this._sel, nth: this._nth, to: target._sel, toNth: target._nth });
    __did(`dragged ${__target(this)} to ${__target(target)}`);
    await __dialogs(r);
  }
  async focus() {
    await __read(this, "(el) => { el.focus(); }");
  }
  async scrollIntoViewIfNeeded() {
    await __read(this, "(el) => { el.scrollIntoView({ block: 'center' }); }");
  }
  async textContent() {
    return __read(this, "(el) => el.textContent");
  }
  async innerText() {
    return __read(this, "(el) => el.innerText");
  }
  async innerHTML() {
    return __read(this, "(el) => el.innerHTML");
  }
  async inputValue() {
    return __read(this, "(el) => el.value");
  }
  async getAttribute(name) {
    return __read(this, "(el, n) => el.getAttribute(n)", name);
  }
  async isVisible() {
    return this._count() > 0 && __read(this, __VISIBLE, null, true);
  }
  async isHidden() {
    return !(await this.isVisible());
  }
  async isChecked() {
    return __read(this, "(el) => !!(el.checked ?? el.getAttribute('aria-checked') === 'true')");
  }
  async isEnabled() {
    return __read(this, "(el) => !el.disabled");
  }
  async isDisabled() {
    return __read(this, "(el) => !!el.disabled");
  }
  async evaluate(fn, arg) {
    return __read(this, String(fn), arg);
  }
  async boundingBox() {
    if (!this._count()) return null;
    return __read(
      this,
      "(el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }",
    );
  }
  /** No handles here: the locator itself, pinned to its one match. */
  async elementHandle() {
    return this._count() ? new Locator(this._sel, this._nth ?? 0) : null;
  }
  async evaluateAll(fn, arg) {
    return __all(this._sel, String(fn), arg);
  }
  _count() {
    return this._nth == null
      ? __all(this._sel, "(els) => els.length")
      : __all(this._sel, "(els, i) => (els.at(i) ? 1 : 0)", this._nth);
  }
  async count() {
    return this._count();
  }
  async all() {
    const n = this._count();
    return Array.from({ length: n }, (_, i) => new Locator(this._sel, i));
  }
  async allTextContents() {
    return __all(this._sel, "(els) => els.map((e) => e.textContent)");
  }
  async allInnerTexts() {
    return __all(this._sel, "(els) => els.map((e) => e.innerText)");
  }
  async waitFor(o = {}) {
    const state = o.state ?? "visible";
    const until = Date.now() + (o.timeout ?? FIND_WAIT);
    for (;;) {
      const n = this._count();
      const visible = n > 0 && __read(this, __VISIBLE, null, true);
      const ok =
        state === "attached" ? n > 0 : state === "detached" ? n === 0 : state === "hidden" ? !visible : visible;
      if (ok) return;
      if (Date.now() > until) {
        throw new Error(`Timed out waiting for ${__q(this._sel)} to be ${state}.${__op("hint").hint}`);
      }
      __sleep(100);
    }
  }
}
const __VISIBLE =
  "(el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; }";
const __attr = (name, t, exact) =>
  t instanceof RegExp ? `attr=${name}:${__text(t)}` : exact ? `[${name}=${__q(String(t))}]` : `[${name}*=${__q(__text(t))} i]`;
const __byRole = (role, o) => {
  // Refused, not ignored: a dropped condition matches the wrong element.
  const extra = Object.keys(o).filter((k) => !["name", "exact", "level", "includeHidden"].includes(k) && o[k] !== undefined);
  if (extra.length) throw new Error(`getByRole here takes name, exact and level, not ${extra.join(", ")}: use a CSS selector like [aria-${extra[0]}=true].`);
  return `role=${role}${o.level == null ? "" : `[level=${o.level}]`}${o.name == null ? "" : `[name=${__text(o.name, o.exact)}]`}`;
};
const __loc = (sel) => (sel instanceof Locator ? sel : new Locator(sel));

async function __poll(test, timeout, what) {
  const until = Date.now() + (timeout ?? FIND_WAIT);
  for (;;) {
    const v = test();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}.`);
    __sleep(100);
  }
}
const __fnExpr = (fn, arg) =>
  typeof fn === "function" ? `(${String(fn)})(${__q(arg ?? null)})` : String(fn);

/**
 * The selector methods of a page or a frame: `prefix` scopes every selector
 * ("" for the page, "<iframe selector> >> frame >> " inside a frame).
 */
function __scope(prefix) {
  const L = (sel) => (sel instanceof Locator ? sel : new Locator(prefix + sel));
  return {
    async $eval(sel, fn, arg) {
      return __read(L(sel), String(fn), arg);
    },
    async $$eval(sel, fn, arg) {
      return __all(prefix + sel, String(fn), arg);
    },
    async $(sel) {
      return L(sel)._count() ? new Locator(prefix + sel, 0) : null;
    },
    async $$(sel) {
      return L(sel).all();
    },
    locator: (sel, o) => (o ? new Locator(L(sel)._sel + __filters(o)) : L(sel)),
    frameLocator: (sel) => __frame(`${prefix}${sel} >> frame >> `),
    getByRole: (role, o = {}) => L(__byRole(role, o)),
    getByText: (t, o = {}) => L(`text=${__text(t, o.exact)}`),
    getByLabel: (t, o = {}) => L(`label=${__text(t, o.exact)}`),
    getByPlaceholder: (t, o = {}) => L(__attr("placeholder", t, o.exact)),
    getByTestId: (t) => L(__attr("data-testid", t, true)),
    getByTitle: (t, o = {}) => L(__attr("title", t, o.exact)),
    getByAltText: (t, o = {}) => L(__attr("alt", t, o.exact)),
    click: (sel, o) => L(sel).click(o),
    dblclick: (sel, o) => L(sel).dblclick(o),
    tap: (sel, o) => L(sel).tap(o),
    hover: (sel, o) => L(sel).hover(o),
    fill: (sel, v, o) => L(sel).fill(v, o),
    type: (sel, v, o) => L(sel).type(v, o),
    press: (sel, key, o) => L(sel).press(key, o),
    check: (sel, o) => L(sel).check(o),
    uncheck: (sel, o) => L(sel).uncheck(o),
    setChecked: (sel, v, o) => L(sel).setChecked(v, o),
    selectOption: (sel, v, o) => L(sel).selectOption(v, o),
    setInputFiles: (sel, f) => L(sel).setInputFiles(f),
    dragAndDrop: (from, to) => L(from).dragTo(L(to)),
    focus: (sel) => L(sel).focus(),
    textContent: (sel) => L(sel).textContent(),
    innerText: (sel) => L(sel).innerText(),
    innerHTML: (sel) => L(sel).innerHTML(),
    inputValue: (sel) => L(sel).inputValue(),
    getAttribute: (sel, n) => L(sel).getAttribute(n),
    isVisible: (sel) => L(sel).isVisible(),
    isHidden: (sel) => L(sel).isHidden(),
    isChecked: (sel) => L(sel).isChecked(),
    isEnabled: (sel) => L(sel).isEnabled(),
    isDisabled: (sel) => L(sel).isDisabled(),
    async waitForSelector(sel, o = {}) {
      await L(sel).waitFor({ state: o.state ?? "visible", timeout: o.timeout });
      return o.state === "hidden" || o.state === "detached" ? null : new Locator(prefix + sel, 0);
    },
  };
}

/** An iframe: frameLocator(), locator.contentFrame() and page.frames() entries. */
function __frame(prefix, info = {}) {
  const frame = __scope(prefix);
  // The iframe element itself: the prefix without its trailing " >> frame >> ".
  const el = prefix.slice(0, -" >> frame >> ".length);
  const inFrame = (body) =>
    __op("eval", {
      expression: `(() => { const d = __zq(${__q(`${el} >> frame`)})[0]; if (!d) throw new Error("No frame matches " + ${__q(el)}); return d.defaultView.eval(${__q(body)}); })()`,
    }).value;
  return Object.assign(frame, {
    url: () => info.url ?? inFrame("location.href"),
    name: () => info.name ?? "",
    first: () => frame.nth(0),
    last: () => frame.nth(-1),
    nth: (i) => __frame(`${el} >> nth=${i} >> frame >> `),
    async evaluate(fn, arg) {
      return inFrame(__fnExpr(fn, arg));
    },
    async content() {
      return inFrame("document.documentElement.outerHTML");
    },
  });
}

/**
 * A route glob (`**` already `*`) as the URLPatterns Chromium blocks by. A
 * leading `*\/` is any origin and any folder, so it takes one pattern with
 * nothing in between, one with folders, and one where the next part is a host
 * (`**\/*.ads.com/**`).
 */
const __blockPatterns = (glob) => {
  const esc = (s) => s.replace(/[\\+(){}:?]/g, "\\$&");
  const full = /^([a-z*][a-z0-9+.*-]*:\/\/[^/]+)(\/.*)?$/i.exec(glob);
  if (full) return [full[1] + esc(full[2] ?? "/")];
  if (!glob.startsWith("*")) return [`*://${glob}`];
  if (!glob.startsWith("*/")) return [`*://*:*/${esc(glob)}`];
  const rest = glob.slice(2);
  const host = /^([^/]*\.[^/]*)(\/.*)$/.exec(rest);
  return [
    `*://*:*/${esc(rest)}`,
    `*://*:*/*/${esc(rest)}`,
    ...(host ? [`*://${host[1]}:*${esc(host[2])}`] : []),
  ];
};

const __routes = [];
const __unroute = (r) => {
  __routes.splice(__routes.indexOf(r), 1);
  if (r.block) {
    __setup.block = __setup.block.filter((b) => !r.block.includes(b));
    __setupChanged();
    return;
  }
  try {
    __call("mock", __withTab({ action: "remove", id: r.id }));
  } catch {}
};

async function __mouse(kind, args) {
  const r = __op("mouse", Object.assign({ kind }, args));
  __did(kind === "move" ? "moved the mouse" : `mouse ${kind}`);
  await __dialogs(r);
}

/** Before the first goto there may be a page open already: what it logged so far isn't news. */
const __fresh = () => {
  try {
    __peek("state");
  } catch {
    return;
  }
  __pump(true);
};

const page = Object.assign(__scope(""), {
  async goto(url) {
    __setupDirty = false;
    const r = __op("goto", { url, setup: __setupUsed ? __setup : undefined });
    __did(`goto ${String(r.url || url).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "") || "/"}`);
    __went = true;
    __applySize();
    await __dialogs(r);
    // No status recorded: a page from a cache or a service worker.
    const status = r.status ?? 200;
    return { ok: () => status < 400, status: () => status, url: () => r.url };
  },
  async reload() {
    const r = __op("reload");
    __did("reloaded");
    await __dialogs(r);
  },
  async goBack() {
    await __act("back", null);
  },
  async goForward() {
    await __act("forward", null);
  },
  url() {
    return __op("state").url;
  },
  async title() {
    return __op("state").title;
  },
  async content() {
    return __op("eval", { expression: "document.documentElement.outerHTML" }).value;
  },
  async evaluate(fn, arg) {
    return __op("eval", { expression: __fnExpr(fn, arg) }).value;
  },
  /** The page, then each iframe. */
  frames() {
    const list = __op("eval", {
      expression:
        "[...document.querySelectorAll('iframe')].map((f) => ({ url: f.contentDocument ? f.contentWindow.location.href : f.src, name: f.name }))",
    }).value;
    const frames = [];
    list.forEach((f, i) => {
      if (f) frames.push(__frame(`iframe >> nth=${i} >> frame >> `, f));
    });
    return [page, ...frames];
  },
  mainFrame: () => page,
  async waitForTimeout(ms) {
    __sleep(Math.min(Number(ms) || 0, 15000));
  },
  async waitForLoadState() {
    await __dialogs(__op("settle"));
  },
  async waitForURL(want, o = {}) {
    const test = typeof want === "function" ? (u) => want(new URL(u)) : __urlMatch(want);
    await __poll(() => test(page.url()), o.timeout, `the URL to match ${String(want)}`);
  },
  waitForResponse(want, o) {
    const test = __urlTest(want);
    return __waitNet(test, o, `a response matching ${String(want)}`);
  },
  waitForRequest(want, o) {
    const test = __urlTest(want);
    return __waitNet((r) => test(r.request()), o, `a request matching ${String(want)}`).then((r) =>
      r.request(),
    );
  },
  async waitForFunction(fn, arg, o = {}) {
    return __poll(() => __op("eval", { expression: __fnExpr(fn, arg) }).value, o.timeout, "the function");
  },
  /** Raw mouse input at page coordinates (CSS pixels from the viewport's top left). */
  mouse: {
    async move(x, y, o = {}) {
      await __mouse("move", { x, y, steps: o.steps });
    },
    async down(o = {}) {
      await __mouse("down", { button: o.button });
    },
    async up(o = {}) {
      await __mouse("up", { button: o.button });
    },
    async click(x, y, o = {}) {
      await __mouse("click", { x, y, button: o.button, clickCount: o.clickCount });
    },
    async dblclick(x, y, o = {}) {
      await __mouse("click", { x, y, button: o.button, clickCount: 2 });
    },
    async wheel(deltaX, deltaY) {
      await __mouse("wheel", { deltaX, deltaY });
    },
  },
  async waitForEvent(event, o = {}) {
    const opts = typeof o === "function" ? { predicate: o } : o;
    const test = opts.predicate ?? (() => true);
    if (event === "response") return __waitNet(test, opts, "a response");
    if (event === "request") {
      return __waitNet((r) => test(r.request()), opts, "a request").then((r) => r.request());
    }
    if (event === "load" || event === "domcontentloaded") return page.waitForLoadState();
    if (event === "dialog") {
      throw new Error("waitForEvent('dialog') isn't supported: use page.once('dialog', d => d.accept()) before the action.");
    }
    if (event === "download") {
      // Started before the action next to it in Promise.all, like waitForResponse.
      const since = Date.now();
      return Promise.resolve().then(() => {
        const done = () => __op("downloads", { since }).list.find((d) => d.status !== "active");
        const d = __poll(done, opts.timeout ?? 30000, "a download");
        return d.then((x) => ({ suggestedFilename: () => x.filename, url: () => x.url, path: async () => x.path, failure: async () => (x.status === "failed" ? "failed" : null) }));
      });
    }
    throw new Error(`waitForEvent('${event}') isn't supported in script. For a popup, read the link's href and page.goto it.`);
  },
  /**
   * Becomes a mock rule (the same as the mock tool's, shown in the developer's
   * panel) that lasts until the script ends. The handler runs once, now, to
   * learn its answer, so it can't depend on a request's body or headers; a
   * handler that reads request().method() runs once per method. abort() blocks
   * the URL in the browser instead, for every method.
   */
  async route(url, handler) {
    if (url instanceof RegExp || typeof url === "function") {
      throw new Error("route takes a URL glob here (like '**/api/orders'), not a RegExp or function.");
    }
    let p = String(url).replace(/\*\*/g, "*");
    if (p.startsWith("/")) p = `*${p}`;
    const answer = async (method) => {
      let out = null;
      let readMethod = false;
      const request = {
        url: () => String(url),
        method: () => {
          readMethod = true;
          return method ?? "GET";
        },
        headers: () => ({}),
        postData: () => null,
        resourceType: () => "fetch",
      };
      const route = {
        request: () => request,
        async fulfill(f = {}) {
          const json = f.json !== undefined;
          out = {
            status: f.status ?? 200,
            body: json ? JSON.stringify(f.json) : f.body == null ? "" : String(f.body),
            contentType: f.contentType ?? (json ? "application/json" : (f.headers ?? {})["content-type"]),
          };
        },
        async abort() {
          out = { abort: true };
        },
        async continue() {},
        async fallback() {},
      };
      await handler(route, request);
      return { out, readMethod };
    };
    const add = (out, method) => {
      const text = __call("mock", __withTab(Object.assign({ action: "add", url: p, method, script: true }, out)));
      const id = /mock (\w+)/.exec(text);
      if (id) __routes.push({ url: String(url), id: id[1] });
      __mocked = true;
    };
    const block = () => {
      const patterns = __blockPatterns(p);
      __routes.push({ url: String(url), block: patterns });
      __setup.block = __setup.block.concat(patterns);
      __setupChanged();
    };
    const first = await answer();
    if (!first.readMethod) {
      if (first.out) first.out.abort ? block() : add(first.out);
    } else {
      const answers = [["GET", first]];
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) answers.push([m, await answer(m)]);
      const aborted = answers.filter(([, a]) => a.out && a.out.abort).length;
      if (aborted && aborted < answers.length) {
        throw new Error("route.abort() blocks every method here, so it can't be for one method alone: fulfill that method with { status: 503 }, or abort without checking request().method().");
      }
      if (aborted) block();
      else for (const [m, a] of answers) if (a.out) add(a.out, m);
    }
    __did(`routed ${p}`);
  },
  async unroute(url) {
    for (const r of __routes.filter((r) => r.url === String(url))) __unroute(r);
  },
  async unrouteAll() {
    for (const r of __routes.slice()) __unroute(r);
  },
  /** Runs before the page's own scripts on every load until the script ends. */
  async addInitScript(script, arg) {
    const source = typeof script === "object" && script ? script.content : script;
    if (source == null) {
      throw new Error("addInitScript takes a function, a string or { content }: a script here can't read files, so not { path }.");
    }
    __setup.init.push(__fnExpr(source, arg));
    __setupChanged();
    __did("added an init script");
  },
  /** Playwright's: a field left out keeps its value, null turns it off. */
  async emulateMedia(o = {}) {
    const now = __setup.media ?? { media: "", features: {} };
    if (o.media !== undefined) now.media = o.media ?? "";
    for (const [k, name] of [
      ["colorScheme", "prefers-color-scheme"],
      ["reducedMotion", "prefers-reduced-motion"],
      ["forcedColors", "forced-colors"],
      ["contrast", "prefers-contrast"],
    ]) {
      if (o[k] !== undefined) now.features[name] = o[k] ?? "";
    }
    __setup.media = now;
    __setupChanged();
    __did("emulated media");
  },
  keyboard: {
    press: (key) => __act("press", null, key),
    type: (text, o) => __act("insert", null, String(text), o),
    insertText: (text) => __act("insert", null, String(text)),
  },
  on(event, fn) {
    if (event === "dialog") __handlers.push({ fn, once: false });
    else if (__CONSOLE_EVENTS.includes(event) || __NETWORK_EVENTS.includes(event)) {
      const first = !__hears(__CONSOLE_EVENTS.includes(event) ? __CONSOLE_EVENTS : __NETWORK_EVENTS);
      (__listeners[event] ??= []).push(fn);
      // Only what comes after this line, as in Playwright.
      if (first && __went) __pump(true);
      else if (first) __fresh();
    } else __notes.push(`page.on("${event}") isn't supported in script: its handler never ran.`);
    return page;
  },
  once(event, fn) {
    if (event === "dialog") __handlers.push({ fn, once: true });
    else {
      const run = (v) => {
        page.off(event, run);
        return fn(v);
      };
      page.on(event, run);
    }
    return page;
  },
  off(event, fn) {
    if (__listeners[event]) __listeners[event] = __listeners[event].filter((f) => f !== fn);
    const i = __handlers.findIndex((h) => h.fn === fn);
    if (i >= 0) __handlers.splice(i, 1);
    return page;
  },
  removeListener(event, fn) {
    return page.off(event, fn);
  },
  addListener(event, fn) {
    return page.on(event, fn);
  },
  removeAllListeners(event) {
    if (event === undefined || event === "dialog") __handlers.length = 0;
    for (const e of Object.keys(__listeners)) if (event === undefined || e === event) __listeners[e] = [];
    return page;
  },
  isClosed: () => false,
  async screenshot(o = {}) {
    return __call("screenshot", __withTab({ full: !!o.fullPage }));
  },
  async setViewportSize(s) {
    __size = { width: s.width, height: s.height };
    __last = __size;
    if (__went) __applySize();
  },
  viewportSize: () => __last,
  context: () => ({
    async cookies() {
      return __op("cookies").value;
    },
    addInitScript: (script, arg) => page.addInitScript(script, arg),
    route: (url, handler) => page.route(url, handler),
    unroute: (url) => page.unroute(url),
  }),
  async bringToFront() {},
  async close() {},
});

// No event loop here: a timer sleeps, then runs its callback as a microtask,
// which is all `await new Promise((r) => setTimeout(r, 500))` needs.
globalThis.setTimeout = (fn, ms) => {
  __sleep(Math.min(Number(ms) || 0, 15000));
  Promise.resolve().then(() => fn());
  return 0;
};
globalThis.clearTimeout = () => {};

/**
 * The everyday `expect` of Playwright and Jest, which agents write out of habit.
 * A locator's or the page's checks wait up to 5 s; a plain value's don't.
 */
globalThis.expect = (target) => {
  const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const fits = (got, want, part) =>
    want instanceof RegExp ? want.test(got) : part ? flat(got).includes(flat(want)) : flat(got) === flat(want);
  const texts = async (want, part) => {
    if (!Array.isArray(want)) return [fits(await target.textContent(), want, part), flat(await target.textContent())];
    const got = (await target.allTextContents()).map(flat);
    return [got.length === want.length && want.every((w, i) => fits(got[i], w, part)), got];
  };
  const attr = async (name, want) => {
    const got = await target.getAttribute(name);
    return [want === undefined ? got != null : got != null && fits(got, want), got];
  };
  const is = async (read) => [await target[read](), ""];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const waits = target instanceof Locator || target === page;
  const checks = target === page
    ? {
        toHaveURL: async (want) => [__urlMatch(want instanceof RegExp || /^[a-z]+:|\*/i.test(want) ? want : `**${want}`)(page.url()), page.url()],
        toHaveTitle: async (want) => [fits(await page.title(), want), await page.title()],
      }
    : target instanceof Locator
      ? {
          toBeVisible: () => is("isVisible"),
          toBeHidden: () => is("isHidden"),
          toBeEnabled: () => is("isEnabled"),
          toBeDisabled: () => is("isDisabled"),
          toBeChecked: () => is("isChecked"),
          toBeAttached: async () => [target._count() > 0, ""],
          toBeFocused: async () => [await target.evaluate((el) => el.ownerDocument.activeElement === el), ""],
          toHaveCount: async (n) => [target._count() === n, target._count()],
          toHaveText: (want) => texts(want, false),
          toContainText: (want) => texts(want, true),
          toHaveValue: async (want) => [fits(await target.inputValue(), want), await target.inputValue()],
          toHaveAttribute: attr,
          toHaveClass: (want) => attr("class", want),
          toContainClass: async (want) => [` ${flat(await target.getAttribute("class"))} `.includes(` ${want} `), await target.getAttribute("class")],
        }
      : {
          toBe: (v) => Object.is(target, v),
          toEqual: (v) => same(target, v),
          toStrictEqual: (v) => same(target, v),
          toContain: (v) => target.includes(v),
          toMatch: (v) => (v instanceof RegExp ? v.test(target) : target.includes(v)),
          toHaveLength: (n) => target.length === n,
          toBeTruthy: () => !!target,
          toBeFalsy: () => !target,
          toBeNull: () => target === null,
          toBeUndefined: () => target === undefined,
          toBeDefined: () => target !== undefined,
          toBeGreaterThan: (n) => target > n,
          toBeGreaterThanOrEqual: (n) => target >= n,
          toBeLessThan: (n) => target < n,
          toBeLessThanOrEqual: (n) => target <= n,
          toBeOK: () => target.ok(),
        };
  // These hold, or don't, for an element that isn't there; every other check needs one.
  const absentOk = ["toBeVisible", "toBeHidden", "toBeAttached", "toHaveCount"];
  const what = waits ? (target === page ? "the page" : __target(target)) : __short(target);
  const matchers = (not) =>
    Object.fromEntries(
      Object.entries(checks).map(([name, check]) => {
        const fail = (args, got) =>
          new Error(`expect(${what})${not ? ".not" : ""}.${name}(${args.map(__short).join(", ")}) failed${got === "" ? "" : `; got ${__short(got)}`}.`);
        if (!waits) {
          return [name, (...args) => {
            if (check(...args) === not) throw fail(args, "");
          }];
        }
        return [name, async (...args) => {
          const until = Date.now() + ((args.length && args[args.length - 1]?.timeout) || 5000);
          for (;;) {
            const there = target === page || absentOk.includes(name) || target._count() > 0;
            const [ok, got] = there ? await check(...args) : [not, "no such element"];
            if (ok !== not) return;
            if (Date.now() > until) throw fail(args, got);
            __sleep(100);
          }
        }];
      }),
    );
  return Object.assign(matchers(false), { not: matchers(true) });
};
const __short = (v) => {
  const s = v instanceof RegExp ? String(v) : (JSON.stringify(v) ?? String(v));
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

/** QuickJS has no URL. Enough of it to read a page's or a response's address. */
globalThis.URL ??= class URL {
  constructor(url, base) {
    let s = String(url);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {
      if (base === undefined) throw new TypeError(`Invalid URL: ${s}`);
      const b = new URL(base);
      s = s.startsWith("/") ? b.origin + s : /^[?#]/.test(s) ? b.origin + b.pathname + s : b.origin + b.pathname.replace(/[^/]*$/, "") + s;
    }
    const m = /^([a-z][a-z0-9+.-]*:)(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(s);
    this.protocol = m[1];
    this.host = (m[2] ?? "").replace(/^.*@/, "");
    this.hostname = this.host.replace(/:\d+$/, "");
    this.port = /:(\d+)$/.exec(this.host)?.[1] ?? "";
    this.origin = m[2] == null ? "null" : `${this.protocol}//${this.host}`;
    this.pathname = m[3] || (m[2] == null ? "" : "/");
    this.search = m[4] === "?" ? "" : (m[4] ?? "");
    this.hash = m[5] === "#" ? "" : (m[5] ?? "");
    this.href = (m[2] == null ? this.protocol : this.origin) + this.pathname + this.search + this.hash;
    const plain = (v) => decodeURIComponent(v.replace(/\+/g, " "));
    const pairs = this.search.slice(1).split("&").filter(Boolean).map((p) => {
      const [k, ...v] = p.split("=");
      return [plain(k), plain(v.join("="))];
    });
    this.searchParams = {
      get: (k) => pairs.find((p) => p[0] === k)?.[1] ?? null,
      getAll: (k) => pairs.filter((p) => p[0] === k).map((p) => p[1]),
      has: (k) => pairs.some((p) => p[0] === k),
      entries: () => pairs[Symbol.iterator](),
      [Symbol.iterator]: () => pairs[Symbol.iterator](),
    };
  }
  toString() {
    return this.href;
  }
  toJSON() {
    return this.href;
  }
};

/** zynlex.<tool>(args): any other ZYNLEX tool, returning its reply text. */
const zynlex = new Proxy(
  {},
  { get: (_, name) => async (args = {}) => __call(String(name), __withTab(args)) },
);

const console = {
  log: (...a) => {
    __logs.push(a.map(__show).join(" "));
  },
};
console.info = console.warn = console.error = console.debug = console.log;

/** The reply: what the script returned, its log, dialogs it dismissed, then the page's new errors. */
function __report(err, value) {
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more chars cut)` : s);
  const out = [];
  // QuickJS's stack is the trace alone, without the message. Only the
  // agent's own line matters: its code starts on line 2 of the wrapper.
  if (err) {
    const what = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const m = /at <anonymous> \(eval_script:(\d+):\d+\)/.exec(String(err && err.stack));
    out.push(`Script failed${m ? ` at line ${Number(m[1]) - 1}` : ""}: ${what}`);
    out.push(...__trail());
  }
  else out.push(value === undefined ? "Done (nothing returned)." : cut(__show(value), 4000));
  if (__logs.length) out.push("Log:", cut(__logs.join("\n"), 2000));
  out.push(...__notes);
  if (__used) {
    try {
      const lines = __op("problems", { since: __began }).lines;
      out.push(...(lines.length ? lines : ["No new errors or failed requests."]));
    } catch (e) {
      out.push(`(Couldn't read the page's errors: ${e.message})`);
    }
  }
  // A size the script set comes off when it ends, so the next run (or the
  // developer) doesn't find the tab still at phone size.
  // Routes last as long as the script, as they do for a Playwright page.
  // A script that is stopped never gets here: what runs it sends the unsize.
  __went = false;
  for (const r of __routes.slice()) __unroute(r);
  if (__sized || __setupUsed || __mocked) {
    try {
      __call("page", __withTab({ op: "unsize" }));
    } catch {}
  }
  return JSON.stringify({ ok: !err, text: out.join("\n") });
}

/** "a, b ×2, c": repeats folded, at most `max` kept, the rest counted (`more` names where they were). */
function __fold(items, max, more) {
  const runs = [];
  for (const s of items) {
    const last = runs[runs.length - 1];
    if (last && last.s === s.s) last.n += s.n;
    else runs.push({ s: s.s, n: s.n });
  }
  const shown = more === "earlier" ? runs.slice(-max) : runs.slice(0, max);
  const list = shown.map((r) => (r.n > 1 ? `${r.s} ×${r.n}` : r.s)).join(", ");
  const rest = runs.length - shown.length;
  if (!rest) return list;
  return more === "earlier" ? `(${rest} earlier) ${list}` : `${list} (+${rest} more)`;
}

/**
 * A failed script's trail: the page actions that ran before it failed, and the
 * requests that can change a server (POST, PUT, DELETE...) it sent, which a
 * rerun sends again. Nothing on a success: that reply stays as it was.
 */
function __trail() {
  const lines = [];
  if (__done.length) lines.push(`Done before it failed: ${__fold(__done, 8, "earlier")}.`);
  else if (__used) lines.push("Nothing was done on the page before it failed.");
  if (typeof __writesFrom === "number" && __writesFrom >= 0) {
    try {
      const list = JSON.parse(__call("page", { op: "writes", since: __writesFrom })).list;
      if (list.length) {
        const path = (u) => String(u).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "") || "/";
        const items = list.map((w) => ({
          s: `${w.method} ${path(w.url)} ${w.status}${w.mocked ? " (mocked)" : ""}`,
          n: 1,
        }));
        lines.push(`Sent before it failed: ${__fold(items, 5, "more")}; a rerun sends these again.`);
      }
    } catch {}
  }
  return lines;
}
