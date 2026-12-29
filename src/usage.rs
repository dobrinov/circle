//! How long you spend on which websites, and the hours in which some of them
//! are off limits. Saved to `usage.json` in the profile and never sent
//! anywhere.
//!
//! The store is shared behind a mutex, like the history, so the statistics
//! page can be served from the scheme handler's IO thread.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// Days of statistics kept.
const DAYS: usize = 400;
/// How long a break from a period lasts, in seconds.
pub const BREAK_SECS: u64 = 5 * 60;

/// A stretch of the week in which some sites are off limits.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Period {
    /// 0 for one the page just made.
    #[serde(default)]
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub emoji: String,
    /// The days it starts on: 0 is Monday.
    pub days: Vec<u8>,
    /// Minutes after midnight. When `to` isn't after `from`, it ends the next
    /// day (the same time means around the clock).
    pub from: u16,
    pub to: u16,
    pub sites: Vec<String>,
    /// Minutes these sites may be used per period, all together.
    #[serde(default)]
    pub allowance: u32,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

/// One day. Everything is in seconds.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Day {
    /// Per site, by hour of the day.
    #[serde(default)]
    pub sites: BTreeMap<String, BTreeMap<u8, u32>>,
    /// During your periods, on sites that aren't off limits.
    #[serde(default)]
    pub focus: u32,
    /// How often an off-limits site was covered, and breaks taken from that.
    #[serde(default)]
    pub turned_away: u32,
    #[serde(default)]
    pub breaks: u32,
    /// Used of each period's allowance, by its ID.
    #[serde(default)]
    pub spent: BTreeMap<u32, u32>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    #[serde(default = "yes")]
    collect: bool,
    #[serde(default)]
    periods: Vec<Period>,
    /// By local date, `2026-12-29`.
    #[serde(default)]
    days: BTreeMap<String, Day>,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            collect: true,
            periods: Vec::new(),
            days: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
struct Store {
    path: Option<PathBuf>,
    saved: Saved,
    /// Until when (Unix seconds) a break from a period lasts.
    breaks: HashMap<u32, u64>,
    dirty: bool,
}

/// Why a site is off limits right now.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Verdict {
    pub period: u32,
    pub name: String,
    pub emoji: String,
    /// When the period ends, in minutes after midnight.
    pub until: u16,
    /// Minutes allowed, all of them used.
    pub allowance: u32,
    /// A break just ended.
    pub after_break: bool,
}

/// A moment on the wall clock.
#[derive(Clone, Debug, PartialEq)]
struct Local {
    day: String,
    yesterday: String,
    /// 0 is Monday.
    weekday: u8,
    minute: u16,
}

fn local(at: u64) -> Local {
    let (date, weekday, minute) = wall_clock(at);
    Local {
        day: date,
        yesterday: wall_clock(at.saturating_sub(86_400)).0,
        weekday,
        minute,
    }
}

#[cfg(unix)]
fn wall_clock(at: u64) -> (String, u8, u16) {
    let at = at as libc::time_t;
    // SAFETY: `tm` is plain data that localtime_r fills in.
    let tm = unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&at, &mut tm);
        tm
    };
    (
        format!(
            "{:04}-{:02}-{:02}",
            tm.tm_year + 1900,
            tm.tm_mon + 1,
            tm.tm_mday
        ),
        ((tm.tm_wday + 6) % 7) as u8,
        (tm.tm_hour * 60 + tm.tm_min) as u16,
    )
}

#[cfg(windows)]
fn wall_clock(at: u64) -> (String, u8, u16) {
    use windows::Win32::{
        Foundation::{FILETIME, SYSTEMTIME},
        System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime},
    };
    // FILETIME counts 100 ns steps from 1601.
    let ticks = (at + 11_644_473_600) * 10_000_000;
    let file = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let (mut utc, mut t) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    // SAFETY: all pointers are to live values.
    unsafe {
        let _ = FileTimeToSystemTime(&file, &mut utc);
        let _ = SystemTimeToTzSpecificLocalTime(None, &utc, &mut t);
    }
    (
        format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay),
        ((t.wDayOfWeek + 6) % 7) as u8,
        t.wHour * 60 + t.wMinute,
    )
}

