//! Sharing the browser with an AI agent: noticing what the person does while
//! one is working, and telling help from having other things to do.
//!
//! - Clicks and typing in the agent's own tab are taken as help (a captcha, a
//!   sign-in, a correction). The agent waits until the person is done, then
//!   hears what they did before it does anything else.
//! - Taking its tab somewhere else, or closing it, means they want the tab.
//! - Being in another tab has nothing to do with the agent: it goes on in its
//!   own tab without bringing it to the front.
//!
//! Only the agent knows what it was asked to do, so it gets the facts along
//! with Circle's reading of them. It never hears what was typed, nor what the
//! person does in other tabs.

use super::*;
use crate::{agent, remote, usage};
use std::{
    sync::mpsc::Sender,
    time::{Duration, Instant},
};

const WATCH_JS: &str = include_str!("../../ui/agent-watch.js");
const WATCH_WORLD: &str = "circle-agent-watch";
/// The card and pointer that show what the agent does, with their pictures.
fn pointer_js() -> String {
    format!(
        "{}\n{}",
        include_str!("../../ui/agent-figure.js"),
        include_str!("../../ui/agent-pointer.js")
    )
}
/// The function through which the watcher reports to Circle.
pub const WATCH_CALL: &str = "circleWatch";
/// With no request for this long, the agent has finished what it was doing.
const FINISHED: Duration = Duration::from_secs(5 * 60);
/// How long after a hold the agent still hears of it.
const HOLD_IS_NEWS: Duration = Duration::from_secs(60 * 60);
/// Someone who touched the computer this recently is using what they see.
const AT_IT_SECS: u64 = 30;
/// More than this and the agent had better look for itself.
const MOST_NEWS: usize = 30;

/// Something the agent does, to show on the page.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
pub struct Act {
    /// The shape for it, one of those in `agent-figure.js`.
    pub clip: &'static str,
    /// In words, for the person.
    pub text: String,
    /// The element it's about, as a selector.
    pub target: Option<String>,
    /// Where on the page's view it clicks.
    pub x: Option<f64>,
    pub y: Option<f64>,
    /// The words for it once it's done, for a page that is left by it and
    /// hears nothing more.
    pub done: Option<String>,
    /// How long to show it; without, until the agent is done with it.
    pub ms: Option<u32>,
}

/// Something the person did in the agent's tab.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Deed {
    Typed,
    /// Typed in a field the agent had filled in.
    Corrected,
    Chose,
    Clicked,
    PressedEnter,
    /// Was in a page within the page.
    UsedFrame,
    WentBack,
    WentForward,
    Reloaded,
    /// Took the tab to another address.
    WentElsewhere,
}

#[derive(Clone, Debug, PartialEq)]
struct News {
    deed: Deed,
    /// The element, to tell two of the same name apart.
    id: String,
    label: String,
}

impl News {
    fn text(&self) -> String {
        let what = match self.label.as_str() {
            "" => "something unnamed".to_owned(),
            label => format!("“{label}”"),
        };
        match self.deed {
            Deed::Typed => format!("typed in {what}"),
            Deed::Corrected => format!("changed what you had typed in {what}"),
            Deed::Chose => format!("chose an option in {what}"),
            Deed::Clicked => format!("clicked {what}"),
            Deed::PressedEnter => "pressed Enter".to_owned(),
            Deed::UsedFrame => format!("used an embedded page, {what}"),
            Deed::WentBack => "went back a page".to_owned(),
            Deed::WentForward => "went forward a page".to_owned(),
            Deed::Reloaded => "reloaded the page".to_owned(),
            Deed::WentElsewhere => "opened another address in it".to_owned(),
        }
    }
}

