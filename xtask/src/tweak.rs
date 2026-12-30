//! Brings Tweak's browser extension, which comes with Circle, up to date with
//! a checkout of Tweak (https://github.com/dobrinov/tweak).

use crate::{copy_dir, reset_dir, root};
use anyhow::{Context, Result};
use std::{fs, path::Path};

/// Fixes the extension's ID, so that what it stored survives an update and
/// Circle and Tweak's Mac app know it (`TWEAK_ID` in src/extensions.rs).
const KEY: &str = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArkyTmJhwnwZ8LEn2INYCNgSQvSjatZSlr7UaVWAF9yR7zy6+xUgXr95VEbJuChQJeZjI+JXLPxBpCltlhSgspJB33/0DmVRCAnPDwVGvZRc5FaV/AwCl95WoMe5GXhkSa0I5E1JKv/Yzh1+W65QNJCgJKu7Ki95x/jQHxdLFxI8xK49j6ql/Su527vkV6QvNbalUoMRPDlcaOCwKUQPkURSQICZaehSSeFQhML/epN0J7IcEJsgD4ZouXW3yNFIpvN2jvVy3RbaA0SWYGZ0eMHQTWIG2Xkur1dMnOoBwAZhxNi5U1J0NOkywQx0+I7ixGUhSy5gLAwErwxrXHYVMMQIDAQAB";

pub fn update(checkout: &Path) -> Result<()> {
    let from = checkout.join("extension");
    let manifest = fs::read_to_string(from.join("manifest.json"))
        .with_context(|| format!("no Tweak extension in {}", checkout.display()))?;
    let after = "\"manifest_version\": 3,";
    let at = manifest.find(after).context("not a version 3 manifest")? + after.len();
    let to = root().join("resources/tweak");
    reset_dir(&to)?;
    copy_dir(&from, &to)?;
    let manifest = format!(
        "{}\n  \"key\": \"{KEY}\",{}",
        &manifest[..at],
        &manifest[at..]
    );
    fs::write(to.join("manifest.json"), manifest)?;
    println!("Updated {}", to.display());
    Ok(())
}
