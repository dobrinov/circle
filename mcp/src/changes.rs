//! What an agent changed, as a patch from git, for the person to review.

use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

/// Circle takes no more than 8 MB, and JSON makes it longer.
const MOST: usize = 5 << 20;
const MOST_NEW_FILES: usize = 300;
/// The state before the first commit.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

fn git(folder: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(folder)
        .args(["-c", "core.quotepath=off"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| format!("couldn't run git: {e}"))?;
    // `diff --no-index` says 1 for "they differ".
    let differs = args.contains(&"--no-index") && out.status.code() == Some(1);
    if out.status.success() || differs {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
    }
}

/// Where the agent may take changes from. A task the user gave in Circle has
/// one folder, or none.
fn folder(asked: Option<&str>, task: Option<&str>) -> Result<PathBuf, String> {
    let here = || std::env::current_dir().map_err(|e| e.to_string());
    let folder = match asked {
        Some(path) => here()?.join(path),
        None => here()?,
    };
    let folder = folder
        .canonicalize()
        .map_err(|e| format!("{}: {e}", folder.display()))?;
    match task {
        None => Ok(folder),
        Some("") => Err("This task has no folder. Pass the changes as `patch`.".into()),
        Some(task) => {
            let task = Path::new(task).canonicalize().map_err(|e| e.to_string())?;
            if folder.starts_with(&task) {
                Ok(folder)
            } else {
                Err(format!("This task may only use {}.", task.display()))
            }
        }
    }
}

/// The repository and its patch: everything that changed since `base` (or the
/// last commit), committed or not, with new files.
pub fn patch(args: &Value) -> Result<(String, String), String> {
    let task = std::env::var("CIRCLE_TASK_FOLDER").ok();
    let folder = folder(args["folder"].as_str(), task.as_deref())?;
    let top = git(&folder, &["rev-parse", "--show-toplevel"]).map_err(|e| {
        format!(
            "{} isn't in a git repository, so pass the changes as `patch` ({e})",
            folder.display()
        )
    })?;
    let top = PathBuf::from(top.trim_end_matches(['\n', '\r']));
    let base = args["base"].as_str().unwrap_or_default().trim();
    if base.starts_with('-') {
        return Err("bad base".into());
    }
    let has_commits = git(&top, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok();
    let from = match (base, has_commits) {
        ("" | "HEAD", true) => "HEAD".to_owned(),
        ("" | "HEAD", false) => EMPTY_TREE.to_owned(),
        // What others did there since isn't the agent's.
        (base, _) => git(&top, &["merge-base", base, "HEAD"])
            .map_err(|e| format!("no common commit with {base}: {e}"))?
            .trim()
            .to_owned(),
    };
    let mut paths: Vec<&str> = vec!["--"];
    paths.extend(
        args["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str),
    );
    const DIFF: &[&str] = &[
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "-U5",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];
    fn with<'a>(more: &[&'a str]) -> Vec<&'a str> {
        [DIFF, more].concat()
    }
    let mut patch = git(&top, &[with(&[&from]), paths.clone()].concat())?;
    let list = git(
        &top,
        &[
            vec!["ls-files", "--others", "--exclude-standard", "-z"],
            paths,
        ]
        .concat(),
    )?;
    let new: Vec<&str> = list.split('\0').filter(|f| !f.is_empty()).collect();
    if new.len() > MOST_NEW_FILES {
        return Err(format!(
            "There are {} new files git doesn't know. Name the ones to review in `paths`, or have git ignore what isn't yours.",
            new.len()
        ));
    }
    for file in new {
        patch += &git(&top, &with(&["--no-index", "--", "/dev/null", file]))?;
        if patch.len() > MOST {
            break;
        }
    }
    if patch.is_empty() {
        return Err(match base {
            "" => "Nothing changed since the last commit. To review commits, name what they started from in `base`, such as main.".into(),
            base => format!("Nothing changed since {base}."),
        });
    }
    if patch.len() > MOST {
        return Err(
            "That's too much to review at once (over 5 MB). Name fewer files in `paths`.".into(),
        );
    }
    Ok((top.display().to_string(), patch))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_changes_and_new_files() {
        let dir = std::env::temp_dir().join(format!("circle-changes-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let run = |args: &[&str]| git(&dir, args).unwrap();
        run(&["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        let args = json!({ "folder": dir.join("sub") });
        assert!(
            patch(&args).unwrap().1.contains("+one"),
            "before any commit"
        );
        run(&["add", "."]);
        run(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-qm",
            "x",
        ]);
        assert!(patch(&args).unwrap_err().contains("Nothing changed"));
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();
        std::fs::write(dir.join("sub/new ü.txt"), "new\n").unwrap();
        let (_, all) = patch(&args).unwrap();
        assert!(
            all.contains("-one\n+two\n") && all.contains("+++ b/sub/new ü.txt"),
            "{all}"
        );
        let (_, some) = patch(&json!({ "folder": dir, "paths": ["a.txt"] })).unwrap();
        assert!(!some.contains("new"));
        assert!(patch(&json!({ "folder": dir, "base": "--output=x" })).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn stays_in_the_tasks_folder() {
        assert!(folder(None, Some("")).is_err());
        let temp = std::env::temp_dir();
        assert!(folder(Some("/"), temp.to_str()).is_err());
        assert!(folder(temp.to_str(), temp.to_str()).is_ok());
    }
}
