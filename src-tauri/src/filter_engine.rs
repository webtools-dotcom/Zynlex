//! ZYNLEX's own ad-filter engine: decides whether a request matches a filter
//! list in the Adblock Plus syntax (EasyList, EasyPrivacy). Written from the
//! syntax's public documentation, not from another blocker's code.
//!
//! Nine rules in ten are `||host^`: "this domain and what's under it". Those
//! are kept as hashes in one sorted table and answered by looking up the
//! request's host and each parent of it. The rest are filed under one word that
//! any URL they match must contain (the rarest one in the list), so a request
//! is only compared with the few rules filed under its own words.
//!
//! Rules with an option it doesn't know are left out, never guessed at.

use std::collections::HashMap;
use url::{Position, Url};

pub type Kinds = u16;
pub const SCRIPT: Kinds = 1;
pub const IMAGE: Kinds = 1 << 1;
pub const STYLESHEET: Kinds = 1 << 2;
pub const FONT: Kinds = 1 << 3;
pub const MEDIA: Kinds = 1 << 4;
pub const XHR: Kinds = 1 << 5;
pub const PING: Kinds = 1 << 6;
pub const WEBSOCKET: Kinds = 1 << 7;
pub const SUBDOCUMENT: Kinds = 1 << 8;
pub const OBJECT: Kinds = 1 << 9;
pub const OTHER: Kinds = 1 << 10;
/// What a rule without a type covers. Popups and whole pages must be named.
const ANY: Kinds = (1 << 11) - 1;
pub const POPUP: Kinds = 1 << 11;
/// In an exception: the page itself, and so everything on it.
const PAGE: Kinds = 1 << 12;
const FIRST_PARTY: Kinds = 1 << 13;
const THIRD_PARTY: Kinds = 1 << 14;
const EITHER_PARTY: Kinds = FIRST_PARTY | THIRD_PARTY;

/// A table of (hash, value), sorted so one hash's values sit together.
#[derive(Default)]
struct Table<T>(Vec<(u64, T)>);

impl<T: Copy> Table<T> {
    fn new(mut rows: Vec<(u64, T)>) -> Self {
        rows.sort_by_key(|r| r.0);
        rows.shrink_to_fit();
        Table(rows)
    }

    fn get(&self, hash: u64) -> impl Iterator<Item = T> + '_ {
        let from = self.0.partition_point(|r| r.0 < hash);
        self.0[from..]
            .iter()
            .take_while(move |r| r.0 == hash)
            .map(|r| r.1)
    }
}

enum Pattern {
    /// Matches every URL; the options narrow it.
    Any,
    /// `*` and `^` as in the list; the anchors are the flags in `Rule`.
    Text(Box<str>),
    Regex(Box<regex::bytes::Regex>),
}

struct Rule {
    pattern: Pattern,
    /// `||`: starts at the host or at one of its parent domains.
    at_host: bool,
    /// `|` in front, `|` at the end.
    at_start: bool,
    at_end: bool,
    match_case: bool,
    /// Resource types and parties, as bits.
    applies: Kinds,
    /// `domain=`: page domains it is limited to (true) or not used on (false).
    domains: Box<[(u64, bool)]>,
}

/// The block rules, the exceptions, or the `$important` block rules.
#[derive(Default)]
struct RuleSet {
    hosts: Table<Kinds>,
    rules: Vec<Rule>,
    /// Into `rules`, by a word of the URL or, for a rule without a usable
    /// word, by a page domain it is limited to.
    by_word: Table<u32>,
    by_page: Table<u32>,
    /// Neither: compared with every request.
    rest: Vec<u32>,
}

#[derive(Default)]
pub struct Engine {
    block: RuleSet,
    important: RuleSet,
    allow: RuleSet,
}

fn hash(bytes: &[u8]) -> u64 {
    // FNV-1a
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3)
    })
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'%'
}

/// `^`: anything but a letter, a digit or one of `_-.%`.
fn is_separator(b: u8) -> bool {
    !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'%'))
}

/// `a.b.com`, `b.com`, `com`.
fn parents(host: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(host), |h| h.split_once('.').map(|(_, rest)| rest))
}

