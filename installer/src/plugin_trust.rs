/*
    ──────────────────────────────
      Turning on the vault's plugins
    ──────────────────────────────
    The first time Obsidian opens a vault that holds community plugins, it asks whether to trust the
    vault's author and runs none of them until the person answers. Setup can give that answer in advance,
    when the person ticks the box that asks for it, so the Oxidian plugin starts at once.

    → KEY: what Obsidian reads (its app.js, the same in 1.7.6 and 1.15.1, checked 2026-12-12):
        isEnabled() { return localStorage.getItem("enable-plugin-" + this.app.appId) === "true" }
      and, when the vault has plugins: `if (!isEnabled()) { if (localStorage.getItem(<that key>) === null)
      <open the trust prompt>; return }`. The prompt's Trust button runs `setEnable(true)`, which stores
      "true" (and then opens Settings at Community plugins); its other button only closes it, so it asks
      again next time. "false" comes from turning community plugins off in Settings. `appId` is the vault's
      id in obsidian.json (main.js answers the renderer's `vault` message with it), which vault_list.rs
      chose. The plugins it then loads are the ones `.obsidian/community-plugins.json` lists, which the
      ready vault already holds.
    → KEY: where Obsidian keeps it: Chromium's localStorage for the origin `app://obsidian.md`, in the
      LevelDB database `%APPDATA%\obsidian\Local Storage\leveldb` (Obsidian's window uses the default
      session). Chromium stores the item as key `_app://obsidian.md` 0x00 0x01 `enable-plugin-<id>` and
      value 0x01 `true`: 0x01 marks a Latin-1 string (Blink's cached_storage_area.cc `StorageFormat`), the
      rest is components/services/storage/dom_storage/leveldb/local_storage_leveldb.cc's map key. Setup
      adds that one item as one write batch; how, and why it's safe, is leveldb.rs.
    → KEY: when Obsidian has never run there is no database yet, and setup makes one holding only this
      item (and "VERSION" = "1", which Chromium would write itself), file for file what LevelDB makes.
    → KEY: anything unexpected and setup writes nothing: Obsidian then simply asks, as it always has. So
      every failure here is only reported, never fatal to setup.
    → KEY: checked in Windows Sandbox (2026-12-12), each time opening the vault as setup does
      (`obsidian://open`) and reading the page over the DevTools protocol: no trust prompt, the vault's
      plugin loaded, stored value "true", on Obsidian 1.15.1 (Chromium 150) and 1.7.6 (Chromium 128), both
      never started before (setup made the database) and after running (setup added to Chromium's own
      database; `language` and a UTF-16 value stored before it were still there). With Obsidian open, setup
      refused and left the files as they were. Without setup's write, the same vault showed the prompt.
      tests/fixtures/local-storage-chromium-* are two of those databases.
    → GOTCHA: Obsidian must be closed. Setup takes the database's LOCK the way LevelDB does (LockFileEx on
      every byte), so it can't write while Obsidian has it open, and Obsidian can't open it mid-write.
    → GOTCHA: a database Chromium can't open, it DELETES and starts empty (local_storage_impl.cc
      `DeleteAndRecreateDatabase`), losing the person's other Obsidian settings kept there. So setup only
      appends, checks what it wrote, cuts it off again if the check fails, and first copies the database
      to `Local Storage\leveldb-before-oxidian-setup`.
    → NOTE: newer Chromium can keep localStorage in SQLite instead (a `LocalStorage` folder, off by default
      as of 2026); setup leaves that alone.
    → NOTE: not a public interface of Obsidian; a future Obsidian could keep the answer elsewhere, and then
      it asks again, as it does today.
*/

use std::fs::{self, File};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::failure::{Context, Result, fail};
use crate::leveldb::{self, Op, WriteBatch};

/** The origin Obsidian's window runs at (main.js loads `app://obsidian.md/index.html`). */
const ORIGIN: &str = "app://obsidian.md";

