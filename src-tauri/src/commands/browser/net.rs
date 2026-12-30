use super::pwstr_to_string;
use crate::zynlex_log;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

/// Gates the network-capture work inside the WebResourceRequested/Received
/// handlers. The handlers stay registered per tab, but do capture work only
/// while the Network panel is mounted — incremented on mount, decremented on
/// unmount (`browser_set_network_capture`). A ref-count, not a bool: the panel
/// remounts on every tab switch (key={activeTabId}), so mount/unmount fire as
/// two independent, unordered async IPC calls — a bool could land false-after-true
/// and get stuck off. Increment/decrement commute regardless of arrival order.
/// Header-rule injection is NOT gated by this: it is a separate always-on
/// feature sharing the request handler.
static NETWORK_CAPTURE_ACTIVE: AtomicI32 = AtomicI32::new(0);

/// Per-request start time + resource type, keyed by "{tabId}:{uri}".
type RequestMetaMap = HashMap<String, VecDeque<(Instant, String)>>;

// Keyed by "{tabId}:{uri}". A VecDeque (not a single slot) because two concurrent
// requests to the same URL are common (duplicate fetches, polling) — request order
// is preserved so the response handler pairs each response with its own request's
// start time via FIFO pop, instead of two concurrent requests overwriting each
// other's timing. Entries are popped on response and swept on tab close
// (browser_close_tab) so cancelled/aborted requests and closed tabs don't leak.
static NETWORK_REQUEST_META: OnceLock<Mutex<RequestMetaMap>> = OnceLock::new();

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct HeaderRule {
    #[serde(default)]
    pub pattern: String,
    pub name: String,
    pub value: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

// Keyed by tabId — each tab only ever sees its own workspace's rules. The
// frontend resolves workspace -> rules and hands us a finished per-tab map,
// so switching the active workspace can never leak another workspace's
// still-alive background tabs into the wrong rule set.
static HEADER_RULES: OnceLock<Mutex<HashMap<String, Vec<HeaderRule>>>> = OnceLock::new();

fn header_rules() -> &'static Mutex<HashMap<String, Vec<HeaderRule>>> {
    HEADER_RULES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A canned response for requests matching `pattern` (+ `method`). First
/// enabled match wins. Served from the WebResourceRequested handler via
/// `SetResponse`, so the request never reaches the network.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockRule {
    pub pattern: String,
    /// Empty or `*` matches any method.
    #[serde(default)]
    pub method: String,
    pub status: u16,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub delay_ms: u64,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

// Keyed by tabId, same reasoning as HEADER_RULES.
static MOCK_RULES: OnceLock<Mutex<HashMap<String, Vec<MockRule>>>> = OnceLock::new();

fn mock_rules() -> &'static Mutex<HashMap<String, Vec<MockRule>>> {
    MOCK_RULES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// First enabled rule matching `method` + `uri`. A blank or bare-`*` pattern
/// never matches: unlike a header rule, a catch-all mock replaces the page's
/// own document and every script and stylesheet with the canned body.
fn find_mock<'a>(rules: &'a [MockRule], method: &str, uri: &str) -> Option<&'a MockRule> {
    rules.iter().find(|r| {
        let pattern = r.pattern.trim();
        r.enabled
            && !pattern.is_empty()
            && pattern != "*"
            && (r.method.is_empty() || r.method == "*" || r.method.eq_ignore_ascii_case(method))
            && url_matches(pattern, uri)
    })
}

fn resource_type_name(context: i32) -> &'static str {
    match context {
        1 => "document",
        2 => "stylesheet",
        3 => "image",
        4 => "media",
        5 => "font",
        6 => "script",
        7 => "xhr",
        8 => "fetch",
        9 => "texttrack",
        10 => "eventsource",
        11 => "websocket",
        12 => "manifest",
        13 => "signedexchange",
        14 => "ping",
        15 => "cspviolationreport",
        _ => "other",
    }
}

/// Reads one request header, `None` when absent.
unsafe fn request_header(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    name: &str,
) -> Option<String> {
    let headers = request.Headers().ok()?;
    let mut value = windows::core::PWSTR::null();
    headers
        .GetHeader(&windows::core::HSTRING::from(name), &mut value)
        .ok()?;
    (!value.is_null()).then(|| webview2_com::take_pwstr(value))
}

/// Every header, in order, repeats included.
unsafe fn header_list(
    iter: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2HttpHeadersCollectionIterator,
) -> Vec<(String, String)> {
    use windows::core::PWSTR;
    use windows_core::BOOL;
    let mut out = Vec::new();
    let mut more = BOOL(0);
    let _ = iter.HasCurrentHeader(&mut more);
    while more.as_bool() {
        let (mut name, mut value) = (PWSTR::null(), PWSTR::null());
        if iter.GetCurrentHeader(&mut name, &mut value).is_ok() {
            // Take both even if one is null, so neither buffer leaks.
            let both = !name.is_null() && !value.is_null();
            let pair = (
                webview2_com::take_pwstr(name),
                webview2_com::take_pwstr(value),
            );
            if both {
                out.push(pair);
            }
        }
        if iter.MoveNext(&mut more).is_err() {
            break;
        }
    }
    out
}

/// Longest request body kept (bytes). It travels with the entry, unlike a
/// response's: requests that have one are few and small.
const REQUEST_BODY_MAX: usize = 16 * 1024;

/// What the page sent, or "" for nothing or something that isn't text.
unsafe fn request_text(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
) -> String {
    let Ok(stream) = request.Content() else {
        return String::new();
    };
    let mut bytes = vec![0u8; REQUEST_BODY_MAX];
    let mut len = 0;
    while len < bytes.len() {
        let mut n: u32 = 0;
        let rest = &mut bytes[len..];
        let hr = stream.Read(rest.as_mut_ptr().cast(), rest.len() as u32, Some(&mut n));
        if hr.is_err() || n == 0 {
            break;
        }
        len += n as usize;
    }
    bytes.truncate(len);
    match String::from_utf8(bytes) {
        Ok(s) => s,
        // Cut in the middle of a character at the cap, or binary.
        Err(e) if e.utf8_error().error_len().is_none() => {
            String::from_utf8_lossy(&e.as_bytes()[..e.utf8_error().valid_up_to()]).into_owned()
        }
        Err(_) => String::new(),
    }
}

