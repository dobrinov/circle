//! Gmail and Google Calendar as favorites: their unread mail and next
//! events, shown in the sidebar.
//!
//! Circle has no account or API key of its own here. It asks Google for two
//! small official pages with the cookies you signed in with, as a tab would:
//! Gmail's unread feed and Calendar's plain agenda. What comes back is kept
//! in memory only, and goes nowhere but Circle's own sidebar.

use cef::*;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
};

/// More than either page ever needs.
const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum App {
    Mail,
    Calendar,
}

/// The app an address belongs to, and which signed-in account (the number in
/// `/u/0/`).
pub fn app_of(url: &str) -> Option<(App, u8)> {
    let url = url::Url::parse(url).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let path = url.path();
    let app = match url.host_str()? {
        "gmail.com" | "www.gmail.com" | "mail.google.com" => App::Mail,
        "calendar.google.com" => App::Calendar,
        "google.com" | "www.google.com" if path.trim_end_matches('/') == "/calendar" => {
            App::Calendar
        }
        _ => return None,
    };
    let mut parts = path.split('/').skip_while(|p| *p != "u").skip(1);
    let account = parts.next().and_then(|n| n.parse().ok()).unwrap_or(0);
    Some((app, account))
}

/// Short addresses such as gmail.com show an advert to anyone signed out;
/// these go to the app itself. `None` if the address is fine as it is.
pub fn direct_url(url: &str) -> Option<&'static str> {
    let parsed = url::Url::parse(url).ok()?;
    let bare = parsed.path().trim_matches('/').is_empty();
    match (app_of(url)?.0, parsed.host_str()?) {
        (App::Mail, "mail.google.com") if !bare => None,
        (App::Calendar, "calendar.google.com") if !bare => None,
        (App::Mail, _) => Some("https://mail.google.com/mail/u/0/"),
        (App::Calendar, _) => Some("https://calendar.google.com/calendar/u/0/r"),
    }
}

/// Where to sign in when Google answers an app's address with its advert,
/// whose own sign-in link opens yet another tab.
pub fn sign_in_url(home: &str, landed: &str) -> Option<String> {
    app_of(home)?;
    if !landed.starts_with("https://workspace.google.com/") {
        return None;
    }
    let next: String = url::form_urlencoded::byte_serialize(home.as_bytes()).collect();
    Some(format!(
        "https://accounts.google.com/ServiceLogin?continue={next}"
    ))
}

/// Whether the sidebar may open this address in a favorite.
pub fn is_app_url(url: &str) -> bool {
    url.starts_with("https://mail.google.com/") || url.starts_with("https://calendar.google.com/")
}

/// Google's addresses, or a stand-in server's in debug builds.
fn base(host: &str) -> String {
    if cfg!(debug_assertions)
        && let Ok(base) = std::env::var("CIRCLE_GOOGLE_BASE")
    {
        return base;
    }
    format!("https://{host}")
}

pub fn feed_url(account: u8) -> String {
    format!("{}/mail/u/{account}/feed/atom", base("mail.google.com"))
}

/// `zone` is an IANA time zone; times on the page are in it.
pub fn agenda_url(account: u8, email: &str, zone: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("src", email)
        .append_pair("mode", "AGENDA")
        .append_pair("hl", "en")
        .append_pair("ctz", zone)
        .append_pair("authuser", &account.to_string())
        .finish();
    format!("{}/calendar/htmlembed?{query}", base("calendar.google.com"))
}

/// The account's address, from the feed's title ("Gmail - Inbox for a@b.c").
pub fn email_of(feed: &str) -> Option<String> {
    let title = feed.split_once("<title>")?.1.split_once("</title>")?.0;
    title
        .split_whitespace()
        .find(|word| word.contains('@'))
        .map(str::to_owned)
}

