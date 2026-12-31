//! Browsing history: every page visited, newest first, saved to
//! `history.json` in the profile.
//!
//! The store is shared behind a mutex so the history page and Spotlight can
//! query it from the scheme handler's IO thread without a round trip to the
//! UI thread.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// Old visits beyond this many are dropped.
const LIMIT: usize = 20_000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Visit {
    pub url: String,
    #[serde(default)]
    pub title: String,
    /// Unix seconds.
    pub at: u64,
}

struct Store {
    path: Option<PathBuf>,
    /// Newest first.
    visits: Vec<Visit>,
    dirty: bool,
}

static STORE: Mutex<Store> = Mutex::new(Store {
    path: None,
    visits: Vec::new(),
    dirty: false,
});

fn store() -> std::sync::MutexGuard<'static, Store> {
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn load(profile_dir: &Path) {
    let path = profile_dir.join("history.json");
    let visits = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let mut store = store();
    store.path = Some(path);
    store.visits = visits;
}

/// Writes the history if it changed since the last save.
pub fn save() {
    let (path, text) = {
        let mut store = store();
        if !store.dirty {
            return;
        }
        store.dirty = false;
        let Some(path) = store.path.clone() else {
            return;
        };
        (path, serde_json::to_vec(&store.visits).unwrap_or_default())
    };
    let tmp = path.with_extension("json.tmp");
    if let Err(err) = fs::write(&tmp, text).and_then(|_| fs::rename(&tmp, &path)) {
        eprintln!("circle: failed to save history: {err}");
    }
}

/// Whether a URL belongs in history (not Circle's own pages and the like).
fn recordable(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://") || url.starts_with("file://")
}

/// Records a visit, unless it repeats the newest one (reloads, redirects
/// back to the same page).
pub fn record(url: &str, title: &str, at: u64) {
    if !recordable(url) {
        return;
    }
    let mut store = store();
    if let Some(last) = store.visits.first_mut()
        && last.url == url
        && at.saturating_sub(last.at) < 60
    {
        last.at = at;
        if !title.is_empty() {
            last.title = title.to_owned();
        }
        store.dirty = true;
        return;
    }
    store.visits.insert(
        0,
        Visit {
            url: url.to_owned(),
            title: title.to_owned(),
            at,
        },
    );
    store.visits.truncate(LIMIT);
    store.dirty = true;
}

/// Adds visits made in another browser, and `kept` bookmarks: those stay
/// even when a full history has no room for visits as old.
pub fn merge(visits: Vec<Visit>, kept: Vec<Visit>) {
    let mut store = store();
    add(&mut store.visits, visits, kept);
    store.dirty = true;
}

fn add(all: &mut Vec<Visit>, visits: Vec<Visit>, kept: Vec<Visit>) {
    let mut known: std::collections::HashSet<(String, u64)> =
        all.iter().map(|v| (v.url.clone(), v.at)).collect();
    let mut new = |v: &Visit| recordable(&v.url) && known.insert((v.url.clone(), v.at));
    all.extend(visits.into_iter().filter(&mut new));
    let kept: Vec<Visit> = kept.into_iter().filter(&mut new).take(LIMIT / 2).collect();
    all.sort_by_key(|v| std::cmp::Reverse(v.at));
    all.truncate(LIMIT - kept.len());
    all.extend(kept);
    all.sort_by_key(|v| std::cmp::Reverse(v.at));
}

/// Sets the title of the most recent visit to `url` (titles arrive after
/// the address changes).
pub fn update_title(url: &str, title: &str) {
    if title.is_empty() || !recordable(url) {
        return;
    }
    let mut store = store();
    if let Some(visit) = store.visits.iter_mut().take(50).find(|v| v.url == url)
        && visit.title != title
    {
        visit.title = title.to_owned();
        store.dirty = true;
    }
}

/// Visits matching every word of `query` (in title or URL), newest first,
/// older than `before` (Unix seconds, if given).
pub fn search(query: &str, before: Option<u64>, limit: usize) -> Vec<Visit> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    store()
        .visits
        .iter()
        .filter(|v| before.is_none_or(|b| v.at < b))
        .filter(|v| {
            let haystack = format!("{} {}", v.title, v.url).to_lowercase();
            words.iter().all(|w| haystack.contains(w.as_str()))
        })
        .take(limit)
        .cloned()
        .collect()
}

