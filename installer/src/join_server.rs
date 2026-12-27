/*
    ──────────────────────────────
         The vault's own server
    ──────────────────────────────
    The two requests setup makes to the server a join link points at (server/src/http/router.ts →
    joinRoute): what the code is for, and the ready vault.

    → KEY: neither uses the code up. Only the plugin's POST to `claim`, on Obsidian's first start, does.
*/

use serde::Deserialize;
use ureq::Agent;

use crate::failure::{Result, fail};
use crate::http::{self, Downloaded, JsonReply};
use crate::join::JoinTarget;
use crate::join_choices::{Folder, Offered, VaultFile};
use crate::obsidian_version::Version;
use crate::ui::Progress;

/** What a join code is for (`JoinInfo` in packages/protocol/src/types.ts). */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinInfo {
    /** "person" (a new person joins) or "device" (a new device of an existing person). */
    pub kind: String,
    /** The person a device joins as; absent for a new person. */
    pub person_name: Option<String>,
    /** Who made the link. */
    pub by: String,
    /** The vault's name on the inviting device: the new vault folder's suggested name. */
    pub vault_name: String,
    /** The oldest release of this program the server calls fit for use; None from an older server. */
    pub setup_oldest: Option<String>,
}

impl JoinInfo {
    /** @description Whether release `own` of this program is older than the server calls fit; false when it doesn't say, or not readably. */
    pub fn outdated(&self, own: &str) -> bool {
        let oldest = self.setup_oldest.as_deref().and_then(Version::parse);
        oldest.zip(Version::parse(own)).is_some_and(|(oldest, own)| own < oldest)
    }

    /** @description Who made the link, fit for a dialog ("Someone" when the server gave no name). */
    pub fn by_label(&self) -> String {
        label(&self.by, "Someone")
    }

    /** @description The vault's name, fit for a dialog. */
    pub fn vault_label(&self) -> String {
        label(&self.vault_name, "Vault")
    }

    /** @description The person a device joins as, fit for a dialog. */
    pub fn person_label(&self) -> String {
        label(self.person_name.as_deref().unwrap_or(""), "someone")
    }
}

/** The longest name a dialog shows, in characters; a longer one is cut and ends in "…". */
const MAX_LABEL: usize = 60;

/**
 * @description A name the server sent, made safe to show in a dialog: no control characters (NUL included,
 *   which would end a Windows string early), no bidirectional overrides or marks (which can reorder the
 *   text around them, e.g. to fake the server line), whitespace runs as one space, at most `MAX_LABEL`
 *   characters. `fallback` when nothing is left.
 *
 *   → KEY: these names are typed by users of a server the person may not know yet; the dialog is where
 *     they decide whether to trust it.
 */
pub fn label(text: &str, fallback: &str) -> String {
    let bidi = crate::ui::is_bidi_control;
    let mut clean = String::new();
    for c in text.chars() {
        if c.is_whitespace() {
            if !clean.is_empty() && !clean.ends_with(' ') {
                clean.push(' ');
            }
        } else if !c.is_control() && !bidi(c) {
            clean.push(c);
        }
    }
    let clean = clean.trim_end();
    if clean.is_empty() {
        return fallback.to_string();
    }
    match clean.char_indices().nth(MAX_LABEL) {
        Some((at, _)) => format!("{}\u{2026}", clean[..at].trim_end()),
        None => clean.to_string(),
    }
}

/** What the server said about a code. */
pub enum CodeState {
    Usable(JoinInfo),
    /** Used, expired, cancelled, or never existed (the server answers all of them alike, 409). */
    Unusable,
}

/** The ready vault is a few MB of plugin code; anything far larger is not what setup asked for. */
const MAX_VAULT_ZIP: u64 = 64 << 20;

/** @description `GET <server>/join/<vault>/<code>/info`. */
pub fn code_state(agent: &Agent, target: &JoinTarget) -> Result<CodeState> {
    let what = format!("the vault's server ({})", target.server);
    match http::get_json::<JoinInfo>(agent, &format!("{}/info", target.page_url()), &what)? {
        JsonReply::Ok(info) => Ok(CodeState::Usable(info)),
        JsonReply::Status(409 | 404) => Ok(CodeState::Unusable),
        JsonReply::Status(status) => Err(fail(format!("The vault's server ({}) answered {status}. Try again in a little while.", target.server))),
    }
}

