//! The agent API: high-level browser actions for AI agents, served by
//! `remote.rs` at `POST /api/<command>` while the user allows agent control.
//!
//! Commands run on the control server's worker threads. Browser state is
//! touched on the UI thread through the controller; page work goes through a
//! CDP session, so clicks and typing are real input events.
//!
//! The person may be using the browser at the same time: the agent waits its
//! turn in a tab they're busy in, and hears what they did there before it does
//! more (see `controller/agent_ui.rs`).

use crate::{
    controller::{self, Act, Turn},
    model::TabId,
    remote::{self, Session, call_on_ui},
    review,
};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const LOAD_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a command waits for the person to finish. The agent's own tools
/// give up on a command after a minute or so.
const PERSON_TIMEOUT: Duration = Duration::from_secs(35);
/// Commands that change something, for which the agent has to know what the
/// page is like now.
const ACTS: &[&str] = &[
    "close", "navigate", "back", "forward", "reload", "click", "type", "press", "scroll", "eval",
];

static LAST_ACTIVITY: AtomicU64 = AtomicU64::new(0);
/// On hold, for what comes in over the raw connection.
static PAUSED: AtomicBool = AtomicBool::new(false);
/// When agents clicked or typed (tab, from, until; Unix milliseconds), to
/// tell their input from the person's.
static ACTED: Mutex<VecDeque<(TabId, u64, u64)>> = Mutex::new(VecDeque::new());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn acted(tab: TabId, from: u64, until: u64) {
    let mut acted = ACTED.lock().unwrap();
    acted.push_back((tab, from, until));
    if acted.len() > 200 {
        acted.pop_front();
    }
}

/// An agent is about to send input to a tab over its own CDP connection.
pub fn acts_soon(tab: TabId) {
    let now = now_ms();
    acted(tab, now, now + 250);
}

/// Whether something that happened in a tab at `at` was an agent's doing.
pub fn was_acting(tab: TabId, at: u64) -> bool {
    ACTED
        .lock()
        .unwrap()
        .iter()
        .any(|(t, from, until)| *t == tab && (*from..=*until).contains(&at))
}

pub fn set_paused(paused: bool) {
    PAUSED.store(paused, Ordering::SeqCst);
}

pub fn is_paused() -> bool {
    PAUSED.load(Ordering::SeqCst)
}

/// Sends input to the page, on record as the agent's.
fn input(session: &mut Session, method: &str, params: Value) -> Result<(), String> {
    let from = now_ms();
    // On record before it happens: the page tells of it at once.
    acted(session.tab(), from, from + CALL_TIMEOUT.as_millis() as u64);
    let result = session.call(method, params, CALL_TIMEOUT);
    // What a click sets off, such as a field taking the focus, comes a
    // little later.
    let until = now_ms() + 60;
    let tab = session.tab();
    if let Some(entry) = ACTED
        .lock()
        .unwrap()
        .iter_mut()
        .rev()
        .find(|(t, f, _)| *t == tab && *f == from)
    {
        entry.2 = until;
    }
    result.map(|_| ())
}

/// Records that an agent is active, so Circle can show it in the sidebar.
pub fn note_activity() {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    LAST_ACTIVITY.store(now, Ordering::SeqCst);
    remote::run_on_ui(controller::note_agent_activity);
}

/// The commands, with a one-line description each (also used by `help`).
pub const COMMANDS: &[(&str, &str)] = &[
    ("tabs", "List open tabs and spaces"),
    ("open", "Open a URL in a new tab {url, background?}"),
    (
        "activate",
        "Show the user a tab {tab}; the other commands don't need it",
    ),
    ("close", "Close a tab {tab}"),
    ("navigate", "Load a URL or search in a tab {url, tab?}"),
    ("back", "Go back {tab?}"),
    ("forward", "Go forward {tab?}"),
    ("reload", "Reload {tab?}"),
    ("read", "Read a page's text {tab?, max_chars?}"),
    (
        "snapshot",
        "List interactive elements with refs {tab?, max?, visible?, filter?}",
    ),
    ("click", "Click an element {ref | selector, tab?}"),
    (
        "type",
        "Type into a field {text, ref | selector, clear?, submit?, tab?}",
    ),
    ("press", "Press a key {key, tab?}"),
    (
        "scroll",
        "Scroll the page {direction: up|down, amount?, tab?}",
    ),
    (
        "wait_for",
        "Wait for text or a selector {text | selector, timeout_ms?, tab?}",
    ),
    ("screenshot", "Capture the visible page as PNG {tab?}"),
    ("eval", "Evaluate JavaScript in the page {expression, tab?}"),
    (
        "review",
        "Show the user code changes to comment on {patch, title?, note?, folder?, review?, replies?: [{comment, text}]}",
    ),
    (
        "review_answer",
        "Wait half a minute for what they say or ask about them {review, replies?: [{comment, text}]}",
    ),
];