/// The unread count an open Gmail tab shows in its title while it is on the
/// inbox ("Inbox (7) - a@b.c - Gmail", without a number for none). It is
/// live, while the feed can lag behind. `None` on other views.
pub fn unread_in_title(title: &str, url: &str) -> Option<u32> {
    let view = url.split_once('#').map_or("inbox", |(_, view)| view);
    if app_of(url)?.0 != App::Mail || !matches!(view, "inbox" | "") {
        return None;
    }
    let (label, rest) = title.split_once(" - ")?;
    if !rest.split(" - ").next()?.contains('@') {
        return None;
    }
    let Some((_, count)) = label.rsplit_once('(') else {
        return Some(0);
    };
    let digits: String = count.chars().filter(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// What is known about one signed-in account.
#[derive(Clone, Default)]
pub struct Account {
    /// `None` until Google has answered.
    pub signed_in: Option<bool>,
    pub feed: Option<String>,
    pub agenda: Option<String>,
    /// The calendar can't be read this way (some organizations block it).
    pub no_agenda: bool,
}

type Done = Box<dyn FnOnce(u16, String)>;

thread_local! {
    /// Requests under way; CEF needs them kept.
    static REQUESTS: RefCell<HashMap<u64, Urlrequest>> = RefCell::new(HashMap::new());
    static NEXT: Cell<u64> = const { Cell::new(0) };
}

wrap_urlrequest_client! {
    struct FetchClient {
        id: u64,
        body: std::rc::Rc<RefCell<Vec<u8>>>,
        done: std::rc::Rc<RefCell<Option<Done>>>,
    }

    impl UrlrequestClient {
        fn on_download_data(&self, request: Option<&mut Urlrequest>, data: *const u8, data_length: usize) {
            if data.is_null() {
                return;
            }
            let mut body = self.body.borrow_mut();
            if body.len() + data_length > MAX_BYTES {
                drop(body);
                if let Some(request) = request {
                    request.cancel();
                }
                return;
            }
            body.extend_from_slice(unsafe { std::slice::from_raw_parts(data, data_length) });
        }

        fn on_request_complete(&self, request: Option<&mut Urlrequest>) {
            let status = request
                .filter(|r| r.request_status() == UrlrequestStatus::SUCCESS)
                .and_then(|r| r.response())
                .map_or(0, |r| r.status() as u16);
            REQUESTS.with(|r| r.borrow_mut().remove(&self.id));
            let done = self.done.borrow_mut().take();
            if let Some(done) = done {
                done(status, String::from_utf8_lossy(&self.body.borrow()).into_owned());
            }
        }
    }
}

/// Gets a page with the browser's own cookies. `done` gets the HTTP status
/// (0: no answer) and the text.
pub fn fetch(url: &str, done: impl FnOnce(u16, String) + 'static) {
    const SKIP_CACHE: i32 = 1;
    const STORED_CREDENTIALS: i32 = 8;
    let Some(mut request) = request_create() else {
        return done(0, String::new());
    };
    request.set_url(Some(&CefString::from(url)));
    request.set_first_party_for_cookies(Some(&CefString::from(url)));
    request.set_flags(SKIP_CACHE | STORED_CREDENTIALS);
    let id = NEXT.replace(NEXT.get() + 1);
    let done: Done = Box::new(done);
    let done = std::rc::Rc::new(RefCell::new(Some(done)));
    let mut client = FetchClient::new(id, Default::default(), done.clone());
    match urlrequest_create(Some(&mut request), Some(&mut client), None) {
        Some(request) => {
            REQUESTS.with(|r| r.borrow_mut().insert(id, request));
        }
        None => {
            let done = done.borrow_mut().take();
            if let Some(done) = done {
                done(0, String::new());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_apps() {
        for (url, expected) in [
            ("https://gmail.com", Some((App::Mail, 0))),
            (
                "https://mail.google.com/mail/u/2/#inbox",
                Some((App::Mail, 2)),
            ),
            ("https://google.com/calendar", Some((App::Calendar, 0))),
            (
                "https://calendar.google.com/calendar/u/1/r",
                Some((App::Calendar, 1)),
            ),
            ("https://google.com/search?q=calendar", None),
            ("https://mail.google.com.evil.example/mail/u/0/", None),
            ("http://gmail.com", None),
        ] {
            assert_eq!(app_of(url), expected, "{url}");
        }
    }

    #[test]
    fn short_addresses_go_to_the_app() {
        assert_eq!(
            direct_url("https://gmail.com"),
            Some("https://mail.google.com/mail/u/0/")
        );
        assert_eq!(
            direct_url("https://google.com/calendar"),
            Some("https://calendar.google.com/calendar/u/0/r")
        );
        assert_eq!(direct_url("https://mail.google.com/mail/u/1/#inbox"), None);
        assert_eq!(direct_url("https://example.com"), None);
    }

    #[test]
    fn adverts_lead_to_sign_in() {
        let home = "https://calendar.google.com/calendar/u/0/r";
        let advert = "https://workspace.google.com/intl/en-US/products/calendar/";
        assert_eq!(
            sign_in_url(home, advert).as_deref(),
            Some(
                "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fcalendar.google.com%2Fcalendar%2Fu%2F0%2Fr"
            )
        );
        assert_eq!(sign_in_url(home, home), None);
        assert_eq!(sign_in_url("https://example.com/", advert), None);
    }

    #[test]
    fn reads_the_unread_count_from_the_inbox_title() {
        let inbox = "https://mail.google.com/mail/u/0/#inbox";
        for (title, url, expected) in [
            ("Inbox (7) - a@b.c - Gmail", inbox, Some(7)),
            ("Inbox (1,234) - a@b.c - Acme Mail", inbox, Some(1234)),
            ("Inbox - a@b.c - Acme Mail", inbox, Some(0)),
            // Still loading, a message, another view, another site.
            ("Gmail", inbox, None),
            (
                "Lunch (2) - a@b.c - Gmail",
                "https://mail.google.com/mail/u/0/#inbox/FMfc",
                None,
            ),
            (
                "Sent Mail - a@b.c - Gmail",
                "https://mail.google.com/mail/u/0/#sent",
                None,
            ),
            (
                "Inbox (7) - a@b.c - Gmail",
                "https://example.com/#inbox",
                None,
            ),
        ] {
            assert_eq!(unread_in_title(title, url), expected, "{title} {url}");
        }
    }

    #[test]
    fn finds_the_account_in_the_feed() {
        let feed = "<feed><title>Gmail - Inbox for a.b@example.com</title><fullcount>3</fullcount>";
        assert_eq!(email_of(feed).as_deref(), Some("a.b@example.com"));
        assert_eq!(email_of("<html>"), None);
        assert!(
            agenda_url(0, "a+b@example.com", "Europe/Sofia").contains("src=a%2Bb%40example.com")
        );
    }
}