/// `ICoreWebView2Deferral` is a COM pointer and not `Send`, but completing it
/// is only ever done back on the UI thread (via `run_on_main_thread`) — the
/// worker thread just carries it across the sleep.
struct SendDeferral(webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral);
unsafe impl Send for SendDeferral {}
impl SendDeferral {
    fn complete(self) {
        let _ = unsafe { self.0.Complete() };
    }
}

/// Answer the request from `tab_id`'s mock rules, if one matches. Returns true
/// when the request was served here.
///
/// Also answers the CORS preflight for a mocked cross-origin request: the page
/// at localhost:3000 calling a mocked localhost:8000 API would otherwise have
/// its preflight go to a server that may not exist (or not allow the origin),
/// and the real request would never be sent to be mocked.
unsafe fn try_mock(
    app: &tauri::AppHandle,
    env: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    tab_id: &str,
    logged: bool,
    uri: &str,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT;
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::SHCreateMemStream;

    let rules: Vec<MockRule> = match mock_rules().lock() {
        Ok(m) => match m.get(tab_id) {
            Some(v) if !v.is_empty() => v.clone(),
            _ => return false,
        },
        Err(_) => return false,
    };

    let method = pwstr_to_string(|p| {
        let _ = request.Method(p);
    });
    let origin = request_header(request, "Origin");
    let cors = |extra: &str| {
        match &origin {
        Some(o) => format!(
            "Access-Control-Allow-Origin: {o}\r\nAccess-Control-Allow-Credentials: true\r\nVary: Origin\r\n{extra}"
        ),
        None => String::new(),
    }
    };

    if method.eq_ignore_ascii_case("OPTIONS") {
        if let Some(wanted) = request_header(request, "Access-Control-Request-Method") {
            if find_mock(&rules, &wanted, uri).is_some() {
                let allow_headers = request_header(request, "Access-Control-Request-Headers")
                    .map(|h| format!("Access-Control-Allow-Headers: {h}\r\n"))
                    .unwrap_or_default();
                let headers = cors(&format!(
                    "Access-Control-Allow-Methods: {wanted}\r\n{allow_headers}Access-Control-Max-Age: 600\r\nX-Zynlex-Mock: 1\r\n"
                ));
                if let Ok(resp) = env.CreateWebResourceResponse(
                    None,
                    204,
                    &HSTRING::from("No Content"),
                    &HSTRING::from(headers),
                ) {
                    return args.SetResponse(&resp).is_ok();
                }
            }
        }
    }

    let Some(rule) = find_mock(&rules, &method, uri) else {
        return false;
    };

    let content_type = if rule.content_type.trim().is_empty() {
        "application/json"
    } else {
        rule.content_type.trim()
    };
    let headers = format!(
        "Content-Type: {content_type}\r\n{}X-Zynlex-Mock: 1\r\n",
        cors("Access-Control-Expose-Headers: *\r\n")
    );
    let reason = reqwest::StatusCode::from_u16(rule.status)
        .ok()
        .and_then(|s| s.canonical_reason())
        .unwrap_or("");
    let stream = if rule.body.is_empty() {
        None
    } else {
        SHCreateMemStream(Some(rule.body.as_bytes()))
    };
    let resp = match env.CreateWebResourceResponse(
        stream.as_ref(),
        rule.status as i32,
        &HSTRING::from(reason),
        &HSTRING::from(headers.as_str()),
    ) {
        Ok(r) => r,
        Err(e) => {
            zynlex_log!("[zynlex] mock CreateWebResourceResponse failed: {e:?}");
            return false;
        }
    };
    if args.SetResponse(&resp).is_err() {
        return false;
    }

    // A delay holds the response back with a deferral, completed from the UI
    // thread once the sleep is over.
    if rule.delay_ms > 0 {
        if let Ok(deferral) = args.GetDeferral() {
            let deferral = SendDeferral(deferral);
            let app = app.clone();
            let ms = rule.delay_ms.min(60_000);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(ms));
                let _ = app.run_on_main_thread(move || deferral.complete());
            });
        }
    }

    // The response handler skips X-Zynlex-Mock responses (if WebView2 raises
    // it at all for a SetResponse), so the log entry is emitted here.
    if logged && NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) > 0 {
        let mut ctx = COREWEBVIEW2_WEB_RESOURCE_CONTEXT(0);
        let _ = args.ResourceContext(&mut ctx);
        let mut body = rule.body.clone();
        let truncated = body.len() > 65536;
        if truncated {
            let mut cut = 65536;
            while !body.is_char_boundary(cut) {
                cut -= 1;
            }
            body.truncate(cut);
        }
        let _ = app.emit(
            "browser://network-entry",
            serde_json::json!({
                "tabId": tab_id,
                "method": method,
                "url": uri,
                "statusCode": rule.status,
                "reasonPhrase": reason,
                "resourceType": resource_type_name(ctx.0),
                "durationMs": rule.delay_ms,
                "contentLength": rule.body.len(),
                "referrer": request_header(request, "Referer").unwrap_or_default(),
                "headers": [["Content-Type", content_type], ["X-Zynlex-Mock", "1"]],
                "bodyId": keep_body(tab_id, body),
                "bodyTruncated": truncated,
                "mocked": true,
            }),
        );
    }
    true
}