/// Runs a command once it's the agent's turn, and adds what the person did
/// in the meantime.
pub fn handle(command: &str, args: &Value) -> Result<Value, String> {
    match command {
        "review" => return bring_review(args),
        "review_answer" => return review_answer(&str_arg(args, "review")?, &args["replies"]),
        _ => {}
    }
    let tab = match command {
        "help" | "tabs" | "open" => None,
        _ => Some(tab_id(args)?),
    };
    if tab.is_some() || command == "open" {
        wait_for_turn(tab)?;
    }
    if (ACTS.contains(&command) || command == "open")
        && let Some(held) = call_on_ui(controller::agent_was_held)?
    {
        return Err(format!("Not done: you were on hold. {held}"));
    }
    if let Some(tab) = tab
        && ACTS.contains(&command)
        && let Some(news) = call_on_ui(move || controller::agent_news(tab))?
    {
        return Err(stepped_in(tab, &news));
    }
    let mut did = None;
    let result = run_command(command, args, &mut did);
    call_on_ui(move || controller::agent_ends(did))?;
    if let (Some(tab), Err(_)) = (tab, &result) {
        begin(tab, brief("oops", "That didn't work", 1800), 0)?;
    }
    let mut result = result?;
    if let Some(object) = result.as_object_mut()
        // `eval` returns what the page says, as it is.
        && command != "eval"
    {
        let news = match (tab, call_on_ui(controller::agent_was_held)?) {
            (_, Some(held)) => Some(held),
            (Some(tab), None) => call_on_ui(move || controller::agent_news(tab))?,
            (None, None) => None,
        };
        let news = match news {
            Some(news) => Some(news),
            None => call_on_ui(controller::agent_told_away)?,
        };
        if let Some(news) = news {
            object.insert("user".into(), news);
        }
    }
    Ok(result)
}

/// Shows changes to the person in a tab of Circle's own.
fn bring_review(args: &Value) -> Result<Value, String> {
    if !call_on_ui(controller::agent_may_open)? {
        return Err("Circle is in fap mode, where agents can't open tabs".into());
    }
    let id = review::bring(args)?;
    let shown = id.clone();
    call_on_ui(move || controller::agent_brings_review(&shown))?;
    Ok(json!({ "review": id }))
}

/// Waits a while for what the person says about them, after answering what
/// they asked.
fn review_answer(id: &str, replies: &Value) -> Result<Value, String> {
    if replies.as_array().is_some_and(|r| !r.is_empty()) {
        review::reply(id, replies)?;
        let tab = id.to_owned();
        call_on_ui(move || controller::agent_answers_question(&tab))?;
    }
    let start = Instant::now();
    let mut beat = 0;
    loop {
        if let Some(answer) = review::answer(id)? {
            // The sidebar said that it was waiting.
            let tab = id.to_owned();
            let _ = call_on_ui(move || controller::review_heard(&tab));
            return Ok(answer);
        }
        let tab = id.to_owned();
        if !call_on_ui(move || controller::review_is_open(&tab))? {
            return Ok(json!({
                "review": id,
                "state": "closed",
                "next": "The user closed the review without an answer, which isn't approval. Ask what they'd like to do.",
            }));
        }
        if start.elapsed() > PERSON_TIMEOUT {
            return Ok(json!({
                "review": id,
                "state": "waiting",
                "next": "The user is still reviewing. Call review_feedback with this `review` to keep waiting. If you can't wait any longer, tell them to say when they're done, and call it then.",
            }));
        }
        sleep(Duration::from_millis(300));
        // Keeps the sidebar saying that the agent waits.
        beat += 1;
        if beat % 15 == 0 {
            note_activity();
        }
    }
}

