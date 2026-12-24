//! The certificate and connection of the page in a tab, for the card under
//! the address bar's padlock.

use cef::{sys, *};
use serde_json::{Value, json};

/// Chromium's certificate errors, the ones that say most first.
const ERRORS: [(u32, &str); 9] = [
    (1 << 6, "Its certificate was revoked"),
    (1 << 1, "Its certificate has expired or isn't valid yet"),
    (1 << 2, "Its certificate isn't from a trusted issuer"),
    (1 << 0, "Its certificate is for another site"),
    (1 << 8, "Its certificate has a weak signature"),
    (1 << 11, "Its certificate has a weak key"),
    (1 << 14, "Its issuer may not vouch for this site"),
    (1 << 15, "Its certificate is valid for too long"),
    (1 << 7, "Its certificate is invalid"),
];

fn ssl_status(browser: &Browser) -> Option<Sslstatus> {
    browser.host()?.visible_navigation_entry()?.sslstatus()
}

/// The certificate status as plain bits: several can be set at once, which
/// the binding's enum has no value for.
fn status_bits(ssl: &Sslstatus) -> u32 {
    type Raw = sys::_cef_sslstatus_t;
    let raw = ssl.get_raw();
    unsafe {
        let Some(get) = (*raw).get_cert_status else {
            return 0;
        };
        let get: unsafe extern "C" fn(*mut Raw) -> u32 = std::mem::transmute(get);
        get(raw)
    }
}

fn error(bits: u32) -> Option<&'static str> {
    ERRORS
        .iter()
        .find(|(bit, _)| bits & bit != 0)
        .map(|(_, text)| *text)
}

/// Milliseconds since 1970 from Chromium's microseconds since 1601.
fn unix_ms(time: Basetime) -> i64 {
    time.val / 1000 - 11_644_473_600_000
}

fn principal(principal: Option<X509CertPrincipal>) -> Value {
    let Some(principal) = principal else {
        return Value::Null;
    };
    let mut organizations = CefStringList::new();
    principal.organization_names(Some(&mut organizations));
    json!({
        "name": CefString::from(&principal.display_name()).to_string(),
        "organization": organizations.into_iter().next(),
    })
}

/// What the card shows. `certificate` is null when the page has none.
pub fn describe(browser: &Browser) -> Value {
    let Some(ssl) = ssl_status(browser) else {
        return json!({ "secure": false, "certificate": null });
    };
    let problem = error(status_bits(&ssl));
    let version = match ssl.sslversion().as_ref() {
        sys::cef_ssl_version_t::SSL_CONNECTION_VERSION_TLS1 => Some("TLS 1.0"),
        sys::cef_ssl_version_t::SSL_CONNECTION_VERSION_TLS1_1 => Some("TLS 1.1"),
        sys::cef_ssl_version_t::SSL_CONNECTION_VERSION_TLS1_2 => Some("TLS 1.2"),
        sys::cef_ssl_version_t::SSL_CONNECTION_VERSION_TLS1_3 => Some("TLS 1.3"),
        sys::cef_ssl_version_t::SSL_CONNECTION_VERSION_QUIC => Some("QUIC (TLS 1.3)"),
        _ => None,
    };
    json!({
        "secure": ssl.is_secure_connection() != 0 && problem.is_none(),
        "problem": problem,
        "version": version,
        "certificate": ssl.x509_certificate().map(|cert| json!({
            "subject": principal(cert.subject()),
            "issuer": principal(cert.issuer()),
            "from": unix_ms(cert.valid_start()),
            "until": unix_ms(cert.valid_expiry()),
        })),
        // The system's own certificate window.
        "viewer": cfg!(target_os = "macos"),
    })
}

/// The site's certificate and the ones that vouch for it, DER encoded.
#[cfg(target_os = "macos")]
pub fn chain(browser: &Browser) -> Vec<Vec<u8>> {
    let Some(cert) = ssl_status(browser).and_then(|ssl| ssl.x509_certificate()) else {
        return Vec::new();
    };
    let mut issuers = vec![None; cert.issuer_chain_size()];
    if !issuers.is_empty() {
        cert.derencoded_issuer_chain(Some(&mut issuers));
    }
    std::iter::once(cert.derencoded())
        .chain(issuers)
        .flatten()
        .map(|der| {
            let mut bytes = vec![0; der.size()];
            der.data(Some(&mut bytes), 0);
            bytes
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_worst_certificate_error() {
        assert_eq!(error(0), None);
        // Extended validation and revocation checking aren't errors.
        assert_eq!(error(1 << 16 | 1 << 17), None);
        assert_eq!(
            error(1 << 2 | 1 << 1),
            Some("Its certificate has expired or isn't valid yet")
        );
    }

    #[test]
    fn converts_chromium_times() {
        let epoch = Basetime {
            val: 11_644_473_600_000_000,
        };
        assert_eq!(unix_ms(epoch), 0);
    }
}