/// The part of a host its owner registered: `shop.co.uk` of `a.shop.co.uk`.
fn registered(host: &str) -> &str {
    if host.parse::<std::net::Ipv4Addr>().is_ok() {
        return host;
    }
    psl::domain_str(host).unwrap_or(host)
}

// ─── Reading a list ───────────────────────────────────────────────

enum Side {
    Block,
    Important,
    Allow,
}

fn kind_named(name: &str) -> Option<Kinds> {
    Some(match name {
        "script" => SCRIPT,
        "image" => IMAGE,
        "stylesheet" | "css" => STYLESHEET,
        "font" => FONT,
        "media" => MEDIA,
        "xmlhttprequest" | "xhr" => XHR,
        "ping" | "beacon" => PING,
        "websocket" => WEBSOCKET,
        "subdocument" | "frame" => SUBDOCUMENT,
        "object" => OBJECT,
        "other" => OTHER,
        "popup" => POPUP,
        "document" | "doc" => PAGE,
        _ => return None,
    })
}

/// Splits `pattern$options`. A `$` that isn't followed by an option name
/// belongs to the pattern.
fn split_options(line: &str) -> (&str, &str) {
    let cut = if line.len() > 1 && line.starts_with('/') {
        match line.rfind("/$") {
            Some(i) if i > 0 => Some(i + 1),
            _ if line.ends_with('/') => None,
            _ => line.rfind('$'),
        }
    } else {
        line.rfind('$')
    };
    match cut {
        Some(i)
            if line[i + 1..].starts_with(|c: char| {
                c == '~' || c.is_ascii_lowercase() || c == '1' || c == '3'
            }) =>
        {
            (&line[..i], &line[i + 1..])
        }
        _ => (line, ""),
    }
}

/// One network rule, or `None` for one this engine can't honour.
fn parse(line: &str) -> Option<(Side, Rule)> {
    let (line, allow) = match line.strip_prefix("@@") {
        Some(rest) => (rest, true),
        None => (line, false),
    };
    let (mut text, options) = split_options(line);

    let (mut only, mut not, mut party) = (0, 0, EITHER_PARTY);
    let (mut important, mut match_case) = (false, false);
    let mut domains = Vec::new();
    for option in options.split(',').filter(|o| !o.is_empty()) {
        let (name, value) = option.split_once('=').unwrap_or((option, ""));
        let (name, inverted) = match name.strip_prefix('~') {
            Some(name) => (name, true),
            None => (name, false),
        };
        match name {
            "third-party" | "3p" if inverted => party = FIRST_PARTY,
            "third-party" | "3p" => party = THIRD_PARTY,
            "first-party" | "1p" if inverted => party = THIRD_PARTY,
            "first-party" | "1p" => party = FIRST_PARTY,
            "important" => important = true,
            "match-case" => match_case = true,
            "domain" | "from" => {
                for d in value.split('|') {
                    let (d, included) = match d.strip_prefix('~') {
                        Some(d) => (d, false),
                        None => (d, true),
                    };
                    if d.is_empty() || d.starts_with('/') {
                        return None;
                    }
                    domains.push((hash(ascii_host(d)?.as_bytes()), included));
                }
            }
            // Asks for a stand-in file: without one, blocking is what's left.
            "redirect" | "rewrite" if !allow => {}
            _ => {
                let kind = kind_named(name)?;
                if inverted {
                    not |= kind;
                } else {
                    only |= kind;
                }
            }
        }
    }
    let kinds = if only == 0 { ANY } else { only } & !not;
    // `$document` on a block rule stops a page the user asked for: not here.
    let kinds = if allow { kinds } else { kinds & !PAGE };
    if kinds == 0 {
        return None;
    }

    let mut rule = Rule {
        pattern: Pattern::Any,
        at_host: false,
        at_start: false,
        at_end: false,
        match_case,
        applies: kinds | party,
        domains: domains.into(),
    };
    if text.len() > 2 && text.starts_with('/') && text.ends_with('/') {
        // Look-around isn't in the regex crate; such a rule is left out.
        let regex = regex::bytes::RegexBuilder::new(&text[1..text.len() - 1].replace("\\/", "/"))
            .case_insensitive(!match_case)
            .unicode(false)
            .size_limit(1 << 20)
            .build();
        rule.pattern = Pattern::Regex(Box::new(regex.ok()?));
    } else {
        if let Some(rest) = text.strip_prefix("||") {
            (rule.at_host, text) = (true, rest);
        } else if let Some(rest) = text.strip_prefix('|') {
            (rule.at_start, text) = (true, rest);
        }
        if let Some(rest) = text.strip_suffix('|') {
            (rule.at_end, text) = (true, rest);
        }
        // A `*` at an end undoes the anchor there.
        if text.starts_with('*') {
            (rule.at_host, rule.at_start) = (false, false);
        }
        if text.ends_with('*') {
            rule.at_end = false;
        }
        let text = text.trim_matches('*');
        if !text.is_empty() {
            let mut text = text.to_string();
            if !text.is_ascii() {
                // Only a host can be written another way (punycode).
                let end = text.find(['/', '^', '*']).unwrap_or(text.len());
                let host = ascii_host(&text[..end]).filter(|_| rule.at_host)?;
                text.replace_range(..end, &host);
                if !text.is_ascii() {
                    return None;
                }
            }
            if !match_case {
                text.make_ascii_lowercase();
            }
            rule.pattern = Pattern::Text(text.into());
        }
    }
    let side = match (allow, important) {
        (true, _) => Side::Allow,
        (false, true) => Side::Important,
        (false, false) => Side::Block,
    };
    Some((side, rule))
}