/// Seconds since the keyboard or pointer was last used, in any app.
#[cfg(target_os = "macos")]
pub fn idle_seconds() -> u64 {
    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};
    // kCGAnyInputEventType
    let any = CGEventType(u32::MAX);
    CGEventSource::seconds_since_last_event_type(CGEventSourceStateID::CombinedSessionState, any)
        as u64
}

#[cfg(windows)]
pub fn idle_seconds() -> u64 {
    use windows::Win32::{
        System::SystemInformation::GetTickCount,
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` is live and says its size.
    unsafe {
        if !GetLastInputInfo(&mut info).as_bool() {
            return 0;
        }
        u64::from(GetTickCount().wrapping_sub(info.dwTime) / 1000)
    }
}

/// Linux desktops have no common way to tell.
#[cfg(not(any(target_os = "macos", windows)))]
pub fn idle_seconds() -> u64 {
    0
}

/// A site as typed ("https://www.YouTube.com/feed") to its host, "youtube.com".
fn clean_site(text: &str) -> Option<String> {
    let text = text.trim().trim_start_matches("*.");
    let address = if text.contains("://") {
        text.to_owned()
    } else {
        format!("https://{text}")
    };
    host(&address).filter(|h| h.contains('.') && !h.ends_with('.'))
}

/// The site a web page counts for: its host without "www.".
pub fn host(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_lowercase();
    Some(host.strip_prefix("www.").unwrap_or(&host).to_owned())
}

impl Period {
    /// Whether it's running, and the date it started on.
    fn running(&self, now: &Local) -> Option<String> {
        if !self.enabled {
            return None;
        }
        let yesterday = (now.weekday + 6) % 7;
        let overnight = self.to <= self.from;
        if self.days.contains(&now.weekday)
            && now.minute >= self.from
            && (overnight || now.minute < self.to)
        {
            Some(now.day.clone())
        } else if overnight && self.days.contains(&yesterday) && now.minute < self.to {
            Some(now.yesterday.clone())
        } else {
            None
        }
    }

    fn covers(&self, host: &str) -> bool {
        self.sites.iter().any(|site| {
            host.strip_suffix(site.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        })
    }

    /// As the page sent it, within reason.
    fn cleaned(mut self) -> Self {
        self.name = self.name.trim().chars().take(40).collect();
        if self.name.is_empty() {
            self.name = "Focus time".to_owned();
        }
        self.emoji = self.emoji.trim().chars().take(8).collect();
        self.days.retain(|d| *d < 7);
        self.days.sort_unstable();
        self.days.dedup();
        self.from %= 1440;
        self.to %= 1440;
        self.allowance = self.allowance.min(480);
        let mut sites: Vec<String> = Vec::new();
        for site in self.sites.iter().filter_map(|s| clean_site(s)) {
            if !sites.contains(&site) {
                sites.push(site);
            }
        }
        sites.truncate(300);
        self.sites = sites;
        self
    }
}

impl Store {
    fn verdict(&self, host: &str, private: bool, at: u64) -> Option<Verdict> {
        let now = local(at);
        self.saved.periods.iter().find_map(|p| {
            let started = p.running(&now)?;
            if !p.covers(host) {
                return None;
            }
            let pause = self.breaks.get(&p.id).copied().unwrap_or(0);
            if at < pause {
                return None;
            }
            // Fap mode saves nothing, so it can't count towards an allowance
            // and doesn't get one.
            if p.allowance > 0 && !private && self.spent(&started, p.id) < p.allowance * 60 {
                return None;
            }
            Some(Verdict {
                period: p.id,
                name: p.name.clone(),
                emoji: p.emoji.clone(),
                until: p.to,
                allowance: if private { 0 } else { p.allowance },
                after_break: at < pause + 15,
            })
        })
    }

    fn spent(&self, day: &str, period: u32) -> u32 {
        let day = self.saved.days.get(day);
        day.and_then(|d| d.spent.get(&period).copied()).unwrap_or(0)
    }

    fn day(&mut self, day: &str) -> &mut Day {
        self.dirty = true;
        while self.saved.days.len() >= DAYS && !self.saved.days.contains_key(day) {
            self.saved.days.pop_first();
        }
        self.saved.days.entry(day.to_owned()).or_default()
    }

    fn count(&mut self, host: &str, secs: u32, at: u64) {
        let now = local(at);
        let mut focused = false;
        let mut off_limits = false;
        for p in self.saved.periods.clone() {
            let Some(started) = p.running(&now) else {
                continue;
            };
            if !p.covers(host) {
                focused = true;
                continue;
            }
            off_limits = true;
            if p.allowance > 0 && self.breaks.get(&p.id).is_none_or(|until| at >= *until) {
                *self.day(&started).spent.entry(p.id).or_default() += secs;
            }
        }
        if !self.saved.collect {
            return;
        }
        let day = self.day(&now.day);
        let hours = day.sites.entry(host.to_owned()).or_default();
        *hours.entry((now.minute / 60) as u8).or_default() += secs;
        if focused && !off_limits {
            day.focus += secs;
        }
    }

    fn set(&mut self, collect: bool, periods: Vec<Period>) {
        let mut next = self.saved.periods.iter().map(|p| p.id).max().unwrap_or(0) + 1;
        let mut kept: Vec<Period> = Vec::new();
        for mut p in periods.into_iter().take(20).map(Period::cleaned) {
            if p.id == 0 || kept.iter().any(|k| k.id == p.id) {
                p.id = next;
            }
            next = next.max(p.id.saturating_add(1));
            kept.push(p);
        }
        self.saved.periods = kept;
        self.saved.collect = collect;
        self.dirty = true;
    }

    /// Forgets the sites used from `since` on (0: all of them).
    fn clear(&mut self, since: u64) {
        self.dirty = true;
        if since == 0 {
            // What's used of today's allowances isn't a statistic.
            for day in self.saved.days.values_mut() {
                *day = Day {
                    spent: std::mem::take(&mut day.spent),
                    ..Day::default()
                };
            }
            self.saved.days.retain(|_, day| !day.spent.is_empty());
            return;
        }
        let from = local(since);
        let hour = (from.minute / 60) as u8;
        for (date, day) in &mut self.saved.days {
            if *date > from.day {
                day.sites.clear();
            } else if *date == from.day {
                for hours in day.sites.values_mut() {
                    hours.retain(|h, _| *h < hour);
                }
                day.sites.retain(|_, hours| !hours.is_empty());
            }
        }
    }
}

static STORE: Mutex<Option<Store>> = Mutex::new(None);

fn with<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut store = STORE.lock().unwrap_or_else(|e| e.into_inner());
    f(store.get_or_insert_default())
}

pub fn load(profile_dir: &Path) {
    let path = profile_dir.join("usage.json");
    let saved = match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|err| {
            // Kept, rather than overwritten by the next save.
            eprintln!("circle: couldn't read usage.json: {err}");
            let _ = fs::rename(&path, path.with_extension("json.bad"));
            Saved::default()
        }),
        Err(_) => Saved::default(),
    };
    with(|s| {
        *s = Store {
            path: Some(path),
            saved,
            ..Store::default()
        }
    });
}

/// Writes the statistics if they changed since the last save.
pub fn save() {
    let Some((path, text)) = with(|s| {
        if !std::mem::take(&mut s.dirty) {
            return None;
        }
        Some((
            s.path.clone()?,
            serde_json::to_vec(&s.saved).unwrap_or_default(),
        ))
    }) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if let Err(err) = fs::write(&tmp, text).and_then(|_| fs::rename(&tmp, &path)) {
        eprintln!("circle: failed to save usage: {err}");
    }
}

/// Whether `host` is off limits now, and why.
pub fn verdict(host: &str, private: bool, at: u64) -> Option<Verdict> {
    with(|s| s.verdict(host, private, at))
}

/// Adds time spent on `host`.
pub fn count(host: &str, secs: u32, at: u64) {
    with(|s| s.count(host, secs, at));
}

/// Whether there's anything to look out for.
pub fn has_periods() -> bool {
    with(|s| s.saved.periods.iter().any(|p| p.enabled))
}

/// The periods running now: their IDs, and what to call them.
pub fn running(at: u64) -> Vec<(u32, String)> {
    let now = local(at);
    with(|s| {
        let running = s.saved.periods.iter().filter(|p| p.running(&now).is_some());
        running
            .map(|p| (p.id, format!("{} {}", p.emoji, p.name)))
            .collect()
    })
}

pub fn turned_away(at: u64) {
    let day = local(at).day;
    with(|s| {
        if s.saved.collect {
            s.day(&day).turned_away += 1;
        }
    });
}

pub fn take_break(period: u32, at: u64) {
    let day = local(at).day;
    with(|s| {
        s.breaks.insert(period, at + BREAK_SECS);
        if s.saved.collect {
            s.day(&day).breaks += 1;
        }
    });
}

pub fn set(collect: bool, periods: Vec<Period>) {
    with(|s| s.set(collect, periods));
}

pub fn clear(since: u64) {
    with(|s| s.clear(since));
}

/// Today's counts, for the page that covers a site.
pub fn today(at: u64) -> Value {
    let day = local(at).day;
    with(|s| {
        let day = s.saved.days.get(&day).cloned().unwrap_or_default();
        json!({ "focus": day.focus, "turned_away": day.turned_away, "breaks": day.breaks })
    })
}

/// Everything, for the statistics page.
pub fn json(at: u64) -> Value {
    let now = local(at);
    with(|s| {
        json!({
            "collect": s.saved.collect,
            "periods": s.saved.periods,
            "running": s.saved.periods.iter().filter(|p| p.running(&now).is_some()).map(|p| p.id).collect::<Vec<_>>(),
            "days": s.saved.days,
            "today": now.day,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(weekday: u8, hour: u16, minute: u16) -> Local {
        Local {
            day: "today".into(),
            yesterday: "yesterday".into(),
            weekday,
            minute: hour * 60 + minute,
        }
    }

    fn period(from: u16, to: u16) -> Period {
        Period {
            id: 1,
            name: "Work".into(),
            days: vec![0, 1, 2, 3, 4],
            from: from * 60,
            to: to * 60,
            sites: vec!["youtube.com".into()],
            enabled: true,
            ..Period::default()
        }
    }

    #[test]
    fn periods_run_on_their_days_and_hours() {
        let work = period(9, 17);
        assert_eq!(work.running(&at(0, 9, 0)).as_deref(), Some("today"));
        assert!(work.running(&at(0, 16, 59)).is_some());
        assert!(work.running(&at(0, 17, 0)).is_none());
        assert!(work.running(&at(0, 8, 59)).is_none());
        assert!(work.running(&at(5, 10, 0)).is_none());
        let off = Period {
            enabled: false,
            ..work
        };
        assert!(off.running(&at(0, 10, 0)).is_none());
    }

    #[test]
    fn overnight_periods_belong_to_the_day_they_start() {
        let night = period(23, 7);
        assert_eq!(night.running(&at(4, 23, 30)).as_deref(), Some("today"));
        // Saturday morning is still Friday's.
        assert_eq!(night.running(&at(5, 6, 59)).as_deref(), Some("yesterday"));
        assert!(night.running(&at(5, 7, 0)).is_none());
        assert!(night.running(&at(5, 23, 30)).is_none());
        // Monday morning would be Sunday's, which it doesn't run on.
        assert!(night.running(&at(0, 3, 0)).is_none());
        // The same time: around the clock.
        assert!(period(9, 9).running(&at(1, 3, 0)).is_some());
    }

    #[test]
    fn sites_include_their_subdomains_only() {
        let p = period(9, 17);
        assert!(p.covers("youtube.com"));
        assert!(p.covers("music.youtube.com"));
        assert!(!p.covers("notyoutube.com"));
        assert!(!p.covers("youtube.com.evil.org"));
    }

    #[test]
    fn cleans_sites_as_typed() {
        for text in [
            "youtube.com",
            " https://www.YouTube.com/feed?x=1 ",
            "*.youtube.com",
            "www.youtube.com:443",
        ] {
            assert_eq!(clean_site(text).as_deref(), Some("youtube.com"), "{text}");
        }
        for text in [
            "",
            "youtube",
            "circle://ui/settings.html",
            "a b.com",
            "com.",
        ] {
            assert_eq!(clean_site(text), None, "{text}");
        }
    }

    /// A store with one period that runs around the clock, every day.
    fn store(allowance: u32) -> Store {
        let mut store = Store::default();
        let always = Period {
            days: (0..7).collect(),
            allowance,
            id: 0,
            ..period(0, 0)
        };
        store.set(true, vec![always]);
        store
    }

    const NOW: u64 = 1_798_000_000;

    #[test]
    fn covers_sites_until_a_break() {
        let mut s = store(0);
        assert!(s.verdict("example.com", false, NOW).is_none());
        let verdict = s.verdict("m.youtube.com", false, NOW).unwrap();
        assert!(!verdict.after_break);
        s.breaks.insert(verdict.period, NOW + BREAK_SECS);
        assert!(s.verdict("youtube.com", false, NOW + 299).is_none());
        let after = s.verdict("youtube.com", false, NOW + 300).unwrap();
        assert!(after.after_break);
    }

    #[test]
    fn an_allowance_runs_out() {
        let mut s = store(10);
        assert!(s.verdict("youtube.com", false, NOW).is_none());
        // Fap mode can't count it, so it has none.
        assert!(s.verdict("youtube.com", true, NOW).is_some());
        s.count("youtube.com", 599, NOW);
        assert!(s.verdict("youtube.com", false, NOW).is_none());
        s.count("youtube.com", 1, NOW);
        assert!(s.verdict("youtube.com", false, NOW).is_some());
        // It counts even when statistics are off.
        let mut quiet = store(10);
        quiet.saved.collect = false;
        quiet.count("youtube.com", 600, NOW);
        assert!(quiet.verdict("youtube.com", false, NOW).is_some());
        assert!(quiet.saved.days.values().all(|d| d.sites.is_empty()));
    }

    #[test]
    fn counts_time_by_site_and_hour() {
        let mut s = store(0);
        s.count("example.com", 5, NOW);
        s.count("example.com", 5, NOW + 5);
        s.count("youtube.com", 5, NOW);
        let day = s.saved.days.values().next().unwrap();
        assert_eq!(day.sites["example.com"].values().sum::<u32>(), 10);
        assert_eq!(day.focus, 10);
    }

    #[test]
    fn clearing_keeps_older_hours() {
        let mut s = store(5);
        s.count("example.com", 5, NOW - 3 * 86_400);
        s.count("youtube.com", 5, NOW);
        s.clear(NOW - 86_400);
        let sites: Vec<_> = s.saved.days.values().flat_map(|d| d.sites.keys()).collect();
        assert_eq!(sites, ["example.com"]);
        s.clear(0);
        assert!(s.saved.days.values().all(|d| d.sites.is_empty()));
        // Clearing isn't a way to get the allowance back.
        assert_eq!(s.saved.days.values().map(|d| d.spent[&1]).sum::<u32>(), 5);
    }

    #[test]
    fn new_periods_get_their_own_ids() {
        let mut s = store(0);
        let first = s.saved.periods[0].clone();
        let new = Period {
            id: 0,
            name: " ".into(),
            days: vec![6, 6, 9],
            sites: vec!["www.x.com".into(), "x.com".into(), "nope".into()],
            ..period(22, 6)
        };
        s.set(true, vec![first.clone(), new]);
        let added = &s.saved.periods[1];
        assert_ne!(added.id, first.id);
        assert_eq!(added.name, "Focus time");
        assert_eq!(added.days, [6]);
        assert_eq!(added.sites, ["x.com"]);
    }
}