/// The page hears nothing more once it is on its way out.
const LOAD_LEAD: u64 = 120;

/// `circle-mcp` knows this by its first words, and asks again by itself for
/// agents that can wait that long.
const HELD_TEXT: &str = "On hold: the user is doing something themselves before you go on, so nothing was done. Make the same call again to keep waiting. If you can't wait any longer, tell them where you got to; they press Continue in Circle's sidebar when they're done, and your next call after that says what they did. Don't work around it.";

/// Waits while the person is busy in the tab, or has the agent on hold.
fn wait_for_turn(tab: Option<TabId>) -> Result<(), String> {
    let start = Instant::now();
    loop {
        let turn = call_on_ui(move || controller::agent_turn(tab))?;
        if turn == Turn::Agent {
            return Ok(());
        }
        if start.elapsed() > PERSON_TIMEOUT {
            return Err(match turn {
                Turn::Paused => HELD_TEXT.into(),
                _ => format!(
                    "The user is still busy in tab {}, so nothing was done. Do something that doesn't need this tab, or try again in a while.",
                    tab.unwrap_or_default()
                ),
            });
        }
        sleep(Duration::from_millis(200));
        // Keeps the sidebar saying that the agent waits.
        if start.elapsed().as_millis() % 5000 < 200 {
            note_activity();
        }
    }
}