/** What the server's `/folders` answer means for setup's questions (`JoinFolders` in packages/protocol/src/types.ts). */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderOffer {
    /**
     * 200: the vault's Oxidian applies choices: ask the names, and about these folders and files (none: no folder
     * question).
     */
    Folders(Offered),
    /** 403 `forbidden`: a device code made for someone else's device: the names only, no folder question. */
    NamesOnly,
    /**
     * Ask nothing, and write the join file as the server sent it: 409 `plugin-too-old` (the vault's Oxidian would
     * ignore the choices), 404 (a server older than the step), any other answer, or no answer at all.
     */
    Nothing,
    /** 409 `invite-used`: the code can't be used. */
    Unusable,
}

/** The `/folders` answer's body: the folders (and files, with `?files=1`), or a refusal's reason. */
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FoldersBody {
    folders: Option<Vec<FolderEntry>>,
    /** Every file the joiner would get, from a server that knows `?files=1`. */
    files: Option<Vec<FileEntry>>,
    /** The vault holds more files than the server lists (`joinFilesMax`): `files` is then not the whole vault. */
    #[serde(default)]
    files_truncated: bool,
    error: Option<String>,
}

/** One folder of the answer: `path` from a server that knows `?nested=1` (any depth), else only `name` (top level). */
#[derive(Deserialize)]
struct FolderEntry {
    path: Option<String>,
    name: String,
    files: u64,
    bytes: u64,
    /** Its subfolders were cut by the server's cap. */
    #[serde(default)]
    more: bool,
}

/** One file of the answer (`?files=1`). */
#[derive(Deserialize)]
struct FileEntry {
    path: String,
    /** Bytes; a note's is 0 (the server keeps notes as edits). */
    #[serde(default)]
    size: u64,
}

/**
 * The longest `/folders` answer setup reads: 500 folders and 20,000 files with long paths fit with room to spare
 * (a typical answer of that size is 2–3 MB). Past it the answer can't be read, and setup asks nothing.
 */
const FOLDERS_ANSWER_MAX: u64 = 16 << 20;

/** The most files setup shows (`LIMITS.joinFilesMax`): a server lists no more, and says so (`filesTruncated`). */
pub const FILES_MAX: usize = 20_000;

/**
 * @description What a `/folders` answer means. Folders whose path the vault's Oxidian would refuse as a choice
 *   (an empty, hidden, `.`/`..` or `\`-holding part: `folder_tree::usable_path`) are left out; at most
 *   `FOLDERS_MAX` are kept, the first ones, which keeps every kept folder's parents (the server lists a parent
 *   before its subfolders). Files are kept only when the server listed every one (no `files`, from a server
 *   that doesn't know `?files=1`, or `filesTruncated`: none), by the same path rule, at most `FILES_MAX`.
 *   → NOTE: a partial file list is dropped whole rather than shown: a folder showing some of its files would
 *     look as if it held only those.
 * @param status - the HTTP status
 * @param body - the answer's body (JSON, or anything for a server that doesn't know the step)
 */
pub fn folder_offer(status: u16, body: &str) -> FolderOffer {
    let parsed = serde_json::from_str::<FoldersBody>(body).ok();
    let error = parsed.as_ref().and_then(|b| b.error.as_deref());
    match (status, error) {
        (200, _) => match parsed {
            Some(FoldersBody { folders: Some(entries), files, files_truncated, .. }) => FolderOffer::Folders(Offered {
                folders: entries
                    .into_iter()
                    // An older server's entry is a top-level folder, so its name must be a single path part.
                    .filter_map(|f| match f.path {
                        Some(path) => Some(Folder { path, files: f.files, bytes: f.bytes, more: f.more }),
                        None if !f.name.contains('/') => Some(Folder { path: f.name, files: f.files, bytes: f.bytes, more: false }),
                        None => None,
                    })
                    .filter(|f| crate::folder_tree::usable_path(&f.path))
                    .take(crate::join_choices::FOLDERS_MAX)
                    .collect(),
                files: if files_truncated { Vec::new() } else { files.unwrap_or_default() }
                    .into_iter()
                    .filter(|f| crate::folder_tree::usable_path(&f.path))
                    .take(FILES_MAX)
                    .map(|f| VaultFile { path: f.path, size: f.size })
                    .collect(),
            }),
            _ => FolderOffer::Nothing,
        },
        (409, Some("invite-used")) => FolderOffer::Unusable,
        (403, Some("forbidden")) => FolderOffer::NamesOnly,
        _ => FolderOffer::Nothing,
    }
}