/// How long the person is taken to be busy after something they did, and
/// what the agent should hear of it.
fn read(kind: &str, corrected: bool) -> Option<(Duration, Option<Deed>)> {
    let (ms, deed) = match kind {
        "type" if corrected => (3000, Some(Deed::Corrected)),
        "type" => (3000, Some(Deed::Typed)),
        "choose" => (3000, Some(Deed::Chose)),
        "click" => (2500, Some(Deed::Clicked)),
        "enter" => (2500, Some(Deed::PressedEnter)),
        // About to type.
        "focus" => (5000, None),
        // Nothing more can be seen in there, and captchas take a while.
        "frame" => (10_000, Some(Deed::UsedFrame)),
        // Scrolling, selecting text: nothing changes, but the page mustn't
        // move under their hands.
        "look" => (1500, None),
        _ => return None,
    };
    Some((Duration::from_millis(ms), deed))
}

/// What the person did in one tab since the agent last heard.
#[derive(Default)]
struct Company {
    news: Vec<News>,
    /// Until when they're taken to be busy there.
    busy: Option<Instant>,
    /// The fields the agent typed in.
    filled: std::collections::HashSet<String>,
}

impl Company {
    fn add(&mut self, news: News) {
        // Typing a word, or clicking a stepper five times, is one thing. The
        // latest place in the order counts.
        self.news.retain(|n| *n != news);
        self.news.push(news);
        if self.news.len() > MOST_NEWS {
            self.news.remove(0);
        }
    }

    fn is_busy(&self) -> bool {
        self.busy.is_some_and(|t| t > Instant::now())
    }

    fn hold(&mut self, time: Duration) {
        let until = Instant::now() + time;
        self.busy = Some(self.busy.map_or(until, |t| t.max(until)));
    }
}

/// What the agent hears about the person, in words it can act on.
fn report(news: &[News]) -> Value {
    let did: Vec<String> = news.iter().map(News::text).collect();
    let taken = news.iter().any(|n| n.deed == Deed::WentElsewhere);
    let (doing, note) = if taken {
        (
            "took_over",
            "The user probably wants this tab for something else. Leave it alone and go on in a new tab, unless where they went is part of your task.",
        )
    } else {
        (
            "helping",
            "The user was probably helping: check the page, keep what they did and go on from there. If it has nothing to do with your task, leave this tab to them and use a new one; if you can't tell, ask.",
        )
    };
    json!({ "doing": doing, "did": did, "note": note })
}

/// What the agent hears after having been on hold: for each of its tabs
/// something happened in, what the person did and where the page went.
fn held(
    before: &HashMap<TabId, String>,
    now: &HashMap<TabId, String>,
    mut did: HashMap<TabId, Vec<String>>,
) -> Value {
    let mut tabs: Vec<TabId> = now.keys().copied().collect();
    tabs.sort_unstable();
    let mut changed: Vec<Value> = tabs
        .into_iter()
        .filter_map(|tab| {
            let did = did.remove(&tab).unwrap_or_default();
            let (was, is) = (before.get(&tab), &now[&tab]);
            if did.is_empty() && was == Some(is) {
                return None;
            }
            let mut entry = json!({ "tab": tab, "did": did, "url": is });
            match was {
                None => entry["opened"] = json!(true),
                Some(was) if was != is => entry["url_before"] = json!(was),
                Some(_) => {}
            }
            Some(entry)
        })
        .collect();
    let mut closed: Vec<TabId> = before
        .keys()
        .filter(|tab| !now.contains_key(tab))
        .copied()
        .collect();
    closed.sort_unstable();
    changed.extend(
        closed
            .iter()
            .map(|tab| json!({ "tab": tab, "closed": true })),
    );
    let note = if changed.is_empty() {
        "The user had you on hold and now lets you go on. They did nothing in your tabs. Go on where you were, starting with a new snapshot: pages may have changed by themselves."
    } else {
        "The user had you on hold to do something themselves, and now lets you go on. `tabs` says what they did in yours. Before you act, look at those pages (snapshot, read) to see what it came to. Keep what they did, don't undo or repeat it, and change your plan if it calls for that; if you can't tell what they want now, ask."
    };
    json!({ "doing": "held", "tabs": changed, "note": note })
}