/// Why a command wasn't run: the page isn't the one the agent knew.
fn stepped_in(tab: TabId, news: &Value) -> String {
    let did: Vec<&str> = news["did"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let at = page_info(tab).ok();
    let at = at.as_ref().and_then(|p| p["url"].as_str());
    format!(
        "Not done: the user did something in tab {tab} first. They {}.{} {} Take a new snapshot before you act: refs may have changed.",
        did.join(", then "),
        at.map_or_else(String::new, |url| format!(" The page is now {url}.")),
        news["note"].as_str().unwrap_or_default(),
    )
}

/// `did` gets what the person may want to know was done, in a few words.
fn run_command(command: &str, args: &Value, did: &mut Option<String>) -> Result<Value, String> {
    match command {
        "help" => Ok(json!(
            COMMANDS
                .iter()
                .map(|(n, d)| json!({ "command": n, "description": d }))
                .collect::<Vec<_>>()
        )),
        "tabs" => call_on_ui(controller::agent_tabs),
        "open" => {
            let url = str_arg(args, "url")?;
            let background = args
                .get("background")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let show = !background && call_on_ui(|| controller::agent_may_show(false))?;
            let place = place(&url);
            let tab = call_on_ui(move || controller::agent_open(&url, !show))??;
            if !background {
                call_on_ui(move || controller::agent_uses(tab, false))?;
                begin(tab, long("load", format!("Opening {place}")), 0)?;
                wait_for_load(tab)?;
                *did = Some(format!("Opened {place}"));
            }
            Ok(json!({ "tab": tab }))
        }
        "activate" => {
            let tab = tab_arg(args)?;
            let show = call_on_ui(|| controller::agent_may_show(true))?;
            if show {
                call_on_ui(move || controller::agent_activate(tab))?;
            } else {
                call_on_ui(move || controller::agent_points_at(tab))?;
            }
            Ok(json!({ "tab": tab, "shown": show }))
        }
        "close" => {
            let tab = tab_arg(args)?;
            call_on_ui(move || controller::agent_close(tab))?;
            Ok(json!({ "closed": tab }))
        }
        "navigate" => {
            let tab = tab_arg(args)?;
            let url = str_arg(args, "url")?;
            let place = place(&url);
            begin(tab, long("load", format!("Opening {place}")), LOAD_LEAD)?;
            call_on_ui(move || controller::agent_navigate(tab, &url))??;
            wait_for_load(tab)?;
            *did = Some(format!("Opened {place}"));
            page_info(tab)
        }
        "back" | "forward" | "reload" => {
            let tab = tab_arg(args)?;
            let (expression, doing, done) = match command {
                "back" => ("history.back()", "Going back", "Went back"),
                "forward" => ("history.forward()", "Going forward", "Went forward"),
                _ => (
                    "location.reload()",
                    "Reloading the page",
                    "Reloaded the page",
                ),
            };
            begin(tab, long("load", doing), LOAD_LEAD)?;
            evaluate(tab, expression)?;
            wait_for_load(tab)?;
            *did = Some(done.into());
            page_info(tab)
        }
        "read" => {
            let tab = tab_arg(args)?;
            let max = args
                .get("max_chars")
                .and_then(Value::as_u64)
                .unwrap_or(20_000);
            begin(tab, brief("read", "Reading the page", 1800), 0)?;
            evaluate(tab, &format!("({READ_JS})({max})"))
        }
        "snapshot" => {
            let tab = tab_arg(args)?;
            let doing = match args.get("filter").and_then(Value::as_str) {
                Some(filter) if !filter.trim().is_empty() => {
                    format!("Looking for {}", quoted(filter))
                }
                _ => "Looking over the page".into(),
            };
            begin(tab, brief("read", doing, 1800), 0)?;
            let options = json!({
                "max": args.get("max").and_then(Value::as_u64).unwrap_or(400),
                "visible": args.get("visible").and_then(Value::as_bool).unwrap_or(false),
                "filter": args.get("filter").and_then(Value::as_str).unwrap_or_default(),
            });
            evaluate(tab, &format!("({SNAPSHOT_JS})({options})"))
        }
        "click" => {
            let tab = shown_tab(args)?;
            let target = element_target(args)?;
            let mut session = open_session(tab)?;
            let spot = find(&mut session, &target)?;
            // A click as the pointer's tip comes down.
            let spot = go_to(
                &mut session,
                "tap",
                ("Clicking", "Clicked"),
                &target,
                spot,
                550,
            )?;
            click_at(&mut session, spot.point)?;
            *did = Some(spot.say("Clicked"));
            sleep(Duration::from_millis(300));
            drop(session);
            page_info(tab)
        }
        "type" => {
            let tab = shown_tab(args)?;
            let text = str_arg(args, "text")?;
            let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(true);
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            let mut session = open_session(tab)?;
            if let Ok(target) = element_target(args) {
                let spot = find(&mut session, &target)?;
                let spot = go_to(
                    &mut session,
                    "type",
                    ("Typing in", "Typed in"),
                    &target,
                    spot,
                    350,
                )?;
                click_at(&mut session, spot.point)?;
                if clear {
                    run(&mut session, &format!("({CLEAR_JS})({})", json!(target)))?;
                }
                *did = Some(spot.say("Typed in"));
            } else {
                begin(tab, on_focus("Typing"), 0)?;
                *did = Some("Typed".into());
            }
            input(&mut session, "Input.insertText", json!({ "text": text }))?;
            if submit {
                press_key(&mut session, "Enter")?;
                sleep(Duration::from_millis(500));
            }
            drop(session);
            if submit {
                wait_for_load(tab)?;
            }
            page_info(tab)
        }
        "press" => {
            let tab = shown_tab(args)?;
            let key = str_arg(args, "key")?;
            begin(tab, on_focus(&format!("Pressing {key}")), 0)?;
            let mut session = open_session(tab)?;
            press_key(&mut session, &key)?;
            *did = Some(format!("Pressed {key}"));
            Ok(json!({ "pressed": key }))
        }
        "scroll" => {
            let tab = tab_arg(args)?;
            let amount = args.get("amount").and_then(Value::as_i64).unwrap_or(600);
            let sign = if args.get("direction").and_then(Value::as_str) == Some("up") {
                -1
            } else {
                1
            };
            let (clip, doing) = if sign < 0 {
                ("rise", "Scrolling up")
            } else {
                ("scroll", "Scrolling down")
            };
            begin(tab, brief(clip, doing, 1000), 0)?;
            evaluate(
                tab,
                &format!(
                    "(window.scrollBy(0, {}), {{scrollY: Math.round(scrollY), height: document.documentElement.scrollHeight}})",
                    sign * amount
                ),
            )
        }
        "wait_for" => {
            let tab = tab_arg(args)?;
            let timeout = Duration::from_millis(
                args.get("timeout_ms")
                    .and_then(Value::as_u64)
                    .unwrap_or(10_000),
            );
            let check = match (
                args.get("text").and_then(Value::as_str),
                args.get("selector").and_then(Value::as_str),
            ) {
                (Some(text), _) => format!(
                    "document.body && document.body.innerText.includes({})",
                    json!(text)
                ),
                (_, Some(selector)) => format!("!!document.querySelector({})", json!(selector)),
                _ => return Err("give text or selector".into()),
            };
            if evaluate(tab, &check)? != json!(true) {
                let what = args.get("text").and_then(Value::as_str);
                let what = what.map_or("the page".into(), quoted);
                begin(tab, long("load", format!("Waiting for {what}")), 0)?;
            }
            let start = Instant::now();
            while start.elapsed() < timeout {
                if evaluate(tab, &check)? == json!(true) {
                    return Ok(json!({ "found": true }));
                }
                sleep(Duration::from_millis(250));
            }
            Err("timed out waiting".into())
        }
        "screenshot" => {
            let tab = shown_tab(args)?;
            sleep(Duration::from_millis(150));
            let mut session = open_session(tab)?;
            pointer_shows(tab, false);
            let result = session.call(
                "Page.captureScreenshot",
                json!({ "format": "png" }),
                CALL_TIMEOUT,
            );
            pointer_shows(tab, true);
            let result = result?;
            begin(tab, brief("look", "Took a picture of the page", 1200), 0)?;
            Ok(
                json!({ "mime": "image/png", "data": result.get("data").cloned().unwrap_or_default() }),
            )
        }
        "eval" => {
            let tab = tab_arg(args)?;
            let expression = str_arg(args, "expression")?;
            begin(
                tab,
                brief("script", "Running a script on the page", 1200),
                0,
            )?;
            evaluate(tab, &expression)
        }
        _ => Err(format!("unknown command '{command}'")),
    }
}

/// Shows whoever is looking what the agent begins to do, and gives them `lead`
/// milliseconds to see it first. Says whether anyone is.
fn begin(tab: TabId, act: Act, lead: u64) -> Result<bool, String> {
    let seen = call_on_ui(move || controller::agent_begins(tab, act))?;
    if seen {
        sleep(Duration::from_millis(lead));
    }
    Ok(seen)
}

/// Something that takes no time, shown for `ms` so it can be read.
fn brief(clip: &'static str, text: impl Into<String>, ms: u32) -> Act {
    Act {
        ms: Some(ms),
        ..long(clip, text)
    }
}

/// Something shown until the command is done.
fn long(clip: &'static str, text: impl Into<String>) -> Act {
    Act {
        clip,
        text: text.into(),
        ..Act::default()
    }
}

/// Keys go to the element with the focus.
fn on_focus(text: &str) -> Act {
    Act {
        target: Some(":focus".into()),
        ..brief("type", text, 900)
    }
}

/// Shows the agent going to an element. Returns where that is by the time it
/// gets there: pages move while they load.
fn go_to(
    session: &mut Session,
    clip: &'static str,
    (doing, done): (&str, &str),
    target: &str,
    spot: Spot,
    lead: u64,
) -> Result<Spot, String> {
    let act = Act {
        target: Some(target.to_owned()),
        x: Some(spot.point.0),
        y: Some(spot.point.1),
        done: Some(spot.say(done)),
        ..brief(clip, spot.say(doing), 900)
    };
    if begin(session.tab(), act, lead)? {
        return Ok(find(session, target).unwrap_or(spot));
    }
    Ok(spot)
}

/// Something from a page or the agent, short enough to show.
fn quoted(text: &str) -> String {
    const MOST: usize = 40;
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= MOST {
        return format!("“{text}”");
    }
    let start: String = text.chars().take(MOST).collect();
    format!("“{}…”", start.trim_end())
}

/// What to call an address or a search: its site, or what's searched for.
fn place(input: &str) -> String {
    let input = input.trim();
    let site = |url: &str| {
        let url = url::Url::parse(url).ok()?;
        let host = url.host_str()?;
        Some(host.strip_prefix("www.").unwrap_or(host).to_owned())
    };
    if input.contains("://") {
        return site(input).unwrap_or_else(|| "a page".into());
    }
    if input.contains(char::is_whitespace) || !input.contains(['.', ':']) {
        return quoted(input);
    }
    site(&format!("https://{input}")).unwrap_or_else(|| "a page".into())
}

/// Hides the pointer, or shows it again, and waits until that's done. (Nothing
/// is sent when it isn't there.)
fn pointer_shows(tab: TabId, on: bool) {
    let (tx, rx) = std::sync::mpsc::channel();
    remote::run_on_ui(move || controller::agent_pointer_shows(tab, on, tx));
    let _ = rx.recv_timeout(Duration::from_millis(500));
}

fn str_arg(args: &Value, name: &str) -> Result<String, String> {
    args.get(name)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| format!("missing '{name}'"))
}