/** The stored value: Latin-1 `true`, which is what Obsidian's `setEnable(true)` writes. */
const TRUE: &[u8] = b"\x01true";

/** What setup names the copy of the database it makes before adding to it. */
const BACKUP: &str = "leveldb-before-oxidian-setup";

/** The number LevelDB gives the first log of a new database (NewDB hands out 1 and 2 before it). */
const FIRST_LOG: u64 = 3;

/** What `turn_on_plugins` did. */
#[derive(Debug, PartialEq, Eq)]
pub enum Trusted {
    /** Added the answer to Obsidian's localStorage; `backup` is a copy of the database from just before. */
    Added { backup: PathBuf },
    /** Obsidian had never kept anything there: made the database, holding the answer only. */
    Created,
}

/**
 * @description The localStorage item Obsidian reads, as Chromium stores it: its LevelDB key.
 * @param vault_id - the vault's 16-hex-digit id in obsidian.json
 */
fn storage_key(vault_id: &str) -> Vec<u8> {
    let mut key = format!("_{ORIGIN}").into_bytes();
    key.extend_from_slice(b"\x00\x01enable-plugin-");
    key.extend_from_slice(vault_id.as_bytes());
    key
}

/** The sentence for a database setup won't touch because it isn't as expected. */
const UNKNOWN: &str = "Obsidian's settings aren't in a shape setup knows, so it left them alone.";

/** The sentence for a database that changed between setup reading it and writing it. */
const CHANGED: &str = "Obsidian's settings changed while setup read them, so it left them alone.";

/**
 * @description Turns on community plugins for the vault `vault_id`, as answering "Trust" in Obsidian's
 *   prompt does, so Obsidian doesn't ask. Only for a person who said yes to it; Obsidian must be closed.
 * @param appdata - `%APPDATA%` (Obsidian's settings are in `obsidian\` under it)
 * @param vault_id - the vault's id in obsidian.json, from `vault_list::register`
 * @returns whether it added to Obsidian's localStorage or made it
 * @throws when it wrote nothing, or took back what it wrote (then Obsidian asks, as before): the id isn't
 *   one, Obsidian is open, its localStorage isn't in a shape setup knows, or a file couldn't be read or
 *   written
 */
pub fn turn_on_plugins(appdata: &Path, vault_id: &str) -> Result<Trusted> {
    if vault_id.len() != 16 || !vault_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(fail("Setup didn't get the vault's id from Obsidian's vault list."));
    }
    let obsidian = appdata.join("obsidian");
    if obsidian.join("LocalStorage").exists() {
        return Err(fail("This Obsidian keeps its settings in a newer form, which setup leaves alone."));
    }
    // Chromium rebuilds a database beside itself under this name; one left over means it was interrupted.
    if obsidian.join("Local Storage").join("leveldb__tmp_for_rebuild").exists() {
        return Err(fail("Obsidian's settings were being rebuilt, so setup left them alone."));
    }

    let db = obsidian.join("Local Storage").join("leveldb");
    let key = storage_key(vault_id);
    if is_new(&db)? { create(&db, &key) } else { add(&db, &key) }
}

/**
 * @description Whether there is no database yet: no folder, or one holding nothing but a LOCK file.
 * @throws when the folder holds other files but no CURRENT (not a database LevelDB would open as it is)
 */
fn is_new(db: &Path) -> Result<bool> {
    let entries = match fs::read_dir(db) {
        Ok(entries) => entries.collect::<std::io::Result<Vec<_>>>().context("Couldn't read Obsidian's settings folder.")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
        Err(e) => return Err(e).context("Couldn't read Obsidian's settings folder."),
    };
    if entries.iter().all(|entry| entry.file_name() == "LOCK") {
        return Ok(true);
    }
    if db.join("CURRENT").is_file() {
        return Ok(false);
    }
    Err(fail(UNKNOWN))
}

