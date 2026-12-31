//! A private, browser-wide DevTools connection to Chromium over a pipe
//! (`--remote-debugging-pipe`), which only this process holds: no port is
//! opened, so neither websites nor agents can reach it. Circle uses it for
//! what has no CEF API, such as loading and removing extensions.
//!
//! Chromium reads commands from fd 3 and writes replies to fd 4 (on Windows,
//! the handles named by `--remote-debugging-io-pipes`); each message is JSON
//! ending in a NUL byte.

use crate::extensions::{BRIDGE_ID, is_id};
use crate::remote::run_on_ui;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

type Reply = Box<dyn FnOnce(Result<Value, String>) + Send>;

struct Pipe {
    writer: Mutex<std::fs::File>,
    pending: Mutex<HashMap<u64, Reply>>,
    next: AtomicU64,
}

static PIPE: OnceLock<Pipe> = OnceLock::new();
/// The session to the background script of Circle's bridge extension, which
/// also keeps it from going to sleep.
static BRIDGE: Mutex<Option<String>> = Mutex::new(None);
/// Gives an extension's background script its `chrome.tabs`.
const EXT_SHIM: &str = include_str!("../ui/ext-shim.js");
/// The function the bridge calls to reach Circle.
const BRIDGE_CALL: &str = "circleCall";
/// The switches that tell Chromium about the pipe, once it is set up.
static SWITCHES: OnceLock<Vec<(String, Option<String>)>> = OnceLock::new();

/// Sets up the pipe. Call once in the browser process, before CEF starts.
pub fn init() {
    match open() {
        Ok((reader, writer, mut switches)) => {
            switches.push(("enable-unsafe-extension-debugging".into(), None));
            let _ = SWITCHES.set(switches);
            let _ = PIPE.set(Pipe {
                writer: Mutex::new(writer),
                pending: Mutex::new(HashMap::new()),
                next: AtomicU64::new(1),
            });
            std::thread::Builder::new()
                .name("circle-engine".into())
                .spawn(move || read_loop(reader))
                .ok();
        }
        Err(err) => eprintln!("circle: no engine pipe ({err}); extensions are off"),
    }
}

/// The command-line switches to add to the browser process.
pub fn switches() -> &'static [(String, Option<String>)] {
    SWITCHES.get().map(Vec::as_slice).unwrap_or(&[])
}

pub fn available() -> bool {
    PIPE.get().is_some()
}

/// Sends a browser-level DevTools command; `reply` runs on the UI thread.
pub fn call(
    method: &str,
    params: Value,
    reply: impl FnOnce(Result<Value, String>) + Send + 'static,
) {
    call_in(None, method, params, reply);
}

/// The same, to one session.
fn call_in(
    session: Option<&str>,
    method: &str,
    params: Value,
    reply: impl FnOnce(Result<Value, String>) + Send + 'static,
) {
    let Some(pipe) = PIPE.get() else {
        reply(Err("the engine pipe isn't available".into()));
        return;
    };
    let id = pipe.next.fetch_add(1, Ordering::Relaxed);
    pipe.pending.lock().unwrap().insert(id, Box::new(reply));
    let mut message = json!({ "id": id, "method": method, "params": params });
    if let Some(session) = session {
        message["sessionId"] = json!(session);
    }
    let mut message = message.to_string().into_bytes();
    message.push(0);
    let sent = pipe.writer.lock().unwrap().write_all(&message);
    if let Err(err) = sent
        && let Some(reply) = pipe.pending.lock().unwrap().remove(&id)
    {
        reply(Err(format!("couldn't reach the engine: {err}")));
    }
}

fn read_loop(reader: std::fs::File) {
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(0, &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if buffer.last() == Some(&0) {
            buffer.pop();
        }
        let Ok(message) = serde_json::from_slice::<Value>(&buffer) else {
            continue;
        };
        let Some(id) = message.get("id").and_then(Value::as_u64) else {
            event(&message);
            continue;
        };
        let Some(reply) = PIPE
            .get()
            .and_then(|p| p.pending.lock().unwrap().remove(&id))
        else {
            continue;
        };
        let result = match message.get("error") {
            Some(error) => Err(error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error")
                .to_owned()),
            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
        };
        run_on_ui(move || reply(result));
    }
}

