//! Code reviews: an agent shows the person its changes, they comment on lines
//! (`ui/review.html`), and the agent hears what they said.
//!
//! The agent brings the changes as a patch (circle-mcp asks git for it), so
//! Circle itself reads no files. A review lasts for as many rounds as it takes,
//! until Circle quits.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

static REVIEWS: Mutex<Vec<Review>> = Mutex::new(Vec::new());
/// Older ones are forgotten.
const MOST: usize = 20;
/// Without a question for this long, the agent isn't waiting any more.
const LISTENS: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Approved,
    ChangesRequested,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    /// As it was: a line that is gone.
    Old,
    New,
}

const FILTERS: &str = "review-filters.json";

/// Files by patterns, to show only those or to hide them.
#[derive(Deserialize, Serialize)]
struct Filter {
    name: String,
    /// Empty in one that came with Circle, while it's as it came.
    #[serde(default)]
    patterns: String,
    /// Its name in the page's list, if it came with Circle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ready: Option<String>,
    #[serde(default, rename = "use")]
    used: String,
}

#[derive(Clone, Debug, Serialize)]
struct Message {
    agent: bool,
    text: String,
    /// The agent has heard it, so it can't be changed any more.
    sent: bool,
}

/// A comment, with what was said about it since.
#[derive(Clone, Debug, Serialize)]
struct Thread {
    id: u32,
    file: String,
    side: Side,
    /// The first and last line; none for the whole file.
    lines: Option<(u32, u32)>,
    /// Those lines, to find them again after changes.
    code: String,
    messages: Vec<Message>,
    resolved: bool,
    round: u32,
}

struct Review {
    id: String,
    title: String,
    note: String,
    folder: String,
    patch: String,
    round: u32,
    threads: Vec<Thread>,
    viewed: BTreeSet<String>,
    verdict: Option<Verdict>,
    /// What the agent hears in this round.
    answer: Option<Value>,
    asked: Option<Instant>,
    /// The agent has the answer.
    heard: bool,
}

/// What the page asks for.
#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Ask {
    Comment {
        file: String,
        side: Side,
        lines: Option<(u32, u32)>,
        #[serde(default)]
        code: String,
        text: String,
    },
    Reply {
        thread: u32,
        text: String,
    },
    /// Changes the last message of a thread; an empty text takes it back.
    Edit {
        thread: u32,
        text: String,
    },
    Resolve {
        thread: u32,
        on: bool,
    },
    Viewed {
        file: String,
        on: bool,
    },
    Send {
        verdict: Verdict,
        #[serde(default)]
        note: String,
        /// Files their filters hid.
        #[serde(default)]
        unseen: Vec<String>,
    },
}

impl Review {
    /// For the page, which has the patch of the round `has` already.
    fn json(&self, has: u32) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "note": self.note,
            "folder": self.folder,
            "patch": (has != self.round).then_some(&self.patch),
            "round": self.round,
            "threads": self.threads,
            "viewed": self.viewed,
            "verdict": self.verdict,
            "listening": self.listening(),
            "heard": self.heard,
        })
    }

    fn listening(&self) -> bool {
        self.asked.is_some_and(|t| t.elapsed() < LISTENS)
    }

    fn thread(&mut self, id: u32) -> Result<&mut Thread, String> {
        self.threads
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("no comment {id}"))
    }

    fn ask(&mut self, ask: Ask) -> Result<(), String> {
        let mine = |text: String| Message {
            agent: false,
            text: text.trim().to_owned(),
            sent: false,
        };
        match ask {
            Ask::Comment {
                file,
                side,
                lines,
                code,
                text,
            } => {
                if text.trim().is_empty() {
                    return Err("nothing written".into());
                }
                let id = self.threads.iter().map(|t| t.id).max().unwrap_or(0) + 1;
                self.threads.push(Thread {
                    id,
                    file,
                    side,
                    lines,
                    code,
                    messages: vec![mine(text)],
                    resolved: false,
                    round: self.round,
                });
            }
            Ask::Reply { thread, text } => {
                if text.trim().is_empty() {
                    return Err("nothing written".into());
                }
                let thread = self.thread(thread)?;
                thread.messages.push(mine(text));
                thread.resolved = false;
            }
            Ask::Edit { thread: id, text } => {
                let thread = self.thread(id)?;
                let last = thread.messages.last_mut().filter(|m| !m.agent && !m.sent);
                let last = last.ok_or("the agent has this already")?;
                if text.trim().is_empty() {
                    thread.messages.pop();
                    self.threads.retain(|t| !t.messages.is_empty());
                } else {
                    *last = mine(text);
                }
            }
            Ask::Resolve { thread, on } => self.thread(thread)?.resolved = on,
            Ask::Viewed { file, on } => {
                if on {
                    self.viewed.insert(file);
                } else {
                    self.viewed.remove(&file);
                }
            }
            Ask::Send {
                verdict,
                note,
                unseen,
            } => self.send(verdict, note.trim(), unseen)?,
        }
        Ok(())
    }

    fn send(&mut self, verdict: Verdict, note: &str, unseen: Vec<String>) -> Result<(), String> {
        if self.verdict.is_some() {
            return Err("sent already".into());
        }
        let mut comments = Vec::new();
        for thread in &mut self.threads {
            if thread.resolved || !thread.messages.iter().any(|m| !m.agent && !m.sent) {
                continue;
            }
            let mut comment = json!({ "comment": thread.id, "file": thread.file });
            if let Some((first, last)) = thread.lines {
                comment["line"] = json!(first);
                if last != first {
                    comment["last_line"] = json!(last);
                }
                if thread.side == Side::Old {
                    comment["removed_code"] = json!(true);
                }
                comment["code"] = json!(thread.code);
            }
            let said =
                |m: &Message| format!("{}: {}", if m.agent { "you" } else { "user" }, m.text);
            match thread.messages.as_slice() {
                [only] => comment["text"] = json!(only.text),
                all => comment["thread"] = all.iter().map(said).collect(),
            }
            comments.push(comment);
            for message in &mut thread.messages {
                message.sent = true;
            }
        }
        if verdict == Verdict::ChangesRequested && comments.is_empty() && note.is_empty() {
            return Err("nothing to send".into());
        }
        let next = match (verdict, comments.is_empty()) {
            (Verdict::Approved, true) => "The user approves these changes.",
            (Verdict::Approved, false) => {
                "The user approves these changes, with some remarks. Take care of those; no new review is needed."
            }
            (Verdict::ChangesRequested, _) => {
                "Take care of each comment, or answer it if it's a question or you disagree. Then show the result by calling review again with this `review` and, in `replies`, what you did about each comment. Approval covers only what the user saw."
            }
        };
        self.verdict = Some(verdict);
        let mut answer = json!({
            "review": self.id,
            "state": "answered",
            "verdict": verdict,
            "note": note,
            "comments": comments,
            "next": next,
        });
        if !unseen.is_empty() {
            answer["not_seen"] = json!({
                "files": unseen,
                "note": "The user filtered these files out, so they haven't seen or approved them. Say so when you report back.",
            });
        }
        self.answer = Some(answer);
        Ok(())
    }
}