/// The person and the agent, while one is at work.
#[derive(Default)]
pub(super) struct AgentCompany {
    /// The tab the agent used last.
    tab: Option<TabId>,
    /// The agent's last request.
    asked: Option<Instant>,
    /// The person went to another tab, and gets to stay there.
    away: bool,
    /// The agent was told so.
    away_told: bool,
    /// Put on hold by the person.
    paused: bool,
    /// The agent's tabs when that began, and their addresses.
    before_hold: HashMap<TabId, String>,
    /// What they did until they let it go on, for the agent to hear once.
    after_hold: Option<(Instant, Value)>,
    tabs: HashMap<TabId, Company>,
    /// Tabs of the agent's that the person closed.
    closed: std::collections::HashSet<TabId>,
    /// Tabs working out of sight, laid out as if they showed.
    backstage: std::collections::HashSet<TabId>,
    /// The tab with the card and the pointer.
    pointer: Option<TabId>,
    /// Whether its tab showed at the last layout.
    seen: bool,
    /// What it's doing, if that takes as long as it takes.
    act: Option<Act>,
    /// The last thing it did that changed something, in words.
    did: Option<String>,
    /// What it said last about its work, if it's on a task.
    says: Option<String>,
    /// When it began.
    since: Option<Instant>,
    /// Every tab it used in this piece of work.
    used: std::collections::HashSet<TabId>,
}

/// Whether the agent may act in a tab now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    Agent,
    /// The person is busy in it.
    Person,
    Paused,
}

impl Controller {
    fn agent_at_work(&self) -> bool {
        self.agents_allowed()
            && (self.company.paused || self.company.asked.is_some_and(|t| t.elapsed() < FINISHED))
    }

    /// The agent asked for something.
    pub(super) fn agent_asked(&mut self) {
        if !self.agent_at_work() {
            // A new piece of work: what happened before is no news.
            // Except on hold: people may take their time to say "go on".
            let held = self.company.after_hold.take();
            self.agent_left();
            self.company.after_hold = held.filter(|(when, _)| when.elapsed() < HOLD_IS_NEWS);
        }
        self.company.asked = Some(Instant::now());
        self.company.since.get_or_insert_with(Instant::now);
    }

    /// Has the sidebar show the agent for a little while.
    pub(super) fn agent_shows(&mut self) {
        const SHOW_FOR: Duration = Duration::from_secs(20);
        self.agent_active_until = Some(Instant::now() + SHOW_FOR);
        self.ui_dirty = true;
        schedule(Timer::AgentIdle, SHOW_FOR.as_millis() as i64 + 500);
    }

    /// Forgets everything about an agent that is gone.
    pub(super) fn agent_left(&mut self) {
        self.pointer_leaves();
        for tab in std::mem::take(&mut self.company.backstage) {
            self.leave_backstage(tab);
        }
        self.company = AgentCompany::default();
        agent::set_paused(false);
    }

    /// For the sidebar.
    pub(super) fn agent_json(&self) -> Value {
        let company = &self.company;
        let shown = self.shown_tabs();
        let helping = company
            .tab
            .and_then(|t| company.tabs.get(&t))
            .is_some_and(Company::is_busy);
        let active = self.agent_active_until.is_some_and(|t| t > Instant::now());
        let review = crate::review::pending();
        let state = if company.paused {
            "paused"
        } else if review.is_some() {
            "review"
        } else if helping {
            "waiting"
        } else if company.tab.is_some_and(|t| !shown.contains(&t)) {
            "elsewhere"
        } else {
            "here"
        };
        json!({
            "enabled": self.agents_allowed(),
            "task": self.task_json(),
            "active": active || company.paused || self.task_runs(),
            "state": state,
            "pointer": self.session.agent_pointer,
            "review": review.as_ref().map(|r| &r.title),
            "review_files": review.as_ref().map(|r| r.files),
            "tab": company.tab.and_then(|t| self.session.tab(t)).map(|t| t.display_title()),
            "did": company.did,
        })
    }