/// Answers an ad or tracker request itself, so it never leaves (adblock.rs).
#[allow(clippy::too_many_arguments)]
unsafe fn try_block(
    app: &tauri::AppHandle,
    env: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    webview: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    tab_id: &str,
    logged: bool,
    uri: &str,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT;

    let mut ctx = COREWEBVIEW2_WEB_RESOURCE_CONTEXT(0);
    let _ = args.ResourceContext(&mut ctx);
    let resource_type = resource_type_name(ctx.0);
    // The page the user asked for always loads. Nothing here tells it from a
    // frame's, so ad frames are stopped by `block_ad_frames`.
    if resource_type == "document" {
        return false;
    }
    let page = pwstr_to_string(|p| {
        let _ = webview.Source(p);
    });
    if !super::adblock::should_block(uri, &page, super::adblock::kind_of(resource_type)) {
        return false;
    }
    let Ok(resp) = env.CreateWebResourceResponse(
        None,
        403,
        windows::core::w!("Blocked by ZYNLEX"),
        windows::core::w!("X-Zynlex-Blocked: 1"),
    ) else {
        return false;
    };
    if args.SetResponse(&resp).is_err() {
        return false;
    }
    if logged {
        let _ = app.emit("browser://blocked", serde_json::json!({ "tabId": tab_id }));
    }
    if logged && NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) > 0 {
        let _ = app.emit(
            "browser://network-entry",
            serde_json::json!({
                "tabId": tab_id,
                "method": pwstr_to_string(|p| {
                    let _ = request.Method(p);
                }),
                "url": uri,
                "statusCode": 403,
                "reasonPhrase": "Blocked by ZYNLEX",
                "resourceType": resource_type,
                "durationMs": 0,
                "contentLength": 0,
                "referrer": request_header(request, "Referer").unwrap_or_default(),
                "headers": [["X-Zynlex-Blocked", "1"]],
                "bodyId": 0,
                "bodyTruncated": false,
            }),
        );
    }
    true
}

/// Cancels an iframe's navigation to an ad or tracker page.
unsafe fn block_ad_frames(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: tauri::AppHandle,
    tab_id: String,
    logged: bool,
) {
    let handler =
        webview2_com::NavigationStartingEventHandler::create(Box::new(move |webview, args| {
            let (Some(webview), Some(args)) = (webview, args) else {
                return Ok(());
            };
            let uri = pwstr_to_string(|p| {
                let _ = args.Uri(p);
            });
            let page = pwstr_to_string(|p| {
                let _ = webview.Source(p);
            });
            if super::adblock::should_block(&uri, &page, crate::filter_engine::SUBDOCUMENT)
                && args.SetCancel(true).is_ok()
                && logged
            {
                let _ = app.emit("browser://blocked", serde_json::json!({ "tabId": tab_id }));
            }
            Ok(())
        }));
    let mut token: i64 = 0;
    if let Err(e) = core.add_FrameNavigationStarting(&handler, &mut token) {
        zynlex_log!("[zynlex] FrameNavigationStarting failed: {e:?}");
    }
}

fn strip_scheme(s: &str) -> &str {
    match s.find("://") {
        Some(i) => &s[i + 3..],
        None => s,
    }
}

/// Case-insensitive match, anchored to the URL with scheme stripped so a
/// pattern can't match a substring buried in a foreign origin's query string
/// (e.g. pattern `localhost:5000` must not match `evil.com/?next=localhost:5000`).
/// A wildcard-free pattern is a prefix match (the common case: "this host").
/// `*` acts as a glob wildcard when present.
fn url_matches(pattern: &str, uri: &str) -> bool {
    let pattern = pattern.trim();
    if pattern.is_empty() || pattern == "*" {
        return true;
    }
    let (pattern, uri) = (pattern.to_lowercase(), uri.to_lowercase());
    let (pattern, uri) = (strip_scheme(&pattern), strip_scheme(&uri));

    if !pattern.contains('*') {
        return uri.starts_with(pattern);
    }

    // Anchored, not greedily-leftmost. The segment before the first `*` is a
    // prefix and the segment after the last `*` is a suffix; only the ones in
    // between are "find the next occurrence". Searching for the final segment
    // instead of anchoring it meant `*a` failed against `abca` — it matched the
    // first `a`, then demanded the rest be empty — so a rule like
    // `*api.example.com` silently never fired on `staging.api.example.com`.
    let parts: Vec<&str> = pattern.split('*').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        // Pattern was nothing but wildcards.
        return true;
    }
    let anchored_start = !pattern.starts_with('*');
    let anchored_end = !pattern.ends_with('*');

    let mut rest = uri;

    if anchored_start {
        match rest.strip_prefix(parts[0]) {
            Some(r) => rest = r,
            None => return false,
        }
    }

    let mut middle: &[&str] = if anchored_start {
        &parts[1..]
    } else {
        &parts[..]
    };

    if anchored_end {
        if let Some((last, head)) = middle.split_last() {
            if !rest.ends_with(last) {
                return false;
            }
            // `ends_with` matched, so this is a valid char boundary.
            rest = &rest[..rest.len() - last.len()];
            middle = head;
        }
    }

    for part in middle {
        match rest.find(part) {
            Some(j) => rest = &rest[j + part.len()..],
            None => return false,
        }
    }
    true
}

// ─── Response bodies ──────────────────────────────────────────────

/// Bodies kept per tab, newest last. Requests without a body (images, pings)
/// do not count, so they cannot push a real body out.
const BODIES_KEPT: usize = 50;

/// Captured response bodies stay here, not in the UI webview: a network entry
/// carries only a `bodyId`, and the UI asks for the text when a request is
/// opened (`browser_network_body`). Shipping every body with its entry pushed
/// tens of MB of JSON through IPC during a burst of requests (the UI process
/// went from 48 to 100 MB on 600 responses), for bodies nobody looked at.
#[derive(Default)]
struct BodyStore {
    by_tab: HashMap<String, VecDeque<(u64, String)>>,
}

