mod adblock;
pub use adblock::*;
mod console;
pub use console::*;
mod find;
pub use find::*;
mod events;
pub use events::*;
mod inspector;
pub use inspector::*;
mod viewport;
pub use viewport::*;

mod net;
pub use net::*;

use crate::zynlex_log;
use crate::BrowserState;
use std::sync::atomic::Ordering;
use tauri::webview::{DownloadEvent, PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewUrl,
};
use tauri_plugin_opener::OpenerExt;

/// Reads a single COM `PWSTR` out-parameter into an owned `String`, treating a
/// null pointer as empty. `f` is the COM getter call, e.g. `|p| request.Uri(p)`.
/// WebView2 allocates these strings with `CoTaskMemAlloc` and the caller owns
/// them; `take_pwstr` frees the buffer after copying.
unsafe fn pwstr_to_string(f: impl FnOnce(*mut windows::core::PWSTR)) -> String {
    let mut p = windows::core::PWSTR::null();
    f(&mut p);
    webview2_com::take_pwstr(p)
}

/// Run `f` against a webview's `ICoreWebView2` on its UI thread. Logs and skips
/// when the core isn't available. Fire-and-forget, like `with_webview` itself —
/// the `Err` only covers failing to dispatch to the UI thread.
pub(crate) fn with_core(
    wv: &tauri::Webview,
    what: &'static str,
    f: impl FnOnce(webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) + Send + 'static,
) -> Result<(), String> {
    wv.with_webview(
        move |platform| match unsafe { platform.controller().CoreWebView2() } {
            Ok(core) => f(core),
            Err(e) => zynlex_log!("[zynlex] {what}: CoreWebView2 failed: {e:?}"),
        },
    )
    .map_err(|e| format!("{what} failed: {e}"))
}

/// Fire-and-forget DevTools protocol call. CDP reports completion, but none of
/// the callers have anything to do with it.
pub(crate) fn cdp(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    method: &str,
    params: &str,
) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        |_r: windows_core::Result<()>, _json: String| -> windows_core::Result<()> { Ok(()) },
    ));
    unsafe {
        let _ = core.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params),
            &handler,
        );
    }
}

/// DevTools protocol call that waits for CDP's reply and returns its JSON.
/// `session` is a frame's own CDP session (from `Target.attachToTarget`), for
/// iframes from another site, which live in another process.
async fn cdp_result(
    wv: &tauri::Webview,
    method: &str,
    params: String,
    session: Option<String>,
) -> Result<String, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_11;
    use windows_core::{Interface, HSTRING};
    let (tx, rx) = tokio::sync::oneshot::channel();
    let method = method.to_string();
    let err_method = method.clone();
    with_core(wv, "cdp_result", move |core| unsafe {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |r: windows_core::Result<()>, json: String| -> windows_core::Result<()> {
                let _ = tx.send(r.map(|_| json).map_err(|e| format!("{method}: {e:?}")));
                Ok(())
            },
        ));
        let method = HSTRING::from(err_method.as_str());
        let params = HSTRING::from(params);
        let _ = match session {
            None => core.CallDevToolsProtocolMethod(&method, &params, &handler),
            Some(s) => core.cast::<ICoreWebView2_11>().and_then(|core| {
                core.CallDevToolsProtocolMethodForSession(
                    &HSTRING::from(s),
                    &method,
                    &params,
                    &handler,
                )
            }),
        };
    })?;
    rx.await.map_err(|_| "CDP: no reply".to_string())?
}

/// One DevTools-protocol call on a tab, for the agent dispatcher
/// (src/lib/agent.ts): accessibility snapshots and trusted input. Main-window
/// IPC like every command; pages can't reach it.
#[tauri::command]
pub async fn browser_cdp(
    app: AppHandle,
    tab_id: String,
    method: String,
    params: String,
    session: Option<String>,
) -> Result<String, String> {
    let wv = find_tab_webview(&app, &webview_label_for_tab(&tab_id)).ok_or("tab not loaded")?;
    cdp_result(&wv, &method, params, session).await
}

// ─── Injected Scripts ────────────────────────────────────────────────

const CHROME_FEATURES_SCRIPT: &str = include_str!("scripts/chrome_features.js");
const JSON_VIEWER_SCRIPT: &str = include_str!("scripts/json_viewer.js");

// ─── Helpers ─────────────────────────────────────────────────────────

fn webview_label_for_tab(tab_id: &str) -> String {
    format!("browser-{}", tab_id)
}

/// Resolve a tab/viewport webview by label: Tauri's own registry first, then
/// our persistent handle map (webviews whose strong refs we hold may not appear
/// in `app.webviews()` — Tauri #14843).
///
/// Every tab lookup routes through here, so the registry-then-map fallback that
/// used to be copy-pasted at ~25 call sites lives in exactly one place.
pub fn find_tab_webview(app: &AppHandle, label: &str) -> Option<tauri::Webview> {
    if let Some(wv) = app.get_webview(label) {
        return Some(wv);
    }
    let state = app.state::<BrowserState>();
    let guard = state.webviews.lock().unwrap_or_else(|e| e.into_inner());
    guard.get(label).cloned()
}

/// Hide all browser-* webviews EXCEPT the one with the given label.
/// This is the authoritative way to ensure exactly one webview is visible.
fn hide_all_browser_webviews_except(
    app: &AppHandle,
    state: &crate::BrowserState,
    except_label: &str,
) {
    // Hide via Tauri's built-in registry
    for (label, wv) in app.webviews() {
        if label.starts_with("browser-") && label != except_label {
            let _ = wv.hide();
        }
    }
    // Also hide via our persistent handle map — webviews whose strong refs
    // we hold may not appear in app.webviews() (Tauri #14843).
    if let Ok(webviews) = state.webviews.lock() {
        for (label, wv) in webviews.iter() {
            if label.starts_with("browser-") && label != except_label {
                let _ = wv.hide();
            }
        }
    }
}

/// Fullscreen belongs to exactly one tab at a time.
///
/// Returns `true` if `keep` *is* the fullscreen tab — the caller should leave its
/// bounds alone, since the fullscreen handler owns them. Otherwise leaves
/// fullscreen (clearing the flag and dropping the window out of OS fullscreen)
/// and returns `false`, so the caller proceeds normally.
///
/// `browser_close_tab` passes the closing tab's own label: if that tab owns
/// fullscreen the flag is cleared here, because its
/// `ContainsFullScreenElementChanged` handler dies with the webview and nothing
/// else would ever clear it — and while set, every later show/bounds call no-ops.
/// If a *different* tab owns it, its fullscreen is left alone.
fn exit_fullscreen_unless(
    app: &AppHandle,
    state: &crate::BrowserState,
    keep: Option<&str>,
) -> bool {
    let mut fs = state
        .fullscreen_tab
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match fs.as_deref() {
        None => false,
        Some(current) if Some(current) == keep => true,
        Some(_) => {
            *fs = None;
            drop(fs);
            if let Some(main) = app.get_window("main") {
                let _ = main.set_fullscreen(false);
            }
            false
        }
    }
}