/// Lower case, and punycode for a name that needs it. `google.*` stays.
fn ascii_host(host: &str) -> Option<String> {
    if host.is_ascii() {
        return Some(host.to_ascii_lowercase());
    }
    match url::Host::parse(host).ok()? {
        url::Host::Domain(d) => Some(d),
        _ => None,
    }
}

impl Rule {
    /// The host of a plain `||host^` without `domain=`.
    fn plain_host(&self) -> Option<&str> {
        let Pattern::Text(text) = &self.pattern else {
            return None;
        };
        let host = text.strip_suffix('^')?;
        (self.at_host
            && !self.at_end
            && self.domains.is_empty()
            && !host.bytes().any(|b| is_separator(b) || b == b'%'))
        .then_some(host)
    }

    /// Words every matching URL contains whole: those with a visible edge on
    /// both sides, since `/ad` also matches `/adverts`.
    fn words(&self) -> Vec<u64> {
        let Pattern::Text(text) = &self.pattern else {
            return Vec::new();
        };
        let text = text.as_bytes();
        let mut words = Vec::new();
        let mut i = 0;
        while i < text.len() {
            if !is_word(text[i]) {
                i += 1;
                continue;
            }
            let start = i;
            while i < text.len() && is_word(text[i]) {
                i += 1;
            }
            let left = if start == 0 {
                self.at_host || self.at_start
            } else {
                text[start - 1] != b'*'
            };
            let right = if i == text.len() {
                self.at_end
            } else {
                text[i] != b'*'
            };
            if left && right {
                words.push(hash(&text[start..i].to_ascii_lowercase()));
            }
        }
        words
    }
}

impl RuleSet {
    fn new(all: Vec<Rule>) -> Self {
        let mut hosts = Vec::new();
        let mut rules = Vec::new();
        for rule in all {
            match rule.plain_host() {
                Some(host) => hosts.push((hash(host.as_bytes()), rule.applies)),
                None => rules.push(rule),
            }
        }
        let words: Vec<_> = rules.iter().map(Rule::words).collect();
        let mut seen: HashMap<u64, u32> = HashMap::new();
        // Too common in URLs to be worth filing under, however rare in the list.
        for common in ["http", "https", "www", "com", "net", "org", "js", "html"] {
            seen.insert(hash(common.as_bytes()), u32::MAX / 2);
        }
        for word in words.iter().flatten() {
            *seen.entry(*word).or_default() += 1;
        }
        let (mut by_word, mut by_page, mut rest) = (Vec::new(), Vec::new(), Vec::new());
        for (i, (rule, words)) in rules.iter().zip(&words).enumerate() {
            let i = i as u32;
            if let Some(rarest) = words.iter().min_by_key(|w| seen[w]) {
                by_word.push((*rarest, i));
            } else if rule.domains.iter().any(|(_, included)| *included) {
                let included = rule.domains.iter().filter(|d| d.1);
                by_page.extend(included.map(|(domain, _)| (*domain, i)));
            } else {
                rest.push(i);
            }
        }
        hosts.sort_unstable();
        hosts.dedup();
        RuleSet {
            hosts: Table::new(hosts),
            rules,
            by_word: Table::new(by_word),
            by_page: Table::new(by_page),
            rest,
        }
    }
}

