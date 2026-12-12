/*
    ──────────────────────────────
         Obsidian's vault list
    ──────────────────────────────
    Adds the new vault to `%APPDATA%\obsidian\obsidian.json`, so Obsidian lists it and opens it next:
    `{"vaults":{"<16 lowercase hex>":{"path":"C:\\…","ts":<ms>,"open":true}}, …}` (the shape checked on
    2026-12-12 against a real Obsidian 1.15.1 file).

    → KEY: every other key and vault is kept exactly as it was, `open` included: Obsidian reopens every vault
      marked open, so the person's own vaults still open beside the new one. A file setup
      doesn't understand is left alone: the caller then tells the person to use "Open folder as vault".
    → GOTCHA: Obsidian rewrites this file when it quits, so it must not be running while setup writes it.
    → NOTE: not a public interface; a future Obsidian could change it, which is why the fallback exists.
*/

use std::path::Path;

use serde_json::{Map, Value, json};

use crate::failure::{Context, Result, fail};

/**
 * @description The vault list with `vault_path` added (or, if it is listed already, refreshed) as the open vault.
 * @param existing - the file's text, None when there is no file yet
 * @param now_ms - the timestamp Obsidian keeps per vault (milliseconds since 1970)
 * @param new_id - a fresh random 16-hex-digit id; called again while it collides with a listed one
 * @returns the new file's text and the vault's id
 * @throws when the existing text isn't the JSON object shape above
 */
pub fn with_vault(existing: Option<&str>, vault_path: &str, now_ms: u64, mut new_id: impl FnMut() -> String) -> Result<(String, String)> {
    let mut root = match existing.map(str::trim).filter(|t| !t.is_empty()) {
        None => Map::new(),
        Some(text) => match serde_json::from_str::<Value>(text).context("Obsidian's vault list isn't readable.")? {
            Value::Object(map) => map,
            _ => return Err(fail("Obsidian's vault list isn't in the shape setup knows.")),
        },
    };
    let vaults = match root.entry("vaults").or_insert_with(|| Value::Object(Map::new())) {
        Value::Object(vaults) => vaults,
        _ => return Err(fail("Obsidian's vault list isn't in the shape setup knows.")),
    };

    let same_path = |entry: &Value| entry.get("path").and_then(Value::as_str).is_some_and(|p| same_folder(p, vault_path));
    let id = match vaults.iter().find(|(_, entry)| same_path(entry)) {
        Some((id, _)) => id.clone(),
        None => loop {
            let id = new_id();
            let well_formed = id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
            if well_formed && !vaults.contains_key(&id) {
                break id;
            }
        },
    };

    let entry = vaults.entry(id.clone()).or_insert_with(|| json!({}));
    if !entry.is_object() {
        *entry = json!({});
    }
    let fields = entry.as_object_mut().expect("made an object just above");
    fields.insert("path".into(), json!(vault_path));
    fields.insert("ts".into(), json!(now_ms));
    fields.insert("open".into(), json!(true));

    Ok((serde_json::to_string(&Value::Object(root)).expect("a JSON value always serialises"), id))
}

/// Whether two Windows paths name the same folder (case-insensitive, either slash, no trailing slash).
fn same_folder(a: &str, b: &str) -> bool {
    let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    norm(a) == norm(b)
}

/**
 * @description Adds `vault` to the vault list at `list_file`, writing the new file beside it and moving it
 *   into place, so Obsidian never reads a half-written list. Creates the file (and its folder) if missing.
 * @returns the vault's id in the list
 */
pub fn register(list_file: &Path, vault: &Path) -> Result<String> {
    let existing = match std::fs::read_to_string(list_file) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e).context("Couldn't read Obsidian's vault list."),
    };
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let new_id = || crate::win::random_bytes::<8>().iter().map(|b| format!("{b:02x}")).collect();
    let (text, id) = with_vault(existing.as_deref(), &vault.to_string_lossy(), now_ms, new_id)?;

    let folder = list_file.parent().ok_or_else(|| fail("Obsidian's vault list has no folder."))?;
    std::fs::create_dir_all(folder).context("Couldn't create Obsidian's settings folder.")?;
    let staged = folder.join("obsidian.json.oxidian-setup");
    write_durably(&staged, text.as_bytes()).context("Couldn't write Obsidian's vault list.")?;
    // std's rename replaces the target in one step on Windows (MoveFileEx with MOVEFILE_REPLACE_EXISTING).
    std::fs::rename(&staged, list_file).context("Couldn't write Obsidian's vault list.")?;
    Ok(id)
}