/// Poll until no webview is registered under `label`, in either Tauri's own
/// registry or our persistent handle map. `destroy()` on Windows is async — a
/// window can still be found for a few ms after we call it — so a caller that
/// just destroyed the old handle for this label needs to wait for it to
/// actually clear before treating "still present" as a real conflict.
async fn wait_until_absent(app: &AppHandle, state: &crate::BrowserState, label: &str) {
    for _ in 0..25 {
        let present = app.get_webview(label).is_some()
            || state
                .webviews
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains_key(label);
        if !present {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

/// Whether a tab may go to `url`. Not the app's own origin: every webview in this
/// process can load it, and only there is IPC allowed (docs/architecture.md). The
/// rest is Chromium's to judge: it refuses file: and data: from a page, and
/// WebView2 asks before it starts another program for a mailto: or custom scheme.
fn may_navigate(url: &url::Url) -> bool {
    let own_origin = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
    // about:blank is only the webview's own first page; reporting it would rename the tab.
    !own_origin && url.scheme() != "about"
}

/// Whether `window.open` gets a real popup window instead of a tab. One with a
/// size (a sign-in popup) or no address yet (`window.open('')`, a blob: preview)
/// needs `window.opener` and the reference `open()` returns; a tab is another
/// webview and has neither, so "Sign in with Google" never finished.
fn needs_own_window(url: &url::Url, has_size: bool) -> bool {
    has_size || !matches!(url.scheme(), "http" | "https")
}

/// Build a child Webview for a tab. Injects per-tab __ZYNLEX_TAB_ID plus
/// all shared init scripts (core, chrome features, JSON viewer).
///
/// Uses `Window::add_child`, NOT `WebviewWindowBuilder::parent()`. On Windows
/// `.parent()` creates an *owner* window (top-level, screen coordinates) which
/// the OS never moves with its owner — that is what forced the old JS
/// onMoved/onResized bounds-following. A child webview lives inside the main
/// window's HWND at window-relative coordinates, so it moves and clips for free.
///
/// Callers MUST be async: a sync `#[tauri::command]` runs on the main thread and
/// creating a webview needs to pump the event loop that thread is blocked on,
/// which deadlocks (the webview is created and hit-tests but never paints).
fn create_webview_for_tab(
    app: &AppHandle,
    tab_id: &str,
    url: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<tauri::Webview, String> {
    let width = width.max(1.0);
    let height = height.max(1.0);
    let label = webview_label_for_tab(tab_id);
    let parsed = url.parse::<url::Url>().map_err(|e| e.to_string())?;
    let target_url = parsed.clone();

    let tab_id_nav = tab_id.to_string();
    let app_for_nav = app.clone();
    let label_for_nav = webview_label_for_tab(tab_id);
    let tab_id_load = tab_id.to_string();
    let app_for_load = app.clone();
    let app_for_new_window = app.clone();
    let tab_id_new_window = tab_id.to_string();
    let tab_id_download = tab_id.to_string();
    let app_for_download = app.clone();

    // Per-tab init script that sets __ZYNLEX_TAB_ID
    let tab_id_init = format!("window.__ZYNLEX_TAB_ID = \"{}\";", tab_id);

    let state = app.state::<BrowserState>();
    let user_agent = state
        .user_agent
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    let main_window = app.get_window("main").ok_or("main window not found")?;

    // Flash colour for the strip a resize exposes before the page repaints it.
    // Matches the chrome: #0f0e0d dark (tauri.conf.json's window backgroundColor),
    // #faf8f3 light (--color-base in index.css).
    // Auto counts as dark here: it is only the one-frame colour a resize exposes,
    // and #0f0e0d is what the window itself is painted with (tauri.conf.json).
    let flash = if state.preferred_scheme.load(Ordering::SeqCst) == SCHEME_LIGHT {
        tauri::webview::Color(250, 248, 243, 255)
    } else {
        tauri::webview::Color(15, 14, 13, 255)
    };

    // decorations/resizable/inner_size/position are window concepts — a child
    // webview gets its geometry from add_child's position/size arguments below.
    // No .data_directory() — a data directory that differs from the main window's
    // spawns a second WebView2 environment, and with it a duplicate browser + GPU +
    // network process set. Sharing the default keeps every webview in one tree.
    let mut builder = WebviewBuilder::new(
        &label,
        WebviewUrl::External(url::Url::parse("about:blank").expect("about:blank must parse")),
    )
    // Ctrl +/- and Ctrl+mousewheel zoom natively inside the page (WebView2
    // IsZoomControlEnabled). Builder attribute — only affects new webviews.
    .zoom_hotkeys_enabled(true)
    // Release builds need the tauri `devtools` feature for this to take effect.
    // Tabs only: the main window and viewport keep it to debug builds.
    .devtools(true)
    // Without this, WebView2's own default paints the strip newly exposed by a
    // resize before the page repaints it — a flash against the chrome.
    .background_color(flash)
    .initialization_script(&tab_id_init)
    .initialization_script(CHROME_FEATURES_SCRIPT)
    .initialization_script(JSON_VIEWER_SCRIPT);

    if let Some(ref ua) = user_agent {
        builder = builder.user_agent(ua);
    }
    if let Some(args) = state.browser_args.get() {
        builder = builder.additional_browser_args(args);
    }

    // The page a new window is asked for from: decides whether it's an ad. Set
    // once a page is there, as a navigation may turn out a download or a mailto:.
    let page_shown = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let page_new_window = page_shown.clone();
    let builder = builder
        .on_navigation(move |nav_url| {
            if !may_navigate(nav_url) {
                return false;
            }
            // mailto: and the like leave the page where it is.
            if !matches!(
                nav_url.scheme(),
                "http" | "https" | "file" | "blob" | "data"
            ) {
                return true;
            }
            // Before the request goes out, so the new page's sockets are seen.
            if let Some(wv) = app_for_nav.get_webview(&label_for_nav) {
                sync_network_domain(&wv, nav_url.as_str());
            }
            let url_str = nav_url.to_string();
            let _ = app_for_nav.emit(
                "browser://url-changed",
                serde_json::json!({
                    "tabId": tab_id_nav,
                    "url": url_str,
                }),
            );
            true
        })
        .on_page_load(move |_webview, payload| match payload.event() {
            PageLoadEvent::Started => {
                net::forget_pending(&tab_id_load);
                if let Ok(mut page) = page_shown.lock() {
                    *page = payload.url().to_string();
                }
                let _ = app_for_load.emit(
                    "browser://loading",
                    serde_json::json!({
                        "tabId": tab_id_load,
                        "loading": true,
                    }),
                );
            }
            PageLoadEvent::Finished => {
                let _ = app_for_load.emit(
                    "browser://loading",
                    serde_json::json!({
                        "tabId": tab_id_load,
                        "loading": false,
                    }),
                );
            }
        })
        .on_new_window(move |url, features| {
            let page = page_new_window
                .lock()
                .map(|p| p.clone())
                .unwrap_or_default();
            if adblock::should_block(url.as_str(), &page, crate::filter_engine::POPUP) {
                let _ = app_for_new_window.emit(
                    "browser://blocked",
                    serde_json::json!({ "tabId": tab_id_new_window }),
                );
                return tauri::webview::NewWindowResponse::Deny;
            }
            if !may_navigate(&url) && url.scheme() != "about" {
                return tauri::webview::NewWindowResponse::Deny;
            }
            let own_window = needs_own_window(&url, features.size().is_some());
            let _ = app_for_new_window.emit(
                "browser://open-new-tab",
                serde_json::json!({
                    "url": url.to_string(),
                    // The opener, so an agent's action can report the tab it caused.
                    "tabId": tab_id_new_window,
                    "ownWindow": own_window,
                }),
            );
            if own_window {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        })
        // Downloads go to the OS default destination. Tauri's DownloadEvent
        // exposes no progress callback, so the UI shows started → finished,
        // not a percentage.
        .on_download(move |_webview, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let _ = app_for_download.emit(
                        "zynlex://download-started",
                        serde_json::json!({
                            "tabId": tab_id_download,
                            "url": url.to_string(),
                            "destination": destination.to_string_lossy(),
                        }),
                    );
                }
                DownloadEvent::Finished { url, path, success } => {
                    let _ = app_for_download.emit(
                        "zynlex://download-finished",
                        serde_json::json!({
                            "url": url.to_string(),
                            "path": path.as_ref().map(|p| p.to_string_lossy().to_string()),
                            "success": success,
                        }),
                    );
                }
                _ => {}
            }
            true
        });

    // Position/size are relative to the main window's client area, not the
    // screen — this is what makes window moves free.
    let webview = main_window
        .add_child(
            builder,
            Position::Logical(LogicalPosition::new(x, y)),
            Size::Logical(LogicalSize::new(width, height)),
        )
        .map_err(|e| e.to_string())?;

    register_webview_network_capture(&webview, app, tab_id, true);
    register_webview_websocket_capture(&webview, app, tab_id);
    register_webview_native_events(&webview, app, tab_id);
    register_webview_console_capture(&webview, app, tab_id);

    // Adopt the current app theme immediately, so a page's prefers-color-scheme
    // matches from first paint instead of defaulting to the OS scheme.
    apply_color_scheme(&webview, state.preferred_scheme.load(Ordering::SeqCst));

    // Navigate to the real URL now that network handlers are registered
    // (the first page's Network domain too: on_navigation may run before the
    // webview is registered under its label).
    sync_network_domain(&webview, target_url.as_str());
    let _ = webview.navigate(target_url);

    webview.show().map_err(|e| e.to_string())?;
    Ok(webview)
}

// ─── Commands ────────────────────────────────────────────────────────

/// Create a new webview for a tab and show it. Hides the previously active
/// webview. Called on first navigation (when a URL is entered).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_create_tab(
    app: AppHandle,
    state: tauri::State<'_, BrowserState>,
    tab_id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);

    // Destroy any stale handle in our persistent map for this label.
    // This catches orphaned OS windows from previous race conditions that
    // Tauri's internal registry dropped but the HWND survived (Windows).
    {
        let mut webviews = state.webviews.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old_wv) = webviews.remove(&label) {
            zynlex_log!(
                "[ZYNLEX-LIFECYCLE] browser_create_tab — closing stale handle for label={}",
                label
            );
            let _ = old_wv.close();
        }
    }

    // Close any orphan webview in Tauri's registry with this label.
    if let Some(orphan) = app.get_webview(&label) {
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_create_tab — closing orphan label={}",
            label
        );
        let _ = orphan.close();
    }

    // We just destroyed whatever was under this label above, but destroy() is
    // async on Windows — wait for it to actually clear rather than treating
    // "still present a moment later" as a legitimate pre-existing webview and
    // silently no-op'ing (that used to report success without creating
    // anything, leaving the tab permanently blank).
    wait_until_absent(&app, &state, &label).await;
    {
        let webviews = state.webviews.lock().unwrap_or_else(|e| e.into_inner());
        if app.get_webview(&label).is_some() || webviews.contains_key(&label) {
            zynlex_log!("[ZYNLEX-LIFECYCLE] browser_create_tab — label={} did not release after waiting, aborting", label);
            return Err(format!(
                "webview for tab {} did not release in time",
                tab_id
            ));
        }
    }

    zynlex_log!(
        "[ZYNLEX-LIFECYCLE] browser_create_tab — creating label={} url={} x={} y={} w={} h={}",
        label,
        url,
        x,
        y,
        width,
        height
    );

    // Hide ALL other browser webviews — this is authoritative.
    // The old approach (hide only active_tab_label) missed webviews hidden
    // by the frontend without updating the backend, causing orphan floating
    // windows that became "stuck".
    hide_all_browser_webviews_except(&app, &state, &label);

    // A child webview is hidden and restored by the OS along with its parent
    // window, so minimize state no longer gates creation.
    let webview = create_webview_for_tab(&app, &tab_id, &url, x, y, width, height)?;

    // Store a persistent strong reference to prevent the Webview
    // from being destroyed when this async function returns (Tauri #14843).
    // Without this, the handle drops and the OS window disappears, causing
    // browser_set_bounds to find only ["main"].
    {
        let mut webviews = state.webviews.lock().unwrap_or_else(|e| e.into_inner());
        // Race check: another call may have created this webview while we were
        // creating ours. If so, drop our duplicate to avoid orphaning theirs.
        if webviews.contains_key(&label) {
            zynlex_log!("[ZYNLEX-LIFECYCLE] browser_create_tab — RACE: label={} already in map, dropping duplicate", label);
            drop(webview);
            return Ok(());
        }
        webviews.insert(label.clone(), webview.clone());
    }

    // Track as active
    *state
        .active_tab_label
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(webview.label().to_string());

    Ok(())
}