// ─── Matching a request ───────────────────────────────────────────

struct Page {
    /// Hashes of its host and that host's parents, nearest first, each
    /// followed by its `name.*` form where it has one.
    domains: Vec<u64>,
    registered: String,
}

impl Page {
    fn new(url: &Url) -> Self {
        let host = url.host_str().unwrap_or_default();
        let registered = registered(host);
        let suffix = registered.split_once('.').map(|(_, suffix)| suffix);
        let mut domains = Vec::new();
        for name in parents(host) {
            domains.push(hash(name.as_bytes()));
            let stem = suffix.and_then(|s| name.strip_suffix(s));
            if let Some(stem) = stem.filter(|s| s.ends_with('.')) {
                domains.push(hash(format!("{stem}*").as_bytes()));
            }
        }
        Page {
            domains,
            registered: registered.to_string(),
        }
    }
}

struct Request<'a> {
    url: &'a str,
    lower: String,
    /// Where the host starts and ends in the URL.
    host: std::ops::Range<usize>,
    words: Vec<u64>,
    /// One type and one party.
    is: Kinds,
    page: &'a Page,
}

impl<'a> Request<'a> {
    fn new(url: &'a Url, page: &'a Page, kind: Kinds) -> Self {
        let text = &url[..Position::AfterQuery];
        let host = url[..Position::BeforeHost].len()..url[..Position::AfterHost].len();
        let lower = text.to_ascii_lowercase();
        let mut words: Vec<u64> = lower
            .as_bytes()
            .split(|b| !is_word(*b))
            .filter(|w| !w.is_empty())
            .map(hash)
            .collect();
        words.sort_unstable();
        words.dedup();
        let party = if registered(&lower[host.clone()]) == page.registered {
            FIRST_PARTY
        } else {
            THIRD_PARTY
        };
        Request {
            url: text,
            lower,
            host,
            words,
            is: kind | party,
            page,
        }
    }
}

/// Where `part` (which may hold `^`) ends if it starts at `at`. A final `^`
/// also matches the end of the URL.
fn part_at(url: &[u8], at: usize, part: &[u8]) -> Option<usize> {
    for (i, p) in part.iter().enumerate() {
        match url.get(at + i) {
            Some(u) if p == u || (*p == b'^' && is_separator(*u)) => {}
            None if *p == b'^' && i + 1 == part.len() => return Some(at + i),
            _ => return None,
        }
    }
    Some(at + part.len())
}

fn text_matches(rule: &Rule, text: &str, url: &[u8], from: usize, anchored: bool) -> bool {
    let mut at = from;
    let mut parts = text.split('*').map(str::as_bytes).peekable();
    let mut first = anchored;
    while let Some(part) = parts.next() {
        let last = parts.peek().is_none();
        if last && rule.at_end {
            // Its end is known, so its start is; a final `^` may take no room.
            let starts = [
                url.len().checked_sub(part.len()),
                (url.len() + 1).checked_sub(part.len()),
            ];
            return starts.into_iter().flatten().any(|start| {
                (if first { start == at } else { start >= at })
                    && part_at(url, start, part) == Some(url.len())
            });
        }
        let end = if first {
            part_at(url, at, part)
        } else {
            (at..=url.len()).find_map(|i| part_at(url, i, part))
        };
        match end {
            Some(end) => at = end,
            None => return false,
        }
        first = false;
    }
    true
}

impl Rule {
    fn matches(&self, r: &Request) -> bool {
        self.applies & r.is == r.is && self.on_page(r.page) && self.matches_url(r)
    }

    /// The nearest domain named decides; if none is, whether any had to be.
    fn on_page(&self, page: &Page) -> bool {
        if self.domains.is_empty() {
            return true;
        }
        for domain in &page.domains {
            if let Some((_, included)) = self.domains.iter().find(|d| d.0 == *domain) {
                return *included;
            }
        }
        self.domains.iter().all(|(_, included)| !included)
    }