/// A site or page from history that Spotlight can offer first.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Hit {
    pub url: String,
    pub title: String,
    /// The last visit, in Unix seconds.
    pub at: u64,
    /// How well it matches: 4 for the address as typed, 3 when the site or
    /// address starts with the query, 2 when the title or a part of the
    /// site's name does, 1 when words in the title or address do.
    pub strength: u8,
}

/// What a visit counts for: recent ones say more about where someone goes.
fn weight(at: u64, now: u64) -> u32 {
    match now.saturating_sub(at) / 86_400 {
        0..=3 => 100,
        4..=13 => 70,
        14..=30 => 50,
        31..=89 => 30,
        _ => 10,
    }
}

/// An address the way people type it: lowercase, no scheme or "www.".
fn typed_form(url: &str) -> String {
    let url = url.to_lowercase();
    let rest = url.split_once("://").map_or(url.as_str(), |(_, rest)| rest);
    rest.strip_prefix("www.").unwrap_or(rest).to_owned()
}

/// Whether an address is a page of search results: those are titled with
/// what was searched for, so they would match every repeated search.
fn is_search_page(address: &str) -> bool {
    let Some((_, query)) = address.split_once('?') else {
        return false;
    };
    query
        .split('&')
        .any(|pair| ["q=", "query=", "p="].iter().any(|k| pair.starts_with(k)))
}

/// The sites and pages someone typing `query` most likely wants, best first:
/// by how well they match, then by how often and how recently they were
/// visited.
pub fn best(query: &str, now: u64, limit: usize) -> Vec<Hit> {
    best_of(&store().visits, query, now, limit)
}

fn best_of(visits: &[Visit], query: &str, now: u64, limit: usize) -> Vec<Hit> {
    struct Page<'a> {
        last: &'a Visit,
        title: &'a str,
        address: String,
        score: u32,
    }
    struct Site<'a> {
        score: u32,
        root: Option<&'a str>,
        top: &'a str,
    }

    let typed = typed_form(query.trim());
    let words: Vec<&str> = typed.split_whitespace().collect();
    if words.is_empty() {
        return Vec::new();
    }

    let mut pages: HashMap<&str, Page> = HashMap::new();
    for visit in visits {
        let page = pages.entry(&visit.url).or_insert_with(|| Page {
            last: visit,
            title: "",
            address: typed_form(&visit.url),
            score: 0,
        });
        if page.title.is_empty() {
            page.title = &visit.title;
        }
        page.score = page.score.saturating_add(weight(visit.at, now));
    }

    let host_of = |address: &str| {
        address
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default()
            .to_owned()
    };
    let tokens = |text: &str| -> Vec<String> {
        text.split(|c: char| !c.is_alphanumeric())
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
            .collect()
    };
    // One letter only finds sites: too many titles have a word with it.
    let long_enough = typed.chars().count() > 1;

    // How well a site's name matches.
    let site_strength = |host: &str| {
        if host == typed {
            4
        } else if host.starts_with(&typed) {
            3
        } else if long_enough && host.split('.').any(|part| part.starts_with(&typed)) {
            2
        } else {
            0
        }
    };

    let mut sites: HashMap<String, Site> = HashMap::new();
    let mut found: Vec<(u8, u32, &str)> = Vec::new();
    for (url, page) in &pages {
        let search = is_search_page(&page.address);
        let host = host_of(&page.address);
        if !host.is_empty() && !search && site_strength(&host) > 0 {
            let root = page.address.strip_suffix('/').unwrap_or(&page.address) == host;
            let site = sites.entry(host).or_insert(Site {
                score: 0,
                root: None,
                top: url,
            });
            site.score = site.score.saturating_add(page.score);
            if root {
                site.root = Some(url);
            }
            let top = &pages[site.top];
            if (page.score, page.last.at) > (top.score, top.last.at) {
                site.top = url;
            }
        }

        let title = page.title.to_lowercase();
        let strength = if typed.contains('/')
            && page.address.trim_end_matches('/') == typed.trim_end_matches('/')
        {
            4
        } else if typed.contains('/') && page.address.starts_with(&typed) {
            3
        } else if search || !long_enough {
            0
        } else if title.starts_with(&typed) {
            2
        } else {
            let path = page.address.split(['?', '#']).next().unwrap_or_default();
            let mut known = tokens(&title);
            known.extend(tokens(path));
            // Words with dots or slashes in them compare part by part.
            words
                .iter()
                .flat_map(|w| tokens(w))
                .all(|w| known.iter().any(|t| t.starts_with(&w))) as u8
        };
        if strength > 0 {
            found.push((strength, page.score, url));
        }
    }

    let mut hits: Vec<(u8, u32, Hit)> = Vec::new();
    for (host, site) in &sites {
        // A site's front page, or else the page visited most. Its whole name
        // typed out means the front page, visited or not.
        let strength = site_strength(host);
        let url = site.root.unwrap_or(site.top);
        let page = &pages[url];
        let front = (strength == 4 && site.root.is_none())
            .then(|| url::Url::parse(url).ok()?.join("/").ok())
            .flatten();
        hits.push((
            strength,
            site.score,
            Hit {
                title: if front.is_some() {
                    String::new()
                } else {
                    page.title.to_owned()
                },
                url: front.map_or_else(|| url.to_owned(), String::from),
                at: page.last.at,
                strength,
            },
        ));
    }
    for (strength, score, url) in found {
        let page = &pages[url];
        hits.push((
            strength,
            score,
            Hit {
                url: url.to_owned(),
                title: page.title.to_owned(),
                at: page.last.at,
                strength,
            },
        ));
    }
    hits.sort_by(|(a, x, m), (b, y, n)| {
        (b, y, n.at, m.url.len(), &m.url).cmp(&(a, x, m.at, n.url.len(), &n.url))
    });
    let mut seen = std::collections::HashSet::new();
    hits.into_iter()
        .map(|(_, _, hit)| hit)
        .filter(|hit| seen.insert(hit.url.clone()))
        .take(limit)
        .collect()
}