/// Close a tab's webview.
#[tauri::command]
pub async fn browser_close_tab(
    app: AppHandle,
    state: tauri::State<'_, BrowserState>,
    tab_id: String,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    let exists = app.get_webview(&label).is_some();
    zynlex_log!(
        "[ZYNLEX-LIFECYCLE] browser_close_tab — label={} tab_id={} exists_before={}",
        label,
        tab_id,
        exists
    );

    // If the tab being closed owns fullscreen, leave fullscreen now. Its
    // ContainsFullScreenElementChanged handler dies with the webview, so nothing
    // else would ever clear the flag — and while set, every later show/bounds
    // call no-ops, i.e. tab switching stops working permanently.
    //
    // Scoped to *this* tab: passing None exited unconditionally, so closing any
    // background tab kicked whichever tab was actually fullscreen back out of it.
    // The return value is irrelevant here — only the side effect matters.
    exit_fullscreen_unless(&app, &state, Some(&label));
    // Remove from our persistent map FIRST — this is the authoritative source
    // of strong references. The handle will drop after removal, allowing the
    // OS window to be destroyed naturally (confirming the close on Rust's side).
    state
        .webviews
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&label);
    if let Some(wv) = app.get_webview(&label) {
        wv.close().map_err(|e| e.to_string())?;
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_close_tab — label={} closed OK, still_exists={}",
            label,
            app.get_webview(&label).is_some()
        );
    } else {
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_close_tab — label={} not found (already closed?)",
            label
        );
    }
    // If this was the active tab, clear the tracker
    let mut active = state
        .active_tab_label
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if active.as_deref() == Some(&label) {
        *active = None;
    }
    drop(active);

    net::forget_pending(&tab_id);

    Ok(())
}

