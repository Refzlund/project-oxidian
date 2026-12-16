/*
    ──────────────────────────────
          Writing the vault
    ──────────────────────────────
    Picks a free folder for the new vault and unpacks the server's ready vault into it: the zip's one top
    folder (named after the vault on the server) becomes the folder setup chose.

    → KEY: the zip comes over the network, so every entry name is checked before anything is written: no
      `..`, no drive or root, no `:` (an NTFS stream), nothing Windows would silently rename (trailing dot
      or space), nothing outside the one top folder. One bad name refuses the whole zip.
*/

use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};

use crate::failure::{Context, Result, fail};

/** The ready vault is a few files; more than this is not what the server sends. */
const MAX_ENTRIES: usize = 1000;
const MAX_TOTAL_BYTES: u64 = 256 << 20;

/**
 * @description `parent\name`, or `parent\name 2`, `name 3`, … when that exists with something in it. An
 *   existing empty folder is used as it is.
 */
pub fn free_folder(parent: &Path, name: &str) -> PathBuf {
    (1..)
        .map(|n| if n == 1 { parent.join(name) } else { parent.join(format!("{name} {n}")) })
        .find(|dir| is_free(dir))
        .expect("an unbounded range always finds a free name")
}

/** @description Whether the vault may go into `dir`: it doesn't exist yet, or it is an empty folder. */
pub fn is_free(dir: &Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(mut entries) => entries.next().is_none(),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/**
 * @description Where a zip entry goes, relative to the vault folder: its path without the top folder.
 * @returns (top folder, the rest) for a file entry; (top folder, empty) for the top folder itself; None for
 *   any name that could write outside the vault or that Windows would change
 */
pub fn entry_path(name: &str) -> Option<(String, PathBuf)> {
    let mut parts = name.split(['/', '\\']);
    let top = parts.next().filter(|p| safe_part(p))?;
    let mut rest = PathBuf::new();
    for part in parts {
        if part.is_empty() {
            // Only a trailing slash (a folder entry) may leave an empty part.
            continue;
        }
        if !safe_part(part) {
            return None;
        }
        rest.push(part);
    }
    if name.contains("//") || name.contains("\\\\") {
        return None;
    }
    // Belt and braces: whatever the checks above let through must be plain names.
    rest.components().all(|c| matches!(c, Component::Normal(_))).then(|| (top.to_string(), rest))
}

/**
 * @description Whether one path component is a name Windows writes as it is and that stays inside its folder: not
 *   empty, `.` or `..`, no trailing dot or space (Windows drops them), no character below U+0020 and none of
 *   `< > : " | ? *`. Separators aren't checked: the caller has split on them. presync.rs adds the rest of
 *   Windows' rules (reserved names, length) for the vault's own files.
 */
pub fn safe_part(part: &str) -> bool {
    !part.is_empty()
        && part != "."
        && part != ".."
        && !part.ends_with(['.', ' '])
        && !part.chars().any(|c| c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
}

/**
 * @description Unpacks the ready vault into `vault` (which must not exist yet, or be empty).
 * @returns how many files were written
 * @throws when the zip is unreadable, holds more than one top folder, an unsafe name, or a compressed entry
 */
pub fn unpack(zip_bytes: &[u8], vault: &Path) -> Result<usize> {
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).context("The vault download isn't a zip file setup can read.")?;
    if archive.len() > MAX_ENTRIES {
        return Err(fail("The vault download holds far more files than a new vault has."));
    }

    // Check every name (and the one top folder) before writing anything.
    let mut plan = Vec::new();
    let mut top_folder: Option<String> = None;
    let mut total = 0u64;
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).context("The vault download is damaged.")?;
        let name = entry.name().context("The vault download holds a file name setup can't read.")?;
        let (top, rest) = entry_path(&name).ok_or_else(|| fail(format!("The vault download holds a file setup won't write: {name:?}.")))?;
        if top_folder.get_or_insert_with(|| top.clone()) != &top {
            return Err(fail("The vault download holds more than one vault folder."));
        }
        total += entry.size();
        if total > MAX_TOTAL_BYTES {
            return Err(fail("The vault download is far larger than a new vault."));
        }
        if !entry.is_dir() && !rest.as_os_str().is_empty() {
            plan.push((index, rest));
        }
    }

    std::fs::create_dir_all(vault).context(format!("Couldn't create the folder {}.", vault.display()))?;
    for (index, rest) in &plan {
        let mut entry = archive.by_index(*index).context("The vault download is damaged.")?;
        let target = vault.join(rest);
        if let Some(folder) = target.parent() {
            std::fs::create_dir_all(folder).context(format!("Couldn't create the folder {}.", folder.display()))?;
        }
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        // `zip` checks each entry's CRC-32 as it is read to the end.
        entry.read_to_end(&mut bytes).context("The vault download is damaged.")?;
        std::fs::write(&target, bytes).context(format!("Couldn't write {}.", target.display()))?;
    }
    Ok(plan.len())
}

