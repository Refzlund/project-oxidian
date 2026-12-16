/*
    ──────────────────────────────
             The setup journal
    ──────────────────────────────
    What setup must not forget once it starts to claim an invite: the device key it claims with, the answers,
    and how far it got. A run that stops after the claim (a crash, a network gone, Obsidian not closing) is
    finished by running the same setup file again, which finds this journal and resumes without a second device
    (design setup-sync.md §4, "Resume flow R").

    → KEY: `%LOCALAPPDATA%\Oxidian\setup\<hex16(sha256(server\nvault\ncode))>.oxidian-setup`, one per join link.
      Its content is the JSON below encrypted for this Windows user with DPAPI (entropy `ENTROPY`): it holds the
      join code and the private key's seed, readable only by this user on this computer.
    → KEY: written beside the old file (`.new`) and renamed over it, so a crash leaves the old journal or the new
      one, never half of either.
    → KEY: held with an exclusive lock (the `.lock` file beside it) for as long as setup runs: a second setup for
      the same link is told so (`Opened::Busy`) and touches nothing.
    → KEY: the states only move forward: `claiming` (key made, claim not answered) → `claimed` (the vault's ids
      known) → `stored` (the pairing is in Obsidian's settings). The journal is deleted once setup is done, and one
      left behind goes after 30 days (`remove_old`).
*/

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::device_keys::DeviceKeys;
use crate::failure::{Context, Result, fail};
use crate::join_choices::{FolderChoice, Mode};
use crate::pairing::JoinChoices;
use crate::vault_api::DeviceInfo;

/** DPAPI's entropy for a journal: names what it is, so no other DPAPI blob of this user reads as one. */
pub const ENTROPY: &[u8] = b"oxidian-setup/journal/v1";

/** A journal file's ending. */
const SUFFIX: &str = ".oxidian-setup";

/** The journal format this setup writes and reads. */
const VERSION: u32 = 1;

/** How long a journal nobody finished stays (`remove_old`). */
pub const KEPT: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/** How far a join got. */
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /** The key is made and the claim sent (or about to be); its answer isn't known. */
    Claiming,
    /** The vault took this device: `device` holds the ids. */
    Claimed,
    /** The pairing is in Obsidian's settings. */
    Stored,
}

/** The names the claim sends. */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimNames {
    /** A new person's name (a person code); None for a device code. */
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub person_name: Option<String>,
    /** This computer's name. */
    pub device_name: String,
}

/** One folder choice, as stored. */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredChoice {
    pub path: String,
    /** `keep`, `demand` or `skip`. */
    pub mode: String,
}

/** The join choices, as stored. */
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChoices {
    pub folders: Vec<StoredChoice>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub quiet_days: Option<u32>,
}

impl StoredChoices {
    /** @description The choices as stored, from the pairing's. */
    pub fn of(choices: &JoinChoices) -> StoredChoices {
        let folders = choices
            .folders
            .iter()
            .map(|f| StoredChoice { path: f.path.clone(), mode: serde_json::to_value(f.mode).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default() })
            .collect();
        StoredChoices { folders, quiet_days: choices.quiet_days }
    }

    /** @description The pairing's choices; a mode this setup doesn't know is dropped (the plugin would ignore it too). */
    pub fn to_choices(&self) -> JoinChoices {
        let folders = self.folders.iter().filter_map(|f| Mode::from_word(&f.mode).map(|mode| FolderChoice { path: f.path.clone(), mode })).collect();
        JoinChoices { folders, quiet_days: self.quiet_days }
    }
}

/** The device key, as stored. */
#[derive(Clone, Serialize, Deserialize)]
pub struct StoredKeys {
    /** The private key's seed, base64url (the JWK's `d`): a secret. */
    pub seed: Zeroizing<String>,
    /** The public key, standard base64, to check the seed against. */
    pub public: String,
}

/** A join in progress, as the journal holds it. */
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    pub v: u32,
    /** When the join started, milliseconds since 1970. */
    pub made: u64,
    /** The join target. */
    pub server: String,
    pub vault: String,
    /** The join code: a secret until it is used. */
    pub code: Zeroizing<String>,
    /** The vault's name, for the person. */
    pub vault_name: String,
    /** The vault's folder on this computer, as UTF-16 units: a Windows path need not be valid Unicode. */
    #[serde(with = "wide_path")]
    pub folder: PathBuf,
    /** The vault's id in obsidian.json, chosen before the claim. */
    pub app_id: String,
    /** Whether the person asked to turn on the vault's plugins. */
    pub trust: bool,
    pub claim: ClaimNames,
    pub choices: StoredChoices,
    pub keys: StoredKeys,
    pub state: State,
    /** The vault's ids for this device, from `claimed` on. */
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub device: Option<DeviceInfo>,
}

