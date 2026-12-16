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
    → KEY: closing a vault's window marks it not open here. When setup's Close Obsidian button closed
      Obsidian, the vaults it had open are remembered first (`Reopen`) and marked open again when setup writes
      the list, so they reopen as before (the owner's ask, 2026-12-12). When the person closed Obsidian
      themselves, Obsidian's own record stands.
    → NOTE: not a public interface; a future Obsidian could change it, which is why the fallback exists.
*/

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

use serde_json::{Map, Value, json};

use crate::failure::{Context, Result, fail};

/**
 * @description The ids of the vaults the list marks open (`"open": true`); none for a list setup can't read.
 */
pub fn open_vaults(text: &str) -> Vec<String> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(text) else { return Vec::new() };
    let Some(Value::Object(vaults)) = root.get("vaults") else { return Vec::new() };
    vaults.iter().filter(|(_, entry)| entry.get("open") == Some(&Value::Bool(true))).map(|(id, _)| id.clone()).collect()
}

/**
 * The vaults Obsidian had open when setup's Close Obsidian closed it, to mark open again when setup writes the
 * list (`register`). Gathered over every press: a later press may find some already marked closed by the
 * windows the earlier one closed.
 */
#[derive(Default)]
pub struct Reopen(Mutex<BTreeSet<String>>);

impl Reopen {
    /** @description Remembers the vaults the list at `list_file` marks open now (call it before closing Obsidian). */
    pub fn remember(&self, list_file: &Path) {
        // RECOVER: no list, or one setup can't read, has no open vault to remember.
        let text = std::fs::read_to_string(list_file).unwrap_or_default();
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).extend(open_vaults(&text));
    }

    /** @description Every vault remembered so far. */
    pub fn ids(&self) -> Vec<String> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter().cloned().collect()
    }
}

/**
 * @description The vault list with `vault_path` added as the open vault, under a fresh id.
 *
 *   → KEY: an entry already listed for that folder is dropped, never reused. Setup only writes into a folder that
 *     was missing or empty (`vault_files::is_free`), so such an entry is left over from a vault that was there
 *     before (deleted, or emptied). Obsidian and Oxidian keep state per id (Oxidian's pairing is
 *     `<id>-oxidian-sync-device`): reused, the old pairing would win, the plugin would delete the new join file
 *     unread, and the person's answers would be lost, or the vault stuck on a device that was removed, or on
 *     another vault that once had that folder. Obsidian drops an entry whose folder is missing at startup;
 *     setup does the same here. Every other entry is kept exactly.
 * @param existing - the file's text, None when there is no file yet
 * @param now_ms - the timestamp Obsidian keeps per vault (milliseconds since 1970)
 * @param new_id - a fresh random 16-hex-digit id; called again while it collides with a listed one
 * @param reopen - vaults to mark open again (those setup's Close Obsidian closed); ids no longer listed are
 *   skipped, and nothing else about them changes
 * @returns the new file's text and the vault's id
 * @throws when the existing text isn't the JSON object shape above
 */
pub fn with_vault(existing: Option<&str>, vault_path: &str, now_ms: u64, mut new_id: impl FnMut() -> String, reopen: &[String]) -> Result<(String, String)> {
    let mut root = parsed(existing)?;
    let vaults = vaults_of(&mut root)?;
    let stale = drop_same_folder(vaults, vault_path);
    let id = loop {
        let id = new_id();
        if well_formed(&id) && !vaults.contains_key(&id) && !stale.contains(&id) {
            break id;
        }
    };
    add_open(vaults, &id, vault_path, now_ms, reopen);
    Ok((serde_json::to_string(&Value::Object(root)).expect("a JSON value always serialises"), id))
}

/**
 * @description `with_vault` under an id chosen earlier (setup chose it before claiming, and stored this device's
 *   pairing in Obsidian's settings under it: `<id>-oxidian-sync-device`), so the vault must be listed under exactly
 *   that id. An entry for the same folder under another id goes, as in `with_vault`; the same id already listed
 *   for this folder (a run that stopped after writing the list) is written again.
 * @throws when the text isn't the shape above, `id` isn't 16 lowercase hex digits, or `id` is listed for
 *   another folder (Obsidian or another setup took it meanwhile: the pairing would land on that vault)
 */