/// The tab named in `args`, or the active one (the agent's own, while the
/// person is in another).
fn tab_id(args: &Value) -> Result<TabId, String> {
    let tab = match args.get("tab") {
        Some(Value::Number(n)) => n.as_u64().ok_or("bad tab id")?,
        Some(Value::String(s)) => s.parse().map_err(|_| "bad tab id")?,
        _ => call_on_ui(controller::agent_default_tab)?.ok_or("no tab is open")?,
    };
    if call_on_ui(move || controller::agent_tab_was_closed(tab))? {
        return Err(format!(
            "The user closed tab {tab}. If you still need the page, open it again in a new tab; if they may have meant you to stop, ask."
        ));
    }
    Ok(tab)
}

/// Like `tab_id`, with the tab loaded and laid out.
fn tab_arg(args: &Value) -> Result<TabId, String> {
    use_tab(args, false)
}

/// Like `tab_arg`, but shows the tab too, unless the person is busy with
/// another one.
fn shown_tab(args: &Value) -> Result<TabId, String> {
    use_tab(args, true)
}

fn use_tab(args: &Value, show: bool) -> Result<TabId, String> {
    let tab = tab_id(args)?;
    call_on_ui(move || controller::agent_ensure_loaded(tab))??;
    call_on_ui(move || controller::agent_uses(tab, show))?;
    Ok(tab)
}

