//! Ad and tracker blocking: EasyList and EasyPrivacy, matched by our own engine
//! (filter_engine.rs), asked by the WebResourceRequested handler in net.rs.
//!
//! On until the user turns it off, but never by itself for local servers
//! or the user's environments: the lists also match paths like
//! `/api/analytics/events`, which there is the app being built. Turning a site
//! on by hand still works, to see it the way visitors with a blocker do.
//!
//! The lists are downloaded on first start, not shipped (EasyList is GPL/CC BY-SA),
//! and kept as they came: reading them takes about 40 ms.

use crate::filter_engine::{self as filters, Engine, Kinds};
use crate::zynlex_log;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const LISTS: [&str; 2] = ["easylist.txt", "easyprivacy.txt"];
/// Tried in order, with how long each may take. easylist.to can crawl at a few
/// KB/s for hours; the second is Adblock Plus's copy of the same lists.
const HOSTS: [(&str, Duration); 2] = [
    ("https://easylist.to/easylist/", Duration::from_secs(20)),
    (
        "https://easylist-downloads.adblockplus.org/",
        Duration::from_secs(120),
    ),
];
/// The lists' own "Expires" header.
const MAX_AGE: Duration = Duration::from_secs(4 * 24 * 60 * 60);

#[derive(Default)]
struct Config {
    /// Block on every site that isn't local.
    all: bool,
    /// Per-site answers (host with port), over `all` and the local rule.
    sites: HashMap<String, bool>,
}

static CONFIG: RwLock<Option<Config>> = RwLock::new(None);
/// Loaded only while blocking is on somewhere.
static ENGINE: RwLock<Option<Engine>> = RwLock::new(None);
/// One load or download at a time.
static LOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static DOWNLOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

impl Config {
    fn in_use(&self) -> bool {
        self.all || self.sites.values().any(|on| *on)
    }

    fn blocks_on(&self, page: &url::Url) -> bool {
        let Some(host) = page.host_str() else {
            return false;
        };
        let key = match page.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_string(),
        };
        match self.sites.get(&key) {
            Some(on) => *on,
            None => self.all && !is_local(page),
        }
    }
}

/// Keep in step with `isLocalSite` in src/lib/adblock.ts.
fn is_local(page: &url::Url) -> bool {
    match page.host() {
        Some(url::Host::Domain(d)) => {
            !d.contains('.')
                || [".localhost", ".local", ".test"]
                    .iter()
                    .any(|s| d.ends_with(s))
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => true,
    }
}

/// The engine's name for net.rs's resource types.
pub(super) fn kind_of(resource_type: &str) -> Kinds {
    match resource_type {
        "script" => filters::SCRIPT,
        "image" => filters::IMAGE,
        "stylesheet" => filters::STYLESHEET,
        "font" => filters::FONT,
        "media" => filters::MEDIA,
        "xhr" | "fetch" | "eventsource" => filters::XHR,
        "ping" => filters::PING,
        "websocket" => filters::WEBSOCKET,
        _ => filters::OTHER,
    }
}

/// Whether the request a page makes should be blocked.
pub(super) fn should_block(uri: &str, page: &str, kind: Kinds) -> bool {
    let Ok(config) = CONFIG.read() else {
        return false;
    };
    let Some(config) = config.as_ref().filter(|c| c.in_use()) else {
        return false;
    };
    let (Ok(uri), Ok(page)) = (url::Url::parse(uri), url::Url::parse(page)) else {
        return false;
    };
    config.blocks_on(&page)
        && ENGINE
            .read()
            .is_ok_and(|e| e.as_ref().is_some_and(|e| e.blocks(&uri, &page, kind)))
}

fn lists_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("adblock-lists.txt"))
}

/// A login page of the network in between isn't one, nor is a file cut to nothing.
fn is_list(text: &str) -> bool {
    text.starts_with("[Adblock")
}

