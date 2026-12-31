//! Website statistics and off-limits hours (see `usage.rs`): counts the page
//! you're on, and covers sites that are off limits.
//!
//! A covered page stays as it is underneath, only silent, so nothing typed
//! there is lost and it's back when the period ends.

use super::*;
use crate::usage::{self, Verdict};

pub(super) const TICK_MS: i64 = 5_000;
/// After this long without the keyboard or pointer, only a page that's
/// playing something counts.
const IDLE_SECS: u64 = 60;

/// The page covering a site that is off limits.
pub(super) struct Guard {
    pub view: BrowserView,
    ready: bool,
    verdict: Verdict,
}

impl Controller {
    /// What a tab shows: its page, or what covers it.
    pub(super) fn pane(&self, id: TabId) -> Option<&BrowserView> {
        match self.guards.get(&id) {
            Some(guard) => Some(&guard.view),
            None => self
                .trouble_view(id)
                .or_else(|| self.live.get(&id).map(|live| &live.view)),
        }
    }

    pub(super) fn focus_active_page(&self) {
        if let Some(view) = self.session.active_tab().and_then(|id| self.pane(id)) {
            view.request_focus();
        }
    }

    fn verdict(&self, id: TabId) -> Option<Verdict> {
        let host = usage::host(&self.session.tab(id)?.url)?;
        usage::verdict(&host, self.session.is_private_tab(id), now())
    }

    /// The tabs on screen that are off limits.
    fn off_limits(&self) -> Vec<(TabId, Verdict)> {
        if !usage::has_periods() {
            return Vec::new();
        }
        self.shown_tabs()
            .into_iter()
            .filter(|id| self.live.contains_key(id))
            .filter_map(|id| Some((id, self.verdict(id)?)))
            .collect()
    }

    /// Covers and uncovers tabs as needed. Only as part of `layout_tabs`,
    /// which then shows the right one.
    pub(super) fn sync_guards(&mut self) {
        let wanted = self.off_limits();
        let gone: Vec<TabId> = self
            .guards
            .keys()
            .filter(|id| !wanted.iter().any(|(w, _)| w == *id))
            .copied()
            .collect();
        for id in gone {
            self.drop_guard(id);
        }
        for (id, verdict) in wanted {
            if self.guards.contains_key(&id) {
                continue;
            }
            if !verdict.after_break {
                usage::turned_away(now());
            }
            let url = format!("circle://ui/guard.html?{id}");
            let view = views::create_browser_view(Role::Guard(id), &url, self.background());
            view.set_visible(0);
            self.pages.add_child_view(Some(&mut View::from(&view)));
            let guard = Guard {
                view,
                ready: false,
                verdict,
            };
            self.guards.insert(id, guard);
            self.hush(id);
        }
    }

    pub(super) fn drop_guard(&mut self, id: TabId) {
        let Some(guard) = self.guards.remove(&id) else {
            return;
        };
        guard.view.set_visible(0);
        self.close_page(guard.view);
        if let Some(host) = self.host(id) {
            host.set_audio_muted(0);
        }
    }

    /// Keeps a covered page quiet: it still runs, and may only just have
    /// loaded its video.
    pub(super) fn hush(&self, id: TabId) {
        if !self.guards.contains_key(&id) {
            return;
        }
        let Some(browser) = self.live.get(&id).and_then(|l| l.view.browser()) else {
            return;
        };
        if let Some(host) = browser.host() {
            host.set_audio_muted(1);
        }
        if let Some(frame) = browser.main_frame() {
            let code = "document.querySelectorAll('video,audio').forEach((m) => m.pause());\
                        document.fullscreenElement && document.exitFullscreen();";
            frame.execute_java_script(Some(&CefString::from(code)), None, 0);
        }
    }

    /// After anything that may put a site off limits, or lift that.
    pub(super) fn check_guards(&mut self) {
        let wanted = self.off_limits();
        let same = wanted.len() == self.guards.len()
            && wanted.iter().all(|(id, _)| self.guards.contains_key(id));
        if same {
            return;
        }
        self.layout_tabs();
        if self.palette_mode.is_none() {
            self.focus_active_page();
        }
        self.push_guards();
    }

    pub(super) fn usage_tick(&mut self) {
        schedule(Timer::Usage, TICK_MS);
        let elapsed = self.usage_last.elapsed().as_secs_f64().round() as u32;
        self.usage_last = std::time::Instant::now();
        self.count_usage(elapsed.min(2 * TICK_MS as u32 / 1000));
        self.announce_periods();
        self.check_guards();
        for id in self.guards.keys() {
            self.hush(*id);
        }
        self.usage_ticks += 1;
        if self.usage_ticks.is_multiple_of(12) {
            usage::save();
        }
    }