/**
 * @description One file of the ready vault, read without unpacking it (setup reads the vault's own Oxidian
 *   version from it before deciding how to join).
 * @param inside - its path inside the vault, `/`-separated (`.obsidian/plugins/project-oxidian/manifest.json`)
 * @returns its bytes; None when the zip has no such file, or isn't one setup can read
 */
pub fn read_entry(zip_bytes: &[u8], inside: &str) -> Option<Vec<u8>> {
    let wanted: PathBuf = inside.split('/').collect();
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).ok()?;
    for index in 0..archive.len().min(MAX_ENTRIES) {
        let name = archive.by_index_raw(index).ok()?.name().ok()?.to_string();
        if entry_path(&name).is_none_or(|(_, rest)| rest != wanted) {
            continue;
        }
        let mut entry = archive.by_index(index).ok()?;
        let mut bytes = Vec::new();
        entry.by_ref().take(MAX_TOTAL_BYTES).read_to_end(&mut bytes).ok()?;
        return Some(bytes);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A stored zip, as server/src/http/zip.ts writes one.
    fn stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn one_file_is_read_from_the_ready_vault_without_unpacking_it() {
        let zip = stored_zip(&[("Family/.oxidian/join.json", b"{}"), ("Family/.obsidian/plugins/project-oxidian/manifest.json", br#"{"version":"0.2.1"}"#)]);
        assert_eq!(read_entry(&zip, ".obsidian/plugins/project-oxidian/manifest.json").as_deref(), Some(&br#"{"version":"0.2.1"}"#[..]));
        assert_eq!(read_entry(&zip, ".obsidian/plugins/project-oxidian/main.js"), None);
        assert_eq!(read_entry(b"not a zip", ".oxidian/join.json"), None);
    }

    #[test]
    fn entry_names_that_stay_inside_the_vault() {
        assert_eq!(entry_path("Family Home/.obsidian/plugins/project-oxidian/main.js"), Some(("Family Home".into(), PathBuf::from(r".obsidian\plugins\project-oxidian\main.js"))));
        assert_eq!(entry_path("Ærø/.oxidian/join.json"), Some(("Ærø".into(), PathBuf::from(r".oxidian\join.json"))));
        assert_eq!(entry_path("Family/"), Some(("Family".into(), PathBuf::new())));
        assert_eq!(entry_path("Family/.obsidian/"), Some(("Family".into(), PathBuf::from(".obsidian"))));
    }

    #[test]
    fn entry_names_that_could_escape_are_refused() {
        for name in [
            "../evil.txt",
            "Family/../../evil.txt",
            "Family/..\\evil.txt",
            "Family/./x",
            "/Family/x",
            "\\Family\\x",
            "C:/Windows/x",
            "Family/C:/x",
            "Family/note.md:stream",
            "Family/x./y",
            "Family/x /y",
            "Family//x",
            "Family/a\u{1}b",
            "",
            "..",
        ] {
            assert_eq!(entry_path(name), None, "{name:?}");
        }
    }

    #[test]
    fn a_ready_vault_unpacks_into_the_chosen_folder() {
        let dir = scratch("unpack");
        let zip = stored_zip(&[
            ("Family Home/.obsidian/plugins/project-oxidian/main.js", b"module.exports = 1"),
            ("Family Home/.obsidian/community-plugins.json", b"[\"project-oxidian\"]"),
            ("Family Home/.oxidian/join.json", b"{}"),
        ]);
        let vault = dir.join("Family Home 2");
        assert_eq!(unpack(&zip, &vault).unwrap(), 3);
        assert_eq!(std::fs::read_to_string(vault.join(r".obsidian\plugins\project-oxidian\main.js")).unwrap(), "module.exports = 1");
        assert!(vault.join(r".oxidian\join.json").is_file());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_unsafe_zip_writes_nothing() {
        let dir = scratch("unsafe");
        let vault = dir.join("vault");
        let zip = stored_zip(&[("Family/ok.md", b"fine"), ("Family/../../escaped.md", b"no")]);
        assert!(unpack(&zip, &vault).is_err());
        let two_tops = stored_zip(&[("Family/ok.md", b"fine"), ("Other/x.md", b"no")]);
        assert!(unpack(&two_tops, &vault).is_err());
        assert!(!vault.exists() && !dir.join("escaped.md").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_free_folder_skips_names_in_use() {
        let dir = scratch("free");
        assert_eq!(free_folder(&dir, "Family"), dir.join("Family"));
        std::fs::create_dir_all(dir.join("Family")).unwrap();
        assert_eq!(free_folder(&dir, "Family"), dir.join("Family"), "an empty folder is used as it is");
        std::fs::write(dir.join("Family").join("note.md"), "x").unwrap();
        std::fs::write(dir.join("Family 2"), "a file, not a folder").unwrap();
        assert_eq!(free_folder(&dir, "Family"), dir.join("Family 3"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