async fn fetch_list(client: &reqwest::Client, name: &str) -> Result<String, String> {
    let mut error = String::new();
    for (host, limit) in HOSTS {
        let got = async {
            let response = client.get(format!("{host}{name}")).timeout(limit);
            response.send().await?.error_for_status()?.text().await
        };
        match got.await {
            Ok(text) if is_list(&text) => return Ok(text),
            Ok(_) => error = format!("{host}{name} didn't return a filter list"),
            Err(e) => error = format!("Couldn't download {host}{name}: {e}"),
        }
        zynlex_log!("[zynlex] {error}");
    }
    Err(error)
}

async fn download(path: PathBuf) -> Result<(), String> {
    let _one = DOWNLOADING.lock().await;
    let client = reqwest::Client::builder()
        .https_only(true)
        .build()
        .map_err(|e| e.to_string())?;
    let (ads, trackers) =
        tokio::try_join!(fetch_list(&client, LISTS[0]), fetch_list(&client, LISTS[1]))?;
    let lists = format!("{ads}\n{trackers}\n");
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let part = path.with_extension("part");
        if let Err(e) = std::fs::write(&part, &lists).and_then(|()| std::fs::rename(&part, &path)) {
            zynlex_log!("[zynlex] filter lists not saved: {e}");
        }
        install(Engine::new([lists.as_str()]));
    })
    .await
    .map_err(|e| e.to_string())
}

/// Unless blocking was turned off while it loaded.
fn install(engine: Engine) {
    let wanted = CONFIG
        .read()
        .is_ok_and(|c| c.as_ref().is_some_and(Config::in_use));
    if let (true, Ok(mut slot)) = (wanted, ENGINE.write()) {
        *slot = Some(engine);
    }
}

async fn ensure_engine(app: &AppHandle) -> Result<(), String> {
    let _one = LOADING.lock().await;
    let path = lists_path(app)?;
    if ENGINE.read().is_ok_and(|e| e.is_none()) {
        let Some(lists) = std::fs::read_to_string(&path).ok().filter(|l| is_list(l)) else {
            return download(path).await;
        };
        tauri::async_runtime::spawn_blocking(move || install(Engine::new([lists.as_str()])))
            .await
            .map_err(|e| e.to_string())?;
    }
    let fresh = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .is_ok_and(|t| t.elapsed().is_ok_and(|age| age < MAX_AGE));
    if !fresh {
        // Checked at start and hourly (keepAdblockInSync). The old ones serve meanwhile.
        tauri::async_runtime::spawn(async move {
            if let Err(e) = download(path).await {
                zynlex_log!("[zynlex] filter lists not updated: {e}");
            }
        });
    }
    Ok(())
}

/// Resolves once blocking is in effect; an error means the lists aren't there.
#[tauri::command]
pub async fn browser_set_adblock(
    app: AppHandle,
    all: bool,
    sites: HashMap<String, bool>,
) -> Result<(), String> {
    let config = Config { all, sites };
    let in_use = config.in_use();
    *CONFIG.write().map_err(|e| e.to_string())? = Some(config);
    if in_use {
        return ensure_engine(&app).await;
    }
    *ENGINE.write().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(config: &Config, page: &str) -> bool {
        config.blocks_on(&url::Url::parse(page).unwrap())
    }

    #[test]
    fn local_sites_stay_off_unless_turned_on() {
        let mut c = Config {
            all: true,
            ..Default::default()
        };
        assert!(on(&c, "https://news.example.com/a"));
        for local in [
            "http://localhost:5173/",
            "http://app.localhost/",
            "http://127.0.0.1:3000/",
            "http://192.168.1.4:3000/",
            "http://[::1]:3000/",
            "http://myapp.test/",
            "about:blank",
        ] {
            assert!(!on(&c, local), "{local}");
        }
        c.sites.insert("localhost:5173".into(), true);
        c.sites.insert("news.example.com".into(), false);
        assert!(on(&c, "http://localhost:5173/x"));
        assert!(!on(&c, "http://localhost:3000/"));
        assert!(!on(&c, "https://news.example.com/a"));
        c.all = false;
        assert!(c.in_use() && !on(&c, "https://other.example.com/"));
    }
}