/// An agent's changes: a new review, or the next round of one. Returns its id.
pub fn bring(args: &Value) -> Result<String, String> {
    let text = |key: &str, most: usize| -> String {
        let text = args[key].as_str().unwrap_or_default().trim();
        text.chars().take(most).collect()
    };
    let patch = args["patch"].as_str().unwrap_or_default();
    if !patch
        .lines()
        .any(|l| l.starts_with("@@ ") || l.starts_with("diff --git "))
    {
        return Err(
            "`patch` has no changes in it (it should be like the output of git diff)".into(),
        );
    }
    let mut reviews = REVIEWS.lock().unwrap();
    let id = text("review", 40);
    if !id.is_empty() {
        let review = find(&mut reviews, &id)?;
        for reply in args["replies"].as_array().into_iter().flatten() {
            let (Some(thread), Some(text)) = (reply["comment"].as_u64(), reply["text"].as_str())
            else {
                return Err("each of `replies` needs `comment` (its number) and `text`".into());
            };
            let thread = review.thread(thread as u32)?;
            thread.messages.push(Message {
                agent: true,
                text: text.trim().to_owned(),
                sent: true,
            });
        }
        // A file that changed has to be looked at again.
        let (before, now) = (by_file(&review.patch), by_file(patch));
        review.viewed.retain(|file| {
            let part =
                |all: &[(&str, &str)]| all.iter().find(|f| f.0 == file).map(|f| f.1.to_owned());
            let now = part(&now);
            now.is_some() && now == part(&before)
        });
        review.patch = patch.to_owned();
        if !text("title", 1).is_empty() {
            review.title = text("title", 200);
        }
        review.note = text("note", 4000);
        review.round += 1;
        review.verdict = None;
        review.answer = None;
        review.asked = Some(Instant::now());
        review.heard = false;
        return Ok(id);
    }
    // Not guessable from another one, and new after a restart.
    let mut bytes = [0; 6];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    reviews.push(Review {
        id: id.clone(),
        title: Some(text("title", 200))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "Changes to review".into()),
        note: text("note", 4000),
        folder: text("folder", 1000),
        patch: patch.to_owned(),
        round: 1,
        threads: Vec::new(),
        viewed: BTreeSet::new(),
        verdict: None,
        answer: None,
        asked: Some(Instant::now()),
        heard: false,
    });
    if reviews.len() > MOST {
        reviews.remove(0);
    }
    Ok(id)
}

fn find<'a>(reviews: &'a mut [Review], id: &str) -> Result<&'a mut Review, String> {
    reviews.iter_mut().find(|r| r.id == id).ok_or_else(|| {
        format!("there is no review {id} (they end when Circle quits); start a new one")
    })
}

/// The parts of a patch by file, under the line that names it.
fn by_file(patch: &str) -> Vec<(&str, &str)> {
    let mut starts: Vec<usize> = patch
        .match_indices("\ndiff --git ")
        .map(|(i, _)| i + 1)
        .collect();
    if patch.starts_with("diff --git ") {
        starts.insert(0, 0);
    }
    starts.push(patch.len());
    starts
        .windows(2)
        .map(|w| {
            let part = &patch[w[0]..w[1]];
            let head = part.lines().next().unwrap_or_default();
            (head.rsplit_once(" b/").map_or(head, |(_, name)| name), part)
        })
        .collect()
}

