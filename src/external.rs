//! Links that belong to other apps (`slack:`, `zoommtg:`, `mailto:`, …).
//! Chromium can't load them: they're handed to the system instead.

/// Schemes pages load themselves, or that Chromium deals with.
const OWN: &[&str] = &[
    "about",
    "blob",
    "chrome",
    "chrome-error",
    "chrome-extension",
    "chrome-search",
    "chrome-untrusted",
    "circle",
    "data",
    "devtools",
    "file",
    "filesystem",
    "http",
    "https",
    "javascript",
    "view-source",
    "ws",
    "wss",
];

/// Schemes that could run or mount something: never handed over. The list is
/// Chrome's, plus Windows ones that have been used in attacks.
const DENIED: &[&str] = &[
    "afp",
    "applescript",
    "disk",
    "disks",
    "hcp",
    "ie.http",
    "mk",
    "ms-help",
    "ms-msdt",
    "ms-officecmd",
    "nntp",
    "res",
    "search",
    "search-ms",
    "shell",
    "smb",
    "vbscript",
    "vnd.ms.radio",
];

/// The scheme of a link for another app; None for anything Circle loads.
pub fn scheme(url: &str) -> Option<String> {
    let scheme = url::Url::parse(url).ok()?.scheme().to_owned();
    (!OWN.contains(&scheme.as_str())).then_some(scheme)
}

pub fn is_denied(scheme: &str) -> bool {
    DENIED.contains(&scheme)
}

/// Quotes and spaces could end the address early in a command line.
fn escape(url: &str) -> String {
    url.replace('"', "%22").replace(' ', "%20")
}

/// The app that would open `url`, where the system says. None if there's none.
#[cfg(target_os = "macos")]
pub fn app_name(url: &str) -> Option<String> {
    crate::mac::app_for_url(&escape(url))
}

/// Opens `url` in its app. False if that failed, usually as there is none.
pub fn open(url: &str) -> bool {
    let url = escape(url);
    #[cfg(target_os = "macos")]
    {
        crate::mac::open_url(&url)
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        use windows::core::{HSTRING, PCWSTR, w};
        let url = HSTRING::from(url);
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &url,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        // Up to 32 is an error.
        result.0 as usize > 32
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_links_for_other_apps_from_pages() {
        for (url, wanted) in [
            ("slack://file?team=T1&id=F1", Some("slack")),
            ("mailto:me@example.com", Some("mailto")),
            ("ZoomMtg://zoom.us/join?confno=1", Some("zoommtg")),
            ("https://slack.com/", None),
            ("about:blank", None),
            ("blob:https://example.com/1", None),
            ("javascript:void(0)", None),
            ("chrome-extension://abc/popup.html", None),
            ("circle://ui/sidebar.html", None),
            ("not a url", None),
            ("", None),
        ] {
            assert_eq!(scheme(url).as_deref(), wanted, "{url}");
        }
    }

    #[test]
    fn never_hands_over_dangerous_links() {
        for url in ["ms-msdt:/id", "SMB://server/share", "search-ms:query=x"] {
            assert!(is_denied(&scheme(url).unwrap()), "{url}");
        }
        assert!(!is_denied("slack"));
    }

    #[test]
    fn escapes_what_would_end_the_address() {
        assert_eq!(escape("x:a\" /b"), "x:a%22%20/b");
    }
}