/** A path stored as its UTF-16 units, so any Windows path (a lone surrogate too) round-trips through JSON. */
mod wide_path {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};

    use serde::{Deserialize, Deserializer, Serializer};

    /** @description The path's UTF-16 units. */
    pub fn serialize<S: Serializer>(path: &Path, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(path.as_os_str().encode_wide())
    }

    /** @description The path from its UTF-16 units. */
    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<PathBuf, D::Error> {
        Vec::<u16>::deserialize(deserializer).map(|units| PathBuf::from(OsString::from_wide(&units)))
    }
}

impl std::fmt::Debug for Journal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Journal({} {} {:?}, <redacted>)", self.server, self.vault, self.state)
    }
}

impl Journal {
    /**
     * @description A new journal in state `claiming`, for `keys`.
     * @param made - now, milliseconds since 1970
     */
    #[allow(clippy::too_many_arguments)]
    pub fn new(made: u64, server: &str, vault: &str, code: &str, vault_name: &str, folder: &Path, app_id: &str, trust: bool, claim: ClaimNames, choices: &JoinChoices, keys: &DeviceKeys) -> Journal {
        Journal {
            v: VERSION,
            made,
            server: server.to_string(),
            vault: vault.to_string(),
            code: Zeroizing::new(code.to_string()),
            vault_name: vault_name.to_string(),
            folder: folder.to_path_buf(),
            app_id: app_id.to_string(),
            trust,
            claim,
            choices: StoredChoices::of(choices),
            keys: StoredKeys { seed: keys.seed_b64url(), public: keys.public_key() },
            state: State::Claiming,
            device: None,
        }
    }

    /**
     * @description The device key the journal holds.
     * @throws when the seed isn't one, or doesn't make the public key stored beside it (a damaged journal)
     */
    pub fn device_keys(&self) -> Result<DeviceKeys> {
        DeviceKeys::from_seed_b64url(&self.keys.seed).filter(|keys| keys.public_key() == self.keys.public).ok_or_else(|| fail("Setup's notes about this join are damaged."))
    }

    /**
     * @description Moves the join forward: `claiming` → `claimed` (with the vault's ids) → `stored`. Nothing else.
     * @throws for any other step (a bug: the caller must never go back), or `claimed` without ids
     */
    pub fn advance(&mut self, to: State, device: Option<DeviceInfo>) -> Result<()> {
        match (self.state, to, device) {
            (State::Claiming, State::Claimed, Some(device)) => self.device = Some(device),
            (State::Claimed, State::Stored, None) => {}
            (from, to, _) => return Err(fail(format!("Setup tried to move its notes about this join from {from:?} to {to:?}."))),
        }
        self.state = to;
        Ok(())
    }
}

/**
 * @description A journal's file name for a join link: the first 16 hex digits of sha256(`server\nvault\ncode`)
 *   and `.oxidian-setup`. The code is in the hash, so a new link for the same vault starts afresh.
 */
pub fn file_name(server: &str, vault: &str, code: &str) -> String {
    let digest = Sha256::digest(format!("{}\n{vault}\n{code}", server.trim_end_matches('/')).as_bytes());
    let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("{hex}{SUFFIX}")
}

/** @description Where journals live: `%LOCALAPPDATA%\Oxidian\setup`. */
pub fn folder(local_appdata: &Path) -> PathBuf {
    local_appdata.join("Oxidian").join("setup")
}

/** A journal this setup holds the lock of. Dropping it lets the lock go. */
#[derive(Debug)]
pub struct Held {
    /** The journal file (it may not exist yet). */
    path: PathBuf,
    /** The lock file, locked: open as long as this lives. */
    lock: File,
}

/** What opening a link's journal found. */
#[derive(Debug)]
pub enum Opened {
    /** Another setup holds this link's journal: it is still running. */
    Busy,
    /** This setup holds it now; `journal` is what an earlier run left (None: nothing). */
    Held { held: Held, journal: Option<Box<Journal>> },
}

/**
 * @description Takes the lock of a link's journal and reads what is there.
 * @param dir - `folder(local_appdata)`; made when missing
 * @throws when the folder can't be made, or a journal there can't be read: not this user's, damaged, or from a
 *   newer setup
 */