/**
 * @description `GET <server>/join/<vault>/<code>/folders?nested=1&files=1`: whether to ask the newcomer's questions,
 *   and about which folders (every depth; an older server ignores `nested` and lists the top-level ones) and files
 *   (an older server ignores `files` and lists none). Never fails: a server that can't be reached (or reads it
 *   wrong) means asking nothing, as an older server does; the download that follows reports a real problem.
 */
pub fn folders(agent: &Agent, target: &JoinTarget) -> FolderOffer {
    let what = format!("the vault's server ({})", target.server);
    let started = std::time::Instant::now();
    match http::get_text(agent, &format!("{}/folders?nested=1&files=1", target.page_url()), &what, FOLDERS_ANSWER_MAX) {
        Ok((status, body)) => {
            let offer = folder_offer(status, &body);
            if let FolderOffer::Folders(offered) = &offer {
                eprintln!("[oxidian-setup] folder list: {} folders, {} files, {} KB, in {} ms", offered.folders.len(), offered.files.len(), body.len() / 1024, started.elapsed().as_millis());
            }
            offer
        }
        Err(e) => {
            // RECOVER: the questions are a convenience; without them the plugin asks the name itself.
            eprintln!("[oxidian-setup] no folder list: {e}");
            FolderOffer::Nothing
        }
    }
}

/**
 * @description `GET <server>/join/<vault>/<code>/vault.zip`: the ready vault's bytes.
 * @param by - who made the link (a dialog-safe label), named in the "no plugin files yet" message
 * @param progress - shows how far the download is; Cancel stops it (`Failure::Cancelled`)
 */