impl BodyStore {
    /// Returns the body's id, or 0 for an empty body (nothing is kept).
    fn keep(&mut self, tab_id: &str, body: String) -> u64 {
        if body.is_empty() {
            return 0;
        }
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let bodies = self.by_tab.entry(tab_id.to_string()).or_default();
        bodies.push_back((id, body));
        if bodies.len() > BODIES_KEPT {
            bodies.pop_front();
        }
        id
    }

    /// `None` once the body has aged out or its tab's log was cleared.
    fn get(&self, tab_id: &str, id: u64) -> Option<String> {
        let bodies = self.by_tab.get(tab_id)?;
        bodies
            .iter()
            .find(|(i, _)| *i == id)
            .map(|(_, b)| b.clone())
    }
}

fn bodies() -> std::sync::MutexGuard<'static, BodyStore> {
    static BODIES: OnceLock<Mutex<BodyStore>> = OnceLock::new();
    BODIES
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Set while the Network panel is paused. The UI drops entries that arrive
/// then, so their bodies must not be kept either: they would push out the
/// bodies of the very requests the user paused to look at.
static BODIES_PAUSED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn browser_set_network_paused(paused: bool) {
    BODIES_PAUSED.store(paused, Ordering::Relaxed);
}

/// Keep a captured body for its entry; 0 = none kept.
fn keep_body(tab_id: &str, body: String) -> u64 {
    if BODIES_PAUSED.load(Ordering::Relaxed) {
        return 0;
    }
    bodies().keep(tab_id, body)
}

#[tauri::command]
pub fn browser_network_body(tab_id: String, body_id: u64) -> Option<String> {
    bodies().get(&tab_id, body_id)
}

/// Called whenever the UI drops a tab's network log (page load, Clear, tab
/// close), so the two never drift. `None` clears every tab.
#[tauri::command]
pub fn browser_clear_network_bodies(tab_id: Option<String>) {
    match tab_id {
        Some(id) => {
            bodies().by_tab.remove(&id);
        }
        None => bodies().by_tab.clear(),
    }
}

// ─── Network Capture ──────────────────────────────────────────────