/// Writes `bytes` and flushes them to the disk, so a power cut after the rename can't leave an empty list.
fn write_durably(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(ids: &[&str]) -> impl FnMut() -> String {
        let mut queue: Vec<String> = ids.iter().rev().map(|s| s.to_string()).collect();
        move || queue.pop().expect("the test gave enough ids")
    }

    #[test]
    fn a_missing_list_is_created_with_the_vault_open() {
        let (text, id) = with_vault(None, r"C:\Users\a\Documents\Family", 1700, ids(&["0123456789abcdef"])).unwrap();
        assert_eq!(id, "0123456789abcdef");
        assert_eq!(text, r#"{"vaults":{"0123456789abcdef":{"path":"C:\\Users\\a\\Documents\\Family","ts":1700,"open":true}}}"#);
    }

    #[test]
    fn every_other_key_and_vault_is_kept_exactly_open_included() {
        let before = r#"{"vaults":{"f690a4c4cd84dc0f":{"path":"C:\\Notes","ts":1,"open":true},"aaaaaaaaaaaaaaaa":{"path":"D:\\Work","ts":2}},"frame":"hidden","updateDisabled":false}"#;
        // The first id collides with a listed vault and the second is malformed; both are skipped.
        let (text, id) = with_vault(Some(before), r"C:\New", 9, ids(&["f690a4c4cd84dc0f", "XYZ", "1111111111111111"])).unwrap();
        assert_eq!(id, "1111111111111111");
        let after: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(after["frame"], "hidden");
        assert_eq!(after["updateDisabled"], false);
        assert_eq!(after["vaults"]["f690a4c4cd84dc0f"], json!({ "path": r"C:\Notes", "ts": 1, "open": true }));
        assert_eq!(after["vaults"]["aaaaaaaaaaaaaaaa"], json!({ "path": r"D:\Work", "ts": 2 }));
        assert_eq!(after["vaults"][&id], json!({ "path": r"C:\New", "ts": 9, "open": true }));
        // Obsidian's own key order is kept.
        assert!(text.starts_with(r#"{"vaults":{"f690a4c4cd84dc0f""#) && text.ends_with(r#""frame":"hidden","updateDisabled":false}"#));
    }

    #[test]
    fn a_vault_listed_already_keeps_its_id() {
        let before = r#"{"vaults":{"0123456789abcdef":{"path":"c:/users/a/family/","ts":1,"extra":7}}}"#;
        let (text, id) = with_vault(Some(before), r"C:\Users\a\Family", 5, ids(&[])).unwrap();
        assert_eq!(id, "0123456789abcdef");
        let after: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(after["vaults"][&id], json!({ "path": r"C:\Users\a\Family", "ts": 5, "extra": 7, "open": true }));
    }

    #[test]
    fn a_list_in_an_unknown_shape_is_refused_not_overwritten() {
        for text in ["[]", "not json", r#"{"vaults":[]}"#, r#"{"vaults":"x"}"#] {
            assert!(with_vault(Some(text), r"C:\New", 1, ids(&["0123456789abcdef"])).is_err(), "{text}");
        }
        assert!(with_vault(Some("  \n"), r"C:\New", 1, ids(&["0123456789abcdef"])).is_ok(), "an empty file is a new list");
    }

    #[test]
    fn register_writes_the_file_in_place() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-test-{}", std::process::id()));
        let list = dir.join("obsidian").join("obsidian.json");
        let id = register(&list, Path::new(r"C:\Vault One")).unwrap();
        let again = register(&list, Path::new(r"C:\Vault Two")).unwrap();
        let after: Value = serde_json::from_str(&std::fs::read_to_string(&list).unwrap()).unwrap();
        assert_ne!(id, again);
        assert_eq!(after["vaults"][&id]["path"], r"C:\Vault One");
        assert_eq!(after["vaults"][&id]["open"], true, "the first vault stays open");
        assert_eq!(after["vaults"][&again]["open"], true);
        assert!(!dir.join("obsidian").join("obsidian.json.oxidian-setup").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