/// Navigate a specific tab's webview to a new URL.
#[tauri::command]
pub async fn browser_navigate_tab(
    app: AppHandle,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    if let Some(wv) = find_tab_webview(&app, &label) {
        wv.navigate(url.parse().map_err(|e: url::ParseError| e.to_string())?)
            .map_err(|e| {
                zynlex_log!("[zynlex] browser_navigate_tab failed: {e}");
                e.to_string()
            })?;
    }
    Ok(())
}

// ─── Bounds ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    state: tauri::State<'_, crate::BrowserState>,
    tab_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);

    // While *this* tab is fullscreen (video) the child covers the whole window
    // and is owned by the fullscreen handler + native resize path, so ignore
    // JS-driven bounds pushes (from the ResizeObserver) that would shrink it back
    // to the inset content area. A push for any other tab is fine — unlike
    // browser_show_tab, a resize must not kick the user out of fullscreen.
    if state
        .fullscreen_tab
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_deref()
        == Some(label.as_str())
    {
        return Ok(());
    }
    zynlex_log!(
        "[ZYNLEX-BOUNDS] browser_set_bounds called — label={} x={} y={} w={} h={}",
        label,
        x,
        y,
        width,
        height
    );
    // Try Tauri's registry first, then fallback to our persistent handle map
    let wv = find_tab_webview(&app, &label);
    if let Some(wv) = wv {
        // One set_bounds call instead of set_position + set_size: each of those is a
        // separate message to the wry event loop, processed on separate iterations,
        // so the webview visibly moved on one frame and resized on the next.
        // set_bounds does both in a single message.
        zynlex_log!("[ZYNLEX-BOUNDS] browser_set_bounds — webview found, calling set_bounds");
        let bounds = tauri::Rect {
            position: Position::Logical(LogicalPosition::new(x, y)),
            size: Size::Logical(LogicalSize::new(width.max(1.0), height.max(1.0))),
        };
        if let Err(e) = wv.set_bounds(bounds) {
            zynlex_log!(
                "[ZYNLEX-BOUNDS] browser_set_bounds — set_bounds ERROR: {}",
                e
            );
            return Err(format!("set_bounds failed: {}", e));
        }
        zynlex_log!("[ZYNLEX-BOUNDS] browser_set_bounds — OK");

        // Cache the content-area insets so a native window resize can reposition
        // the active webview directly from Rust (see on_window_event in lib.rs),
        // without waiting on the JS ResizeObserver → rAF → IPC round trip.
        if let Some(main) = app.get_window("main") {
            if let Ok(win_size) = main.inner_size() {
                let scale = main.scale_factor().unwrap_or(1.0);
                let win_w = win_size.width as f64 / scale;
                let win_h = win_size.height as f64 / scale;
                let insets = (x, y, win_w - x - width, win_h - y - height);
                *state
                    .content_insets
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(insets);
            }
        }
    } else {
        zynlex_log!(
            "[ZYNLEX-BOUNDS] browser_set_bounds — webview NOT FOUND for label: {}",
            label
        );
    }
    Ok(())
}

// ─── Navigation (per-tab) ────────────────────────────────────────────

/// Back/forward through WebView2's own history rather than
/// `eval("window.history.back()")`: a strict page CSP can refuse an injected
/// script, and the eval acts on whichever frame it lands in instead of the
/// top-level navigation the button means.
fn navigate_history(app: &AppHandle, tab_id: &str, back: bool) -> Result<(), String> {
    let label = webview_label_for_tab(tab_id);
    let wv = match find_tab_webview(app, &label) {
        Some(wv) => wv,
        None => return Ok(()),
    };
    with_core(&wv, "navigate_history", move |core| unsafe {
        let _ = if back {
            core.GoBack()
        } else {
            core.GoForward()
        };
    })
}

#[tauri::command]
pub async fn browser_go_back(app: AppHandle, tab_id: String) -> Result<(), String> {
    navigate_history(&app, &tab_id, true)
}

#[tauri::command]
pub async fn browser_go_forward(app: AppHandle, tab_id: String) -> Result<(), String> {
    navigate_history(&app, &tab_id, false)
}

/// Native `Reload()`, not `eval("location.reload()")` — same reason as
/// `navigate_history`: a strict page CSP can refuse an injected script.
#[tauri::command]
pub async fn browser_reload(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    if let Some(wv) = find_tab_webview(&app, &label) {
        with_core(&wv, "browser_reload", |core| unsafe {
            let _ = core.Reload();
        })?;
    }
    reload_viewport(&app, false)
}