    fn matches_url(&self, r: &Request) -> bool {
        let url = if self.match_case { r.url } else { &r.lower };
        let text = match &self.pattern {
            Pattern::Any => return true,
            Pattern::Regex(regex) => return regex.is_match(r.url.as_bytes()),
            Pattern::Text(text) => text,
        };
        let url = url.as_bytes();
        if !self.at_host {
            return text_matches(self, text, url, 0, self.at_start);
        }
        r.host.clone().any(|i| {
            (i == r.host.start || url[i - 1] == b'.') && text_matches(self, text, url, i, true)
        })
    }
}

impl RuleSet {
    fn matches(&self, r: &Request) -> bool {
        let covers = |applies: Kinds| applies & r.is == r.is;
        if parents(&r.lower[r.host.clone()])
            .any(|name| self.hosts.get(hash(name.as_bytes())).any(covers))
        {
            return true;
        }
        let hit = |i: u32| self.rules[i as usize].matches(r);
        r.words.iter().any(|w| self.by_word.get(*w).any(hit))
            || r.page.domains.iter().any(|d| self.by_page.get(*d).any(hit))
            || self.rest.iter().any(|i| hit(*i))
    }
}

impl Engine {
    pub fn new<'a>(lists: impl IntoIterator<Item = &'a str>) -> Self {
        let lines: Vec<&str> = lists
            .into_iter()
            .flat_map(str::lines)
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with(['!', '[']) && !is_cosmetic(l))
            .collect();
        // `$badfilter` takes back the rule written the same way without it.
        let taken_back: Vec<String> = lines
            .iter()
            .filter(|l| l.contains("badfilter"))
            .map(|l| {
                let (pattern, options) = split_options(l);
                let left: Vec<_> = options.split(',').filter(|o| *o != "badfilter").collect();
                match left.join(",") {
                    options if options.is_empty() => pattern.to_string(),
                    options => format!("{pattern}${options}"),
                }
            })
            .collect();
        let (mut block, mut important, mut allow) = (Vec::new(), Vec::new(), Vec::new());
        for line in lines {
            if taken_back.iter().any(|t| t == line) {
                continue;
            }
            match parse(line) {
                Some((Side::Block, rule)) => block.push(rule),
                Some((Side::Important, rule)) => important.push(rule),
                Some((Side::Allow, rule)) => allow.push(rule),
                None => {}
            }
        }
        Engine {
            block: RuleSet::new(block),
            important: RuleSet::new(important),
            allow: RuleSet::new(allow),
        }
    }

    /// Whether `url`, requested by `page` as `kind`, is an ad or tracker.
    pub fn blocks(&self, url: &Url, page: &Url, kind: Kinds) -> bool {
        if url.host_str().is_none() {
            return false;
        }
        let from = Page::new(page);
        let request = Request::new(url, &from, kind);
        if self.important.matches(&request) {
            return true;
        }
        self.block.matches(&request)
            && !self.allow.matches(&request)
            && !self.allow.matches(&Request::new(page, &from, PAGE))
    }
}