    /// Runs the watcher in a page the agent uses.
    pub(super) fn watch_company(&mut self, tab: TabId) {
        if !self.automated.contains(&tab) || !self.agents_allowed() {
            return;
        }
        let Some(browser) = self.live.get(&tab).and_then(|l| l.view.browser()) else {
            return;
        };
        let page = browser.clone();
        in_world(&browser, WATCH_WORLD, WATCH_JS.to_owned(), move |_| {
            // Afterwards: without the Runtime domain enabled, which pages can
            // notice, only worlds that exist already get it.
            let binding = json!({ "name": WATCH_CALL, "executionContextName": WATCH_WORLD });
            remote::command(&page, "Runtime.addBinding", binding, |_| {});
        });
    }

    /// A report from the watcher in a browser's page.
    pub(super) fn company_event(&mut self, browser: c_int, event: Value) {
        let tab = self
            .live
            .iter()
            .find_map(|(id, live)| (live.view.browser()?.identifier() == browser).then_some(*id));
        let (Some(tab), true) = (tab, self.agent_at_work()) else {
            return;
        };
        let text = |key: &str| event[key].as_str().unwrap_or_default().to_owned();
        let (kind, id) = (text("kind"), text("id"));
        let company = self.company.tabs.entry(tab).or_default();
        if agent::was_acting(tab, event["at"].as_u64().unwrap_or(0)) {
            if kind == "type" {
                company.filled.insert(id);
            }
            return;
        }
        let Some((time, deed)) = read(&kind, company.filled.contains(&id)) else {
            return;
        };
        if let Some(deed) = deed {
            company.add(News {
                deed,
                id,
                label: text("label"),
            });
        }
        self.person_busy(tab, time);
    }

    fn person_busy(&mut self, tab: TabId, time: Duration) {
        let company = self.company.tabs.entry(tab).or_default();
        let was_busy = company.is_busy();
        company.hold(time);
        if !was_busy {
            self.pointer_mood();
        }
        self.ui_dirty = true;
        // The sidebar says when it's the agent's turn again.
        schedule(Timer::AgentIdle, time.as_millis() as i64 + 50);
    }

    /// Before something the person asked Circle for with a key, a menu or
    /// the sidebar: what it means for the agent's tab.
    pub(super) fn person_asks(&mut self, cmd: &Cmd) {
        if !self.agent_at_work() {
            return;
        }
        let active = self.session.active_tab();
        let action = match cmd {
            Cmd::Action(action) | Cmd::Ui(UiCmd::Action { action }) => Some(*action),
            _ => None,
        };
        let (tab, deed) = match (cmd, action) {
            (_, Some(Action::Back)) => (active, Deed::WentBack),
            (_, Some(Action::Forward)) => (active, Deed::WentForward),
            (_, Some(Action::Reload | Action::ReloadHard)) => (active, Deed::Reloaded),
            (Cmd::Ui(UiCmd::Navigate { new_tab: false, .. }), _) => (active, Deed::WentElsewhere),
            (Cmd::Ui(UiCmd::Reset { id }), _) => (Some(*id), Deed::WentElsewhere),
            _ => return,
        };
        if let Some(tab) = tab.filter(|t| self.automated.contains(t)) {
            let company = self.company.tabs.entry(tab).or_default();
            company.add(News {
                deed,
                id: String::new(),
                label: String::new(),
            });
            self.person_busy(tab, Duration::from_millis(2500));
        }
    }

    /// After it: whether they went to the agent's tab or to another.
    pub(super) fn person_asked(&mut self, active_before: Option<TabId>) {
        let active = self.session.active_tab();
        if !self.agent_at_work() || active == active_before {
            return;
        }
        let with_agent = self
            .company
            .tab
            .is_some_and(|tab| self.shown_tabs().contains(&tab));
        if self.company.away == with_agent {
            self.company.away = !with_agent;
            self.company.away_told = false;
            self.ui_dirty = true;
        }
    }

    /// A tab is closing, though not because the agent asked for it.
    pub(super) fn company_tab_closed(&mut self, tab: TabId) {
        self.company.tabs.remove(&tab);
        self.company.backstage.remove(&tab);
        if self.agent_at_work() && self.automated.contains(&tab) {
            self.company.closed.insert(tab);
        }
        if self.company.tab == Some(tab) {
            self.company.tab = None;
            // They're looking at another one by now.
            self.company.away = true;
        }
    }

