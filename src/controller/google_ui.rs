//! Live favorites: keeps the unread mail and next events of Gmail and
//! Google Calendar favorites up to date (see `google.rs`).

use super::*;
use crate::google::{self, App};

const POLL_MS: i64 = 60 * 1000;
/// A Gmail tab's title changes with every message; don't ask more often.
/// What changes in between is asked about once this has passed.
const MIN_GAP: std::time::Duration = std::time::Duration::from_secs(10);

impl Controller {
    /// The accounts the favorites show, and whether each needs its calendar.
    fn google_accounts(&self) -> std::collections::BTreeMap<u8, bool> {
        let mut accounts = std::collections::BTreeMap::new();
        for tab in &self.session.favorites {
            let home = tab.home_url.as_deref().unwrap_or(&tab.url);
            if let Some((app, account)) = google::app_of(home) {
                *accounts.entry(account).or_insert(false) |= app == App::Calendar;
            }
        }
        accounts
    }

    pub(super) fn poll_google_later(&self) {
        schedule(Timer::Google, POLL_MS);
    }

    /// A favorite's title or address changed: mail came or was read, or
    /// someone signed in.
    pub(super) fn google_tab_changed(&mut self, id: TabId) {
        if let Some(Location::Favorite(i)) = self.session.locate(id)
            && google::app_of(&self.session.favorites[i].url).is_some()
        {
            self.push_google();
            self.poll_google();
        }
    }

    /// The unread count an open Gmail favorite shows right now.
    fn unread_now(&self, account: u8) -> Option<u32> {
        self.session
            .favorites
            .iter()
            .filter(|tab| self.live.contains_key(&tab.id))
            .filter(|tab| google::app_of(&tab.url) == Some((App::Mail, account)))
            .find_map(|tab| google::unread_in_title(&tab.title, &tab.url))
    }

    /// Asks Google again; if it was asked a moment ago, a little later.
    pub(super) fn poll_google(&mut self) {
        let accounts = self.google_accounts();
        let before = self.google.len();
        self.google
            .retain(|account, _| accounts.contains_key(account));
        if self.google.len() != before {
            self.push_google();
        }
        if accounts.is_empty() {
            return;
        }
        if let Some(wait) = self
            .google_asked
            .and_then(|at| MIN_GAP.checked_sub(at.elapsed()))
        {
            if !self.google_again {
                self.google_again = true;
                schedule(Timer::GoogleAgain, wait.as_millis() as i64 + 50);
            }
            return;
        }
        self.google_asked = Some(std::time::Instant::now());
        for account in accounts.into_keys() {
            google::fetch(&google::feed_url(account), move |status, text| {
                dispatch(Cmd::GoogleFeed(account, status, text));
            });
        }
    }

    pub(super) fn google_feed(&mut self, account: u8, status: u16, text: String) {
        let Some(&calendar) = self.google_accounts().get(&account) else {
            return;
        };
        let entry = self.google.entry(account).or_default();
        let email = google::email_of(&text).filter(|_| status == 200);
        match (status, &email) {
            (200, Some(_)) => {
                entry.signed_in = Some(true);
                entry.feed = Some(text);
            }
            // Offline or a hiccup: keep what is showing.
            (0 | 429 | 500.., _) => return,
            // Asked to sign in: forget the previous account's data.
            _ => {
                *entry = google::Account {
                    signed_in: Some(false),
                    ..Default::default()
                }
            }
        }
        if let (Some(email), true) = (email, calendar) {
            let url = google::agenda_url(account, &email, &self.time_zone);
            google::fetch(&url, move |status, text| {
                dispatch(Cmd::GoogleAgenda(account, status, text));
            });
        }
        self.push_google();
    }

    pub(super) fn google_agenda(&mut self, account: u8, status: u16, text: String) {
        let Some(entry) = self.google.get_mut(&account) else {
            return;
        };
        if entry.signed_in != Some(true) || matches!(status, 0 | 429 | 500..) {
            return;
        }
        let ok = status == 200 && text.contains("view-agenda");
        entry.no_agenda = !ok;
        entry.agenda = ok.then_some(text);
        self.push_google();
    }

    /// Gives the sidebars the latest answers; they read and draw them.
    pub(super) fn push_google(&self) {
        let accounts: serde_json::Map<String, Value> = self
            .google
            .iter()
            .map(|(account, a)| {
                let data = json!({
                    "signed_in": a.signed_in,
                    "unread": self.unread_now(*account),
                    "feed": a.feed,
                    "agenda": a.agenda,
                    "no_agenda": a.no_agenda,
                });
                (account.to_string(), data)
            })
            .collect();
        let code = format!(
            "window.circle&&circle.google&&circle.google({})",
            Value::Object(accounts)
        );
        for (view, ready) in [
            (&self.sidebar, self.sidebar_ready),
            (&self.peek, self.peek_ready),
        ] {
            if ready {
                run_js(view, &code);
            }
        }
    }

    /// Opens a message or an event in the favorite it was listed under.
    pub(super) fn open_in_favorite(&mut self, id: TabId, url: &str) {
        if google::is_app_url(url) && matches!(self.session.locate(id), Some(Location::Favorite(_)))
        {
            self.activate(id);
            self.navigate(id, url);
        }
    }
}