/// Toggled by the Network panel on mount/unmount. See `NETWORK_CAPTURE_ACTIVE`.
#[tauri::command]
pub fn browser_set_network_capture(active: bool) {
    if active {
        NETWORK_CAPTURE_ACTIVE.fetch_add(1, Ordering::Relaxed);
    } else {
        NETWORK_CAPTURE_ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

/// `logged` is false for the phone-size view: it follows `tab_id`'s rules, but the
/// tab's own webview already logs the same page's requests and blocked ads.
pub fn register_webview_network_capture(
    wv: &tauri::Webview,
    app: &tauri::AppHandle,
    tab_id: &str,
    logged: bool,
) {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let _ = super::with_core(wv, "network capture", move |core| {
        unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2_2, ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
            };
            use webview2_com::WebResourceRequestedEventHandler;
            use webview2_com::WebResourceResponseReceivedEventHandler;
            use webview2_com::WebResourceResponseViewGetContentCompletedHandler;
            use windows::core::HSTRING;
            use windows_core::Interface;

            // The plain filter misses requests made inside cross-site iframes,
            // where most ads are; it's for a runtime too old for the other.
            let all = windows::core::w!("*");
            let filtered = match core.cast::<ICoreWebView2_22>() {
                Ok(core22) => core22.AddWebResourceRequestedFilterWithRequestSourceKinds(
                    all,
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
                ),
                Err(_) => {
                    core.AddWebResourceRequestedFilter(all, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
                }
            };
            if let Err(e) = filtered {
                zynlex_log!("[zynlex] AddWebResourceRequestedFilter failed: {e:?}");
                return;
            }

            block_ad_frames(&core, app.clone(), tab_id.clone(), logged);

            // Needed to build mock responses. A runtime too old for
            // ICoreWebView2_2 simply gets no mocking.
            let env = core
                .cast::<ICoreWebView2_2>()
                .and_then(|c| c.Environment())
                .ok();
            let app_req = app.clone();
            let tab_id_req = tab_id.clone();
            let req_handler =
                WebResourceRequestedEventHandler::create(Box::new(move |webview, args| {
                    let args = match args {
                        Some(a) => a,
                        None => return Ok(()),
                    };
                    let request = match args.Request() {
                        Ok(r) => r,
                        Err(_) => return Ok(()),
                    };

                    let uri = pwstr_to_string(|p| {
                        let _ = request.Uri(p);
                    });

                    // ponytail: SetHeader before Method()/other COM reads.
                    // Never inject into Tauri's own IPC/asset traffic — a `*` rule would break it.
                    if !uri.starts_with("http://ipc.localhost")
                        && !uri.starts_with("tauri://localhost")
                    {
                        // Clone out of the lock — don't hold a mutex across COM calls on the UI thread.
                        let rules: Vec<HeaderRule> = header_rules()
                            .lock()
                            .map(|m| {
                                m.get(&tab_id_req)
                                    .map(|v| v.iter().filter(|r| r.enabled).cloned().collect())
                                    .unwrap_or_default()
                            })
                            .unwrap_or_default();

                        if !rules.is_empty() {
                            if let Ok(req_headers) = request.Headers() {
                                for rule in &rules {
                                    if url_matches(&rule.pattern, &uri) {
                                        let _ = req_headers.SetHeader(
                                            &HSTRING::from(&rule.name),
                                            &HSTRING::from(&rule.value),
                                        );
                                    }
                                }
                            }
                        }

                        if let Some(env) = &env {
                            if try_mock(&app_req, env, &args, &request, &tab_id_req, logged, &uri) {
                                return Ok(());
                            }
                            if let Some(webview) = &webview {
                                if try_block(
                                    &app_req,
                                    env,
                                    webview,
                                    &args,
                                    &request,
                                    &tab_id_req,
                                    logged,
                                    &uri,
                                ) {
                                    return Ok(());
                                }
                            }
                        }
                    }

                    // Network-capture work below is rent the Network panel pays for
                    // only while it's open — skip it entirely otherwise.
                    if !logged || NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) <= 0 {
                        return Ok(());
                    }

                    let mut resource_context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT(0);
                    let _ = args.ResourceContext(&mut resource_context);
                    let resource_type = resource_type_name(resource_context.0);

                    let now = Instant::now();
                    let meta_key = format!("{}:{}", tab_id_req, uri);
                    let store = NETWORK_REQUEST_META.get_or_init(|| Mutex::new(HashMap::new()));
                    if let Ok(mut map) = store.lock() {
                        map.entry(meta_key)
                            .or_default()
                            .push_back((now, resource_type.to_string()));

                        // Sweep on insert. A request that never produces a response —
                        // aborted fetch, abandoned navigation, WebSocket upgrade,
                        // blocked request — leaves its entry here forever, and the
                        // only other cleanup is a full wipe on tab close. Nothing
                        // legitimately waits a minute between request and response,
                        // so anything older than that is never going to be claimed.
                        if map.len() > 512 {
                            map.retain(|_, queue| {
                                queue.retain(|(t, _)| {
                                    now.duration_since(*t) < Duration::from_secs(60)
                                });
                                !queue.is_empty()
                            });
                        }
                    }

                    Ok(())
                }));

            let mut token: i64 = 0;
            match core.add_WebResourceRequested(&req_handler, &mut token) {
                Ok(()) => {
                    zynlex_log!("[ZYNLEX] WebResourceRequested handler registered — token={token}")
                }
                Err(e) => zynlex_log!("[ZYNLEX] WebResourceRequested handler FAILED: {e:?}"),
            }

            let core2: ICoreWebView2_2 = match core.cast() {
                Ok(c) => c,
                Err(e) => {
                    zynlex_log!("[zynlex] ICoreWebView2_2 cast failed: {e:?}");
                    return;
                }
            };

            let app_resp = app.clone();
            let tab_id_resp = tab_id.clone();
            let resp_handler =
                WebResourceResponseReceivedEventHandler::create(Box::new(move |_webview, args| {
                    let args = match args {
                        Some(a) => a,
                        None => return Ok(()),
                    };

                    let request = match args.Request() {
                        Ok(r) => r,
                        Err(_) => return Ok(()),
                    };
                    let response = match args.Response() {
                        Ok(r) => r,
                        Err(_) => return Ok(()),
                    };

                    let method = pwstr_to_string(|p| {
                        let _ = request.Method(p);
                    });
                    let uri = pwstr_to_string(|p| {
                        let _ = request.Uri(p);
                    });

                    // Skip internal Tauri IPC calls — not useful in dev tools
                    if uri.starts_with("http://ipc.localhost")
                        || uri.starts_with("tauri://localhost")
                    {
                        return Ok(());
                    }

                    // The expensive part of this handler — header iteration and a full
                    // GetContent body read — is rent the Network panel pays for only
                    // while it's open.
                    if !logged || NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) <= 0 {
                        return Ok(());
                    }

                    // ICoreWebView2WebResourceRequest exposes no initiator/originator —
                    // only the request headers. So the panel's column is the Referer
                    // header, labelled "Referrer", not a true initiator chain.
                    let referrer = request_header(&request, "Referer").unwrap_or_default();

                    let mut status_code: i32 = 0;
                    let _ = response.StatusCode(&mut status_code);

                    let reason_phrase = pwstr_to_string(|p| {
                        let _ = response.ReasonPhrase(p);
                    });

                    // A list, not a map: repeated headers are the point. Set-Cookie
                    // arrives once per cookie and a map showed only the last one.
                    let headers = response
                        .Headers()
                        .and_then(|h| h.GetIterator())
                        .map(|i| header_list(&i))
                        .unwrap_or_default();
                    // As sent: the network stack's own (Cookie, User-Agent) included.
                    let request_headers = request
                        .Headers()
                        .and_then(|h| h.GetIterator())
                        .map(|i| header_list(&i))
                        .unwrap_or_default();
                    let request_body = request_text(&request);

                    // Already logged by try_mock and try_block.
                    if headers.iter().any(|(k, _)| {
                        k.eq_ignore_ascii_case("x-zynlex-mock")
                            || k.eq_ignore_ascii_case("x-zynlex-blocked")
                    }) {
                        return Ok(());
                    }

                    // Case-insensitive: WebView2 hands back whatever casing the
                    // server sent, so matching two hardcoded spellings missed
                    // `Content-length` and showed no size at all.
                    let content_length: i64 = headers
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                        .and_then(|(_, v)| v.parse().ok())
                        .unwrap_or(-1);

                    let now = Instant::now();
                    let meta_key = format!("{}:{}", tab_id_resp, uri);
                    let (duration_ms, resource_type) =
                        if let Some(store) = NETWORK_REQUEST_META.get() {
                            if let Ok(mut map) = store.lock() {
                                // FIFO pop — pairs with the oldest still-pending request to this
                                // exact URL, so concurrent same-URL requests don't clobber timing.
                                let popped = map.get_mut(&meta_key).and_then(|q| q.pop_front());
                                if map.get(&meta_key).is_some_and(|q| q.is_empty()) {
                                    map.remove(&meta_key);
                                }
                                match popped {
                                    Some((req_time, rt)) => {
                                        let dur = now.duration_since(req_time);
                                        (dur.as_millis() as u64, rt)
                                    }
                                    None => (0, "other".to_string()),
                                }
                            } else {
                                (0, "other".to_string())
                            }
                        } else {
                            (0, "other".to_string())
                        };

                    let app_body = app_resp.clone();
                    let tab_id_body = tab_id_resp.clone();
                    let binary = matches!(resource_type.as_str(), "image" | "media" | "font");
                    let emit = move |body: String, body_truncated: bool| {
                        let _ = app_body.emit(
                            "browser://network-entry",
                            serde_json::json!({
                                "tabId": tab_id_body,
                                "method": method,
                                "url": uri,
                                "statusCode": status_code,
                                "reasonPhrase": reason_phrase,
                                "resourceType": resource_type,
                                "durationMs": duration_ms,
                                "contentLength": content_length,
                                "referrer": referrer,
                                "headers": headers,
                                "requestHeaders": request_headers,
                                "requestBody": request_body,
                                "bodyId": keep_body(&tab_id_body, body),
                                "bodyTruncated": body_truncated,
                            }),
                        );
                    };

                    // Binary bodies are never shown — the panel would render them as
                    // lossy-UTF-8 garbage — so don't pay for a GetContent read (which
                    // buffers the whole response) or ship 64 KB of noise over IPC.
                    if binary {
                        emit(String::new(), false);
                        return Ok(());
                    }

                    let body_handler = WebResourceResponseViewGetContentCompletedHandler::create(
                        Box::new(move |_errorcode, stream| {
                            let mut body_bytes: Vec<u8> = Vec::new();
                            let mut body_truncated = false;
                            if let Some(stream) = stream {
                                let mut buffer = vec![0u8; 8192];
                                loop {
                                    let mut bytes_read: u32 = 0;
                                    let hr = stream.Read(
                                        buffer.as_mut_ptr() as *mut _,
                                        buffer.len() as u32,
                                        Some(&mut bytes_read),
                                    );
                                    if !hr.is_ok() || bytes_read == 0 {
                                        break;
                                    }
                                    body_bytes.extend_from_slice(&buffer[..bytes_read as usize]);
                                    if body_bytes.len() > 65536 {
                                        body_bytes.truncate(65536);
                                        body_truncated = true;
                                        break;
                                    }
                                }
                            }

                            emit(
                                String::from_utf8_lossy(&body_bytes).into_owned(),
                                body_truncated,
                            );
                            Ok(())
                        }),
                    );

                    let _ = response.GetContent(&body_handler);
                    Ok(())
                }));

            let mut resp_token: i64 = 0;
            let _ = core2.add_WebResourceResponseReceived(&resp_handler, &mut resp_token);
        }
    });
}