    /// Whether the person is watching the agent: its tab shows, and they
    /// aren't doing something there. Then its other tabs may come to the
    /// front; otherwise the tab on screen is theirs, and stays.
    pub(super) fn follows_agent(&self) -> bool {
        let shown = self.shown_tabs();
        let company = &self.company;
        !company.away
            && (shown.is_empty() || company.tab.is_some_and(|t| shown.contains(&t)))
            && !shown
                .iter()
                .any(|t| company.tabs.get(t).is_some_and(Company::is_busy))
            && !self.person_is_at_it()
    }

    pub(super) fn person_is_at_it(&self) -> bool {
        self.in_front() && usage::idle_seconds() < AT_IT_SECS
    }

    /// Whether an agent is using a tab, to mark it in the sidebar. The one it
    /// is in now comes with `true`.
    pub(super) fn agent_in(&self, tab: TabId) -> Option<bool> {
        let working = self.task_runs()
            || self.company.paused
            || self.agent_active_until.is_some_and(|t| t > Instant::now());
        (working && self.agents_allowed() && self.company.used.contains(&tab))
            .then(|| self.company.tab == Some(tab))
    }

    /// Lays out a tab that isn't showing as if it were, so the agent can
    /// click, type and take pictures in it.
    fn work_backstage(&mut self, tab: TabId) {
        let Some(browser) = self.live.get(&tab).and_then(|l| l.view.browser()) else {
            return;
        };
        self.company.backstage.insert(tab);
        let size = self.pages.bounds();
        // Sent each time: a page in a new process starts without them.
        remote::command(
            &browser,
            "Emulation.setFocusEmulationEnabled",
            json!({ "enabled": true }),
            |_| {},
        );
        remote::command(
            &browser,
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": size.width.max(800),
                "height": size.height.max(600),
                "deviceScaleFactor": 0,
                "mobile": false,
            }),
            |_| {},
        );
    }

    fn leave_backstage(&self, tab: TabId) {
        if let Some(browser) = self.live.get(&tab).and_then(|l| l.view.browser()) {
            let off = json!({ "enabled": false });
            remote::command(&browser, "Emulation.setFocusEmulationEnabled", off, |_| {});
            remote::command(
                &browser,
                "Emulation.clearDeviceMetricsOverride",
                json!({}),
                |_| {},
            );
        }
    }

    /// Tabs that show have their real size again.
    pub(super) fn end_backstage(&mut self, shown: &[TabId]) {
        for tab in shown {
            if self.company.backstage.remove(tab) {
                self.leave_backstage(*tab);
            }
        }
    }

    pub(super) fn agent_idle(&mut self) {
        self.ui_dirty = true;
        if self.agent_active_until.is_some_and(|t| t > Instant::now())
            || self.company.paused
            // It may think for longer than that.
            || self.task_runs()
        {
            self.pointer_mood();
        } else {
            self.pointer_leaves();
            self.company.act = None;
            self.company.did = None;
            self.company.since = None;
            for tab in std::mem::take(&mut self.company.backstage) {
                self.leave_backstage(tab);
            }
        }
    }

    pub(super) fn pause_agent(&mut self, paused: bool) {
        if paused && !self.company.paused {
            self.company.before_hold = self.agent_pages();
        } else if !paused && self.company.paused {
            self.company.after_hold = Some((Instant::now(), self.hold_report()));
            // The agent is back any moment, if it's still there.
            self.agent_shows();
        }
        self.company.paused = paused;
        agent::set_paused(paused);
        if !paused {
            // "Continue" also means: I'm done here.
            for company in self.company.tabs.values_mut() {
                company.busy = None;
            }
        }
        self.pointer_mood();
        self.ui_dirty = true;
    }

    /// The tabs agents have to do with, and what's open in them.
    fn agent_pages(&self) -> HashMap<TabId, String> {
        self.automated
            .iter()
            .filter(|tab| !self.session.is_private_tab(**tab))
            .filter_map(|tab| Some((*tab, self.session.tab(*tab)?.url.clone())))
            .collect()
    }

    /// What the person did in the agent's tabs while it was on hold.
    fn hold_report(&mut self) -> Value {
        let before = std::mem::take(&mut self.company.before_hold);
        let now = self.agent_pages();
        let mut did: HashMap<TabId, Vec<String>> = HashMap::new();
        for (tab, company) in &mut self.company.tabs {
            let news = std::mem::take(&mut company.news);
            did.insert(*tab, news.iter().map(News::text).collect());
        }
        held(&before, &now, did)
    }

    /// Has the pointer do something in a tab that shows, and says whether it
    /// does. `call` is a call of one of its functions.
    fn pointer(&mut self, tab: TabId, call: String) -> bool {
        if !self.session.agent_pointer
            || !self.shown_tabs().contains(&tab)
            || self.session.is_private_tab(tab)
        {
            return false;
        }
        let Some(browser) = self.live.get(&tab).and_then(|l| l.view.browser()) else {
            return false;
        };
        if self.company.pointer != Some(tab) {
            self.pointer_leaves();
            self.company.pointer = Some(tab);
        }
        let again = browser.clone();
        let there = format!("window.__circlePointer ? (__circlePointer.{call}, true) : false");
        in_world(&browser, WATCH_WORLD, there, move |result| {
            if matches!(result, Some((Value::Bool(false), _))) {
                let code = format!("{}\n__circlePointer.{call}", pointer_js());
                in_world(&again, WATCH_WORLD, code, |_| {});
            }
        });
        true
    }

    /// Shows how things are with the agent in a tab, and what it's beginning.
    fn pointer_tells(&mut self, tab: TabId, act: Option<&Act>) -> bool {
        let company = &self.company;
        let busy = company.tabs.get(&tab).is_some_and(Company::is_busy);
        let (clip, text) = match (company.paused, busy) {
            (true, _) => ("rest", "On hold until you press Continue"),
            (_, true) => ("wait", "Your turn. The agent goes on when you're done"),
            _ => ("think", company.says.as_deref().unwrap_or("Thinking")),
        };
        let state = json!({
            "act": act,
            "mood": { "clip": clip, "text": text },
            "did": company.did.as_deref().unwrap_or_default(),
            "elapsed": company.since.map_or(0, |t| t.elapsed().as_millis() as u64),
        });
        self.pointer(tab, format!("tell({state})"))
    }

    /// Says how things are when the agent isn't beginning anything.
    fn pointer_mood(&mut self) {
        if let Some(tab) = self.company.pointer {
            self.pointer_tells(tab, None);
        }
    }

    /// The agent on a task said something about its work.
    pub(super) fn agent_says(&mut self, text: String) {
        self.company.says = Some(text);
        // What it's in the middle of goes on.
        if self.company.act.is_none() {
            self.pointer_mood();
        }
    }

    /// The person came to the tab the agent works in, or went elsewhere.
    pub(super) fn agent_is_seen(&mut self, shown: &[TabId]) {
        let tab = self.company.tab.filter(|t| shown.contains(t));
        let came = tab.is_some() && !self.company.seen;
        self.company.seen = tab.is_some();
        if let Some(tab) = tab.filter(|t| came && self.agent_in(*t).is_some()) {
            let act = self.company.act.clone();
            self.pointer_tells(tab, act.as_ref());
        }
    }

    /// The page the pointer was in was replaced by another.
    pub(super) fn pointer_returns(&mut self, tab: TabId) {
        if self.company.pointer == Some(tab) {
            let act = self.company.act.clone();
            self.pointer_tells(tab, act.as_ref());
        }
    }

    pub(super) fn pointer_leaves(&mut self) {
        self.pointer_parts(None);
    }

    /// Leaves after showing a shape with some words, if any.
    pub(super) fn pointer_parts(&mut self, last: Option<(&str, &str)>) {
        let Some(tab) = self.company.pointer.take() else {
            return;
        };
        if let Some(browser) = self.live.get(&tab).and_then(|l| l.view.browser()) {
            let (clip, text) = last.unzip();
            let leave = format!(
                "window.__circlePointer && __circlePointer.leave({}, {})",
                json!(clip),
                json!(text)
            );
            in_world(&browser, WATCH_WORLD, leave, |_| {});
        }
    }

    pub(super) fn show_agent_tab(&mut self) {
        if let Some(tab) = self.company.tab {
            self.activate(tab);
        }
    }
}