    fn count_usage(&mut self, secs: u32) {
        let Some(id) = self.session.active_tab() else {
            return;
        };
        if !self.in_front() || self.guards.contains_key(&id) || self.session.is_private_tab(id) {
            return;
        }
        let Some(host) = self.session.tab(id).and_then(|t| usage::host(&t.url)) else {
            return;
        };
        if usage::idle_seconds() < IDLE_SECS {
            self.usage_playing = None;
        } else {
            let playing = self.usage_playing == Some(id);
            self.ask_if_playing(id);
            if !playing && !self.fullscreen {
                return;
            }
        }
        usage::count(&host, secs, now());
    }

    /// Asks a page whether it's playing something; the answer is for the next
    /// time.
    fn ask_if_playing(&self, id: TabId) {
        const PLAYING: &str = "[...document.querySelectorAll('video,audio')]\
                               .some((m) => !m.paused && !m.ended && m.readyState > 2)";
        let Some(browser) = self.live.get(&id).and_then(|l| l.view.browser()) else {
            return;
        };
        let params = json!({ "expression": PLAYING, "returnByValue": true });
        crate::remote::command(&browser, "Runtime.evaluate", params, move |reply| {
            let playing = reply.is_ok_and(|r| r["result"]["value"] == true);
            dispatch(Cmd::UsagePlaying(playing.then_some(id)));
        });
    }

    /// Whether you're in Circle, not in another app.
    pub(super) fn in_front(&self) -> bool {
        #[cfg(target_os = "macos")]
        return self.window.is_some() && crate::mac::is_active();
        #[cfg(not(target_os = "macos"))]
        self.window.as_ref().is_some_and(|w| w.is_active() != 0)
    }

    /// Says so when a period starts or ends.
    fn announce_periods(&mut self) {
        let running = usage::running(now());
        let ids: Vec<u32> = running.iter().map(|(id, _)| *id).collect();
        let before = self.usage_running.replace(ids.clone());
        let Some(before) = before.filter(|b| *b != ids) else {
            return;
        };
        if let Some((_, name)) = running.iter().find(|(id, _)| !before.contains(id)) {
            self.toast(format!("{} starts now. You've got this!", name.trim()));
        } else if running.is_empty() {
            self.toast("🎉 Done! The whole web is yours again".to_owned());
        }
    }

    pub(super) fn guard_ready(&mut self, id: TabId) {
        if let Some(guard) = self.guards.get_mut(&id) {
            guard.ready = true;
        }
        self.push_guards();
    }

    pub(super) fn push_guards(&self) {
        for (id, guard) in self.guards.iter().filter(|(_, g)| g.ready) {
            let Some(tab) = self.session.tab(*id) else {
                continue;
            };
            let state = json!({
                "hue": self.session.space().hue,
                "private": self.session.space().private,
                "tab": id,
                "host": usage::host(&tab.url),
                "period": guard.verdict,
                "break_minutes": usage::BREAK_SECS / 60,
                "today": usage::today(now()),
            });
            run_js(
                &guard.view,
                &format!("window.circle&&circle.render&&circle.render({state})"),
            );
        }
    }

    /// Circle's own pages wear the space's colour. (Extensions and settings
    /// get it with everything else they show.)
    pub(super) fn push_page_hue(&self) {
        const PAGES: [&str; 4] = ["stats", "history", "review", "bugreport"];
        for (id, live) in &self.live {
            let page = self.session.tab(*id).and_then(|t| {
                let (page, _) = t.url.strip_prefix("circle://ui/")?.split_once(".html")?;
                Some(page)
            });
            if page.is_some_and(|page| PAGES.contains(&page)) {
                let hue = self.session.space().hue;
                run_js(&live.view, &format!("window.circle&&circle.setHue({hue})"));
            }
        }
    }

    pub(super) fn guard_break(&mut self, id: TabId) {
        let Some(period) = self.guards.get(&id).map(|g| g.verdict.period) else {
            return;
        };
        usage::take_break(period, now());
        self.toast(format!(
            "☕ {} minutes. Enjoy them!",
            usage::BREAK_SECS / 60
        ));
        self.check_guards();
    }

    pub(super) fn set_usage(&mut self, collect: bool, periods: Vec<usage::Period>) {
        usage::set(collect, periods);
        usage::save();
        // It was just set up here, so it needs no announcement.
        self.usage_running = Some(usage::running(now()).iter().map(|r| r.0).collect());
        self.check_guards();
    }
}