pub fn ready_vault(agent: &Agent, target: &JoinTarget, by: &str, progress: &Progress) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mb = |bytes: u64| bytes as f64 / 1_048_576.0;
    progress.update(&format!("Downloading the vault from {}", target.server), None);
    let report = |done: u64, total: Option<u64>| {
        if let Some(total) = total.filter(|&total| total > 0) {
            progress.update(&format!("Downloading the vault: {:.1} of {:.1} MB", mb(done), mb(total)), Some(done as f64 / total as f64));
        }
        !progress.cancelled()
    };
    match http::download(agent, &format!("{}/vault.zip", target.page_url()), "the vault", &mut bytes, MAX_VAULT_ZIP, report)? {
        Downloaded::Bytes(_) => Ok(bytes),
        // The server answers 404 both for a code used up since `info` and for a vault without Oxidian's files.
        Downloaded::Status(404) => Err(fail(format!(
            "The vault isn't ready to hand out: either this link was used in the meantime, or the vault doesn't have Oxidian's own files yet.\n\nAsk {by} to open the vault in Obsidian once, with Oxidian's sync on, and to send a new link if this one no longer works."
        ))),
        Downloaded::Status(status) => Err(fail(format!("Couldn't download the vault: its server answered {status}. Try again in a little while."))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_from_the_server_is_safe_to_show() {
        assert_eq!(label("Arthur", "Someone"), "Arthur");
        assert_eq!(label("", "Someone"), "Someone");
        assert_eq!(label(" \t\n ", "Someone"), "Someone");
        // NUL would end the dialog's text early; other controls and line breaks would forge lines.
        assert_eq!(label("Art\0hur\u{7}", "Someone"), "Arthur");
        assert_eq!(label("Arthur\n\nThe vault's server: https://sync.example.com", "Someone"), "Arthur The vault's server: https://sync.example.com");
        // Bidirectional overrides, isolates and marks are dropped; the letters around them stay.
        assert_eq!(label("a\u{202E}moc.live\u{202C}b\u{2066}c\u{2069}\u{200F}\u{061C}", "x"), "amoc.livebc");
        assert_eq!(label("\u{202E}\u{0}", "Vault"), "Vault");
        // Long names are cut at whole characters.
        let long = label(&"😀".repeat(100), "x");
        assert_eq!(long.chars().count(), MAX_LABEL + 1);
        assert!(long.ends_with('\u{2026}'));
        assert_eq!(label("Ærø Øst", "x"), "Ærø Øst");
    }

    #[test]
    fn each_folders_answer_decides_what_is_asked() {
        let ok = r#"{"folders":[{"name":"Archive","files":12,"bytes":3400000},{"name":"Notes","files":2,"bytes":0}]}"#;
        assert_eq!(
            folder_offer(200, ok),
            FolderOffer::Folders(Offered { folders: vec![Folder { path: "Archive".into(), files: 12, bytes: 3_400_000, more: false }, Folder { path: "Notes".into(), files: 2, bytes: 0, more: false }], files: vec![] }),
            "an older server: top-level names, each its own path"
        );
        let nested = r#"{"folders":[{"path":"Notes","name":"Notes","files":3,"bytes":0},{"path":"Notes/2024","name":"2024","files":2,"bytes":10,"more":true}]}"#;
        assert_eq!(
            folder_offer(200, nested),
            FolderOffer::Folders(Offered { folders: vec![Folder { path: "Notes".into(), files: 3, bytes: 0, more: false }, Folder { path: "Notes/2024".into(), files: 2, bytes: 10, more: true }], files: vec![] }),
            "`more`: its subfolders were cut by the cap"
        );
        assert_eq!(folder_offer(200, r#"{"folders":[]}"#), FolderOffer::Folders(Offered::default()), "an empty vault: names only");
        assert_eq!(folder_offer(409, r#"{"error":"invite-used"}"#), FolderOffer::Unusable);
        assert_eq!(folder_offer(409, r#"{"error":"plugin-too-old"}"#), FolderOffer::Nothing, "the vault's Oxidian would ignore the answers");
        assert_eq!(folder_offer(403, r#"{"error":"forbidden"}"#), FolderOffer::NamesOnly);
        assert_eq!(folder_offer(404, "<html>not found</html>"), FolderOffer::Nothing, "an older server");
        assert_eq!(folder_offer(500, r#"{"error":"internal"}"#), FolderOffer::Nothing);
        assert_eq!(folder_offer(200, "not json"), FolderOffer::Nothing);
        assert_eq!(folder_offer(409, "{}"), FolderOffer::Nothing, "only a code the server calls used stops setup");
        assert_eq!(folder_offer(403, "{}"), FolderOffer::Nothing);
    }

    #[test]
    fn a_folder_the_plugin_would_refuse_is_never_offered_and_at_most_500_are() {
        let names = ["", ".obsidian", "a/b", "a\\b", "..", "Fine"];
        let body = serde_json::json!({ "folders": names.iter().map(|n| serde_json::json!({ "name": n, "files": 1, "bytes": 0 })).collect::<Vec<_>>() }).to_string();
        let FolderOffer::Folders(Offered { folders: kept, .. }) = folder_offer(200, &body) else { panic!("200 offers folders") };
        assert_eq!(kept.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["Fine"], "an older server's name with a '/' is no path of two parts");

        let paths = ["Fine/.trash", "Fine//x", "/Fine", "Fine/", "Fine/a\\b", "Fine/..", "Fine/Ok"];
        let body = serde_json::json!({ "folders": paths.iter().map(|p| serde_json::json!({ "path": p, "name": "x", "files": 1, "bytes": 0 })).collect::<Vec<_>>() }).to_string();
        let FolderOffer::Folders(Offered { folders: kept, .. }) = folder_offer(200, &body) else { panic!("200 offers folders") };
        assert_eq!(kept.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["Fine/Ok"]);

        let many = serde_json::json!({ "folders": (0..600).map(|i| serde_json::json!({ "name": format!("F{i:03}"), "files": 1, "bytes": 0 })).collect::<Vec<_>>() }).to_string();
        let FolderOffer::Folders(Offered { folders: kept, .. }) = folder_offer(200, &many) else { panic!("200 offers folders") };
        assert_eq!(kept.len(), 500);
    }

    #[test]
    fn files_are_offered_only_when_the_server_listed_them_all() {
        let listed = r#"{"folders":[{"path":"Notes","name":"Notes","files":2,"bytes":5}],"files":[{"path":"Notes/a.md","size":0},{"path":"Notes/pic.png","size":5},{"path":".obsidian/app.json","size":2},{"path":"Notes/.hidden","size":1},{"path":"top.md"}]}"#;
        let FolderOffer::Folders(offered) = folder_offer(200, listed) else { panic!("200 offers folders") };
        let files: Vec<(&str, u64)> = offered.files.iter().map(|f| (f.path.as_str(), f.size)).collect();
        assert_eq!(files, [("Notes/a.md", 0), ("Notes/pic.png", 5), ("top.md", 0)], "a hidden part is never offered, as for folders; a missing size is a note's 0");
        assert_eq!(offered.folders.len(), 1);

        let truncated = r#"{"folders":[{"path":"Notes","name":"Notes","files":2,"bytes":5}],"files":[{"path":"Notes/a.md","size":0}],"filesTruncated":true}"#;
        let FolderOffer::Folders(offered) = folder_offer(200, truncated) else { panic!("200 offers folders") };
        assert!(offered.files.is_empty() && offered.folders.len() == 1, "too many files: folders only, as before");

        let many = serde_json::json!({ "folders": [], "files": (0..FILES_MAX + 5).map(|i| serde_json::json!({ "path": format!("f{i}.md"), "size": 0 })).collect::<Vec<_>>() }).to_string();
        let FolderOffer::Folders(offered) = folder_offer(200, &many) else { panic!("200 offers folders") };
        assert_eq!(offered.files.len(), FILES_MAX, "never more than the server's own cap");
        assert_eq!(folder_offer(200, r#"{"files":[{"path":"a.md","size":0}]}"#), FolderOffer::Nothing, "no folders: not an answer to the step");
    }

    /** `joinFilesMax` in limits.ts, once the server piece that adds it is on this branch. */
    #[test]
    fn the_file_cap_is_the_protocols() {
        let limits = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/limits.ts")).unwrap();
        // → NOTE: arrives with the server's `?files=1` (round 2); until then the interface's 20,000 is checked here.
        match limits.lines().find(|l| l.trim_start().starts_with("joinFilesMax:")) {
            Some(line) => assert_eq!(line.split(':').nth(1).unwrap().trim().trim_end_matches(',').replace('_', ""), FILES_MAX.to_string()),
            None => assert_eq!(FILES_MAX, 20_000),
        }
    }

    /// Older only when the server names a release and this one comes before it.
    #[test]
    fn this_program_is_outdated_only_when_the_server_names_a_later_one() {
        let info = |rest: &str| serde_json::from_str::<JoinInfo>(&format!(r#"{{"kind":"person","by":"A","vaultName":"V","expires":1{rest}}}"#)).unwrap();
        assert!(info(r#","setupOldest":"0.3.0""#).outdated("0.2.9") && info(r#","setupOldest":"0.10.0""#).outdated("0.9.0"));
        for fit in ["", r#","setupOldest":null"#, r#","setupOldest":"0.2.9""#, r#","setupOldest":"0.2.1""#, r#","setupOldest":"soon""#] {
            assert!(!info(fit).outdated("0.2.9"), "{fit}");
        }
    }

    #[test]
    fn the_labels_fall_back_when_a_name_is_missing() {
        let info = JoinInfo { kind: "device".into(), person_name: None, by: "\u{202E}".into(), vault_name: "".into(), setup_oldest: None };
        assert_eq!((info.by_label(), info.vault_label(), info.person_label()), ("Someone".into(), "Vault".into(), "someone".into()));
    }
}