// ----- for the agent API (UI thread) -----------------------------------------

/// The tab for a request that names none: the agent's own while the person
/// is in another.
pub fn agent_default_tab() -> Option<TabId> {
    with_controller(|c| {
        let own = c.company.tab.filter(|t| c.session.tab(*t).is_some());
        // The tab on screen is only the agent's if it is using it.
        own.filter(|t| c.company.away || !c.shown_tabs().contains(t))
            .or_else(|| c.session.active_tab())
    })
    .flatten()
}

/// Gets a tab ready for the agent. One it wants to see comes to the front,
/// if the person isn't busy with another; otherwise it works out of sight.
pub fn agent_uses(tab: TabId, wants_front: bool) {
    with_controller(|c| {
        if c.session.is_private_tab(tab) {
            return;
        }
        let follows = c.follows_agent();
        c.company.tab = Some(tab);
        c.company.used.insert(tab);
        if c.shown_tabs().contains(&tab) {
            c.company.away = false;
        } else if wants_front && follows {
            c.activate(tab);
        } else {
            c.work_backstage(tab);
        }
        c.ui_dirty = true;
    });
}

/// Shows the agent beginning something in a tab. Says whether anyone can
/// see it.
pub fn agent_begins(tab: TabId, act: Act) -> bool {
    with_controller(|c| {
        c.company.act = act.ms.is_none().then(|| act.clone());
        c.pointer_tells(tab, Some(&act))
    })
    .unwrap_or(false)
}