pub fn open(dir: &Path, server: &str, vault: &str, code: &str) -> Result<Opened> {
    fs::create_dir_all(dir).context("Couldn't make the folder where setup keeps its notes.")?;
    let path = dir.join(file_name(server, vault, code));
    let lock = File::options().read(true).write(true).create(true).truncate(false).open(lock_path(&path)).context("Couldn't open setup's notes.")?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(Opened::Busy),
        Err(std::fs::TryLockError::Error(e)) => return Err(e).context("Couldn't lock setup's notes."),
    }
    let held = Held { path, lock };
    let journal = held.read()?.map(Box::new);
    Ok(Opened::Held { held, journal })
}

/** @description The lock file beside a journal. */
fn lock_path(journal: &Path) -> PathBuf {
    journal.with_extension("oxidian-setup-lock")
}

impl Held {
    /** @description The journal file's path. */
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /**
     * @description The journal as it is on disk now.
     * @returns None when there is none
     * @throws when it can't be decrypted (not this user's, damaged) or read (another format)
     */
    pub fn read(&self) -> Result<Option<Journal>> {
        let sealed = match fs::read(&self.path) {
            Ok(sealed) => sealed,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e).context("Couldn't read setup's notes about this join."),
        };
        let json = crate::win::unprotect(&sealed, ENTROPY).context("Setup's notes about this join can't be read (made by another Windows user, or damaged).")?;
        let journal: Journal = serde_json::from_slice(&json).context("Setup's notes about this join are damaged.")?;
        if journal.v != VERSION {
            return Err(fail("Setup's notes about this join were made by another version of setup."));
        }
        Ok(Some(journal))
    }

    /**
     * @description Writes `journal`, encrypted, beside the old one, flushed, then renamed over it: the file is
     *   always a whole journal, old or new.
     */
    pub fn write(&self, journal: &Journal) -> Result<()> {
        let json = Zeroizing::new(serde_json::to_vec(journal).expect("a journal always serializes"));
        let sealed = crate::win::protect(&json, ENTROPY).context("Couldn't encrypt setup's notes about this join.")?;
        let staged = self.path.with_extension("oxidian-setup-new");
        let failed = "Couldn't save setup's notes about this join.";
        File::create(&staged).and_then(|mut file| file.write_all(&sealed).and_then(|()| file.sync_all())).context(failed)?;
        fs::rename(&staged, &self.path).context(failed)
    }

    /**
     * @description Deletes the journal (the join is done, or can't be resumed), then lets the lock go and removes
     *   the lock file.
     */
    pub fn delete(self) -> Result<()> {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e).context("Couldn't remove setup's notes about this join."),
            _ => {}
        }
        let lock = lock_path(&self.path);
        drop(self.lock);
        // RECOVER: another setup for this link may have opened the lock file in this instant; an empty lock file
        // holds nothing, and remove_old takes it once it is old.
        if let Err(e) = fs::remove_file(&lock)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("[oxidian-setup] left setup's lock file {}: {e}", lock.display());
        }
        Ok(())
    }
}

/**
 * @description Removes journals nobody finished within `KEPT` (30 days), their lock files and half-written
 *   copies; a journal whose lock is held (a setup running now) is kept. Called at the start of every run.
 * @param now - the time to measure against (a file's last change is when it was last written)
 * @returns how many journals went
 */