/// Element hiding (`site.com##.ad`) and its variants: not requests.
fn is_cosmetic(line: &str) -> bool {
    line.match_indices('#').any(|(i, _)| {
        let rest = &line[i + 1..];
        let rest = rest.strip_prefix('@').unwrap_or(rest);
        rest.starts_with('#') || ["?#", "$#", "%#"].iter().any(|s| rest.starts_with(s))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE_URL: &str = "https://www.site.com/";

    fn on(list: &str, url: &str, page: &str, kind: Kinds) -> bool {
        Engine::new([list]).blocks(&Url::parse(url).unwrap(), &Url::parse(page).unwrap(), kind)
    }

    fn hits(list: &str, url: &str) -> bool {
        on(list, url, PAGE_URL, SCRIPT)
    }

    #[test]
    fn domains() {
        assert!(hits("||ads.com^", "https://ads.com/x"));
        assert!(hits("||ads.com^", "http://a.b.ads.com:8080/x"));
        assert!(!hits("||ads.com^", "https://badads.com/x"));
        assert!(!hits("||ads.com^", "https://ads.com.evil.org/x"));
        assert!(!hits("||ads.com^", "https://x.org/?u=https://ads.com/"));
        // Without the `^` it is only a beginning.
        assert!(hits("||ads.com", "https://ads.community/"));
        assert!(hits("||bücher.de^", "https://xn--bcher-kva.de/"));
    }

    #[test]
    fn patterns() {
        assert!(hits("/banner/*/img^", "https://x.org/banner/foo/img?1"));
        assert!(hits("/banner/*/img^", "https://x.org/banner/foo/bar/img"));
        assert!(!hits("/banner/*/img^", "https://x.org/banner/img"));
        assert!(!hits("/banner/*/img^", "https://x.org/banner/foo/imgraph"));
        assert!(hits("||x.org/ads/*", "https://cdn.x.org/ads/1"));
        assert!(hits("|https://x.org/a", "https://x.org/abc"));
        assert!(!hits("|https://x.org/a", "https://y.org/?https://x.org/a"));
        assert!(hits("swf|", "https://x.org/ad.swf"));
        assert!(!hits("swf|", "https://x.org/ad.swf?1"));
        assert!(hits("ad^|", "https://x.org/ad") && hits("ad^|", "https://x.org/ad/"));
        assert!(hits("/Ads/", "https://x.org/ADS/1"));
        assert!(!hits("-Ads-$match-case", "https://x.org/-ads-"));
        assert!(hits("-Ads-$match-case", "https://x.org/-Ads-"));
        assert!(hits(r"/ad[0-9]{3}\.js/$script", "https://x.org/ad123.js"));
        assert!(!hits(r"/ad[0-9]{3}\.js/$script", "https://x.org/ad12.js"));
        // A word that isn't whole in the rule can't be used to file it.
        assert!(hits("/advert", "https://x.org/adverts/1"));
    }

    #[test]
    fn options() {
        assert!(on("||a.com^$image", "https://a.com/", PAGE_URL, IMAGE));
        assert!(!hits("||a.com^$image", "https://a.com/"));
        assert!(!hits("||a.com^$~script", "https://a.com/"));
        assert!(!hits("||a.com^$popup", "https://a.com/"));
        assert!(on("||a.com^$popup", "https://a.com/", PAGE_URL, POPUP));
        assert!(!on("||a.com^", "https://a.com/", PAGE_URL, POPUP));
        assert!(on(
            "/about:blank.*/$popup,domain=site.com",
            "https://b.com/about:blank.x",
            PAGE_URL,
            POPUP
        ));

        let third = "||cdn.site.co.uk^$third-party";
        assert!(hits(third, "https://cdn.site.co.uk/"));
        assert!(!on(
            third,
            "https://cdn.site.co.uk/",
            "https://www.site.co.uk/",
            SCRIPT
        ));
        assert!(on(
            third,
            "https://cdn.site.co.uk/",
            "https://other.co.uk/",
            SCRIPT
        ));

        let limited = "/x.js$domain=site.com|~shop.site.com|news.*";
        assert!(hits(limited, "https://b.com/x.js"));
        assert!(!on(
            limited,
            "https://b.com/x.js",
            "https://a.shop.site.com/",
            SCRIPT
        ));
        assert!(on(
            limited,
            "https://b.com/x.js",
            "https://m.news.co.uk/",
            SCRIPT
        ));
        assert!(!on(
            limited,
            "https://b.com/x.js",
            "https://other.com/",
            SCRIPT
        ));
        assert!(!hits("/x.js$domain=~site.com", "https://b.com/x.js"));

        // Not understood, so not applied.
        assert!(!hits("||a.com^$frobnicate", "https://a.com/"));
        // Would stop the page itself.
        assert!(!hits("||a.com^$document", "https://a.com/"));
    }

    #[test]
    fn exceptions() {
        let list = "[Adblock Plus 2.0]\n! note\n||a.com^\n@@||a.com/ok/$script\nsite.com##.ad";
        assert!(hits(list, "https://a.com/x") && !hits(list, "https://a.com/ok/1"));
        assert!(!hits("||a.com^\n@@||site.com^$document", "https://a.com/x"));
        assert!(hits("||a.com^$important\n@@||a.com^", "https://a.com/x"));
        assert!(!hits(
            "||a.com^$script\n||a.com^$badfilter,script",
            "https://a.com/x"
        ));
    }
}