/// The agent is done with that. `did` says so if it's worth telling.
pub fn agent_ends(did: Option<String>) {
    with_controller(|c| {
        c.company.act = None;
        if did.is_some() {
            c.company.did = did;
            // It said what it was about to do, and that's done now.
            c.company.says = None;
            c.ui_dirty = true;
        }
        c.pointer_mood();
    });
}

/// Takes the card and the pointer out of the picture, or puts them back. Tells `done` once
/// that has happened.
pub fn agent_pointer_shows(tab: TabId, on: bool, done: Sender<()>) {
    let browser = with_controller(|c| {
        let there = c.company.pointer == Some(tab);
        there.then(|| c.live.get(&tab)?.view.browser()).flatten()
    })
    .flatten();
    if let Some(browser) = browser {
        let code = format!("window.__circlePointer && __circlePointer.show({on})");
        in_world(&browser, WATCH_WORLD, code, move |_| {
            let _ = done.send(());
        });
    }
}

/// Whether the agent may bring something of its own to the front.
///
/// `asked`: it was asked to show it, which also may happen while the person
/// is in another app, such as where they talk to the agent.
pub fn agent_may_show(asked: bool) -> bool {
    with_controller(|c| c.follows_agent() || (asked && !c.company.away && !c.in_front()))
        .unwrap_or(false)
}

/// Says that the agent has something to show, instead of just showing it.
pub fn agent_points_at(tab: TabId) {
    with_controller(|c| {
        c.company.tab = Some(tab);
        let title = c.session.tab(tab).map(|t| t.display_title().to_owned());
        c.toast(format!(
            "The agent wants to show you “{}”",
            title.unwrap_or_default()
        ));
    });
}

/// Whether a tab is on its way to a page.
pub fn agent_tab_loads(tab: TabId) -> bool {
    with_controller(|c| c.live.get(&tab).is_some_and(|l| l.loading)).unwrap_or(false)
}

///
/// Without a tab, it's about being on hold only.
pub fn agent_turn(tab: Option<TabId>) -> Turn {
    with_controller(|c| {
        if c.company.paused {
            Turn::Paused
        } else if tab
            .and_then(|tab| c.company.tabs.get(&tab))
            .is_some_and(Company::is_busy)
        {
            Turn::Person
        } else {
            Turn::Agent
        }
    })
    .unwrap_or(Turn::Agent)
}

