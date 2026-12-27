use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// Total time for a request, including reading the body. Without this the panel
/// hangs forever on a server that accepts the connection and never replies —
/// there is no cancel button, so the only way out was restarting the app.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Cap on the response body held in memory. An API tester gets pointed at file
/// downloads and streaming endpoints by accident; without a cap that is an OOM.
const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;

/// One shared client, built once. `Client::new()` per request meant no connection
/// pooling and a fresh TLS setup on every send.
///
/// A second one for this machine takes a self-signed certificate, which is what
/// an https dev server has. It follows no redirect that leaves the machine.
fn client(local: bool) -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    static LOCAL: OnceLock<reqwest::Client> = OnceLock::new();
    let cell = if local { &LOCAL } else { &CLIENT };
    cell.get_or_init(|| {
        let mut builder = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT);
        if local {
            builder = builder.danger_accept_invalid_certs(true).redirect(
                reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() < 10 && is_local(attempt.url()) {
                        attempt.follow()
                    } else {
                        attempt.stop()
                    }
                }),
            );
        }
        builder
            .build()
            .expect("reqwest client with rustls should always build")
    })
}

fn is_local(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    host == "localhost"
        || host.ends_with(".localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The API Tester panel used to call the main window's `fetch()`, which is
/// bound by the app's own CSP (`connect-src ... http://localhost:*`) and by
/// CORS — so it could only ever reach local dev servers. Routing the request
/// through Rust bypasses both: this is a real HTTP client, not a webview.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiFetchRequest {
    pub method: String,
    pub url: String,
    /// A list, not a map, so a header can be sent more than once.
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiFetchResponse {
    pub status: u16,
    pub status_text: String,
    /// A list, not a map: repeated headers are the point. `Set-Cookie` arrives
    /// once per cookie and a map would show only the last one.
    pub headers: Vec<(String, String)>,
    /// Empty when `binary` is true — there is nothing useful to show as text.
    pub body: String,
    /// The response was not valid UTF-8. `byte_length` still reports its size.
    pub binary: bool,
    /// The body hit `MAX_BODY_BYTES` and what is here is the leading slice.
    pub truncated: bool,
    /// Bytes actually received (after truncation), not the length of `body`.
    pub byte_length: u64,
    pub duration_ms: u64,
}

fn describe(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        format!("Request timed out after {}s", REQUEST_TIMEOUT.as_secs())
    } else {
        // reqwest's own words are "error sending request"; why is in its sources
        // (connection refused, unknown host, a bad certificate).
        let mut why: &dyn std::error::Error = e;
        while let Some(source) = why.source() {
            why = source;
        }
        match why.to_string() {
            s if s == e.to_string() => s,
            s => format!("{e}: {s}"),
        }
    }
}

#[tauri::command]
pub async fn api_fetch(req: ApiFetchRequest) -> Result<ApiFetchResponse, String> {
    let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| e.to_string())?;
    let url: reqwest::Url = req.url.parse().map_err(|e| format!("{}: {e}", req.url))?;
    let mut builder = client(is_local(&url)).request(method, url);
    for (k, v) in &req.headers {
        builder = builder.header(k, v);
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }

    let started = Instant::now();
    let mut resp = builder.send().await.map_err(|e| describe(&e))?;

    let status = resp.status().as_u16();
    let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
    let headers: Vec<(String, String)> = resp
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();

    // Streamed rather than `resp.text()`, so the cap applies to what is read
    // instead of to what has already been buffered.
    // Read before the body is consumed. The body is capped below, so when it is
    // cut this is the only record of the real size (no decompression is enabled,
    // so it counts the same bytes we read).
    let content_length = resp.content_length();
    let mut bytes: Vec<u8> = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = resp.chunk().await.map_err(|e| describe(&e))? {
        if bytes.len() + chunk.len() > MAX_BODY_BYTES {
            bytes.extend_from_slice(&chunk[..MAX_BODY_BYTES - bytes.len()]);
            truncated = true;
            break;
        }
        bytes.extend_from_slice(&chunk);
    }

    // Measured after the body, not after the headers: a response that takes ten
    // seconds to stream is not a fast response.
    let duration_ms = started.elapsed().as_millis() as u64;
    let byte_length = match content_length {
        Some(n) if truncated => n,
        _ => bytes.len() as u64,
    };

    let (body, binary) = match String::from_utf8(bytes) {
        Ok(s) => (s, false),
        Err(e) => {
            let valid_up_to = e.utf8_error().valid_up_to();
            let bytes = e.into_bytes();
            // Truncation can cut a multi-byte character in half. That is a text
            // body missing its last character, not a binary one — but only if the
            // invalid bytes are at the very end. Anything that goes bad earlier is
            // genuinely not text.
            if truncated && bytes.len() - valid_up_to <= 3 {
                (String::from_utf8_lossy(&bytes).into_owned(), false)
            } else {
                (String::new(), true)
            }
        }
    };

    Ok(ApiFetchResponse {
        status,
        status_text,
        headers,
        body,
        binary,
        truncated,
        byte_length,
        duration_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::is_local;

    #[test]
    fn only_this_machine_skips_the_certificate_check() {
        for u in [
            "https://localhost:3000",
            "https://127.0.0.1",
            "https://[::1]:8443",
            "https://a.localhost",
        ] {
            assert!(is_local(&u.parse().unwrap()), "{u}");
        }
        for u in [
            "https://example.com",
            "https://127.evil.com",
            "https://localhost.evil.com",
            "https://192.168.1.4",
        ] {
            assert!(!is_local(&u.parse().unwrap()), "{u}");
        }
    }
}