fn element_target(args: &Value) -> Result<String, String> {
    if let Some(r) = args.get("ref").and_then(Value::as_str) {
        return Ok(format!("[data-circle-ref=\"{}\"]", r.replace('"', "")));
    }
    args.get("selector")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "give a ref (from snapshot) or a selector".into())
}

/// Opens a session, retrying briefly while a new tab's browser starts.
fn open_session(tab: TabId) -> Result<Session, String> {
    // Private tabs are off limits to agents.
    if !crate::remote::call_on_ui(move || crate::controller::agent_may_use(tab))? {
        return Err(format!("no tab {tab}"));
    }
    let start = Instant::now();
    loop {
        match Session::open(tab) {
            Ok(session) => return Ok(session),
            Err(err) if start.elapsed() > Duration::from_secs(5) => return Err(err),
            Err(_) => sleep(Duration::from_millis(100)),
        }
    }
}

fn run(session: &mut Session, expression: &str) -> Result<Value, String> {
    let result = session.call(
        "Runtime.evaluate",
        json!({ "expression": expression, "returnByValue": true, "awaitPromise": true }),
        CALL_TIMEOUT,
    )?;
    if let Some(details) = result.get("exceptionDetails") {
        let text = details
            .pointer("/exception/description")
            .or_else(|| details.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("script error");
        return Err(text.to_owned());
    }
    Ok(result
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

fn evaluate(tab: TabId, expression: &str) -> Result<Value, String> {
    let mut session = open_session(tab)?;
    run(&mut session, expression)
}

fn page_info(tab: TabId) -> Result<Value, String> {
    let info = evaluate(tab, "({url: location.href, title: document.title})")?;
    Ok(json!({ "tab": tab, "url": info["url"], "title": info["title"] }))
}

fn wait_for_load(tab: TabId) -> Result<(), String> {
    // Give a navigation a moment to replace the old document first.
    sleep(Duration::from_millis(300));
    let start = Instant::now();
    while start.elapsed() < LOAD_TIMEOUT {
        // Until a slow server answers, the old document is still there.
        if !call_on_ui(move || controller::agent_tab_loads(tab))?
            && let Ok(state) = evaluate(tab, "document.readyState")
            && state == "complete"
        {
            return Ok(());
        }
        sleep(Duration::from_millis(200));
    }
    Ok(()) // Slow pages are still usable; the agent can wait_for content.
}

/// Where an element is, and what it's called on the page.
struct Spot {
    point: (f64, f64),
    label: String,
}

impl Spot {
    /// Such as: Clicked “Sign in”.
    fn say(&self, what: &str) -> String {
        match self.label.trim() {
            "" if what.ends_with(" in") => format!("{what} a field"),
            "" => what.to_owned(),
            label => format!("{what} {}", quoted(label)),
        }
    }
}

/// Brings an element into view.
fn find(session: &mut Session, selector: &str) -> Result<Spot, String> {
    let found = run(session, &format!("({FIND_JS})({})", json!(selector)))?;
    match (found["x"].as_f64(), found["y"].as_f64()) {
        (Some(x), Some(y)) => Ok(Spot {
            point: (x, y),
            label: found["label"].as_str().unwrap_or_default().to_owned(),
        }),
        _ => Err(found["error"]
            .as_str()
            .unwrap_or("element not found; take a new snapshot")
            .to_owned()),
    }
}

fn click_at(session: &mut Session, (x, y): (f64, f64)) -> Result<(), String> {
    for (kind, buttons) in [("mouseMoved", 0), ("mousePressed", 1), ("mouseReleased", 0)] {
        let mut params = json!({ "type": kind, "x": x, "y": y, "buttons": buttons });
        if kind != "mouseMoved" {
            params["button"] = json!("left");
            params["clickCount"] = json!(1);
        }
        input(session, "Input.dispatchMouseEvent", params)?;
    }
    Ok(())
}

fn press_key(session: &mut Session, key: &str) -> Result<(), String> {
    let (code, key_code, text) = match key {
        "Enter" => ("Enter", 13, "\r"),
        "Tab" => ("Tab", 9, ""),
        "Escape" => ("Escape", 27, ""),
        "Backspace" => ("Backspace", 8, ""),
        "ArrowDown" => ("ArrowDown", 40, ""),
        "ArrowUp" => ("ArrowUp", 38, ""),
        "ArrowLeft" => ("ArrowLeft", 37, ""),
        "ArrowRight" => ("ArrowRight", 39, ""),
        "PageDown" => ("PageDown", 34, ""),
        "PageUp" => ("PageUp", 33, ""),
        "Space" | " " => ("Space", 32, " "),
        other => return Err(format!("unsupported key '{other}'")),
    };
    let key_name = if key == "Space" { " " } else { key };
    let mut down = json!({ "type": "keyDown", "key": key_name, "code": code, "windowsVirtualKeyCode": key_code });
    if !text.is_empty() {
        down["text"] = json!(text);
    }
    input(session, "Input.dispatchKeyEvent", down)?;
    input(
        session,
        "Input.dispatchKeyEvent",
        json!({ "type": "keyUp", "key": key_name, "code": code, "windowsVirtualKeyCode": key_code }),
    )?;
    Ok(())
}

const READ_JS: &str = r#"(max) => {
  const text = (document.body ? document.body.innerText : "").replace(/\n{3,}/g, "\n\n");
  return { url: location.href, title: document.title, text: text.slice(0, max), truncated: text.length > max };
}"#;

const SNAPSHOT_JS: &str = r#"({ max, visible, filter }) => {
  document.querySelectorAll("[data-circle-ref]").forEach((e) => e.removeAttribute("data-circle-ref"));
  const selector = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[onclick],[tabindex]:not([tabindex="-1"])';
  const textOf = (e) => (e?.innerText || e?.textContent || "").trim();
  // A link around an image or icon is named by what's inside it.
  const inside = (el) => {
    for (const child of el.querySelectorAll("img[alt],[aria-label],[title],svg title")) {
      const name = child.getAttribute("alt") || child.getAttribute("aria-label") || child.getAttribute("title") || (child.matches("svg title") ? child.textContent : "");
      if (name.trim()) return name;
    }
    return "";
  };
  const labelOf = (el) => {
    const by = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && textOf(document.getElementById(id))).filter(Boolean).join(" ");
    // A password never goes into the label.
    const value = el.type === "password" ? "" : el.value;
    return String(by || el.getAttribute("aria-label") || el.innerText?.trim() || value || el.placeholder || el.title || el.getAttribute("alt") || textOf(el.labels?.[0]) || inside(el))
      .trim().replace(/\s+/g, " ").slice(0, 100);
  };
  const wanted = (filter || "").toLowerCase();
  const out = [];
  let total = 0;
  for (const el of document.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || style.visibility === "hidden" || style.display === "none" || el.disabled) continue;
    const offscreen = r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth;
    if (visible && offscreen) continue;
    const label = labelOf(el);
    if (wanted && !label.toLowerCase().includes(wanted) && !(typeof el.href === "string" && el.href.toLowerCase().includes(wanted))) continue;
    total++;
    if (out.length >= max) continue;
    const ref = "e" + (out.length + 1);
    el.setAttribute("data-circle-ref", ref);
    const item = { ref, tag: el.tagName.toLowerCase(), label };
    if (el.getAttribute("role")) item.role = el.getAttribute("role");
    if (el.type && el.tagName !== "BUTTON") item.type = el.type;
    if (el.href) item.href = el.href;
    if (el.checked) item.checked = true;
    if (offscreen) item.offscreen = true;
    out.push(item);
  }
  return { url: location.href, title: document.title, total, truncated: total > out.length, elements: out };
}"#;