pub fn with_vault_as(existing: Option<&str>, vault_path: &str, now_ms: u64, id: &str, reopen: &[String]) -> Result<String> {
    if !well_formed(id) {
        return Err(fail("Setup's id for the vault isn't one Obsidian uses."));
    }
    let mut root = parsed(existing)?;
    let vaults = vaults_of(&mut root)?;
    let listed_elsewhere = vaults.get(id).is_some_and(|entry| !entry.get("path").and_then(Value::as_str).is_some_and(|p| same_folder(p, vault_path)));
    if listed_elsewhere {
        return Err(fail("Obsidian's vault list already has another vault under the id setup chose for this one."));
    }
    drop_same_folder(vaults, vault_path);
    add_open(vaults, id, vault_path, now_ms, reopen);
    Ok(serde_json::to_string(&Value::Object(root)).expect("a JSON value always serialises"))
}

/** @description Whether `id` is shaped as Obsidian's vault ids: 16 lowercase hex digits. */
fn well_formed(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/** @description The list's top object; an empty or missing file is an empty list. @throws for another shape */
fn parsed(existing: Option<&str>) -> Result<Map<String, Value>> {
    match existing.map(str::trim).filter(|t| !t.is_empty()) {
        None => Ok(Map::new()),
        Some(text) => match serde_json::from_str::<Value>(text).context("Obsidian's vault list isn't readable.")? {
            Value::Object(map) => Ok(map),
            _ => Err(fail("Obsidian's vault list isn't in the shape setup knows.")),
        },
    }
}

/** @description The list's `vaults` object, made when missing. @throws when it isn't an object */
fn vaults_of(root: &mut Map<String, Value>) -> Result<&mut Map<String, Value>> {
    match root.entry("vaults").or_insert_with(|| Value::Object(Map::new())) {
        Value::Object(vaults) => Ok(vaults),
        _ => Err(fail("Obsidian's vault list isn't in the shape setup knows.")),
    }
}

/** @description Removes every entry for `vault_path` (see `with_vault`), keeping the others in order. @returns their ids */
fn drop_same_folder(vaults: &mut Map<String, Value>, vault_path: &str) -> Vec<String> {
    let same_path = |entry: &Value| entry.get("path").and_then(Value::as_str).is_some_and(|p| same_folder(p, vault_path));
    let stale: Vec<String> = vaults.iter().filter(|(_, entry)| same_path(entry)).map(|(id, _)| id.clone()).collect();
    // `retain` keeps the other entries in Obsidian's order.
    vaults.retain(|_, entry| !same_path(entry));
    stale
}

/** @description Lists `vault_path` under `id`, open, and marks `reopen` open again. */
fn add_open(vaults: &mut Map<String, Value>, id: &str, vault_path: &str, now_ms: u64, reopen: &[String]) {
    let entry = vaults.entry(id.to_string()).or_insert_with(|| json!({}));
    if !entry.is_object() {
        *entry = json!({});
    }
    let fields = entry.as_object_mut().expect("made an object just above");
    fields.insert("path".into(), json!(vault_path));
    fields.insert("ts".into(), json!(now_ms));
    fields.insert("open".into(), json!(true));
    mark_open_in(vaults, reopen);
}

/// Marks each of `ids` open in `vaults`, skipping ids no longer listed; nothing else changes.
fn mark_open_in(vaults: &mut Map<String, Value>, ids: &[String]) {
    for id in ids {
        if let Some(Value::Object(entry)) = vaults.get_mut(id) {
            entry.insert("open".into(), json!(true));
        }
    }
}

/**
 * @description The vault list `existing` with `ids` marked open and nothing else changed.
 * @throws when the text isn't the JSON object shape above
 */
pub fn with_open(existing: &str, ids: &[String]) -> Result<String> {
    let mut root = match serde_json::from_str::<Value>(existing).context("Obsidian's vault list isn't readable.")? {
        Value::Object(map) => map,
        _ => return Err(fail("Obsidian's vault list isn't in the shape setup knows.")),
    };
    if let Some(Value::Object(vaults)) = root.get_mut("vaults") {
        mark_open_in(vaults, ids);
    }
    Ok(serde_json::to_string(&Value::Object(root)).expect("a JSON value always serialises"))
}

/**
 * @description Marks `ids` open in the vault list at `list_file` (written as `register` writes it): for
 *   when setup stops after Close Obsidian closed them, without adding a vault. Nothing to do without ids.
 */
pub fn mark_open(list_file: &Path, ids: &[String]) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let existing = std::fs::read_to_string(list_file).context("Couldn't read Obsidian's vault list.")?;
    let folder = list_file.parent().ok_or_else(|| fail("Obsidian's vault list has no folder."))?;
    let staged = folder.join("obsidian.json.oxidian-setup");
    write_durably(&staged, with_open(&existing, ids)?.as_bytes()).context("Couldn't write Obsidian's vault list.")?;
    std::fs::rename(&staged, list_file).context("Couldn't write Obsidian's vault list.")?;
    Ok(())
}