// ─── WebSocket capture ────────────────────────────────────────────

/// WebView2 fires no WebResourceRequested for a WebSocket (not even the
/// handshake), so sockets come from CDP's Network domain instead.
const WS_EVENTS: [&str; 6] = [
    "Network.webSocketCreated",
    "Network.webSocketHandshakeResponseReceived",
    "Network.webSocketFrameSent",
    "Network.webSocketFrameReceived",
    "Network.webSocketFrameError",
    "Network.webSocketClosed",
];

/// Longest frame payload kept, in chars.
const WS_MAX_PAYLOAD: usize = 1000;

/// One socket event as the frontend wants it: `{ socket, kind, … }`, kind
/// being created (url), open (status), sent/received (data), error, closed.
/// Binary frames are described, not shipped.
fn ws_event(event: &str, p: &Value) -> Option<Value> {
    let socket = p["requestId"].as_str()?;
    let frame = |kind: &str| {
        let r = &p["response"];
        let payload = r["payloadData"].as_str().unwrap_or_default();
        let data = if r["opcode"].as_u64() == Some(2) {
            // Binary payloads arrive base64-encoded.
            let padding = payload.bytes().rev().take_while(|&b| b == b'=').count();
            format!(
                "(binary, {} bytes)",
                (payload.len() / 4 * 3).saturating_sub(padding)
            )
        } else if payload.chars().count() > WS_MAX_PAYLOAD {
            let cut: String = payload.chars().take(WS_MAX_PAYLOAD).collect();
            format!("{cut}… ({} chars)", payload.chars().count())
        } else {
            payload.to_string()
        };
        json!({ "socket": socket, "kind": kind, "data": data })
    };
    Some(match event {
        "Network.webSocketCreated" => {
            json!({ "socket": socket, "kind": "created", "url": p["url"].as_str().unwrap_or_default() })
        }
        "Network.webSocketHandshakeResponseReceived" => {
            json!({ "socket": socket, "kind": "open", "status": p["response"]["status"].as_u64().unwrap_or(0) })
        }
        "Network.webSocketFrameSent" => frame("sent"),
        "Network.webSocketFrameReceived" => frame("received"),
        "Network.webSocketFrameError" => json!({
            "socket": socket,
            "kind": "error",
            "data": p["errorMessage"].as_str().unwrap_or_default(),
        }),
        "Network.webSocketClosed" => json!({ "socket": socket, "kind": "closed" }),
        _ => return None,
    })
}

/// Emits `browser://websocket` events for the tab's sockets while capture is
/// on (Network panel open or an agent connected), like the rest of capture.
pub fn register_webview_websocket_capture(
    wv: &tauri::Webview,
    app: &tauri::AppHandle,
    tab_id: &str,
) {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let _ = super::with_core(wv, "websocket capture", move |core| unsafe {
        use webview2_com::DevToolsProtocolEventReceivedEventHandler;
        use windows::core::HSTRING;

        for event in WS_EVENTS {
            let Ok(receiver) = core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event)) else {
                continue;
            };
            let app = app.clone();
            let tab_id = tab_id.clone();
            let handler =
                DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_wv, args| {
                    // Frames only while capture is on. A socket opening or
                    // closing is rare and always passed on: sockets usually
                    // open at page load, before an agent connects, and
                    // without this one they show up later with no URL.
                    if event.contains("Frame")
                        && NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) <= 0
                    {
                        return Ok(());
                    }
                    let Some(args) = args else { return Ok(()) };
                    let raw = pwstr_to_string(|p| {
                        let _ = args.ParameterObjectAsJson(p);
                    });
                    let Ok(params) = serde_json::from_str::<Value>(&raw) else {
                        return Ok(());
                    };
                    if let Some(mut e) = ws_event(event, &params) {
                        e["tabId"] = json!(tab_id);
                        let _ = app.emit("browser://websocket", e);
                    }
                    Ok(())
                }));
            let mut token: i64 = 0;
            let _ = receiver.add_DevToolsProtocolEventReceived(&handler, &mut token);
        }
        // The events need the Network domain, which sync_network_domain turns
        // on per page load.
    });
}