/// The phone-size view is a page of its own, and while it's open it's the one
/// the user sees, so reloading the tab reloads it too.
fn reload_viewport(app: &AppHandle, ignore_cache: bool) -> Result<(), String> {
    let Some(wv) = find_tab_webview(app, "viewport-active") else {
        return Ok(());
    };
    with_core(&wv, "reload_viewport", move |core| {
        let params = format!(r#"{{"ignoreCache":{ignore_cache}}}"#);
        cdp(&core, "Page.reload", &params)
    })
}

/// Clears everything the page's origin stored — cookies (HttpOnly too), local
/// and session storage, IndexedDB, cache storage, service workers — then
/// reloads, so the page starts as on a first visit. The reload waits for the
/// clear to finish; sent back to back, it could race it.
#[tauri::command]
pub async fn browser_clear_site_data(
    app: AppHandle,
    tab_id: String,
    origin: String,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = find_tab_webview(&app, &label) else {
        return Ok(());
    };
    let params = serde_json::json!({ "origin": origin, "storageTypes": "all" }).to_string();
    with_core(&wv, "browser_clear_site_data", move |core| unsafe {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use windows_core::HSTRING;
        let reload_core = core.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |_r: windows_core::Result<()>, _json: String| -> windows_core::Result<()> {
                cdp(&reload_core, "Page.reload", r#"{"ignoreCache":true}"#);
                Ok(())
            },
        ));
        let _ = core.CallDevToolsProtocolMethod(
            &HSTRING::from("Storage.clearDataForOrigin"),
            &HSTRING::from(params),
            &handler,
        );
    })
}