/// What the person said in this round, for the agent, which is waiting for it.
pub fn answer(id: &str) -> Result<Option<Value>, String> {
    let mut reviews = REVIEWS.lock().unwrap();
    let review = find(&mut reviews, id)?;
    review.asked = Some(Instant::now());
    review.heard = review.answer.is_some();
    Ok(review.answer.clone())
}

/// The person's own filters for the page, from its last `POST`.
pub fn filters(profile: &Path) -> Option<Vec<u8>> {
    std::fs::read(profile.join(FILTERS)).ok()
}

pub fn set_filters(profile: &Path, filters: &[u8]) -> Result<(), String> {
    if filters.len() > 256 * 1024 {
        return Err("too many filters".into());
    }
    let list: Vec<Filter> = serde_json::from_slice(filters).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    // Whole or not at all: they may have taken a while to write.
    let (path, new) = (profile.join(FILTERS), profile.join("review-filters.new"));
    std::fs::write(&new, text)
        .and_then(|()| std::fs::rename(&new, &path))
        .map_err(|e| e.to_string())
}

/// For the page: what there is to see, after doing what it asks for, if anything.
pub fn page(id: &str, ask: Option<Ask>, has: u32) -> Result<Value, String> {
    let mut reviews = REVIEWS.lock().unwrap();
    let review = find(&mut reviews, id)?;
    if let Some(ask) = ask {
        review.ask(ask)?;
    }
    Ok(review.json(has))
}

/// A review an agent is waiting for the person to finish.
pub struct Pending {
    pub id: String,
    pub title: String,
    pub files: usize,
}

pub fn pending() -> Option<Pending> {
    let reviews = REVIEWS.lock().unwrap();
    let review = reviews
        .iter()
        .rev()
        .find(|r| r.verdict.is_none() && r.listening())?;
    Some(Pending {
        id: review.id.clone(),
        title: review.title.clone(),
        files: by_file(&review.patch).len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATCH: &str = "diff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@ -1 +1 @@\n-one\n+two\ndiff --git a/b.rs b/b.rs\n--- a/b.rs\n+++ b/b.rs\n@@ -1 +1 @@\n-x\n+y\n";

    fn ask(id: &str, ask: Value) -> Result<Value, String> {
        page(id, Some(serde_json::from_value(ask).unwrap()), 0)
    }

    #[test]
    fn goes_round_by_round() {
        let id = bring(&json!({ "title": "T", "patch": PATCH })).unwrap();
        assert_eq!(answer(&id), Ok(None));
        let send = json!({ "do": "send", "verdict": "changes_requested" });
        assert!(ask(&id, send.clone()).is_err(), "nothing to send");
        ask(&id, json!({ "do": "comment", "file": "a.rs", "side": "new", "lines": [1, 1], "code": "two", "text": " why? " })).unwrap();
        ask(
            &id,
            json!({ "do": "comment", "file": "b.rs", "side": "new", "lines": null, "text": "ok" }),
        )
        .unwrap();
        ask(&id, json!({ "do": "edit", "thread": 2, "text": "" })).unwrap();
        for file in ["a.rs", "b.rs"] {
            ask(&id, json!({ "do": "viewed", "file": file, "on": true })).unwrap();
        }
        ask(&id, send.clone()).unwrap();
        let said = answer(&id).unwrap().unwrap();
        assert_eq!(
            said["comments"],
            json!([{ "comment": 1, "file": "a.rs", "line": 1, "code": "two", "text": "why?" }])
        );
        // Heard already.
        assert!(ask(&id, json!({ "do": "edit", "thread": 1, "text": "x" })).is_err());
        assert!(ask(&id, send.clone()).is_err());

        let next = PATCH.replace("+two", "+three");
        bring(&json!({ "review": id, "patch": next, "replies": [{ "comment": 1, "text": "because" }] })).unwrap();
        assert_eq!(answer(&id), Ok(None));
        let state = page(&id, None, 1).unwrap();
        assert_eq!(state["round"], 2);
        assert_eq!(state["viewed"], json!(["b.rs"]), "a.rs changed");
        ask(&id, json!({ "do": "reply", "thread": 1, "text": "fine" })).unwrap();
        ask(
            &id,
            json!({ "do": "send", "verdict": "approved", "unseen": ["b.rs"] }),
        )
        .unwrap();
        let said = answer(&id).unwrap().unwrap();
        assert_eq!(said["verdict"], "approved");
        assert_eq!(said["not_seen"]["files"], json!(["b.rs"]));
        assert_eq!(
            said["comments"][0]["thread"],
            json!(["user: why?", "you: because", "user: fine"])
        );
    }

    #[test]
    fn refuses_what_is_no_patch() {
        assert!(bring(&json!({ "patch": "hello" })).is_err());
        assert!(bring(&json!({ "patch": PATCH, "review": "nope" })).is_err());
    }
}