/**
 * @description Takes the database's LOCK as LevelDB does, so Obsidian can't open the database meanwhile.
 * @returns the locked file; dropping it releases the lock
 * @throws when Obsidian (or anything else) holds it
 */
fn lock(db: &Path) -> Result<File> {
    let file = File::options().read(true).write(true).create(true).truncate(false).open(db.join("LOCK")).context("Couldn't open Obsidian's settings.")?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(fail("Obsidian is still open, so setup couldn't turn on the vault's plugins.")),
        Err(std::fs::TryLockError::Error(e)) => Err(e).context("Couldn't lock Obsidian's settings."),
    }
}

/** A database's MANIFEST and every `*.log` file in its folder, as read. */
struct OnDisk {
    /** What the MANIFEST that CURRENT names says. */
    manifest: leveldb::Manifest,
    /** Each log file's number and bytes. */
    logs: Vec<(u64, Vec<u8>)>,
}

impl OnDisk {
    /**
     * @description Reads CURRENT, the MANIFEST it names and every log file.
     * @throws when a file can't be read or isn't in LevelDB's format
     */
    fn read(db: &Path) -> Result<OnDisk> {
        let read = |name: &str| fs::read(db.join(name)).context("Couldn't read Obsidian's settings.");
        let manifest_number = leveldb::current_manifest(&read("CURRENT")?).context(UNKNOWN)?;
        let manifest = leveldb::read_manifest(&read(&leveldb::manifest_name(manifest_number))?).context(UNKNOWN)?;

        let mut logs = Vec::new();
        for entry in fs::read_dir(db).context("Couldn't read Obsidian's settings folder.")? {
            let name = entry.context("Couldn't read Obsidian's settings folder.")?.file_name();
            if let Some(number) = name.to_str().and_then(leveldb::log_number) {
                logs.push((number, read(&leveldb::log_name(number))?));
            }
        }
        Ok(OnDisk { manifest, logs })
    }

    /** The logs as the pure functions in leveldb.rs take them. */
    fn log_slices(&self) -> Vec<(u64, &[u8])> {
        self.logs.iter().map(|(number, bytes)| (*number, bytes.as_slice())).collect()
    }

    /**
     * @description Checks the database on disk now gives `key` the value "true" (once LevelDB has replayed
     *   its logs).
     * @throws when it doesn't, or can't be read
     */
    fn check_true(db: &Path, key: &[u8]) -> Result<()> {
        let on_disk = OnDisk::read(db)?;
        match leveldb::logged_value(&on_disk.manifest, &on_disk.log_slices(), key).context(UNKNOWN)? {
            Some(value) if value == TRUE => Ok(()),
            _ => Err(fail("Setup's change to Obsidian's settings didn't read back as written.")),
        }
    }
}

/**
 * @description Adds `key` = "true" to an existing database: plans the batch from what is on disk, copies
 *   the database aside, appends the batch to the newest live log, and reads it back. A read-back that
 *   doesn't match cuts the log back to its old length, which is the database exactly as it was.
 */
fn add(db: &Path, key: &[u8]) -> Result<Trusted> {
    let _lock = lock(db)?;
    let on_disk = OnDisk::read(db)?;
    let op = Op::Put(key.to_vec(), TRUE.to_vec());
    let append = leveldb::plan_append(&on_disk.manifest, &on_disk.log_slices(), vec![op]).context(UNKNOWN)?;
    let before = &on_disk.logs.iter().find(|(number, _)| *number == append.log_number).expect("planned for a log that was read").1;
    let backup = back_up(db)?;

    let path = db.join(leveldb::log_name(append.log_number));
    let mut log = File::options().write(true).open(&path).context("Couldn't open Obsidian's settings.")?;
    // Nothing else writes the log while the lock is held; a different length means something did anyway.
    if log.seek(SeekFrom::End(0)).context("Couldn't read Obsidian's settings.")? != before.len() as u64 {
        return Err(fail(CHANGED));
    }
    let checked = log.write_all(&append.bytes).and_then(|()| log.sync_all()).context("Couldn't write Obsidian's settings.").and_then(|()| {
        let after = fs::read(&path).context("Couldn't read Obsidian's settings back.")?;
        leveldb::check_appended(before, &after, &append).context("Setup's change to Obsidian's settings didn't read back as written.")?;
        OnDisk::check_true(db, key)
    });
    if let Err(failure) = checked {
        log.set_len(before.len() as u64).and_then(|()| log.sync_all()).context("Couldn't undo a change to Obsidian's settings.")?;
        return Err(failure);
    }
    Ok(Trusted::Added { backup })
}