/// A screenshot area in page (document) CSS pixels, as `Page.captureScreenshot` takes it.
#[derive(serde::Deserialize)]
pub struct Clip {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Saves a PNG of the tab to Downloads and returns its path. `kind`: "bug" (the visible
/// area, for a bug report), "visible", "full" (the whole page, up to Chromium's 16384 px),
/// or "agent" / "agent-full" (visible area / whole page, saved to %TEMP%\zynlex-agent
/// instead). `clip`, if given, is the area to capture instead.
#[tauri::command]
pub async fn browser_capture_screenshot(
    app: AppHandle,
    tab_id: String,
    kind: String,
    clip: Option<Clip>,
) -> Result<String, String> {
    use base64::Engine;
    let (prefix, full) = match kind.as_str() {
        "bug" => ("bug", false),
        "visible" => ("screenshot", false),
        "full" => ("screenshot", true),
        "agent" => ("agent", false),
        "agent-full" => ("agent", true),
        _ => return Err(format!("screenshot: unknown kind {kind}")),
    };
    let tab = find_tab_webview(&app, &webview_label_for_tab(&tab_id));
    // A new tab has no webview: the user's screenshot of it is an area of the app's own.
    let own = tab.is_none() && prefix == "screenshot" && clip.is_some();
    let wv = tab
        .or_else(|| own.then(|| app.get_webview("main")).flatten())
        .ok_or("tab not found")?;
    let params = if let Some(c) = clip {
        serde_json::json!({
            "format": "png",
            "captureBeyondViewport": !own,
            "clip": { "x": c.x, "y": c.y, "width": c.width, "height": c.height, "scale": 1 }
        })
        .to_string()
    } else if full {
        let metrics: serde_json::Value = serde_json::from_str(
            &cdp_result(&wv, "Page.getLayoutMetrics", "{}".into(), None).await?,
        )
        .map_err(|e| format!("screenshot: {e}"))?;
        let size = &metrics["cssContentSize"];
        let w = size["width"].as_f64().unwrap_or(0.0).ceil();
        let h = size["height"].as_f64().unwrap_or(0.0).ceil().min(16384.0);
        serde_json::json!({
            "format": "png",
            "captureBeyondViewport": true,
            "clip": { "x": 0, "y": 0, "width": w, "height": h, "scale": 1 }
        })
        .to_string()
    } else {
        r#"{"format":"png"}"#.into()
    };
    let json = cdp_result(&wv, "Page.captureScreenshot", params, None).await?;
    let data = serde_json::from_str::<serde_json::Value>(&json)
        .ok()
        .and_then(|v| v["data"].as_str().map(str::to_owned))
        .ok_or("screenshot: no image data")?;
    let png = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("screenshot: {e}"))?;
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    // An agent's screenshots are working files, not something the user saved.
    let dir = if prefix == "agent" {
        crate::agent::agent_temp_dir()?
    } else {
        app.path().download_dir().map_err(|e| e.to_string())?
    };
    let path = dir.join(format!("zynlex-{prefix}-{millis}.png"));
    std::fs::write(&path, png).map_err(|e| format!("screenshot: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Replaces the clipboard with `items` (format, bytes). `navigator.clipboard` refuses while
/// the app's own document isn't focused, which is the case whenever a command runs from a
/// shortcut pressed inside a page.
fn set_clipboard(items: &[(u32, &[u8])]) -> Result<(), String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    // Another app (clipboard history, a password manager) can hold it for a moment.
    let mut tries = 0;
    while let Err(e) = unsafe { OpenClipboard(None) } {
        tries += 1;
        if tries == 10 {
            return Err(format!("clipboard busy: {e}"));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    unsafe {
        let result = (|| {
            EmptyClipboard()?;
            for (format, bytes) in items {
                let mem = GlobalAlloc(GMEM_MOVEABLE, bytes.len())?;
                let dst = GlobalLock(mem) as *mut u8;
                if dst.is_null() {
                    let _ = GlobalFree(Some(mem));
                    return Err(windows::core::Error::from_win32());
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), dst, bytes.len());
                let _ = GlobalUnlock(mem);
                // On success the clipboard owns the memory; on failure it's still ours.
                if let Err(e) = SetClipboardData(*format, Some(HANDLE(mem.0))) {
                    let _ = GlobalFree(Some(mem));
                    return Err(e);
                }
            }
            Ok(())
        })();
        let _ = CloseClipboard();
        result.map_err(|e| format!("clipboard: {e}"))
    }
}

/// Puts `text` on the clipboard.
#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    const CF_UNICODETEXT: u32 = 13;
    let wide: Vec<u8> = text
        .encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect();
    set_clipboard(&[(CF_UNICODETEXT, &wide)])
}

/// Puts the PNG at `path` on the clipboard as a picture: as "PNG", which browsers and chat
/// apps read, and as a bitmap for Paint, Word and the rest.
#[tauri::command]
pub async fn clipboard_write_image(path: String) -> Result<(), String> {
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    const CF_DIB: u32 = 8;
    let png = std::fs::read(&path).map_err(|e| format!("clipboard: {e}"))?;
    let dib = png_to_dib(&png)?;
    let png_format = unsafe { RegisterClipboardFormatW(windows::core::w!("PNG")) };
    set_clipboard(&[(png_format, &png), (CF_DIB, &dib)])
}

/// A PNG as a 24-bit CF_DIB: a BITMAPINFOHEADER, then BGR rows from the bottom up, each
/// padded to 4 bytes.
fn png_to_dib(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| format!("png: {e}"))?;
    let mut px = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut px)
        .map_err(|e| format!("png: {e}"))?;
    let n = info.color_type.samples();
    if n < 3 {
        return Err("png: not a colour picture".into());
    }
    let (w, h) = (info.width as usize, info.height as usize);
    let stride = (w * 3).next_multiple_of(4);
    let mut dib = Vec::with_capacity(40 + stride * h);
    dib.extend(40u32.to_le_bytes());
    dib.extend(info.width.to_le_bytes());
    dib.extend(info.height.to_le_bytes());
    dib.extend(1u16.to_le_bytes()); // planes
    dib.extend(24u16.to_le_bytes()); // bits per pixel
    dib.extend(0u32.to_le_bytes()); // BI_RGB
    dib.extend(((stride * h) as u32).to_le_bytes());
    dib.extend([0; 16]); // resolution and palette: unused
    for row in px[..info.buffer_size()].chunks_exact(info.line_size).rev() {
        for p in row.chunks_exact(n) {
            dib.extend([p[2], p[1], p[0]]);
        }
        dib.resize(dib.len() + stride - w * 3, 0);
    }
    Ok(dib)
}

/// Runs one of the user's snippets in the tab.
#[tauri::command]
pub async fn browser_run_script(
    app: AppHandle,
    tab_id: String,
    script: String,
) -> Result<(), String> {
    let wv = find_tab_webview(&app, &webview_label_for_tab(&tab_id)).ok_or("tab not found")?;
    wv.eval(&script).map_err(|e| e.to_string())
}

/// Throttles (or, with -1 throughput, un-throttles) the tab's network.
/// Stays on for the tab across navigations until changed.
#[tauri::command]
pub async fn browser_set_network_conditions(
    app: AppHandle,
    tab_id: String,
    conditions: serde_json::Value,
) -> Result<(), String> {
    let wv = find_tab_webview(&app, &webview_label_for_tab(&tab_id)).ok_or("tab not found")?;
    let params = conditions.to_string();
    with_core(&wv, "browser_set_network_conditions", move |core| {
        cdp(&core, "Network.emulateNetworkConditions", &params)
    })
}

/// Opens Chromium DevTools for the tab in its own window.
#[tauri::command]
pub async fn browser_open_devtools(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    if let Some(wv) = find_tab_webview(&app, &label) {
        wv.open_devtools();
    }
    Ok(())
}

/// Cache-bypassing reload (Ctrl+Shift+R).
///
/// Neither wry nor `ICoreWebView2::Reload()` offers an ignore-cache option, and
/// `location.reload(true)` has been a no-op in Chromium for years — so this goes
/// through the DevTools protocol (`CallDevToolsProtocolMethod`) instead.
/// Fire-and-forget: CDP reports completion, but there is nothing to report back.
#[tauri::command]
pub async fn browser_hard_reload(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    let wv = match find_tab_webview(&app, &label) {
        Some(wv) => wv,
        None => return Ok(()),
    };
    with_core(&wv, "browser_hard_reload", |core| {
        cdp(&core, "Page.reload", r#"{"ignoreCache":true}"#)
    })?;
    reload_viewport(&app, true)
}

#[tauri::command]
pub async fn browser_set_zoom(app: AppHandle, tab_id: String, factor: f64) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    if let Some(wv) = find_tab_webview(&app, &label) {
        wv.set_zoom(factor.clamp(0.25, 5.0))
            .map_err(|e| format!("browser_set_zoom failed: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_stop_loading(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    if let Some(wv) = find_tab_webview(&app, &label) {
        with_core(&wv, "browser_stop_loading", |core| unsafe {
            let _ = core.Stop();
        })?;
    }
    Ok(())
}

/// Open a downloaded file, or reveal it in the OS file manager.
#[tauri::command]
pub fn open_download(app: AppHandle, path: String, reveal: bool) -> Result<(), String> {
    let opener = app.opener();
    if reveal {
        opener.reveal_item_in_dir(&path).map_err(|e| e.to_string())
    } else {
        opener
            .open_path(&path, None::<&str>)
            .map_err(|e| e.to_string())
    }
}

// ─── Theme (apply to all webviews) ───────────────────────────────────

/// Colour scheme values, mirroring `COREWEBVIEW2_PREFERRED_COLOR_SCHEME`. Kept as
/// plain ints so `BrowserState` can hold the current one in an atomic.
pub const SCHEME_AUTO: i32 = 0;
pub const SCHEME_LIGHT: i32 = 1;
pub const SCHEME_DARK: i32 = 2;

/// Map the frontend's theme string onto one of the above. "system" must stay
/// auto rather than being resolved here — see `BrowserState::preferred_scheme`.
pub fn scheme_for_theme(theme: &str) -> i32 {
    match theme {
        "light" => SCHEME_LIGHT,
        "system" => SCHEME_AUTO,
        _ => SCHEME_DARK,
    }
}

/// Set a webview's preferred color scheme natively via WebView2's
/// `ICoreWebView2Profile::PreferredColorScheme`. This is what actually drives
/// the `prefers-color-scheme` media query that sites (Google, YouTube, …) use to
/// pick their theme. The old approach set `document.documentElement.style
/// .colorScheme` + a `<meta color-scheme>` via eval, which only affects UA
/// widget rendering — it never changed `prefers-color-scheme`, so pages stayed
/// dark regardless of the app theme.
pub fn apply_color_scheme(wv: &tauri::Webview, scheme: i32) {
    let _ = with_core(wv, "color-scheme", move |core| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME,
        };
        use windows_core::Interface;

        match core.cast::<ICoreWebView2_13>() {
            Ok(c13) => match c13.Profile() {
                Ok(profile) => {
                    let scheme = COREWEBVIEW2_PREFERRED_COLOR_SCHEME(scheme);
                    if let Err(e) = profile.SetPreferredColorScheme(scheme) {
                        zynlex_log!("[zynlex] SetPreferredColorScheme failed: {e:?}");
                    }
                }
                Err(e) => zynlex_log!("[zynlex] Profile() unavailable: {e:?}"),
            },
            Err(e) => zynlex_log!("[zynlex] ICoreWebView2_13 unavailable: {e:?}"),
        }
    });
}

#[tauri::command]
pub async fn browser_set_theme(app: AppHandle, theme: String) -> Result<(), String> {
    let scheme = scheme_for_theme(&theme);
    // Remember it so a tab created later adopts the current theme on creation.
    app.state::<BrowserState>()
        .preferred_scheme
        .store(scheme, Ordering::SeqCst);
    // Apply to ALL browser webviews. Collect labels from Tauri's registry *and*
    // our persistent handle map, then resolve each through find_tab_webview —
    // iterating the registry alone skipped any tab that only lives in the map,
    // which is the whole reason that map exists (Tauri #14843), and those tabs
    // silently kept the previous colour scheme.
    let mut labels: Vec<String> = app
        .webviews()
        .into_keys()
        .filter(|label| label.starts_with("browser-"))
        .collect();
    {
        let state = app.state::<BrowserState>();
        let guard = state.webviews.lock().unwrap_or_else(|e| e.into_inner());
        for label in guard.keys() {
            if label.starts_with("browser-") && !labels.contains(label) {
                labels.push(label.clone());
            }
        }
    }
    for label in labels {
        if let Some(wv) = find_tab_webview(&app, &label) {
            apply_color_scheme(&wv, scheme);
        }
    }
    Ok(())
}

// ─── Hide/Show (for overlays) ────────────────────────────────────────

#[tauri::command]
pub async fn browser_hide_tab(
    app: AppHandle,
    state: tauri::State<'_, BrowserState>,
    tab_id: String,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    zynlex_log!("[ZYNLEX-LIFECYCLE] browser_hide_tab — label={}", label);
    let wv = find_tab_webview(&app, &label);
    if let Some(wv) = wv {
        wv.hide().map_err(|e| format!("failed to hide tab: {e}"))?;
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_hide_tab — label={} hidden OK",
            label
        );
        // Clear active_tab_label if we just hid the tracked webview.
        // This prevents stale state where active_tab_label points to a
        // hidden webview — which causes orphan floating windows on restore.
        let mut active = state
            .active_tab_label
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if active.as_deref() == Some(&label) {
            *active = None;
        }
    } else {
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_hide_tab — label={} not found",
            label
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_show_tab(
    app: AppHandle,
    state: tauri::State<'_, crate::BrowserState>,
    tab_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);

    // Fullscreen is owned by one tab. Showing *that* tab means leaving its
    // bounds alone (the fullscreen handler owns them). Showing a *different*
    // tab means leaving fullscreen first — same as Chrome/Edge, where switching
    // tabs exits fullscreen — otherwise this returned early and the new tab
    // never appeared at all.
    if exit_fullscreen_unless(&app, &state, Some(&label)) {
        return Ok(());
    }

    zynlex_log!("[ZYNLEX-BOUNDS] browser_show_tab called — label={}", label);
    // Try Tauri's registry first, then fallback to our persistent handle map
    let wv = find_tab_webview(&app, &label);
    if let Some(wv) = wv {
        wv.set_position(Position::Logical(LogicalPosition::new(x, y)))
            .map_err(|e| format!("failed to set position: {e}"))?;
        // Recomposite nudge (see apply_active_child_bounds in lib.rs for the
        // same fix on the resize path): if this tab's bounds didn't change
        // while it was hidden — e.g. an absolutely-positioned overlay like
        // Settings that doesn't reflow the content area — this set_size is
        // byte-identical to the one already applied, and WebView2 suppresses
        // a same-size set_bounds. That's invisible on its own (a hidden
        // webview repaints fine from its existing surface once shown), but a
        // profile-wide change made while hidden — e.g. browser_set_theme's
        // SetPreferredColorScheme — leaves the surface stale, and the
        // suppressed set_size then means show() never repaints it. Forcing
        // height-1 then the real height is a one-line "always changed" bounds
        // update. Unconditional and flicker-free here, unlike the maximize
        // case: the webview is still hidden at this point (show() is next),
        // so nothing is ever composited at height-1.
        let _ = wv.set_size(Size::Logical(LogicalSize::new(
            width.max(1.0),
            (height - 1.0).max(1.0),
        )));
        wv.set_size(Size::Logical(LogicalSize::new(
            width.max(1.0),
            height.max(1.0),
        )))
        .map_err(|e| format!("failed to set size: {e}"))?;
        // Hide every other browser webview — authoritative, same as
        // browser_create_tab. Without this, `show` trusted the frontend to have
        // hidden the outgoing tab, so any missed or out-of-order hide left the
        // old page rendered over the new one ("tab switches, webview doesn't").
        // Hiding before show avoids a frame where both are visible.
        hide_all_browser_webviews_except(&app, &state, &label);
        wv.show().map_err(|e| format!("failed to show tab: {e}"))?;
        // browser_hide_tab clears active_tab_label when it hides the tracked
        // webview; the native resize path reads it to find the child to resize.
        *state
            .active_tab_label
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(label.clone());
        zynlex_log!(
            "[ZYNLEX-BOUNDS] browser_show_tab — restored active_tab_label to {}",
            label
        );
    } else {
        zynlex_log!(
            "[ZYNLEX-BOUNDS] browser_show_tab — webview NOT FOUND for label: {}",
            label
        );
    }
    Ok(())
}

// ─── User Agent ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn browser_set_user_agent(app: AppHandle, user_agent: String) -> Result<(), String> {
    let state = app.state::<BrowserState>();
    let ua = if user_agent.is_empty() {
        None
    } else {
        Some(user_agent)
    };
    *state.user_agent.lock().unwrap_or_else(|e| e.into_inner()) = ua;
    Ok(())
}