/// Loopback hosts, as `isLoopbackUrl` (src/lib/url.ts) counts them.
fn is_loopback(url: &str) -> bool {
    let Some(host) = url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
    else {
        return false;
    };
    // A loopback *address*, not any name starting "127." (127.evil.com is public).
    host == "localhost"
        || host.ends_with(".localhost")
        || host == "[::1]"
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// Whether a page load should have CDP's Network domain on: a localhost page
/// (where agents work, so its sockets are known from the start), or any page
/// while capture is on (an agent connected, or the Network panel open).
fn wants_network_domain(url: &str) -> bool {
    is_loopback(url) || NETWORK_CAPTURE_ACTIVE.load(Ordering::Relaxed) > 0
}

/// Turns the Network domain on for the page `wv` starts loading when it's
/// wanted. It costs every request a DevTools event (measured: about 10% on
/// 1,000 parallel fetches), so the developer's ordinary browsing doesn't pay
/// for a feature only agents use. Called at navigation start, before the page
/// can open a socket. Never turned off again: `Network.disable` may reset the
/// throttling a developer set (`emulateNetworkConditions`, same domain), so a
/// tab that once loaded a localhost page keeps it. Ceiling: a granted staging
/// tab already loaded when an agent connects shows its sockets only from its
/// next load.
pub fn sync_network_domain(wv: &tauri::Webview, url: &str) {
    if !wants_network_domain(url) {
        return;
    }
    let _ = super::with_core(wv, "network domain", |core| {
        // Bodies come from WebView2's own GetContent: CDP keeps none.
        super::cdp(
            &core,
            "Network.enable",
            r#"{"maxTotalBufferSize":0,"maxResourceBufferSize":0}"#,
        );
    });
}

/// Drops what `tab_id` was still waiting for: its page is gone (a new document,
/// or a closed tab), so those requests were cancelled and never answer. Kept,
/// they held the next page's settling for up to 8 s.
pub(super) fn forget_pending(tab_id: &str) {
    if let Some(Ok(mut map)) = NETWORK_REQUEST_META.get().map(|m| m.lock()) {
        let prefix = format!("{tab_id}:");
        map.retain(|k, _| !k.starts_with(&prefix));
    }
}

/// URLs `tab_id` requested that have no response yet, for the agent's settle
/// rule. Only tracked while capture is on, which it is while an agent is
/// connected. Streams never finish, and a request older than 8s is more
/// likely aborted than slow, so neither counts.
#[tauri::command]
pub fn browser_pending_requests(tab_id: String) -> Vec<String> {
    let Some(store) = NETWORK_REQUEST_META.get() else {
        return Vec::new();
    };
    let Ok(map) = store.lock() else {
        return Vec::new();
    };
    let prefix = format!("{tab_id}:");
    map.iter()
        .filter_map(|(key, queue)| {
            let uri = key.strip_prefix(&prefix)?;
            queue
                .iter()
                .any(|(t, rt)| {
                    t.elapsed() < Duration::from_secs(8)
                        && !matches!(rt.as_str(), "websocket" | "eventsource" | "media" | "ping")
                })
                .then(|| uri.to_string())
        })
        .collect()
}

#[tauri::command]
pub async fn browser_set_mock_rules(
    rules_by_tab: HashMap<String, Vec<MockRule>>,
) -> Result<(), String> {
    *mock_rules().lock().map_err(|e| e.to_string())? = rules_by_tab;
    Ok(())
}

#[tauri::command]
pub async fn browser_set_header_rules(
    rules_by_tab: HashMap<String, Vec<HeaderRule>>,
) -> Result<(), String> {
    *header_rules().lock().map_err(|e| e.to_string())? = rules_by_tab;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::{find_mock, url_matches, ws_event, MockRule};
    use serde_json::json;

    #[test]
    fn network_domain_only_on_localhost_pages() {
        use super::is_loopback;
        for url in [
            "http://localhost:5173/",
            "http://run7201.localhost:7201/x",
            "http://127.0.0.1:8080",
            "http://[::1]:3000/",
            "HTTP://LOCALHOST/",
        ] {
            assert!(is_loopback(url), "{url}");
        }
        for url in [
            "https://www.youtube.com/",
            "http://localhost.evil.com/",
            "http://127.evil.com/",
            "http://127.0.0.1.nip.io/",
            "https://staging.example.com/",
            "about:blank",
            "not a url",
        ] {
            assert!(!is_loopback(url), "{url}");
        }
    }

    #[test]
    fn websocket_events() {
        let e = ws_event(
            "Network.webSocketCreated",
            &json!({"requestId": "7.1", "url": "ws://localhost:5173/?token=x"}),
        )
        .unwrap();
        assert_eq!(
            e,
            json!({"socket": "7.1", "kind": "created", "url": "ws://localhost:5173/?token=x"})
        );
        let open = ws_event(
            "Network.webSocketHandshakeResponseReceived",
            &json!({"requestId": "7.1", "response": {"status": 101}}),
        )
        .unwrap();
        assert_eq!(open["status"], 101);
        let text = |op: u64, data: &str| {
            ws_event(
                "Network.webSocketFrameReceived",
                &json!({"requestId": "7.1", "response": {"opcode": op, "payloadData": data}}),
            )
            .unwrap()["data"]
                .as_str()
                .unwrap()
                .to_string()
        };
        assert_eq!(text(1, r#"{"type":"update"}"#), r#"{"type":"update"}"#);
        // Base64 of 6 bytes.
        assert_eq!(text(2, "AAECAwQF"), "(binary, 6 bytes)");
        // Padding isn't data: 4 bytes, not 6.
        assert_eq!(text(2, "AAECAw=="), "(binary, 4 bytes)");
        let long = "é".repeat(1500);
        let cut = text(1, &long);
        assert!(cut.starts_with(&"é".repeat(1000)) && cut.ends_with("… (1500 chars)"));
        assert_eq!(
            ws_event("Network.webSocketClosed", &json!({"requestId": "7.1"})).unwrap()["kind"],
            "closed"
        );
        assert!(ws_event("Network.webSocketClosed", &json!({})).is_none());
        assert!(ws_event("Network.requestWillBeSent", &json!({"requestId": "1"})).is_none());
    }

    fn mock(pattern: &str, method: &str) -> MockRule {
        MockRule {
            pattern: pattern.into(),
            method: method.into(),
            status: 200,
            content_type: String::new(),
            body: String::new(),
            delay_ms: 0,
            enabled: true,
        }
    }

    #[test]
    fn mock_matching() {
        let rules = vec![mock("localhost:8000/api/users", "GET"), mock("*/api/*", "")];
        // Method-specific rule wins when it comes first.
        assert_eq!(
            find_mock(&rules, "get", "http://localhost:8000/api/users").map(|r| &r.method[..]),
            Some("GET")
        );
        // Falls through to the any-method rule.
        assert_eq!(
            find_mock(&rules, "POST", "http://localhost:8000/api/users").map(|r| &r.method[..]),
            Some("")
        );
        assert!(find_mock(&rules, "GET", "http://localhost:8000/index.html").is_none());

        // A catch-all would replace the page itself — never matches.
        assert!(find_mock(&[mock("", ""), mock(" * ", "")], "GET", "http://x/").is_none());

        let mut off = mock("*/api/*", "");
        off.enabled = false;
        assert!(find_mock(&[off], "GET", "http://x/api/y").is_none());
    }

    #[test]
    fn glob_matching() {
        // the exact bug this fixes: the UI's default pattern is "*"
        assert!(url_matches("*", "http://localhost:3000/"));
        assert!(url_matches("", "http://localhost:3000/"));
        assert!(url_matches("  *  ", "http://localhost:3000/"));

        assert!(url_matches(
            "localhost:3000/*",
            "http://localhost:3000/api/x"
        ));
        assert!(url_matches("*/api/*", "http://localhost:3000/api/x"));
        assert!(url_matches("HTTP://LOCALHOST*", "http://localhost:3000/"));
        assert!(url_matches(
            "http://localhost:3000/api",
            "http://localhost:3000/api"
        ));
        // wildcard-free patterns are prefix matches — "this host" is the common intent
        assert!(url_matches(
            "http://localhost:3000/api",
            "http://localhost:3000/api/x"
        ));
        assert!(url_matches("localhost:5000", "http://localhost:5000/api"));

        assert!(!url_matches("localhost:3000/*", "http://example.com/"));
        assert!(!url_matches("*/api", "http://localhost:3000/api/x"));

        // the leak this closes: a pattern must not match a substring buried
        // in a foreign origin's query string
        assert!(!url_matches(
            "localhost:5000",
            "https://evil.com/?next=localhost:5000"
        ));
    }

    #[test]
    fn glob_anchors_the_last_segment() {
        // The bug: the final segment was searched for rather than anchored, so a
        // pattern matched its own first occurrence and then demanded the rest be
        // empty.
        assert!(url_matches("*a", "abca"));
        assert!(url_matches("*/api", "http://x/api/api"));
        assert!(url_matches(
            "*api.example.com*",
            "https://staging.api.example.com/v1"
        ));

        // Anchored at both ends.
        assert!(url_matches("a*c", "abc"));
        assert!(url_matches("a*c", "abxyzc"));
        assert!(!url_matches("a*c", "abcd"));

        // The wildcard may match nothing at all.
        assert!(url_matches("a*a", "aa"));
        assert!(!url_matches("a*a", "a"));

        // Nothing but wildcards matches everything.
        assert!(url_matches("**", "http://localhost:3000/"));

        // Middle segments still have to appear in order.
        assert!(url_matches("*/api/*/users", "http://x/api/v2/users"));
        assert!(!url_matches("*/api/*/users", "http://x/users/v2/api"));
    }
}

#[cfg(test)]
mod body_store_tests {
    use super::{BodyStore, BODIES_KEPT};

    #[test]
    fn keeps_the_newest_bodies_per_tab() {
        let mut store = BodyStore::default();
        let ids: Vec<u64> = (0..BODIES_KEPT + 5)
            .map(|n| store.keep("a", format!("body {n}")))
            .collect();
        let other = store.keep("b", "other tab".into());

        // The five oldest aged out; the rest read back, and tab b is untouched.
        assert!(ids[..5].iter().all(|id| store.get("a", *id).is_none()));
        assert_eq!(store.get("a", ids[5]).as_deref(), Some("body 5"));
        assert_eq!(
            store.get("a", *ids.last().unwrap()),
            Some(format!("body {}", BODIES_KEPT + 4))
        );
        assert_eq!(store.by_tab["a"].len(), BODIES_KEPT);
        assert_eq!(store.get("b", other).as_deref(), Some("other tab"));
        // An id is only valid for its own tab.
        assert!(store.get("b", ids[10]).is_none());
    }

    #[test]
    fn an_empty_body_is_not_kept() {
        let mut store = BodyStore::default();
        assert_eq!(store.keep("a", String::new()), 0);
        assert!(store.by_tab.is_empty());
        assert!(store.get("a", 0).is_none());
    }
}