const FIND_JS: &str = r#"(selector) => {
  const el = document.querySelector(selector);
  if (!el) return { error: "element not found; take a new snapshot" };
  // At once, also where the page scrolls smoothly: it is measured next.
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  const button = /^(button|submit|reset)$/.test(el.type);
  // What a field holds is never its name.
  const field = el.isContentEditable || (el.matches("input,textarea,select,[role=textbox]") && !button);
  const by = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id && document.getElementById(id)?.textContent) || "").join(" ").trim();
  const label = by || el.getAttribute("aria-label") || (field
    ? el.labels?.[0]?.innerText || el.placeholder || el.title || el.name
    : el.innerText?.trim() || (button && el.value) || el.title || el.getAttribute("alt") || el.querySelector("img[alt]")?.alt || el.querySelector("svg title")?.textContent);
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: String(label || "").slice(0, 200) };
}"#;

const CLEAR_JS: &str = r#"(selector) => {
  const el = document.querySelector(selector);
  if (!el) return false;
  if ("value" in el) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter ? setter.call(el, "") : (el.value = "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (el.isContentEditable) {
    el.textContent = "";
  }
  return true;
}"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn element_targets_prefer_refs() {
        assert_eq!(
            element_target(&json!({ "ref": "e3" })).unwrap(),
            "[data-circle-ref=\"e3\"]"
        );
        assert_eq!(
            element_target(&json!({ "ref": "e\"]x" })).unwrap(),
            "[data-circle-ref=\"e]x\"]"
        );
        assert_eq!(element_target(&json!({ "selector": "#q" })).unwrap(), "#q");
        assert!(element_target(&json!({})).is_err());
    }

    #[test]
    fn says_what_it_does() {
        assert_eq!(quoted(" Sign \n in "), "“Sign in”");
        assert_eq!(quoted(&"a".repeat(60)), format!("“{}…”", "a".repeat(40)));
        assert_eq!(place("https://www.example.com/a?b"), "example.com");
        assert_eq!(place("example.com/a"), "example.com");
        assert_eq!(place("localhost:3000"), "localhost");
        assert_eq!(place("cheap flights"), "“cheap flights”");
        let spot = |label: &str| Spot {
            point: (0.0, 0.0),
            label: label.into(),
        };
        assert_eq!(spot("Email").say("Typing in"), "Typing in “Email”");
        assert_eq!(spot("").say("Typing in"), "Typing in a field");
        assert_eq!(spot(" ").say("Clicked"), "Clicked");
    }

    #[test]
    fn tells_agents_from_people() {
        acted(901, 1000, 1200);
        assert!(was_acting(901, 1100));
        assert!(!was_acting(901, 1201));
        assert!(!was_acting(902, 1100), "another tab");
    }

    #[test]
    fn acts_are_commands() {
        for act in ACTS {
            assert!(COMMANDS.iter().any(|(name, _)| name == act), "{act}");
        }
    }

    #[test]
    fn every_command_is_documented() {
        let names: Vec<_> = COMMANDS.iter().map(|(name, _)| *name).collect();
        for name in [
            "tabs",
            "open",
            "snapshot",
            "click",
            "type",
            "read",
            "screenshot",
        ] {
            assert!(names.contains(&name), "{name} missing from COMMANDS");
        }
    }
}