/**
 * @description Copies every file of the database (but LOCK, which this process holds) to the backup folder
 *   beside it, replacing an older backup only once the new one is complete.
 * @returns the backup folder
 */
fn back_up(db: &Path) -> Result<PathBuf> {
    let backup = db.with_file_name(BACKUP);
    let staged = db.with_file_name(format!("{BACKUP}.new"));
    let failed = "Couldn't make a copy of Obsidian's settings, so setup left them alone.";
    if staged.exists() {
        fs::remove_dir_all(&staged).context(failed)?;
    }
    fs::create_dir(&staged).context(failed)?;
    for entry in fs::read_dir(db).context(failed)? {
        let entry = entry.context(failed)?;
        if entry.file_type().context(failed)?.is_file() && entry.file_name() != "LOCK" {
            fs::copy(entry.path(), staged.join(entry.file_name())).context(failed)?;
        }
    }
    if backup.exists() {
        fs::remove_dir_all(&backup).context(failed)?;
    }
    fs::rename(&staged, &backup).context(failed)?;
    Ok(backup)
}

/**
 * @description Makes a new database holding `key` = "true" (and Chromium's "VERSION" = "1"), with the
 *   files LevelDB makes (db/db_impl.cc `NewDB`, then the first log): the log, the MANIFEST, then CURRENT,
 *   whose arrival is what makes it a database. Reads it back; if that fails, removes the files it made.
 */
fn create(db: &Path, key: &[u8]) -> Result<Trusted> {
    fs::create_dir_all(db).context("Couldn't create Obsidian's settings folder.")?;
    let _lock = lock(db)?;
    // Looked at again under the lock: a database that appeared meanwhile isn't new, and isn't touched.
    let mut entries = fs::read_dir(db).context("Couldn't read Obsidian's settings folder.")?;
    if entries.any(|entry| entry.map_or(true, |entry| entry.file_name() != "LOCK")) {
        return Err(fail(CHANGED));
    }

    let version = Op::Put(b"VERSION".to_vec(), b"1".to_vec());
    let batch = WriteBatch { sequence: 1, ops: vec![version, Op::Put(key.to_vec(), TRUE.to_vec())] };
    let (log, manifest, staged) = (leveldb::log_name(FIRST_LOG), leveldb::manifest_name(1), "000001.dbtmp");
    let checked = write_durably(&db.join(&log), &leveldb::log_record(0, &batch.encode()))
        .and_then(|()| write_durably(&db.join(&manifest), &leveldb::new_manifest()))
        // As LevelDB's SetCurrentFile: written under a temporary name, then renamed.
        .and_then(|()| write_durably(&db.join(staged), format!("{manifest}\n").as_bytes()))
        .and_then(|()| fs::rename(db.join(staged), db.join("CURRENT")))
        .context("Couldn't write Obsidian's settings.")
        .and_then(|()| OnDisk::check_true(db, key));

    if let Err(failure) = checked {
        // Only files this run made: the folder held nothing else.
        for name in ["CURRENT", staged, &manifest, &log] {
            match fs::remove_file(db.join(name)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e).context("Couldn't undo a change to Obsidian's settings."),
                _ => {}
            }
        }
        return Err(failure);
    }
    Ok(Trusted::Created)
}

/** Writes `bytes` and flushes them to the disk, so a power cut can't leave a file shorter than it claims. */
fn write_durably(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}