/// What the person did while the agent was on hold, once.
pub fn agent_was_held() -> Option<Value> {
    with_controller(|c| Some(c.company.after_hold.take()?.1)).flatten()
}

/// What the person did in a tab since the agent last heard, once.
pub fn agent_news(tab: TabId) -> Option<Value> {
    with_controller(|c| {
        let news = std::mem::take(&mut c.company.tabs.get_mut(&tab)?.news);
        (!news.is_empty()).then(|| report(&news))
    })
    .flatten()
}

/// Tells the agent, once, that the person is in another tab.
pub fn agent_told_away() -> Option<Value> {
    with_controller(|c| {
        if !c.company.away || c.company.away_told {
            return None;
        }
        c.company.away_told = true;
        Some(json!({
            "doing": "elsewhere",
            "note": "The user is busy in another tab. Go on in yours: it works without showing. Don't bring it to the front.",
        }))
    })
    .flatten()
}

/// Whether the person closed this tab of the agent's.
pub fn agent_tab_was_closed(tab: TabId) -> bool {
    with_controller(|c| c.company.closed.contains(&tab) && c.session.tab(tab).is_none())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn news(deed: Deed, id: &str, label: &str) -> News {
        News {
            deed,
            id: id.into(),
            label: label.into(),
        }
    }

    #[test]
    fn clicks_and_typing_are_help() {
        let mut company = Company::default();
        for _ in 0..5 {
            company.add(news(Deed::Typed, "1", "Email"));
        }
        company.add(news(Deed::Clicked, "2", "Continue"));
        let report = report(&company.news);
        assert_eq!(report["doing"], "helping");
        assert_eq!(
            report["did"],
            json!(["typed in “Email”", "clicked “Continue”"])
        );
    }

    #[test]
    fn going_elsewhere_takes_the_tab() {
        let all = [
            news(Deed::Clicked, "2", "Continue"),
            news(Deed::WentElsewhere, "", ""),
        ];
        assert_eq!(report(&all)["doing"], "took_over");
        // Back and reload are as likely to be help.
        assert_eq!(report(&[news(Deed::WentBack, "", "")])["doing"], "helping");
    }

    #[test]
    fn after_a_hold_says_what_changed() {
        let page = |url: &str| url.to_owned();
        let before = HashMap::from([
            (1, page("a")),
            (2, page("b")),
            (3, page("c")),
            (4, page("d")),
        ]);
        let now = HashMap::from([
            (1, page("a")),
            (2, page("b2")),
            (3, page("c")),
            (5, page("e")),
        ]);
        let did = HashMap::from([(3, vec![page("typed in “Email”")]), (4, vec![page("gone")])]);
        let report = held(&before, &now, did);
        assert_eq!(
            report["tabs"],
            json!([
                { "tab": 2, "did": [], "url": "b2", "url_before": "b" },
                { "tab": 3, "did": ["typed in “Email”"], "url": "c" },
                { "tab": 5, "did": [], "url": "e", "opened": true },
                { "tab": 4, "closed": true },
            ])
        );
        let quiet = held(&now, &now, HashMap::new());
        assert_eq!(quiet["tabs"], json!([]));
        assert_ne!(quiet["note"], report["note"]);
    }

    #[test]
    fn looking_around_is_no_news() {
        for kind in ["look", "focus"] {
            let (time, deed) = read(kind, false).unwrap();
            assert!(deed.is_none() && !time.is_zero(), "{kind}");
        }
        assert_eq!(read("type", true).unwrap().1, Some(Deed::Corrected));
        assert!(read("nonsense", false).is_none());
    }

    #[test]
    fn keeps_the_latest_news() {
        let mut company = Company::default();
        for i in 0..40 {
            company.add(news(Deed::Clicked, &i.to_string(), "x"));
        }
        assert_eq!(company.news.len(), MOST_NEWS);
        assert_eq!(company.news.last().unwrap().id, "39");
    }
}