/// The sites visited, by name, the most visited first.
pub fn hosts() -> Vec<String> {
    let store = store();
    let mut counts: HashMap<String, usize> = HashMap::new();
    for visit in &store.visits {
        if let Some(host) = url::Url::parse(&visit.url).ok().and_then(|u| {
            u.host_str()
                .filter(|_| u.scheme().starts_with("http"))
                .map(str::to_owned)
        }) {
            *counts.entry(host).or_default() += 1;
        }
    }
    let mut hosts: Vec<_> = counts.into_iter().collect();
    hosts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    hosts.into_iter().map(|(host, _)| host).collect()
}

/// Takes out a visit just made to an address that turned out not to exist.
pub fn forget_failed(url: &str, now: u64) {
    let mut store = store();
    let before = store.visits.len();
    store.visits.retain(|v| v.url != url || v.at + 60 < now);
    store.dirty |= store.visits.len() != before;
}

pub fn delete(url: &str, at: u64) {
    let mut store = store();
    let before = store.visits.len();
    store.visits.retain(|v| !(v.url == url && v.at == at));
    store.dirty |= store.visits.len() != before;
}

/// Removes visits made at or after `since` (Unix seconds; 0 clears all).
pub fn clear_since(since: u64) {
    let mut store = store();
    store.visits.retain(|v| v.at < since);
    store.dirty = true;
}

