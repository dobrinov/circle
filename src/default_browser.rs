//! Whether links from other apps open in Circle, and asking for it.

/// `None` where Circle can't tell, or can't be made the default (a copy
/// that isn't installed).
#[cfg(target_os = "macos")]
pub fn is_default() -> Option<bool> {
    crate::mac::is_default_browser()
}

/// Asks the system to open links in Circle. macOS and Windows have the
/// person confirm it.
#[cfg(target_os = "macos")]
pub fn request() {
    crate::mac::become_default_browser();
}

#[cfg(windows)]
pub fn is_default() -> Option<bool> {
    use std::os::windows::process::CommandExt;
    let query = |key: &str, value: &str| {
        let output = std::process::Command::new("reg")
            .args(["query", key, "/v", value])
            .creation_flags(0x0800_0000) // no console window
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    query(r"HKCU\Software\RegisteredApplications", "Circle")?;
    let choice = query(
        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
        "ProgId",
    );
    Some(choice.is_some_and(|c| c.contains("Circle")))
}

#[cfg(windows)]
pub fn request() {
    // Only Settings may change it.
    let page = "ms-settings:defaultapps?registeredAppUser=Circle";
    std::process::Command::new("explorer")
        .arg(page)
        .spawn()
        .ok();
}

#[cfg(target_os = "linux")]
pub fn is_default() -> Option<bool> {
    std::path::Path::new("/usr/share/applications/circle.desktop")
        .exists()
        .then_some(())?;
    let output = std::process::Command::new("xdg-settings")
        .args(["get", "default-web-browser"])
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&output.stdout).trim() == "circle.desktop")
}

#[cfg(target_os = "linux")]
pub fn request() {
    std::process::Command::new("xdg-settings")
        .args(["set", "default-web-browser", "circle.desktop"])
        .status()
        .ok();
}