pub fn remove_old(dir: &Path, now: SystemTime) -> Result<usize> {
    let failed = "Couldn't remove setup's old notes.";
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e).context(failed),
    };
    let mut removed = 0;
    for entry in entries {
        let path = entry.context(failed)?.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let leftover = name.ends_with(".oxidian-setup-lock") || name.ends_with(".oxidian-setup-new");
        if !name.ends_with(SUFFIX) && !leftover {
            continue;
        }
        let modified = match fs::metadata(&path).and_then(|m| m.modified()) {
            Ok(modified) => modified,
            // Removed earlier in this walk, with its journal.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e).context(failed),
        };
        // A journal dated after `now` (a clock set back) is kept: it can't be shown to be old.
        if !now.duration_since(modified).is_ok_and(|age| age >= KEPT) {
            continue;
        }
        if leftover {
            // A lock or half-written copy whose journal is gone (its own turn removes them when it isn't).
            let journal = path.with_extension("oxidian-setup");
            if !journal.exists() && File::options().write(true).open(&path).is_ok_and(|f| f.try_lock().is_ok()) {
                fs::remove_file(&path).context(failed)?;
            }
            continue;
        }
        let lock = File::options().read(true).write(true).create(true).truncate(false).open(lock_path(&path)).context(failed)?;
        if lock.try_lock().is_err() {
            continue;
        }
        fs::remove_file(&path).context(failed)?;
        drop(lock);
        for leftover in [lock_path(&path), path.with_extension("oxidian-setup-new")] {
            match fs::remove_file(&leftover) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e).context(failed),
                _ => {}
            }
        }
        removed += 1;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /** A fresh journal folder for one test, removed when it ends. */
    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Dir {
            let dir = std::env::temp_dir().join(format!("oxidian-setup-journal-{name}-{}", std::process::id()));
            if dir.exists() {
                fs::remove_dir_all(&dir).unwrap();
            }
            Dir(dir)
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            if self.0.exists() {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
    }

    const CODE: &str = "SECRETcode12";

    /** @description A journal for the test link. */
    fn journal(keys: &DeviceKeys) -> Journal {
        let choices = JoinChoices { folders: vec![FolderChoice { path: "Archive".into(), mode: Mode::Skip }], quiet_days: Some(14) };
        let claim = ClaimNames { person_name: Some("Ann".into()), device_name: "Łukasz-PC".into() };
        Journal::new(1_765_584_000_000, "https://s.example", "family", CODE, "Family", Path::new(r"C:\Users\x\Documents\Family"), "0123456789abcdef", true, claim, &choices, keys)
    }

    /** @description Opens the test link's journal, expecting to hold it. */
    fn hold(dir: &Path) -> (Held, Option<Journal>) {
        match open(dir, "https://s.example/", "family", CODE).unwrap() {
            Opened::Held { held, journal } => (held, journal.map(|j| *j)),
            Opened::Busy => panic!("held by another"),
        }
    }

    #[test]
    fn a_journal_round_trips_encrypted_and_resumes_with_the_same_key() {
        let dir = Dir::new("roundtrip");
        let keys = DeviceKeys::generate();
        let (held, found) = hold(&dir.0);
        assert!(found.is_none());
        let mut written = journal(&keys);
        held.write(&written).unwrap();

        let sealed = fs::read(held.path()).unwrap();
        for secret in [CODE, written.keys.seed.as_str(), "Archive"] {
            assert!(!sealed.windows(secret.len()).any(|w| w == secret.as_bytes()), "{secret} isn't in the clear");
        }
        assert!(crate::win::unprotect(&sealed, b"oxidian-setup/journal/v2").is_err(), "other entropy can't read it");

        let device = DeviceInfo { server: "https://s.example".into(), vault: "family".into(), person_id: "p".into(), device_id: "d".into() };
        written.advance(State::Claimed, Some(device.clone())).unwrap();
        held.write(&written).unwrap();
        drop(held);

        let (held, found) = hold(&dir.0);
        let found = found.expect("the journal is found again, the server's trailing slash aside");
        assert_eq!((found.state, found.device.as_ref()), (State::Claimed, Some(&device)));
        assert_eq!(found.device_keys().unwrap().public_key(), keys.public_key(), "the same key");
        assert_eq!(found.choices.to_choices().quiet_days, Some(14));
        assert_eq!(found.choices.to_choices().folders, [FolderChoice { path: "Archive".into(), mode: Mode::Skip }]);
        assert_eq!((found.code.as_str(), found.claim.device_name.as_str()), (CODE, "Łukasz-PC"));
        assert_eq!(found.folder, Path::new(r"C:\Users\x\Documents\Family"));
        assert!(!format!("{found:?}").contains(CODE), "Debug is redacted");
        held.delete().unwrap();
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0, "no journal, no lock file");
    }

    #[test]
    fn the_name_is_the_links_and_a_damaged_journal_is_refused() {
        assert_eq!(file_name("https://s.example", "family", CODE), file_name("https://s.example/", "family", CODE));
        assert_ne!(file_name("https://s.example", "family", CODE), file_name("https://s.example", "family", "OTHERcode123"));
        let name = file_name("https://s.example", "family", CODE);
        assert!(name.len() == 16 + SUFFIX.len() && name[..16].bytes().all(|b| b.is_ascii_hexdigit()), "{name}");
        // sha256("https://s.example\nfamily\nSECRETcode12"), its first 8 bytes.
        let digest = Sha256::digest(b"https://s.example\nfamily\nSECRETcode12");
        assert!(name.starts_with(&format!("{:02x}{:02x}", digest[0], digest[1])));

        let dir = Dir::new("damaged");
        let keys = DeviceKeys::generate();
        let (held, _) = hold(&dir.0);
        held.write(&journal(&keys)).unwrap();
        let mut sealed = fs::read(held.path()).unwrap();
        let middle = sealed.len() / 2;
        sealed[middle] ^= 1;
        fs::write(held.path(), &sealed).unwrap();
        assert!(held.read().unwrap_err().to_string().contains("can't be read"));
        // A seed that doesn't make the stored public key.
        let mut wrong = journal(&keys);
        wrong.keys.public = DeviceKeys::generate().public_key();
        assert!(wrong.device_keys().is_err());
    }

    #[test]
    fn a_write_is_whole_or_not_at_all() {
        // Kills: writing in place (a crash mid-write would leave half a journal).
        let dir = Dir::new("atomic");
        let keys = DeviceKeys::generate();
        let (held, _) = hold(&dir.0);
        let first = journal(&keys);
        held.write(&first).unwrap();
        let before = fs::read(held.path()).unwrap();
        // A staged copy that can't be renamed over the journal (a folder in its place) leaves the old journal intact.
        let staged = held.path().with_extension("oxidian-setup-new");
        fs::create_dir(&staged).unwrap();
        assert!(held.write(&first).is_err());
        assert_eq!(fs::read(held.path()).unwrap(), before);
        fs::remove_dir(&staged).unwrap();
        held.write(&first).unwrap();
        assert!(!staged.exists(), "renamed, not copied");
    }

    #[test]
    fn a_folder_that_isnt_unicode_round_trips() {
        // Kills: the folder stored as a JSON string (serde can't write a lone surrogate: setup would abort).
        use std::os::windows::ffi::OsStringExt;
        let dir = Dir::new("surrogate");
        let keys = DeviceKeys::generate();
        let folder = PathBuf::from(std::ffi::OsString::from_wide(&[b'C' as u16, b':' as u16, b'\\' as u16, 0xD800, b'x' as u16]));
        let mut written = journal(&keys);
        written.folder = folder.clone();
        let (held, _) = hold(&dir.0);
        held.write(&written).unwrap();
        assert_eq!(held.read().unwrap().unwrap().folder, folder);
    }

    #[test]
    fn the_states_only_move_forward() {
        let keys = DeviceKeys::generate();
        let device = || Some(DeviceInfo { server: "s".into(), vault: "v".into(), person_id: "p".into(), device_id: "d".into() });
        let mut j = journal(&keys);
        assert!(j.advance(State::Stored, None).is_err(), "claiming can't skip to stored");
        assert!(j.advance(State::Claimed, None).is_err(), "claimed needs the ids");
        assert!(j.advance(State::Claiming, device()).is_err());
        j.advance(State::Claimed, device()).unwrap();
        assert!(j.advance(State::Claimed, device()).is_err(), "claimed only once");
        assert!(j.advance(State::Claiming, None).is_err(), "never back");
        j.advance(State::Stored, None).unwrap();
        assert!(j.advance(State::Claimed, device()).is_err());
        assert_eq!(j.state, State::Stored);
    }

    #[test]
    fn a_second_setup_for_the_same_link_is_told_it_is_busy() {
        let dir = Dir::new("busy");
        let (held, _) = hold(&dir.0);
        assert!(matches!(open(&dir.0, "https://s.example", "family", CODE).unwrap(), Opened::Busy));
        assert!(matches!(open(&dir.0, "https://s.example", "family", "OTHERcode123").unwrap(), Opened::Held { .. }), "another link isn't");
        drop(held);
        assert!(matches!(open(&dir.0, "https://s.example", "family", CODE).unwrap(), Opened::Held { .. }), "free once let go");
    }

    #[test]
    fn a_journal_older_than_30_days_goes_unless_a_setup_holds_it() {
        let dir = Dir::new("old");
        let keys = DeviceKeys::generate();
        let (held, _) = hold(&dir.0);
        held.write(&journal(&keys)).unwrap();
        let path = held.path().to_path_buf();
        let now = SystemTime::now();
        let later = now + Duration::from_secs(31 * 86_400);
        assert_eq!(remove_old(&dir.0, later).unwrap(), 0, "held: a setup is running");
        drop(held);
        assert_eq!(remove_old(&dir.0, now).unwrap(), 0, "fresh");
        assert_eq!(remove_old(&dir.0, now + Duration::from_secs(29 * 86_400)).unwrap(), 0);
        assert_eq!(remove_old(&dir.0, now - Duration::from_secs(86_400)).unwrap(), 0, "dated after now");
        assert_eq!(remove_old(&dir.0, later).unwrap(), 1);
        assert!(!path.exists() && !lock_path(&path).exists());

        // A lock file left without its journal goes too, once old.
        let orphan = dir.0.join("0000000000000000.oxidian-setup-lock");
        fs::write(&orphan, b"").unwrap();
        assert_eq!(remove_old(&dir.0, now).unwrap(), 0);
        assert!(orphan.exists());
        remove_old(&dir.0, later).unwrap();
        assert!(!orphan.exists());
        assert_eq!(remove_old(&dir.0.join("none"), later).unwrap(), 0, "no folder");
    }
}