// ─── Memory Target ────────────────────────────────────────────────

/// Set the memory usage target level for a specific tab's webview.
/// Best-effort — silently no-ops on non-Windows or older WebView2 runtimes,
/// but logs which step failed so it's debuggable.
pub fn apply_memory_target(wv: &tauri::Webview, low: bool) {
    let _ = with_core(wv, "memory-target", move |core| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;

        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };

        match core.cast::<ICoreWebView2_19>() {
            Ok(core19) => {
                if let Err(e) = core19.SetMemoryUsageTargetLevel(level) {
                    zynlex_log!("[zynlex] SetMemoryUsageTargetLevel failed: {e:?}");
                }
            }
            Err(e) => zynlex_log!("[zynlex] ICoreWebView2_19 unavailable: {e:?}"),
        }
    });
}

/// `low: true` hints WebView2 to reduce memory usage for background tabs.
/// `low: false` resets to normal memory target for the active tab.
#[tauri::command]
pub async fn browser_set_memory_target(
    app: AppHandle,
    tab_id: String,
    low: bool,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    zynlex_log!(
        "[ZYNLEX-LIFECYCLE] browser_set_memory_target — label={} low={}",
        label,
        low
    );
    let wv = find_tab_webview(&app, &label).ok_or_else(|| {
        zynlex_log!(
            "[ZYNLEX-LIFECYCLE] browser_set_memory_target — label={} NOT FOUND",
            label
        );
        format!("no webview for tab {}", tab_id)
    })?;
    apply_memory_target(&wv, low);
    Ok(())
}