/**
 * @description Whether the vault list at `list_file` holds `vault` under `id` now (a missing or unreadable list
 *   holds nothing).
 */
pub fn lists(list_file: &Path, vault: &Path, id: &str) -> bool {
    let Ok(Value::Object(root)) = std::fs::read_to_string(list_file).map(|text| serde_json::from_str::<Value>(&text).unwrap_or(Value::Null)) else { return false };
    root.get("vaults").and_then(|vaults| vaults.get(id)).and_then(|entry| entry.get("path")).and_then(Value::as_str).is_some_and(|path| same_folder(path, &vault.to_string_lossy()))
}

/// Whether two Windows paths name the same folder (case-insensitive, either slash, no trailing slash).
fn same_folder(a: &str, b: &str) -> bool {
    let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    norm(a) == norm(b)
}

/**
 * @description Adds `vault` to the vault list at `list_file`, writing the new file beside it and moving it
 *   into place, so Obsidian never reads a half-written list. Creates the file (and its folder) if missing.
 * @param reopen - vaults to mark open again (`Reopen::ids`: those setup's Close Obsidian closed)
 * @returns the vault's id in the list
 */
pub fn register(list_file: &Path, vault: &Path, reopen: &[String]) -> Result<String> {
    let existing = read(list_file)?;
    let new_id = || crate::win::random_bytes::<8>().iter().map(|b| format!("{b:02x}")).collect();
    let (text, id) = with_vault(existing.as_deref(), &vault.to_string_lossy(), now_ms(), new_id, reopen)?;
    replace(list_file, &text)?;
    Ok(id)
}

/**
 * @description `register` under the id setup chose before claiming (`with_vault_as`): the pairing it stored in
 *   Obsidian's settings is found only under that id.
 * @throws as `with_vault_as`, or when the file can't be read or written
 */
pub fn register_as(list_file: &Path, vault: &Path, id: &str, reopen: &[String]) -> Result<()> {
    let existing = read(list_file)?;
    let text = with_vault_as(existing.as_deref(), &vault.to_string_lossy(), now_ms(), id, reopen)?;
    replace(list_file, &text)
}

/**
 * @description An id for a new vault, free in the list at `list_file` now, which the list can take later
 *   (`register_as`): the list reads as `with_vault` expects. Setup checks this before claiming an invite, so a list
 *   it can't add to never strands a pairing it stored.
 * @throws when the list can't be read, or isn't the shape `with_vault` knows
 */
pub fn free_id(list_file: &Path) -> Result<String> {
    let existing = read(list_file)?;
    let mut root = parsed(existing.as_deref())?;
    let vaults = vaults_of(&mut root)?;
    loop {
        let id: String = crate::win::random_bytes::<8>().iter().map(|b| format!("{b:02x}")).collect();
        if !vaults.contains_key(&id) {
            return Ok(id);
        }
    }
}