/// The code that gives an extension's page or background script Circle's
/// `chrome.tabs`, if `url` is one.
pub fn extension_shim(url: &str) -> Option<String> {
    let id = url.strip_prefix("chrome-extension://")?.split('/').next()?;
    // Chromium's own PDF viewer is an extension too.
    let own = id == BRIDGE_ID || id == "mhjfbmdgcfjbbpaeojofohoefgiehjai";
    (is_id(id) && !own).then(|| format!("{}({});", EXT_SHIM.trim_end(), json!(BRIDGE_ID)))
}

/// Whether Chromium holds background scripts for Circle yet.
enum Watch {
    Off,
    /// Asked for; these wait for it.
    Starting(Vec<Then>),
    On,
}

type Then = Box<dyn FnOnce() + Send>;

static WATCH: Mutex<Watch> = Mutex::new(Watch::Off);

/// Has Chromium hold each background script (and website's service worker, as
/// it can't tell them apart) before its first line, for `event` to see to.
/// `then` runs once it does, or if it can't.
pub fn watch_workers(then: impl FnOnce() + Send + 'static) {
    {
        let mut watch = WATCH.lock().unwrap();
        match &mut *watch {
            Watch::Off => *watch = Watch::Starting(vec![Box::new(then)]),
            Watch::Starting(waiting) => {
                waiting.push(Box::new(then));
                return;
            }
            Watch::On => {
                drop(watch);
                then();
                return;
            }
        }
    }
    // Not `Target.setAutoAttach`: while that is on, whatever its filter,
    // Chromium also holds every window a page opens (a sign-in, say) until a
    // debugger lets it go, and the page that opened it too. Asking for what is
    // related to the browser itself watches the same workers without that.
    call("Target.getTargetInfo", json!({}), |result| {
        let id = result.and_then(|r| {
            r["targetInfo"]["targetId"]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "no browser target".to_owned())
        });
        let id = match id {
            Ok(id) => id,
            Err(err) => return watching(Err(err)),
        };
        let params = json!({
            "targetId": id,
            "waitForDebuggerOnStart": true,
            "filter": [{ "type": "service_worker" }],
        });
        call("Target.autoAttachRelated", params, |result| {
            watching(result.map(|_| ()));
        });
    });
}

fn watching(result: Result<(), String>) {
    if let Err(err) = result {
        eprintln!("circle: extensions can't open tabs: {err}");
    }
    let before = std::mem::replace(&mut *WATCH.lock().unwrap(), Watch::On);
    if let Watch::Starting(waiting) = before {
        waiting.into_iter().for_each(|then| then());
    }
}

/// Runs code in the bridge extension.
pub fn tell_bridge(code: String) {
    let session = BRIDGE.lock().unwrap().clone();
    if let Some(session) = session {
        let params = json!({ "expression": code });
        call_in(Some(&session), "Runtime.evaluate", params, |_| {});
    }
}

/// Runs on the pipe's thread, so that a busy UI thread doesn't hold up a
/// script that is waiting to start.
fn event(message: &Value) {
    let params = &message["params"];
    match message["method"].as_str() {
        Some("Target.attachedToTarget") => {
            if let Some(session) = params["sessionId"].as_str() {
                worker_started(session, params["targetInfo"]["url"].as_str().unwrap_or(""));
            }
        }
        Some("Target.detachedFromTarget") => {
            let mut bridge = BRIDGE.lock().unwrap();
            if bridge.is_some() && bridge.as_deref() == params["sessionId"].as_str() {
                *bridge = None;
            }
        }
        Some("Runtime.bindingCalled") if params["name"] == BRIDGE_CALL => {
            let ours = message["sessionId"].as_str() == BRIDGE.lock().unwrap().as_deref();
            if ours
                && let Some(call) = params["payload"]
                    .as_str()
                    .and_then(|p| serde_json::from_str(p).ok())
            {
                run_on_ui(move || {
                    crate::controller::dispatch(crate::controller::Cmd::ExtCall(call))
                });
            }
        }
        _ => {}
    }
}