#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    const VAULT: &str = "0123456789abcdef";
    const OTHER_VAULT: &str = "fedcba9876543210";

    /** A fresh `%APPDATA%` for one test, removed when it ends. */
    struct AppData(PathBuf);

    impl AppData {
        fn new(name: &str) -> AppData {
            let dir = std::env::temp_dir().join(format!("oxidian-setup-trust-{name}-{}", std::process::id()));
            if dir.exists() {
                fs::remove_dir_all(&dir).unwrap();
            }
            fs::create_dir_all(&dir).unwrap();
            AppData(dir)
        }

        fn db(&self) -> PathBuf {
            self.0.join("obsidian").join("Local Storage").join("leveldb")
        }
    }

    impl Drop for AppData {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    /** Every file in `dir` (LOCK aside) and its bytes: the state a refused run must leave exactly as it was. */
    fn files(dir: &Path) -> BTreeMap<String, Vec<u8>> {
        fs::read_dir(dir).unwrap().map(|e| e.unwrap()).filter(|e| e.file_name() != "LOCK").map(|e| (e.file_name().into_string().unwrap(), fs::read(e.path()).unwrap())).collect()
    }

    /** The value the database's live logs give a vault's trust key. */
    fn trust_value(db: &Path, vault: &str) -> Option<Vec<u8>> {
        logged(db, &storage_key(vault))
    }

    /** The value the database's live logs give `key`. */
    fn logged(db: &Path, key: &[u8]) -> Option<Vec<u8>> {
        let on_disk = OnDisk::read(db).unwrap();
        leveldb::logged_value(&on_disk.manifest, &on_disk.log_slices(), key).unwrap()
    }

    /** A database's name and its files (name, bytes): CURRENT, its MANIFEST and its log. */
    type Fixture = (&'static str, [(&'static str, &'static [u8]); 3]);

    /**
     * Databases exactly as Chromium left them, from Windows Sandbox (2026-12-12), each after Obsidian stored
     * `language` = "de" and a marker holding a ✓ (which Chromium keeps as UTF-16):
     * - Obsidian 1.7.6 (Electron 32.2.3, Chromium 128) on its first start made its own database;
     * - Obsidian 1.15.1 (Electron 43.8.9, Chromium 150) started on one setup had made, and added to it.
     */
    const CHROMIUM: [Fixture; 2] = [
        (
            // One batch: VERSION, META, METAACCESS, language, marker, numbered 1 to 5.
            "chromium-128",
            [
                ("CURRENT", include_bytes!("../tests/fixtures/local-storage-chromium-128/CURRENT")),
                ("MANIFEST-000001", include_bytes!("../tests/fixtures/local-storage-chromium-128/MANIFEST-000001")),
                ("000003.log", include_bytes!("../tests/fixtures/local-storage-chromium-128/000003.log")),
            ],
        ),
        (
            // Setup's batch (VERSION, the trust key) at 1 and 2, an EMPTY batch at 3 (Chromium writes those), then
            // language, marker, METAACCESS, META at 3 to 6.
            "chromium-150",
            [
                ("CURRENT", include_bytes!("../tests/fixtures/local-storage-chromium-150/CURRENT")),
                ("MANIFEST-000001", include_bytes!("../tests/fixtures/local-storage-chromium-150/MANIFEST-000001")),
                ("000003.log", include_bytes!("../tests/fixtures/local-storage-chromium-150/000003.log")),
            ],
        ),
    ];

    #[test]
    fn a_database_chromium_wrote_takes_the_answer_and_keeps_everything_else() {
        let language = b"_app://obsidian.md\x00\x01language".as_slice();
        let marker = b"_app://obsidian.md\x00\x01oxidian-sandbox-marker".as_slice();
        for (name, fixture) in CHROMIUM {
            let appdata = AppData::new(name);
            let db = appdata.db();
            fs::create_dir_all(&db).unwrap();
            for (file, bytes) in fixture {
                fs::write(db.join(file), bytes).unwrap();
            }
            let before = files(&db);
            let chromium_marker = logged(&db, marker).unwrap();
            assert_eq!(chromium_marker[0], 0, "{name}: the marker is stored as UTF-16 (format byte 0)");

            let Trusted::Added { backup } = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap() else { panic!("{name}: a database exists") };
            assert_eq!(files(&backup), before, "{name}");
            assert_eq!(trust_value(&db, OTHER_VAULT), Some(TRUE.to_vec()), "{name}");
            assert_eq!(logged(&db, language), Some(b"\x01de".to_vec()), "{name}");
            assert_eq!(logged(&db, marker), Some(chromium_marker), "{name}");

            let after = files(&db);
            assert!(after["000003.log"].starts_with(&before["000003.log"]), "{name}: only appended");
            let batches: Vec<WriteBatch> = leveldb::read_log(&after["000003.log"]).unwrap().iter().map(|r| WriteBatch::decode(r).unwrap()).collect();
            // The appended batch takes the first number nothing has used (see the fixtures above).
            let used = batches[..batches.len() - 1].iter().map(WriteBatch::next_sequence).max().unwrap();
            let first_free = if name == "chromium-128" { 6 } else { 7 };
            assert_eq!((used, batches.last().unwrap().sequence), (first_free, first_free), "{name}");
            assert!(batches.iter().any(|batch| batch.ops.is_empty()) == (name == "chromium-150"), "{name}: the empty batch is read");
        }
    }

    #[test]
    fn a_new_database_is_the_one_chromium_makes() {
        // Chromium 128 made its own database on Obsidian 1.7.6's first start: the same CURRENT and MANIFEST,
        // byte for byte, and its first log is number 3, as setup's is.
        let [(_, current), (_, manifest), (log, _)] = CHROMIUM[0].1;
        assert_eq!(current, b"MANIFEST-000001\n");
        assert_eq!(manifest, leveldb::new_manifest().as_slice());
        assert_eq!(log, leveldb::log_name(FIRST_LOG));
    }

    #[test]
    fn the_key_is_chromiums_for_obsidians_origin() {
        assert_eq!(storage_key(VAULT), b"_app://obsidian.md\x00\x01enable-plugin-0123456789abcdef");
    }

    #[test]
    fn a_new_database_holds_the_answer_and_a_later_run_adds_to_it() {
        let appdata = AppData::new("new");
        assert_eq!(turn_on_plugins(&appdata.0, VAULT).unwrap(), Trusted::Created);

        let db = appdata.db();
        let made = files(&db);
        assert_eq!(made.keys().collect::<Vec<_>>(), ["000003.log", "CURRENT", "MANIFEST-000001"]);
        assert_eq!(made["CURRENT"], b"MANIFEST-000001\n");
        assert_eq!(made["MANIFEST-000001"], leveldb::new_manifest());
        let batch = WriteBatch::decode(&leveldb::read_log(&made["000003.log"]).unwrap()[0]).unwrap();
        assert_eq!(batch, WriteBatch { sequence: 1, ops: vec![Op::Put(b"VERSION".to_vec(), b"1".to_vec()), Op::Put(storage_key(VAULT), b"\x01true".to_vec())] });

        let Trusted::Added { backup } = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap() else { panic!("a database exists now") };
        assert_eq!(files(&backup), made, "the backup is the database from before");
        assert_eq!(trust_value(&db, VAULT), Some(TRUE.to_vec()));
        assert_eq!(trust_value(&db, OTHER_VAULT), Some(TRUE.to_vec()));
        let after = files(&db);
        let log = leveldb::read_log(&after["000003.log"]).unwrap();
        assert_eq!(WriteBatch::decode(&log[1]).unwrap().sequence, 3, "numbered after VERSION (1) and the first key (2)");
        assert!(after["000003.log"].starts_with(&made["000003.log"]), "appended, nothing before it changed");
        assert_eq!(after["MANIFEST-000001"], made["MANIFEST-000001"]);

        // A third run replaces the backup with the database as it was just before it.
        turn_on_plugins(&appdata.0, VAULT).unwrap();
        assert_eq!(files(&backup), after);
        assert!(!backup.with_file_name(format!("{BACKUP}.new")).exists());
    }

    #[test]
    fn nothing_is_written_while_obsidian_holds_the_database() {
        let appdata = AppData::new("open");
        turn_on_plugins(&appdata.0, VAULT).unwrap();
        let db = appdata.db();
        let before = files(&db);

        // Obsidian's lock, as Chromium takes it: LockFileEx, exclusive, every byte.
        let obsidian = File::options().read(true).write(true).open(db.join("LOCK")).unwrap();
        obsidian.try_lock().unwrap();
        let refused = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string();
        assert!(refused.contains("still open"), "{refused}");
        assert_eq!(files(&db), before);
        assert!(!db.with_file_name(BACKUP).exists());

        drop(obsidian);
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_ok(), "closed, it works");
    }

    #[test]
    fn a_database_setup_doesnt_know_is_left_exactly_as_it_was() {
        // A vault id that isn't one.
        let appdata = AppData::new("unknown");
        for id in ["0123456789ABCDEF", "0123456789abcde", "../../evil", ""] {
            assert!(turn_on_plugins(&appdata.0, id).is_err(), "{id:?}");
        }
        assert!(!appdata.0.join("obsidian").exists(), "nothing made for a bad id");

        turn_on_plugins(&appdata.0, VAULT).unwrap();
        let db = appdata.db();
        let good = files(&db);

        // A damaged log: one byte flipped inside the record.
        let mut damaged = good["000003.log"].clone();
        damaged[10] ^= 0x40;
        fs::write(db.join("000003.log"), &damaged).unwrap();
        let state = files(&db);
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_err());
        assert_eq!(files(&db), state);
        assert!(!db.with_file_name(BACKUP).exists(), "refused before any copy");
        fs::write(db.join("000003.log"), &good["000003.log"]).unwrap();

        // A CURRENT naming no MANIFEST setup knows, and one naming a missing file.
        for current in [&b"MANIFEST-000001"[..], b"MANIFEST-000009\n"] {
            fs::write(db.join("CURRENT"), current).unwrap();
            assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_err(), "{current:?}");
            assert_eq!(files(&db)["000003.log"], good["000003.log"]);
        }
        fs::write(db.join("CURRENT"), &good["CURRENT"]).unwrap();

        // Files but no CURRENT: not a database LevelDB opens as it is.
        fs::remove_file(db.join("CURRENT")).unwrap();
        let state = files(&db);
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_err());
        assert_eq!(files(&db), state);
        fs::write(db.join("CURRENT"), &good["CURRENT"]).unwrap();

        // Newer Chromium's SQLite store, and a rebuild Chromium didn't finish.
        for (folder, said) in [("LocalStorage", "newer form"), ("Local Storage/leveldb__tmp_for_rebuild", "rebuilt")] {
            let path = appdata.0.join("obsidian").join(folder);
            fs::create_dir_all(&path).unwrap();
            let refused = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string();
            assert!(refused.contains(said), "{refused}");
            assert_eq!(files(&db), good);
            fs::remove_dir_all(&path).unwrap();
        }
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_ok(), "restored, it works");
    }

    #[test]
    fn a_folder_holding_only_a_lock_is_a_new_database() {
        let appdata = AppData::new("lockonly");
        fs::create_dir_all(appdata.db()).unwrap();
        fs::write(appdata.db().join("LOCK"), b"").unwrap();
        assert_eq!(turn_on_plugins(&appdata.0, VAULT).unwrap(), Trusted::Created);
        assert_eq!(trust_value(&appdata.db(), VAULT), Some(TRUE.to_vec()));
    }
}