/** @description The list's text, None when there is no file. */
fn read(list_file: &Path) -> Result<Option<String>> {
    match std::fs::read_to_string(list_file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).context("Couldn't read Obsidian's vault list."),
    }
}

/** @description Now, as Obsidian's `ts`: milliseconds since 1970. */
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/** @description Writes `text` beside the list, flushed, and moves it over the list (making its folder if missing). */
fn replace(list_file: &Path, text: &str) -> Result<()> {
    let folder = list_file.parent().ok_or_else(|| fail("Obsidian's vault list has no folder."))?;
    std::fs::create_dir_all(folder).context("Couldn't create Obsidian's settings folder.")?;
    let staged = folder.join("obsidian.json.oxidian-setup");
    write_durably(&staged, text.as_bytes()).context("Couldn't write Obsidian's vault list.")?;
    // std's rename replaces the target in one step on Windows (MoveFileEx with MOVEFILE_REPLACE_EXISTING).
    std::fs::rename(&staged, list_file).context("Couldn't write Obsidian's vault list.")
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

    /// The vaults Close Obsidian closed open again; every other vault and key stays as Obsidian left it,
    /// and an id no longer listed is skipped.
    #[test]
    fn the_vaults_close_obsidian_closed_are_marked_open_again_and_nothing_else_changes() {
        let before = r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\A","ts":1,"open":true},"bbbbbbbbbbbbbbbb":{"path":"C:\\B","ts":2},"cccccccccccccccc":{"path":"C:\\C","ts":3,"open":false}},"frame":"hidden"}"#;
        assert_eq!(open_vaults(before), ["aaaaaaaaaaaaaaaa"]);
        assert!(open_vaults("not json").is_empty() && open_vaults(r#"{"vaults":[]}"#).is_empty());

        let reopen = ["cccccccccccccccc".to_string(), "dddddddddddddddd".to_string()];
        let (text, id) = with_vault(Some(before), r"C:\New", 9, ids(&["0123456789abcdef"]), &reopen).unwrap();
        let list: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(list["vaults"]["cccccccccccccccc"], json!({"path": "C:\\C", "ts": 3, "open": true}), "closed by the button: open again, ts kept");
        assert_eq!(list["vaults"]["bbbbbbbbbbbbbbbb"], json!({"path": "C:\\B", "ts": 2}), "not remembered: left exactly");
        assert_eq!(list["vaults"]["aaaaaaaaaaaaaaaa"]["open"], json!(true));
        assert!(list["vaults"].get("dddddddddddddddd").is_none(), "a remembered id that is gone isn't added");
        assert_eq!(list["vaults"][&id]["open"], json!(true));
        assert_eq!(list["frame"], "hidden");

        let (untouched, _) = with_vault(Some(before), r"C:\New", 9, ids(&["0123456789abcdef"]), &[]).unwrap();
        let untouched: Value = serde_json::from_str(&untouched).unwrap();
        assert_eq!(untouched["vaults"]["cccccccccccccccc"]["open"], json!(false), "nothing remembered: Obsidian's own record stands");
    }

    #[test]
    fn marking_open_changes_only_the_open_flags_of_the_ids_given() {
        let before = r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\A","ts":1},"bbbbbbbbbbbbbbbb":{"path":"C:\\B","ts":2}},"frame":"hidden"}"#;
        let after: Value = serde_json::from_str(&with_open(before, &["aaaaaaaaaaaaaaaa".into(), "gone000000000000".into()]).unwrap()).unwrap();
        assert_eq!(after["vaults"]["aaaaaaaaaaaaaaaa"], json!({"path": "C:\\A", "ts": 1, "open": true}));
        assert_eq!(after["vaults"]["bbbbbbbbbbbbbbbb"], json!({"path": "C:\\B", "ts": 2}));
        assert!(after["vaults"].get("gone000000000000").is_none());
        assert_eq!(after["frame"], "hidden");
        assert!(with_open("[]", &[]).is_err(), "a list setup doesn't know is left alone");
    }

    #[test]
    fn reopen_gathers_over_every_press() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-reopen-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let list = dir.join("obsidian.json");
        let reopen = Reopen::default();
        reopen.remember(&list);
        assert!(reopen.ids().is_empty(), "no list yet");
        std::fs::write(&list, r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\A","open":true},"bbbbbbbbbbbbbbbb":{"path":"C:\\B","open":true}}}"#).unwrap();
        reopen.remember(&list);
        // Obsidian marked one closed as its window went; a second press still remembers both.
        std::fs::write(&list, r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\A"},"bbbbbbbbbbbbbbbb":{"path":"C:\\B","open":true}}}"#).unwrap();
        reopen.remember(&list);
        assert_eq!(reopen.ids(), ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn ids(ids: &[&str]) -> impl FnMut() -> String {
        let mut queue: Vec<String> = ids.iter().rev().map(|s| s.to_string()).collect();
        move || queue.pop().expect("the test gave enough ids")
    }

    #[test]
    fn a_missing_list_is_created_with_the_vault_open() {
        let (text, id) = with_vault(None, r"C:\Users\a\Documents\Family", 1700, ids(&["0123456789abcdef"]), &[]).unwrap();
        assert_eq!(id, "0123456789abcdef");
        assert_eq!(text, r#"{"vaults":{"0123456789abcdef":{"path":"C:\\Users\\a\\Documents\\Family","ts":1700,"open":true}}}"#);
    }

    #[test]
    fn every_other_key_and_vault_is_kept_exactly_open_included() {
        let before = r#"{"vaults":{"f690a4c4cd84dc0f":{"path":"C:\\Notes","ts":1,"open":true},"aaaaaaaaaaaaaaaa":{"path":"D:\\Work","ts":2}},"frame":"hidden","updateDisabled":false}"#;
        // The first id collides with a listed vault and the second is malformed; both are skipped.
        let (text, id) = with_vault(Some(before), r"C:\New", 9, ids(&["f690a4c4cd84dc0f", "XYZ", "1111111111111111"]), &[]).unwrap();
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

    /// An entry listed for the folder setup just wrote into is left over from a vault that was there before:
    /// it goes, and the new vault gets a fresh id (the old one's, given again, is refused), so nothing kept
    /// under the old id (Oxidian's pairing) is found for it. Every other entry stays exactly, in order.
    #[test]
    fn an_entry_left_for_the_same_folder_is_dropped_and_the_vault_gets_a_fresh_id() {
        let before = r#"{"vaults":{"1111111111111111":{"path":"D:\\Work","ts":2,"open":true},"0123456789abcdef":{"path":"c:/users/a/family/","ts":1,"extra":7},"2222222222222222":{"path":"C:\\Users\\a\\Family 2","ts":3}},"frame":"hidden"}"#;
        let (text, id) = with_vault(Some(before), r"C:\Users\a\Family", 5, ids(&["0123456789abcdef", "fedcba9876543210"]), &[]).unwrap();
        assert_eq!(id, "fedcba9876543210", "a fresh id, never the old vault's");
        assert_eq!(
            text,
            r#"{"vaults":{"1111111111111111":{"path":"D:\\Work","ts":2,"open":true},"2222222222222222":{"path":"C:\\Users\\a\\Family 2","ts":3},"fedcba9876543210":{"path":"C:\\Users\\a\\Family","ts":5,"open":true}},"frame":"hidden"}"#
        );
    }

    #[test]
    fn a_list_in_an_unknown_shape_is_refused_not_overwritten() {
        for text in ["[]", "not json", r#"{"vaults":[]}"#, r#"{"vaults":"x"}"#] {
            assert!(with_vault(Some(text), r"C:\New", 1, ids(&["0123456789abcdef"]), &[]).is_err(), "{text}");
        }
        assert!(with_vault(Some("  \n"), r"C:\New", 1, ids(&["0123456789abcdef"]), &[]).is_ok(), "an empty file is a new list");
    }

    /// The id setup chose before claiming is the one the vault is listed under: a stale entry for the folder goes,
    /// the same id for the same folder is written again (a run that resumes), another folder's id is refused.
    #[test]
    fn a_vault_registered_as_a_chosen_id_gets_exactly_that_id_or_a_refusal() {
        let before = r#"{"vaults":{"1111111111111111":{"path":"D:\\Work","ts":2,"open":true},"0123456789abcdef":{"path":"c:/users/a/family/","ts":1}},"frame":"hidden"}"#;
        let text = with_vault_as(Some(before), r"C:\Users\a\Family", 5, "fedcba9876543210", &["1111111111111111".into()]).unwrap();
        assert_eq!(text, r#"{"vaults":{"1111111111111111":{"path":"D:\\Work","ts":2,"open":true},"fedcba9876543210":{"path":"C:\\Users\\a\\Family","ts":5,"open":true}},"frame":"hidden"}"#);
        let again = with_vault_as(Some(&text), r"C:\Users\a\Family", 6, "fedcba9876543210", &[]).unwrap();
        let again: Value = serde_json::from_str(&again).unwrap();
        assert_eq!(again["vaults"].as_object().unwrap().len(), 2, "written again, not twice");
        assert_eq!(again["vaults"]["fedcba9876543210"]["ts"], 6);
        let taken = with_vault_as(Some(before), r"C:\Users\a\Other", 5, "1111111111111111", &[]).unwrap_err();
        assert!(taken.to_string().contains("another vault under the id"), "{taken}");
        assert!(with_vault_as(Some(before), r"C:\New", 5, "XYZ", &[]).is_err(), "not an id");
        assert!(with_vault_as(Some("[]"), r"C:\New", 5, "fedcba9876543210", &[]).is_err(), "a list setup doesn't know");
    }

    #[test]
    fn a_free_id_is_free_and_an_unknown_list_is_refused_before_anything_is_claimed() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-free-id-{}", std::process::id()));
        let list = dir.join("obsidian.json");
        let id = free_id(&list).expect("no list yet: any id");
        assert!(well_formed(&id));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&list, r#"{"vaults":[]}"#).unwrap();
        assert!(free_id(&list).is_err());
        std::fs::write(&list, r#"{"vaults":{"0123456789abcdef":{"path":"C:\\A"}}}"#).unwrap();
        let id = free_id(&list).unwrap();
        register_as(&list, Path::new(r"C:\B"), &id, &[]).unwrap();
        let after: Value = serde_json::from_str(&std::fs::read_to_string(&list).unwrap()).unwrap();
        assert_eq!(after["vaults"][&id]["path"], r"C:\B");
        assert_eq!(after["vaults"]["0123456789abcdef"]["path"], r"C:\A");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_list_says_whether_it_holds_a_vault_under_an_id() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-lists-{}", std::process::id()));
        let list = dir.join("obsidian.json");
        assert!(!lists(&list, Path::new(r"C:\A"), "0123456789abcdef"), "no list");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&list, r#"{"vaults":{"0123456789abcdef":{"path":"c:/a/"}}}"#).unwrap();
        assert!(lists(&list, Path::new(r"C:\A"), "0123456789abcdef"), "the same folder, as Windows compares it");
        assert!(!lists(&list, Path::new(r"C:\B"), "0123456789abcdef"), "another folder");
        assert!(!lists(&list, Path::new(r"C:\A"), "fedcba9876543210"), "another id");
        std::fs::write(&list, "not json").unwrap();
        assert!(!lists(&list, Path::new(r"C:\A"), "0123456789abcdef"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn register_writes_the_file_in_place() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-test-{}", std::process::id()));
        let list = dir.join("obsidian").join("obsidian.json");
        let id = register(&list, Path::new(r"C:\Vault One"), &[]).unwrap();
        let again = register(&list, Path::new(r"C:\Vault Two"), &[]).unwrap();
        let after: Value = serde_json::from_str(&std::fs::read_to_string(&list).unwrap()).unwrap();
        assert_ne!(id, again);
        assert_eq!(after["vaults"][&id]["path"], r"C:\Vault One");
        assert_eq!(after["vaults"][&id]["open"], true, "the first vault stays open");
        assert_eq!(after["vaults"][&again]["open"], true);
        assert!(!dir.join("obsidian").join("obsidian.json.oxidian-setup").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