fn worker_started(session: &str, url: &str) {
    let send = |method: &str, params: Value| call_in(Some(session), method, params, |_| {});
    let bridge = url.starts_with(&format!("chrome-extension://{BRIDGE_ID}/"));
    if bridge {
        *BRIDGE.lock().unwrap() = Some(session.to_owned());
        send("Runtime.enable", json!({}));
        send("Runtime.addBinding", json!({ "name": BRIDGE_CALL }));
    } else if let Some(shim) = extension_shim(url) {
        send("Runtime.evaluate", json!({ "expression": shim }));
    }
    let done = session.to_owned();
    call_in(
        Some(session),
        "Runtime.runIfWaitingForDebugger",
        json!({}),
        move |_| {
            // A session would keep the script from ever going to sleep.
            if !bridge {
                call(
                    "Target.detachFromTarget",
                    json!({ "sessionId": done }),
                    |_| {},
                );
            }
        },
    );
}

type Opened = (std::fs::File, std::fs::File, Vec<(String, Option<String>)>);

#[cfg(unix)]
fn open() -> Result<Opened, String> {
    use std::os::fd::FromRawFd;
    let pipe = || {
        let mut fds = [0; 2];
        // SAFETY: `fds` has room for the two descriptors.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(fds)
    };
    // SAFETY: plain descriptor juggling on descriptors this function owns.
    unsafe {
        let to_engine = pipe()?;
        let from_engine = pipe()?;
        // Move all four out of the way of 3 and 4 first.
        let high = |fd: i32, cloexec: bool| {
            let cmd = if cloexec {
                libc::F_DUPFD_CLOEXEC
            } else {
                libc::F_DUPFD
            };
            let moved = libc::fcntl(fd, cmd, 10);
            libc::close(fd);
            moved
        };
        let engine_reads = high(to_engine[0], false);
        let ours_write = high(to_engine[1], true);
        let ours_read = high(from_engine[0], true);
        let engine_writes = high(from_engine[1], false);
        if [engine_reads, ours_write, ours_read, engine_writes].contains(&-1)
            || libc::dup2(engine_reads, 3) != 3
            || libc::dup2(engine_writes, 4) != 4
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        libc::close(engine_reads);
        libc::close(engine_writes);
        // Child processes mustn't inherit Chromium's ends.
        libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC);
        libc::fcntl(4, libc::F_SETFD, libc::FD_CLOEXEC);
        Ok((
            std::fs::File::from_raw_fd(ours_read),
            std::fs::File::from_raw_fd(ours_write),
            vec![("remote-debugging-pipe".into(), None)],
        ))
    }
}

#[cfg(windows)]
fn open() -> Result<Opened, String> {
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use windows::Win32::{Foundation::HANDLE, System::Pipes::CreatePipe};
    let pipe = || {
        let (mut read, mut write) = (HANDLE::default(), HANDLE::default());
        // SAFETY: both out-pointers are valid; the handles are owned below.
        unsafe { CreatePipe(&mut read, &mut write, None, 0) }.map_err(|e| e.to_string())?;
        Ok::<_, String>((read, write))
    };
    let (engine_reads, ours_write) = pipe()?;
    let (ours_read, engine_writes) = pipe()?;
    let handles = format!("{},{}", engine_reads.0 as usize, engine_writes.0 as usize);
    // SAFETY: these handles were just created and are owned by the files.
    unsafe {
        Ok((
            std::fs::File::from_raw_handle(ours_read.0 as RawHandle),
            std::fs::File::from_raw_handle(ours_write.0 as RawHandle),
            vec![
                ("remote-debugging-pipe".into(), None),
                ("remote-debugging-io-pipes".into(), Some(handles)),
            ],
        ))
    }
}

#[cfg(not(any(unix, windows)))]
fn open() -> Result<Opened, String> {
    Err("unsupported platform".into())
}