#[cfg(test)]
pub fn reset_for_tests() {
    let mut store = store();
    store.visits.clear();
    store.path = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 86_400;
    const NOW: u64 = 1000 * DAY;

    fn visit(url: &str, title: &str, days_ago: u64) -> Visit {
        Visit {
            url: url.into(),
            title: title.into(),
            at: NOW - days_ago * DAY,
        }
    }

    fn first(visits: &[Visit], query: &str) -> Option<(String, u8)> {
        best_of(visits, query, NOW, 5)
            .into_iter()
            .next()
            .map(|h| (h.url, h.strength))
    }

    #[test]
    fn finds_the_site_someone_is_typing() {
        let visits = [
            visit("https://github.com/me/app/pulls", "Pull requests", 0),
            visit("https://github.com/me/app/pulls", "Pull requests", 1),
            visit("https://www.github.com/", "GitHub", 40),
            visit("https://gitlab.com/", "GitLab", 2),
            visit("https://mail.google.com/mail/u/0/", "Inbox", 0),
            visit(
                "https://www.google.com/search?q=github",
                "github - Google Search",
                0,
            ),
            visit("http://localhost:3000/admin", "Admin", 0),
        ];
        let hit = |url: &str, strength| Some((url.to_owned(), strength));
        // The site used most, at its front page.
        assert_eq!(first(&visits, "git"), hit("https://www.github.com/", 3));
        assert_eq!(first(&visits, "GitL"), hit("https://gitlab.com/", 3));
        // Never at its front page: the page visited there.
        assert_eq!(
            first(&visits, "mail"),
            hit("https://mail.google.com/mail/u/0/", 3)
        );
        assert_eq!(
            first(&visits, "goog"),
            hit("https://mail.google.com/mail/u/0/", 2)
        );
        // The whole address typed out is that address.
        assert_eq!(
            first(&visits, "mail.google.com"),
            hit("https://mail.google.com/", 4)
        );
        assert_eq!(
            first(&visits, "https://gitlab.com/"),
            hit("https://gitlab.com/", 4)
        );
        assert_eq!(
            first(&visits, "localhost:3000/ad"),
            hit("http://localhost:3000/admin", 3)
        );
        assert_eq!(first(&visits, "zzz"), None);
        assert_eq!(first(&visits, "  "), None);
    }

    #[test]
    fn finds_pages_by_their_words() {
        let visits = [
            visit("https://a.example/guide", "Centering things in CSS", 200),
            visit("https://b.example/post/css-center", "A post", 0),
            visit(
                "https://duckduckgo.com/?q=css+center",
                "css center at DuckDuckGo",
                0,
            ),
            visit("https://c.example/", "Новини от деня", 0),
        ];
        let urls = |query| -> Vec<String> {
            best_of(&visits, query, NOW, 5)
                .into_iter()
                .map(|h| h.url)
                .collect()
        };
        // Newer first; the page of search results never.
        assert_eq!(
            urls("css center"),
            [
                "https://b.example/post/css-center",
                "https://a.example/guide"
            ]
        );
        // Words match from their start only.
        assert!(urls("enter").is_empty());
        assert_eq!(urls("новини"), ["https://c.example/"]);
        // One letter finds sites, not words in titles.
        assert_eq!(urls("p"), Vec::<String>::new());
    }

    // One test touches the shared store, so the cases run in sequence.
    #[test]
    fn records_searches_and_clears() {
        reset_for_tests();
        record("circle://ui/history.html", "History", 1);
        assert!(
            search("", None, 10).is_empty(),
            "Circle's pages aren't recorded"
        );

        record("https://example.com/", "", 100);
        update_title("https://example.com/", "Example Domain");
        record("https://example.com/", "", 120); // a reload a moment later
        record("https://rust-lang.org/", "Rust Programming Language", 200);
        let all = search("", None, 10);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].url, "https://rust-lang.org/");
        assert_eq!(all[1].title, "Example Domain");

        assert_eq!(search("rust lang", None, 10).len(), 1);
        assert_eq!(search("", Some(150), 10)[0].url, "https://example.com/");

        delete("https://rust-lang.org/", 200);
        assert_eq!(search("", None, 10).len(), 1);
        record("https://docs.rs/", "Docs.rs", 500);
        clear_since(300);
        assert_eq!(search("", None, 10).len(), 1);
        clear_since(0);
        assert!(search("", None, 10).is_empty());
    }

    #[test]
    fn bookmarks_stay_in_a_full_history() {
        let visit = |url: String, at| Visit {
            url,
            title: String::new(),
            at,
        };
        let many =
            |n: usize| (0..n).map(|i| visit(format!("https://a.example/{i}"), 1000 + i as u64));
        let mut all: Vec<Visit> = many(LIMIT).rev().collect();
        let old = visit("https://old.example/".into(), 5);
        // The same visits again don't come twice.
        add(&mut all, many(10).collect(), vec![old]);
        assert_eq!(all.len(), LIMIT);
        assert_eq!(all.last().unwrap().url, "https://old.example/");
        assert_eq!(all[0].at, 1000 + LIMIT as u64 - 1);
    }
}