/// `ICoreWebView2_3::TrySuspend` on a hidden tab: freezes its scripts and timers
/// and trims its renderer's memory. WebView2 resumes it by itself when the
/// webview is shown again, so `browser_show_tab` needs no extra call. Skipped
/// while the page plays audio, which suspending would cut off.
#[tauri::command]
pub async fn browser_suspend_tab(app: AppHandle, tab_id: String) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    let wv =
        find_tab_webview(&app, &label).ok_or_else(|| format!("no webview for tab {}", tab_id))?;
    with_core(&wv, "suspend", |core| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_3, ICoreWebView2_8};
        use webview2_com::TrySuspendCompletedHandler;
        use windows_core::Interface;
        if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
            let mut playing = windows_core::BOOL(0);
            if c8.IsDocumentPlayingAudio(&mut playing).is_ok() && playing.as_bool() {
                return;
            }
        }
        let handler = TrySuspendCompletedHandler::create(Box::new(
            |r: windows_core::Result<()>, ok: bool| {
                zynlex_log!("[zynlex] TrySuspend: {r:?} suspended={ok}");
                Ok(())
            },
        ));
        match core.cast::<ICoreWebView2_3>() {
            Ok(c3) => {
                if let Err(e) = c3.TrySuspend(&handler) {
                    zynlex_log!("[zynlex] TrySuspend failed: {e:?}");
                }
            }
            Err(e) => zynlex_log!("[zynlex] ICoreWebView2_3 unavailable: {e:?}"),
        }
    })
}

/// Whether a tab's page is playing audio right now. The hidden-tab timer asks
/// before discarding a tab early under memory pressure: music in a background
/// tab must not stop because RAM ran short. No webview is "not playing"; a
/// webview that does not answer in time counts as playing, the safe side.
#[tauri::command]
pub async fn browser_is_playing_audio(app: AppHandle, tab_id: String) -> Result<bool, String> {
    let label = webview_label_for_tab(&tab_id);
    let Some(wv) = find_tab_webview(&app, &label) else {
        return Ok(false);
    };
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    with_core(&wv, "playing-audio", move |core| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows_core::Interface;
        let mut playing = windows_core::BOOL(0);
        let on = core
            .cast::<ICoreWebView2_8>()
            .is_ok_and(|c8| c8.IsDocumentPlayingAudio(&mut playing).is_ok() && playing.as_bool());
        let _ = tx.send(on);
    })?;
    Ok(tokio::time::timeout(std::time::Duration::from_secs(2), rx)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or(true))
}

// ─── Tab State Save/Restore ────────────────────────────────────────

/// Capture a tab's scroll position and form values.
///
/// Reads the result back through `ExecuteScript` (`eval_json`) rather than having
/// the page invoke a command with it — page-originated IPC is rejected for every
/// remote page, so the old `browser_tab_state_saved` callback never arrived and
/// the whole feature silently did nothing.
///
/// `Ok(None)` means the page had nothing to give (a blank tab, or a capture that
/// threw) — not an error worth surfacing.
#[tauri::command]
pub async fn browser_save_tab_state(
    app: AppHandle,
    tab_id: String,
) -> Result<Option<String>, String> {
    let label = webview_label_for_tab(&tab_id);
    let wv =
        find_tab_webview(&app, &label).ok_or_else(|| format!("no webview for tab {}", tab_id))?;
    let value = eval_json(
        &wv,
        include_str!("scripts/capture_tab_state.js").to_string(),
    )
    .await?;
    Ok(value.as_str().map(|s| s.to_string()))
}

/// Restore a tab's scroll position and form input values from a JSON string.
#[tauri::command]
pub async fn browser_restore_tab_state(
    app: AppHandle,
    tab_id: String,
    state_json: String,
) -> Result<(), String> {
    let label = webview_label_for_tab(&tab_id);
    let wv =
        find_tab_webview(&app, &label).ok_or_else(|| format!("no webview for tab {}", tab_id))?;

    // Parse and re-serialise instead of interpolating the caller's string into a
    // JS source template. The values inside came from a web page's form fields, and
    // this decides they are well-formed JSON before any of it becomes code.
    // serde_json's output is valid JS: JSON has been a strict subset since ES2019.
    let state: serde_json::Value =
        serde_json::from_str(&state_json).map_err(|e| format!("invalid tab state: {e}"))?;
    let state_json = state.to_string();

    let restore_script = format!(
        r#"(function() {{
            try {{
                var state = {state_json};
                if (state.scrollX || state.scrollY) {{
                    window.scrollTo(state.scrollX || 0, state.scrollY || 0);
                }}
                if (state.formState && state.formState.length > 0) {{
                    var inputs = document.querySelectorAll('input, textarea, select');
                    for (var j = 0; j < state.formState.length; j++) {{
                        var s = state.formState[j];
                        var el = inputs[s.i];
                        if (!el) continue;
                        if (s.type === 'checkbox' || s.type === 'radio') {{
                            el.checked = s.checked;
                        }} else if (s.tag === 'SELECT') {{
                            el.selectedIndex = s.selectedIndex;
                        }} else {{
                            el.value = s.value;
                        }}
                        el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                        el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                    }}
                }}
            }} catch(e) {{
                console.warn('[zynlex] restore state failed:', e);
            }}
        }})()"#
    );

    wv.eval(&restore_script)
        .map_err(|e| format!("browser_restore_tab_state eval failed: {}", e))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{may_navigate, needs_own_window, png_to_dib};

    #[test]
    fn a_png_becomes_a_bottom_up_bgr_bitmap() {
        // 1 wide, 2 tall: red above blue, with alpha.
        let mut png = Vec::new();
        let mut enc = png::Encoder::new(&mut png, 1, 2);
        enc.set_color(png::ColorType::Rgba);
        enc.write_header()
            .unwrap()
            .write_image_data(&[255, 0, 0, 255, 0, 0, 255, 255])
            .unwrap();
        let dib = png_to_dib(&png).unwrap();
        assert_eq!(dib.len(), 40 + 2 * 4);
        assert_eq!(&dib[40..], [255, 0, 0, 0, 0, 0, 255, 0]);
        assert!(png_to_dib(b"not a png").is_err());
    }

    fn url(s: &str) -> url::Url {
        s.parse().unwrap()
    }

    #[test]
    fn tabs_never_load_the_apps_own_origin() {
        assert!(!may_navigate(&url("http://tauri.localhost/index.html")));
        assert!(!may_navigate(&url("tauri://localhost")));
        assert!(!may_navigate(&url("about:blank")));
        for ok in [
            "http://localhost:5173/",
            "https://a.dev",
            "file:///C:/a.html",
            "mailto:a@b.c",
        ] {
            assert!(may_navigate(&url(ok)), "{ok}");
        }
    }

    #[test]
    fn sign_in_popups_get_a_window_and_links_a_tab() {
        assert!(!needs_own_window(&url("https://a.dev/docs"), false));
        assert!(needs_own_window(
            &url("https://accounts.google.com/o"),
            true
        ));
        assert!(needs_own_window(&url("about:blank"), false));
        assert!(needs_own_window(
            &url("blob:http://localhost:3000/1"),
            false
        ));
    }
}
