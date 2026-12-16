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
      again next time. "false" comes from turning community plugins off in Settings, and setup's "true"
      replaces it. `appId` is the vault's id in obsidian.json (main.js answers the renderer's `vault`
      message with it), which vault_list.rs chose. The plugins it then loads are the ones
      `.obsidian/community-plugins.json` lists, which the ready vault already holds.
    → KEY: where Obsidian keeps it: Chromium's localStorage for the origin `app://obsidian.md`, in the
      LevelDB database `%APPDATA%\obsidian\Local Storage\leveldb` (Obsidian's window uses the default
      session). Chromium stores the item as key `_app://obsidian.md` 0x00 0x01 `enable-plugin-<id>` and
      value 0x01 `true`: 0x01 marks a Latin-1 string (Blink's cached_storage_area.cc `StorageFormat`), the
      rest is components/services/storage/dom_storage/leveldb/local_storage_leveldb.cc's map key. Setup
      adds that one item as one write batch; how, and why it's safe, is leveldb.rs.
    → KEY: when Obsidian has never run there is no database yet, and setup makes one holding only this
      item (and "VERSION" = "1", which Chromium would write itself). Its CURRENT and MANIFEST are byte for
      byte the ones Chromium 128 made for itself, and its log is number 3 as Chromium's was: that holds
      while Chromium reuses its logs on open (on, up to Chromium 150; Chromium's main branch turns it off,
      `kLevelDbDisableReuseLogs`). Without reuse Chromium moves the log into a table and starts a new log
      and MANIFEST on open, which reads setup's database the same way.
    → KEY: anything unexpected and setup writes nothing: Obsidian then simply asks, as it always has. So
      every failure here is only reported, never fatal to setup.
    → KEY: checked in Windows Sandbox (2026-12-12), each time opening the vault as setup does
      (`obsidian://open`) and reading the page over the DevTools protocol: no trust prompt, the vault's
      plugin loaded, stored value "true", on Obsidian 1.15.1 (Chromium 150) and 1.7.6 (Chromium 128), both
      never started before (setup made the database) and after running (setup added to Chromium's own
      database; `language` and a UTF-16 value stored before it were still there). With Obsidian open, setup
      refused and left the files as they were. Without setup's write, the same vault showed the prompt.
      Again on 1.15.1 (2026-12-13) with the lock as it is now: made for a never-started Obsidian (lock held
      5.7 ms), then added to Chromium's own compacted database (a table and log 4; 1.8 ms) and to a 70 KB live
      log (1.8 ms), each opened without the prompt and with the values stored before intact.
      tests/fixtures/local-storage-chromium-* are databases from those runs.
    → GOTCHA: Obsidian must be closed, and stay closed until setup is done: call this after Obsidian has
      fully exited and strictly before setup opens the vault (`obsidian://open`). Setup takes the
      database's LOCK the way LevelDB does (LockFileEx on every byte), so it can't write while Obsidian has
      it open.
    → GOTCHA: an Obsidian that starts while setup holds the LOCK waits for it at most 1 s (Chromium's
      env_chromium.cc `kMaxRetryDuration`), then counts the database as unopenable and DESTROYS it
      (local_storage_impl.cc `DeleteAndRecreateDatabase` → leveldb `DestroyDB`, which deletes every file
      once it gets the lock), losing everything kept there, this device's Oxidian key among it. So the lock
      is held only to read the database, append and read it back (`Trusted::locked_for`: 6 to 25 ms on this
      machine's disk with 1 to 64 KiB live logs, 1.8 to 5.7 ms in Windows Sandbox); the
      copy and every slow step happen before it, and what is read under the lock must equal, byte for byte,
      what was read before the copy.
    → GOTCHA: setup only appends, checks what it wrote, and cuts the log back to its old length if the check
      fails. The copy, `Local Storage\leveldb-before-oxidian-setup`, holds every vault's localStorage
      (private keys too), so it doesn't stay. Setup writes the item `oxidian-setup-backup` in the same batch
      as the answer; Oxidian reading it back at a start proves that batch survived (the database wasn't
      emptied), and only then removes the copy, then the item (plugin/src/features/sync/setup-backup.ts).
      Otherwise the copy stays until setup removes it at 30 days. A database setup makes new gets no item:
      there was nothing to copy, and a copy left from before may be all that's left of one Chromium emptied.
    → GOTCHA: for the same reason a copy already there (an earlier run's, not yet removed) is kept byte for
      byte, and that run writes no item: Chromium may have emptied the database since, so this run's copy
      would be of the emptied one, and its item would have Oxidian remove the only copy of the original.
      The older copy goes by Oxidian on the earlier run's item if that survived, or at 30 days.
    → KEY: the same batch can carry this device's Oxidian pairing (`Item::Pairing`, src/pairing.rs): setup joins
      the vault before Obsidian opens and stores the pairing at the moment it stores the trust answer, under
      every rule above (one lock, one copy, one marker, the same read-back and undo). `preflight` checks early,
      before anything is claimed, that this database is one setup can add to.
    → NOTE: newer Chromium can keep localStorage in SQLite instead (the file `LocalStorage`, with
      `LocalStorage-wal` beside it, under Obsidian's settings folder; off by default as of 2026); setup
      leaves that alone.
    → NOTE: not a public interface of Obsidian; a future Obsidian could keep the answer elsewhere, and then
      it asks again, as it does today.
*/

use std::error::Error;
use std::fs::{self, File};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use zeroize::Zeroize;

use crate::failure::{Context, Failure, Result, fail};
use crate::leveldb::{self, Op, WriteBatch};

/** The origin Obsidian's window runs at (main.js loads `app://obsidian.md/index.html`). */
const ORIGIN: &str = "app://obsidian.md";

/** The stored value: Latin-1 `true`, which is what Obsidian's `setEnable(true)` writes. */
const TRUE: &[u8] = b"\x01true";

/** What setup names the copy of the database it makes before adding to it. */
const BACKUP: &str = "leveldb-before-oxidian-setup";

/** How long a copy stays when Oxidian never got to remove it (see `remove_old_backup`). */
const BACKUP_KEPT: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/** The number LevelDB gives the first log of a new database (NewDB hands out 1 and 2 before it). */
const FIRST_LOG: u64 = 3;

/** What `turn_on_plugins` did. */
#[derive(Debug, PartialEq, Eq)]
pub enum Trusted {
    /** Added the answer to Obsidian's localStorage; `backup` is a copy of the database from just before. */
    Added {
        /** The copy: made now, or an earlier run's, kept (see the file's header for when it goes). */
        backup: PathBuf,
        /** How long setup held the database's LOCK (an Obsidian starting meanwhile waits at most 1 s). */
        locked_for: Duration,
    },
    /** Obsidian had never kept anything there: made the database, holding the answer only. */
    Created {
        /** How long setup held the database's LOCK. */
        locked_for: Duration,
    },
}

/**
 * The localStorage item setup writes beside the answer when it made a copy (see the file's header).
 * → GOTCHA: plugin/src/features/sync/setup-backup.ts reads it by this name (`MARKER`); a test checks they agree.
 */
const MARKER: &str = "oxidian-setup-backup";

/**
 * @description A localStorage item's name as Chromium stores it: its LevelDB key (the origin, 0x00, then
 *   0x01 for a Latin-1 name).
 * @param item - an ASCII name, as the page passes it to `localStorage.setItem`
 */
fn local_storage_key(item: &str) -> Vec<u8> {
    [format!("_{ORIGIN}").as_bytes(), b"\x00\x01", item.as_bytes()].concat()
}

/**
 * @description The localStorage item Obsidian reads, as Chromium stores it: its LevelDB key.
 * @param vault_id - the vault's 16-hex-digit id in obsidian.json
 */
fn storage_key(vault_id: &str) -> Vec<u8> {
    local_storage_key(&format!("enable-plugin-{vault_id}"))
}

/**
 * @description The marker item's value: when the copy was made, in milliseconds since 1970, as Latin-1
 *   digits (only its being there is read; the time is for a person looking).
 */
fn marker_value(now: SystemTime) -> Vec<u8> {
    let millis = now.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_millis());
    [&[1u8][..], millis.to_string().as_bytes()].concat()
}

/** The sentence for a database setup won't touch because it isn't as expected. */
const UNKNOWN: &str = "Obsidian's settings aren't in a shape setup knows, so it left them alone.";

/** The sentence for a database that changed between setup reading it and writing it. */
const CHANGED: &str = "Obsidian's settings changed while setup read them, so it left them alone.";

/** The sentence for an Obsidian that holds its settings, when setup came to turn on the vault's plugins. */
const OPEN_FOR_TRUST: &str = "Obsidian is still open, so setup couldn't turn on the vault's plugins.";

/** The sentence for an Obsidian that holds its settings, when setup came to store this computer's pairing. */
const OPEN_FOR_PAIRING: &str = "Obsidian is still open, so setup couldn't save this computer's key in its settings.";

/** One localStorage item setup writes; several go in one batch (`store`). */
#[derive(Clone, Copy)]
pub enum Item<'a> {
    /** `enable-plugin-<appId>` = "true": the answer to Obsidian's trust question. */
    Trust,
    #[allow(dead_code)]
    /** `<appId>-oxidian-sync-device` = the plugin's pairing, this JSON (src/pairing.rs `pairing_json`): a secret. */
    Pairing(&'a str),
}

/** Why `store` or `preflight` wrote nothing, for a caller that acts differently on each. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /** Obsidian (or something) holds the database's LOCK: wait for it to close, then try again. */
    ObsidianOpen,
    /** The database changed between setup reading it and locking it: plan again. */
    Changed,
    /** Anything else: a shape setup doesn't know, a file it couldn't read or write, a write that didn't read back. */
    Other,
}

/** A refusal: why, and the failure to show. Nothing was written (or what was written was taken back). */
#[derive(Debug)]
pub struct Stopped {
    #[allow(dead_code)]
    pub why: Why,
    pub failure: Failure,
}

impl From<Failure> for Stopped {
    fn from(failure: Failure) -> Stopped {
        Stopped { why: Why::Other, failure }
    }
}

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.failure.fmt(f)
    }
}

/** @description The refusal for a database that changed under setup. */
fn changed() -> Stopped {
    Stopped { why: Why::Changed, failure: fail(CHANGED) }
}

/** The entries of one batch and the sentence for an Obsidian that is open. */
struct Batch {
    /**
     * (LevelDB key, Blink value), in the order written. Values may hold a private key: setup's own copies (these,
     * the planned batch, the record and the log read back) are wiped after use; the log on disk keeps it, as
     * Obsidian's own write would.
     */
    entries: Vec<(Vec<u8>, Vec<u8>)>,
    /** What to say when Obsidian holds the lock. */
    open: &'static str,
}

impl Drop for Batch {
    fn drop(&mut self) {
        for (_, value) in &mut self.entries {
            value.zeroize();
        }
    }
}

impl Batch {
    /** @description The batch for `items` in the vault `vault_id`. */
    fn of(vault_id: &str, items: &[Item]) -> Batch {
        let mut entries = Vec::with_capacity(items.len());
        let mut open = OPEN_FOR_TRUST;
        for item in items {
            match item {
                Item::Trust => entries.push((storage_key(vault_id), TRUE.to_vec())),
                Item::Pairing(json) => {
                    open = OPEN_FOR_PAIRING;
                    let value = crate::pairing::blink_value(json);
                    entries.push((local_storage_key(&crate::pairing::item_name(vault_id)), value.to_vec()));
                }
            }
        }
        Batch { entries, open }
    }

    /** @description The batch's puts, as LevelDB ops (copies: the caller wipes them with `wipe_ops`). */
    fn ops(&self) -> Vec<Op> {
        self.entries.iter().map(|(key, value)| Op::Put(key.clone(), value.clone())).collect()
    }
}

/** @description Wipes the values of ops built from a `Batch` (a pairing's private key among them). */
fn wipe_ops(ops: &mut [Op]) {
    for op in ops {
        if let Op::Put(_, value) = op {
            value.zeroize();
        }
    }
}

/** @description Wipes a planned append (its bytes carry the batch's values). */
fn wipe_append(append: &mut leveldb::Append) {
    append.bytes.zeroize();
    wipe_ops(&mut append.batch.ops);
}

/**
 * @description Turns on community plugins for the vault `vault_id`, as answering "Trust" in Obsidian's
 *   prompt does, so Obsidian doesn't ask. Only for a person who said yes to it; Obsidian must be closed and
 *   not started until this returns (see the file's header).
 * @param appdata - `%APPDATA%` (Obsidian's settings are in `obsidian\` under it)
 * @param vault_id - the vault's id in obsidian.json, from `vault_list::register`
 * @returns whether it added to Obsidian's localStorage or made it, and how long it held the lock
 * @throws when it wrote nothing (then Obsidian asks, as before): the id isn't one, Obsidian is open, its
 *   localStorage isn't in a shape setup knows, a file couldn't be read or written, or what it wrote
 *   didn't read back and it took it back. Rarely, taking it back failed too: then the error says so and
 *   names the copy, and keeps both causes.
 */
pub fn turn_on_plugins(appdata: &Path, vault_id: &str) -> Result<Trusted> {
    turn_on_plugins_with(appdata, vault_id, &mut Seams::default())
}

/** `turn_on_plugins`, with the steps tests break on purpose (see `Seams`). */
fn turn_on_plugins_with(appdata: &Path, vault_id: &str, seams: &mut Seams) -> Result<Trusted> {
    store_with(appdata, vault_id, &[Item::Trust], seams).map_err(|stopped| stopped.failure)
}

/**
 * @description Writes `items` for the vault `vault_id` to Obsidian's localStorage as ONE write batch, with the
 *   marker when a copy was made, exactly as `turn_on_plugins` writes its one item (every rule in the file's
 *   header holds). Obsidian must be closed and not started until this returns.
 * @param items - at least one; `Item::Pairing` at most once
 * @returns as `turn_on_plugins`
 * @throws `Stopped`: `Why::ObsidianOpen` when the LOCK is held (wait for Obsidian to close, then call again),
 *   `Why::Changed` when the database changed under setup (call again), `Why::Other` for the rest. Nothing is
 *   written in any of them.
 */
// → NOTE: main.rs's flow doesn't use it yet (the wiring is its own piece, see main.rs's module list).
#[allow(dead_code)]
pub fn store(appdata: &Path, vault_id: &str, items: &[Item]) -> std::result::Result<Trusted, Stopped> {
    store_with(appdata, vault_id, items, &mut Seams::default())
}

/** `store`, with the steps tests break on purpose (see `Seams`). */
fn store_with(appdata: &Path, vault_id: &str, items: &[Item], seams: &mut Seams) -> std::result::Result<Trusted, Stopped> {
    if vault_id.len() != 16 || !vault_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(fail("Setup didn't get the vault's id from Obsidian's vault list.").into());
    }
    if items.is_empty() || items.iter().filter(|item| matches!(item, Item::Pairing(_))).count() > 1 {
        return Err(fail("Setup had nothing sensible to save in Obsidian's settings.").into());
    }
    let obsidian = appdata.join("obsidian");
    refuse_other_stores(&obsidian)?;
    let db = obsidian.join("Local Storage").join("leveldb");
    let batch = Batch::of(vault_id, items);
    if is_new(&db)? { create(&db, &batch, seams) } else { add(&db, &batch, seams) }
}

/**
 * @description Refuses a localStorage setup leaves alone: newer Chromium's SQLite store, or a rebuild Chromium
 *   didn't finish.
 */
fn refuse_other_stores(obsidian: &Path) -> Result<()> {
    if obsidian.join("LocalStorage").exists() {
        return Err(fail("This Obsidian keeps its settings in a newer form, which setup leaves alone."));
    }
    // Chromium rebuilds a database beside itself under this name; one left over means it was interrupted.
    if obsidian.join("Local Storage").join("leveldb__tmp_for_rebuild").exists() {
        return Err(fail("Obsidian's settings were being rebuilt, so setup left them alone."));
    }
    Ok(())
}

/**
 * @description Checks, early and writing nothing, that `store` could add to Obsidian's localStorage: so setup
 *   never claims an invite whose pairing it then can't store. With Obsidian closed, the full check: the LOCK
 *   taken briefly, every live log read, and the append planned (not made). With Obsidian running (it holds the
 *   LOCK, and its logs move), only CURRENT and the MANIFEST it names are read.
 * @param obsidian_running - whether an Obsidian is running for this user now
 * @throws `Stopped` as `store` would, for what it can see now
 */
// → NOTE: main.rs's flow doesn't use it yet (the wiring is its own piece, see main.rs's module list).
#[allow(dead_code)]
pub fn preflight(appdata: &Path, obsidian_running: bool) -> std::result::Result<(), Stopped> {
    let obsidian = appdata.join("obsidian");
    refuse_other_stores(&obsidian)?;
    let db = obsidian.join("Local Storage").join("leveldb");
    if is_new(&db)? {
        return Ok(());
    }
    if obsidian_running {
        let current = fs::read(db.join("CURRENT")).context("Couldn't read Obsidian's settings.")?;
        let manifest = fs::read(db.join(leveldb::manifest_name(leveldb::current_manifest(&current).context(UNKNOWN)?))).context("Couldn't read Obsidian's settings.")?;
        leveldb::read_manifest(&manifest).context(UNKNOWN)?;
        return Ok(());
    }
    let lock = lock(&db, OPEN_FOR_PAIRING)?;
    let on_disk = OnDisk::read(&db)?;
    drop(lock);
    // A pairing-sized stand-in: what matters is that a batch can be planned at all.
    let ops = vec![Op::Put(local_storage_key("oxidian-setup-preflight"), vec![1; 1024]), Op::Put(local_storage_key(MARKER), b"\x010".to_vec())];
    leveldb::plan_append(&on_disk.manifest, &on_disk.log_slices(), ops).context(UNKNOWN)?;
    Ok(())
}

/** Writes bytes to an open file and flushes them (see `Seams::write`). */
type WriteStep = Box<dyn FnMut(&mut File, &[u8]) -> std::io::Result<()>>;

/**
 * The steps of a write that tests replace, to fail on purpose; `Seams::default()` is what setup runs.
 * Production never sets anything else.
 */
struct Seams {
    /** Runs just before the LOCK is taken for writing (default: nothing). */
    before_lock: Box<dyn FnMut(&Path)>,
    /** Runs when an existing database has been read under the lock, before its log is opened (default: nothing). */
    after_read: Box<dyn FnMut(&Path)>,
    /** Writes bytes to an open file and flushes them to the disk (default: exactly that). */
    write: WriteStep,
}

impl Default for Seams {
    fn default() -> Seams {
        Seams {
            before_lock: Box::new(|_| {}),
            after_read: Box::new(|_| {}),
            write: Box::new(|file, bytes| {
                file.write_all(bytes)?;
                // Flushed before the read-back, so a power cut can't leave less on disk than was checked.
                file.sync_all()
            }),
        }
    }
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
fn lock(db: &Path, open: &'static str) -> std::result::Result<File, Stopped> {
    let file = File::options().read(true).write(true).create(true).truncate(false).open(db.join("LOCK")).context("Couldn't open Obsidian's settings.")?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(Stopped { why: Why::ObsidianOpen, failure: fail(open) }),
        Err(std::fs::TryLockError::Error(e)) => Err(e).context("Couldn't lock Obsidian's settings.").map_err(Stopped::from),
    }
}

/** A database's CURRENT, the MANIFEST it names and every `*.log` file in its folder, as read. */
#[derive(PartialEq)]
struct OnDisk {
    /** CURRENT's bytes. */
    current: Vec<u8>,
    /** The MANIFEST's bytes. */
    manifest_bytes: Vec<u8>,
    /** What the MANIFEST says. */
    manifest: leveldb::Manifest,
    /** Each log file's number and bytes, in the order the folder listed them. */
    logs: Vec<(u64, Vec<u8>)>,
}

impl OnDisk {
    /**
     * @description Reads CURRENT, the MANIFEST it names and every log file.
     * @throws when a file can't be read or isn't in LevelDB's format
     */
    fn read(db: &Path) -> Result<OnDisk> {
        let read = |name: &str| fs::read(db.join(name)).context("Couldn't read Obsidian's settings.");
        let current = read("CURRENT")?;
        let manifest_bytes = read(&leveldb::manifest_name(leveldb::current_manifest(&current).context(UNKNOWN)?))?;
        let manifest = leveldb::read_manifest(&manifest_bytes).context(UNKNOWN)?;

        let mut logs = Vec::new();
        for entry in fs::read_dir(db).context("Couldn't read Obsidian's settings folder.")? {
            let name = entry.context("Couldn't read Obsidian's settings folder.")?.file_name();
            if let Some(number) = name.to_str().and_then(leveldb::log_number) {
                logs.push((number, read(&leveldb::log_name(number))?));
            }
        }
        logs.sort_by_key(|(number, _)| *number);
        Ok(OnDisk { current, manifest_bytes, manifest, logs })
    }

    /** The logs as the pure functions in leveldb.rs take them. */
    fn log_slices(&self) -> Vec<(u64, &[u8])> {
        self.logs.iter().map(|(number, bytes)| (*number, bytes.as_slice())).collect()
    }

    /**
     * @description Checks the database on disk now gives every entry of `batch` its value (once LevelDB has
     *   replayed its logs).
     * @throws when it doesn't, or can't be read
     */
    fn check_values(db: &Path, batch: &Batch) -> Result<()> {
        let on_disk = OnDisk::read(db)?;
        for (key, value) in &batch.entries {
            match leveldb::logged_value(&on_disk.manifest, &on_disk.log_slices(), key).context(UNKNOWN)? {
                Some(mut logged) => {
                    let same = logged == *value;
                    logged.zeroize();
                    if !same {
                        return Err(fail("Setup's change to Obsidian's settings didn't read back as written."));
                    }
                }
                None => return Err(fail("Setup's change to Obsidian's settings didn't read back as written.")),
            }
        }
        Ok(())
    }
}

/**
 * @description Adds `key` = "true" to an existing database. Before the lock: a quick look that Obsidian is
 *   closed, a read, the plan, and the copy (unless an earlier run's copy is there: that one is kept, and no
 *   marker is written). Under the lock: the same read, which must match (so the plan
 *   and the copy still hold), the append to the newest live log, and the read-back; a read-back that
 *   doesn't match cuts the log back to its old length, which is the database exactly as it was.
 */
fn add(db: &Path, batch: &Batch, seams: &mut Seams) -> std::result::Result<Trusted, Stopped> {
    // Taken and let go at once: an open Obsidian stops setup before it copies anything.
    drop(lock(db, batch.open)?);
    let planned_on = OnDisk::read(db)?;
    // An earlier run's copy, still there, is kept as it is (see the file's header).
    let earlier = db.with_file_name(BACKUP);
    let keep_earlier = earlier.exists();
    let mut ops = batch.ops();
    // With a copy made now: in the same batch, the item that tells Oxidian the batch survived.
    if !keep_earlier {
        ops.push(Op::Put(local_storage_key(MARKER), marker_value(SystemTime::now())));
    }
    // Planned before the copy: a database setup won't add to is never copied.
    let mut append = leveldb::plan_append(&planned_on.manifest, &planned_on.log_slices(), ops).context(UNKNOWN)?;
    let written = add_planned(db, batch.open, &planned_on, &append, keep_earlier.then_some(earlier), seams);
    wipe_append(&mut append);
    written
}

/** `add`, from the plan on: the copy, then under the lock the check, the append and the read-back. */
fn add_planned(db: &Path, open: &'static str, planned_on: &OnDisk, append: &leveldb::Append, earlier: Option<PathBuf>, seams: &mut Seams) -> std::result::Result<Trusted, Stopped> {
    let before = &planned_on.logs.iter().find(|(number, _)| *number == append.log_number).expect("planned for a log that was read").1;
    let backup = match earlier {
        Some(earlier) => earlier,
        None => back_up(db)?,
    };

    (seams.before_lock)(db);
    let started = Instant::now();
    let lock = lock(db, open)?;
    // The same bytes as before the copy: nothing changed since, so the plan holds and the copy is of this.
    if OnDisk::read(db)? != *planned_on {
        return Err(changed());
    }
    (seams.after_read)(db);

    let path = db.join(leveldb::log_name(append.log_number));
    let mut log = File::options().write(true).open(&path).context("Couldn't open Obsidian's settings.")?;
    // Nothing else writes the log while the lock is held. Something did anyway: its bytes aren't setup's to cut.
    if log.seek(SeekFrom::End(0)).context("Couldn't read Obsidian's settings.")? != before.len() as u64 {
        return Err(changed());
    }
    let checked = (seams.write)(&mut log, &append.bytes).context("Couldn't write Obsidian's settings.").and_then(|()| {
        let after = fs::read(&path).context("Couldn't read Obsidian's settings back.")?;
        let mut after = after;
        let checked = leveldb::check_appended(before, &after, append).context("Setup's change to Obsidian's settings didn't read back as written.");
        after.zeroize();
        checked
    });
    if let Err(failure) = checked {
        return Err(match log.set_len(before.len() as u64).and_then(|()| log.sync_all()) {
            Ok(()) => failure,
            Err(undo) => both(format!("Setup couldn't undo its change to Obsidian's settings. A copy from before it is in {}.", backup.display()), &failure, undo),
        }
        .into());
    }
    let locked_for = started.elapsed();
    drop(lock);
    Ok(Trusted::Added { backup, locked_for })
}

/**
 * @description A failure whose cleanup failed too: `message` for the person, and both causes kept.
 * @param first - what failed first
 * @param then - the cleanup's own error
 */
fn both(message: String, first: &dyn std::fmt::Display, then: std::io::Error) -> Failure {
    let cause: Box<dyn Error + Send + Sync> = format!("{first}\nThen cleaning up failed too: {then}").into();
    Failure::Error { message, cause: Some(cause) }
}

/**
 * @description Copies every file of the database (but LOCK) to the backup folder beside it, replacing an
 *   older copy only once the new one is complete. A half-made copy is removed again.
 * @returns the backup folder
 */
fn back_up(db: &Path) -> Result<PathBuf> {
    let backup = db.with_file_name(BACKUP);
    let staged = db.with_file_name(format!("{BACKUP}.new"));
    let failed = "Couldn't make a copy of Obsidian's settings, so setup left them alone.";
    if staged.exists() {
        fs::remove_dir_all(&staged).context(failed)?;
    }
    let copied = fs::create_dir(&staged).and_then(|()| {
        for entry in fs::read_dir(db)? {
            let entry = entry?;
            if entry.file_type()?.is_file() && entry.file_name() != "LOCK" {
                fs::copy(entry.path(), staged.join(entry.file_name()))?;
            }
        }
        Ok(())
    });
    if let Err(e) = copied {
        // Never left behind looking like a copy.
        return Err(match fs::remove_dir_all(&staged) {
            Ok(()) => Failure::Error { message: failed.into(), cause: Some(Box::new(e)) },
            Err(cleanup) => both(format!("{failed} A half-made copy is left in {}.", staged.display()), &e, cleanup),
        });
    }
    if backup.exists() {
        fs::remove_dir_all(&backup).context(failed)?;
    }
    fs::rename(&staged, &backup).context(failed)?;
    Ok(backup)
}

/**
 * @description Removes setup's copy of Obsidian's localStorage once it is 30 days old (Oxidian removes it
 *   sooner, see the file's header), and a half-made copy a stopped run left. Called at the start of every
 *   run, whatever the person chooses.
 * @param now - the time to measure the copy's age against (the folder's last change is when it was made)
 * @returns whether the copy was removed
 */
pub fn remove_old_backup(appdata: &Path, now: SystemTime) -> Result<bool> {
    let storage = appdata.join("obsidian").join("Local Storage");
    let failed = "Couldn't remove setup's old copy of Obsidian's settings.";
    let staged = storage.join(format!("{BACKUP}.new"));
    if staged.exists() {
        fs::remove_dir_all(&staged).context(failed)?;
    }
    let backup = storage.join(BACKUP);
    let made = match fs::metadata(&backup) {
        Ok(meta) => meta.modified().context(failed)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e).context(failed),
    };
    // A copy dated after `now` (a clock set back) is kept: it can't be shown to be old.
    if now.duration_since(made).is_ok_and(|age| age >= BACKUP_KEPT) {
        fs::remove_dir_all(&backup).context(failed)?;
        return Ok(true);
    }
    Ok(false)
}

/**
 * @description Makes a new database holding `key` = "true" (and Chromium's "VERSION" = "1"), with the
 *   files LevelDB makes (db/db_impl.cc `NewDB`, then the first log): the log, the MANIFEST, then CURRENT,
 *   whose arrival is what makes it a database. Reads it back; if that fails, removes the files it made.
 */
fn create(db: &Path, items: &Batch, seams: &mut Seams) -> std::result::Result<Trusted, Stopped> {
    fs::create_dir_all(db).context("Couldn't create Obsidian's settings folder.")?;
    (seams.before_lock)(db);
    let started = Instant::now();
    let lock = lock(db, items.open)?;
    // Looked at again under the lock: a database that appeared meanwhile isn't new, and isn't touched.
    let mut entries = fs::read_dir(db).context("Couldn't read Obsidian's settings folder.")?;
    if entries.any(|entry| entry.map_or(true, |entry| entry.file_name() != "LOCK")) {
        return Err(changed());
    }

    let version = Op::Put(b"VERSION".to_vec(), b"1".to_vec());
    let mut batch = WriteBatch { sequence: 1, ops: [vec![version], items.ops()].concat() };
    let mut record = leveldb::log_record(0, &batch.encode());
    wipe_ops(&mut batch.ops);
    let (log, manifest, staged) = (leveldb::log_name(FIRST_LOG), leveldb::manifest_name(1), "000001.dbtmp");
    let mut write_new = |name: &str, bytes: &[u8]| File::create(db.join(name)).and_then(|mut file| (seams.write)(&mut file, bytes));
    let written = write_new(&log, &record);
    record.zeroize();
    let checked = written
        .and_then(|()| write_new(&manifest, &leveldb::new_manifest()))
        // As LevelDB's SetCurrentFile: written under a temporary name, then renamed.
        .and_then(|()| write_new(staged, format!("{manifest}\n").as_bytes()))
        .and_then(|()| fs::rename(db.join(staged), db.join("CURRENT")))
        .context("Couldn't write Obsidian's settings.")
        .and_then(|()| OnDisk::check_values(db, items));

    if let Err(failure) = checked {
        // Only files this run made: the folder held nothing else.
        for name in ["CURRENT", staged, &manifest, &log] {
            match fs::remove_file(db.join(name)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    return Err(both(format!("Setup couldn't remove the Obsidian settings it had started to make in {}.", db.display()), &failure, e).into());
                }
                _ => {}
            }
        }
        return Err(failure.into());
    }
    let locked_for = started.elapsed();
    drop(lock);
    Ok(Trusted::Created { locked_for })
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::rc::Rc;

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

    /** The names in `dir`, LOCK included. */
    fn names(dir: &Path) -> Vec<String> {
        fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect()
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

    /** Appends a valid batch setting `key` to `value` to the log `name`, as another writer would. */
    fn append_foreign(db: &Path, name: &str, sequence: u64, key: &str) {
        let path = db.join(name);
        let mut log = fs::read(&path).unwrap();
        let batch = WriteBatch { sequence, ops: vec![Op::Put(key.as_bytes().to_vec(), b"\x01x".to_vec())] };
        let bytes = leveldb::log_record(log.len() as u64, &batch.encode());
        log.extend_from_slice(&bytes);
        fs::write(&path, log).unwrap();
    }

    /** A database made by setup for VAULT, in a fresh `%APPDATA%`. */
    fn made(name: &str) -> AppData {
        let appdata = AppData::new(name);
        turn_on_plugins(&appdata.0, VAULT).unwrap();
        appdata
    }

    /** The real write, for seams that do something around it. */
    fn real_write(file: &mut File, bytes: &[u8]) -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()
    }

    #[test]
    fn the_key_is_chromiums_for_obsidians_origin() {
        assert_eq!(storage_key(VAULT), b"_app://obsidian.md\x00\x01enable-plugin-0123456789abcdef");
        assert_eq!(local_storage_key(MARKER), b"_app://obsidian.md\x00\x01oxidian-setup-backup");
    }

    #[test]
    fn the_marker_goes_in_the_answers_batch_and_only_when_a_copy_was_made() {
        // Kills: the marker left out of add's batch (Oxidian would never remove the copy, or would have to go
        // by something weaker), or written in a batch of its own, or by create (a copy left from an earlier
        // run may be all that's left of a database Chromium emptied).
        let appdata = AppData::new("marker");
        let db = appdata.db();
        let marker = local_storage_key(MARKER);
        turn_on_plugins(&appdata.0, VAULT).unwrap();
        assert_eq!(logged(&db, &marker), None, "a new database: nothing copied, no marker");

        let before = SystemTime::now();
        turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap();
        let log = fs::read(db.join("000003.log")).unwrap();
        let last = WriteBatch::decode(leveldb::read_log(&log).unwrap().last().unwrap()).unwrap();
        assert_eq!(last.ops.len(), 2, "one batch: the answer and the marker");
        assert_eq!(last.ops[0], Op::Put(storage_key(OTHER_VAULT), TRUE.to_vec()));
        let Op::Put(key, value) = &last.ops[1] else { panic!("a put") };
        assert_eq!(key, &marker);
        assert_eq!(value[0], 1, "Latin-1");
        let millis: u128 = std::str::from_utf8(&value[1..]).unwrap().parse().unwrap();
        let at = SystemTime::UNIX_EPOCH + Duration::from_millis(millis as u64);
        assert!(at.duration_since(before - Duration::from_secs(1)).is_ok() && SystemTime::now().duration_since(at).is_ok(), "the copy's time");
    }

    #[test]
    fn a_copy_already_there_is_kept_and_vouched_for_by_nothing() {
        // Kills: an earlier copy replaced by a new one; the marker written though the copy was kept. The case:
        // run 1 copies the database (A) and writes its marker; Obsidian then can't get the lock in time and
        // Chromium empties the database, marker and all; run 2, for another vault, adds to the new database. A
        // may be all that's left of the person's settings, so it stays as it was, and nothing in the new
        // database tells Oxidian to remove it.
        let appdata = made("kept");
        let db = appdata.db();
        turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap();
        let copy = db.with_file_name(BACKUP);
        let copy_a = files(&copy);
        assert!(logged(&db, &local_storage_key(MARKER)).is_some(), "run 1 marked its copy");

        // Chromium empties the database and starts a new one (setup's create stands in for it: no marker, no copy).
        fs::remove_dir_all(&db).unwrap();
        assert!(matches!(turn_on_plugins(&appdata.0, "bbbbbbbbbbbbbbbb").unwrap(), Trusted::Created { .. }));
        // The premise that makes a replaced copy visible: the new database isn't A's bytes.
        assert_ne!(files(&db), copy_a, "the emptied-and-new database differs from what A holds");

        let third_vault = "aaaaaaaaaaaaaaaa";
        let Trusted::Added { backup, .. } = turn_on_plugins(&appdata.0, third_vault).unwrap() else { panic!("the new database exists") };
        assert_eq!(backup, copy, "the copy it reports is the earlier one");
        assert_eq!(files(&copy), copy_a, "run 1's copy byte for byte");
        assert_eq!(logged(&db, &local_storage_key(MARKER)), None, "no marker vouches for a copy this run didn't make");
        assert_eq!(trust_value(&db, third_vault), Some(TRUE.to_vec()), "the answer is written all the same");
    }

    /**
     * The plugin removes setup's copy by its folder's name and reads setup's marker by its item's name
     * (plugin/src/features/sync/setup-backup.ts): copies of `BACKUP` and `MARKER` here. Read from the
     * plugin's source, so a rename on either side fails here until the other follows.
     */
    #[test]
    fn the_names_are_the_plugins() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../plugin/src/features/sync/setup-backup.ts")).unwrap();
        for (name, value) in [("BACKUP", BACKUP), ("MARKER", MARKER)] {
            assert!(source.contains(&format!("const {name} = '{value}'")), "setup-backup.ts doesn't say {name} = '{value}'");
        }
    }

    #[test]
    fn a_new_database_holds_the_answer_and_a_later_run_adds_to_it() {
        let appdata = AppData::new("new");
        assert!(matches!(turn_on_plugins(&appdata.0, VAULT).unwrap(), Trusted::Created { .. }));

        let db = appdata.db();
        let made = files(&db);
        assert_eq!(made.keys().collect::<Vec<_>>(), ["000003.log", "CURRENT", "MANIFEST-000001"]);
        let batch = WriteBatch::decode(&leveldb::read_log(&made["000003.log"]).unwrap()[0]).unwrap();
        assert_eq!(batch, WriteBatch { sequence: 1, ops: vec![Op::Put(b"VERSION".to_vec(), b"1".to_vec()), Op::Put(storage_key(VAULT), b"\x01true".to_vec())] });

        let Trusted::Added { backup, locked_for } = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap() else { panic!("a database exists now") };
        assert!(locked_for < Duration::from_millis(1000), "held the lock {locked_for:?}");
        assert_eq!(files(&backup), made, "the backup is the database from before");
        assert_eq!(trust_value(&db, VAULT), Some(TRUE.to_vec()));
        assert_eq!(trust_value(&db, OTHER_VAULT), Some(TRUE.to_vec()));
        let after = files(&db);
        let log = leveldb::read_log(&after["000003.log"]).unwrap();
        assert_eq!(WriteBatch::decode(&log[1]).unwrap().sequence, 3, "numbered after VERSION (1) and the first key (2)");
        assert!(after["000003.log"].starts_with(&made["000003.log"]), "appended, nothing before it changed");
        assert_eq!(after["MANIFEST-000001"], made["MANIFEST-000001"]);

        // A third run keeps the second run's copy as it is (see a_copy_already_there_is_kept_and_vouched_for_by_nothing).
        turn_on_plugins(&appdata.0, VAULT).unwrap();
        assert_eq!(files(&backup), made);
        assert!(!backup.with_file_name(format!("{BACKUP}.new")).exists());
    }

    #[test]
    fn nothing_is_written_while_obsidian_holds_the_database() {
        let appdata = made("open");
        let db = appdata.db();
        let before = files(&db);

        // Obsidian's lock, as Chromium takes it: LockFileEx, exclusive, every byte.
        let obsidian = File::options().read(true).write(true).open(db.join("LOCK")).unwrap();
        obsidian.try_lock().unwrap();
        let refused = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string();
        assert!(refused.contains("still open"), "{refused}");
        assert_eq!(files(&db), before);
        assert!(!db.with_file_name(BACKUP).exists(), "refused before any copy");

        drop(obsidian);
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_ok(), "closed, it works");
    }

    /*
        ──────────────────────────────
            The safety net, broken on purpose
        ──────────────────────────────
        Each test breaks one step through `Seams` and names the mutant of `add`/`create` it kills.
    */

    #[test]
    fn a_failed_or_wrong_write_leaves_the_log_exactly_as_it_was() {
        // Kills: the undo removed; the undo cutting to 0 (or any other length); check_appended skipped (the
        // third case reads back as a clean log with the key "true", so only the byte check sees it).
        let cases: [(&str, WriteStep); 3] = [
            (
                "a wrong byte",
                Box::new(|file, bytes| {
                    let mut wrong = bytes.to_vec();
                    wrong[bytes.len() - 1] ^= 1;
                    real_write(file, &wrong)
                }),
            ),
            (
                "a flush that fails",
                Box::new(|file, bytes| {
                    file.write_all(bytes)?;
                    Err(std::io::Error::other("the disk said no"))
                }),
            ),
            (
                "one record too many",
                Box::new(|file, bytes| {
                    real_write(file, bytes)?;
                    let extra = WriteBatch { sequence: 99, ops: vec![Op::Put(b"other".to_vec(), b"\x01x".to_vec())] }.encode();
                    let at = file.metadata()?.len();
                    real_write(file, &leveldb::log_record(at, &extra))
                }),
            ),
        ];
        for (name, write) in cases {
            let appdata = made(name.split(' ').next_back().unwrap());
            let db = appdata.db();
            let before = files(&db);
            let mut seams = Seams { write, ..Seams::default() };
            assert!(turn_on_plugins_with(&appdata.0, OTHER_VAULT, &mut seams).is_err(), "{name}");
            assert_eq!(files(&db), before, "{name}: the log is exactly as before");
            assert_eq!(trust_value(&db, OTHER_VAULT), None, "{name}");
        }
    }

    #[test]
    fn the_lock_is_held_while_writing() {
        // Kills: the lock let go right after it's taken (in add, and in create).
        let appdata = AppData::new("held");
        let lock_file = appdata.db().join("LOCK");
        let held = Rc::new(RefCell::new(Vec::new()));
        let seen = held.clone();
        let write: WriteStep = Box::new(move |file, bytes| {
            let lock = File::options().read(true).write(true).open(&lock_file)?;
            seen.borrow_mut().push(matches!(lock.try_lock(), Err(std::fs::TryLockError::WouldBlock)));
            real_write(file, bytes)
        });
        let mut seams = Seams { write, ..Seams::default() };
        turn_on_plugins_with(&appdata.0, VAULT, &mut seams).unwrap();
        turn_on_plugins_with(&appdata.0, OTHER_VAULT, &mut seams).unwrap();
        // create writes three files, add one.
        assert_eq!(*held.borrow(), [true; 4], "a second handle couldn't take LOCK during any write");
    }

    #[test]
    fn a_log_that_grew_under_the_lock_is_left_alone() {
        // Kills: the length check before appending removed (the undo would then cut the other writer's batch).
        let appdata = made("grew");
        let db = appdata.db();
        let mut seams = Seams { after_read: Box::new(|db| append_foreign(db, "000003.log", 50, "theirs")), ..Seams::default() };
        let refused = turn_on_plugins_with(&appdata.0, OTHER_VAULT, &mut seams).unwrap_err().to_string();
        assert!(refused.contains("changed"), "{refused}");
        assert_eq!(logged(&db, b"theirs"), Some(b"\x01x".to_vec()), "the other writer's batch is kept");
        assert_eq!(trust_value(&db, OTHER_VAULT), None);
    }

    #[test]
    fn a_database_that_changed_after_the_copy_is_left_alone() {
        // Kills: the comparison under the lock with what was read before the copy removed. The second case is
        // the one only it sees: a newer live log, so the planned log is no longer the one to add to (the length
        // check, which also sees the first case, looks at the planned log alone).
        /** A case's name and the change it makes between the copy and the lock. */
        type Case = (&'static str, fn(&Path));
        let cases: [Case; 2] = [
            ("the log grew", |db| append_foreign(db, "000003.log", 50, "theirs")),
            ("a newer log appeared", |db| {
                fs::write(db.join("000004.log"), b"").unwrap();
                append_foreign(db, "000004.log", 50, "theirs");
            }),
        ];
        for (name, change) in cases {
            let appdata = made(&name.replace(' ', "-"));
            let db = appdata.db();
            let planned_log = fs::read(db.join("000003.log")).unwrap();
            let mut seams = Seams { before_lock: Box::new(change), ..Seams::default() };
            let refused = turn_on_plugins_with(&appdata.0, OTHER_VAULT, &mut seams).unwrap_err().to_string();
            assert!(refused.contains("changed"), "{name}: {refused}");
            assert_eq!(logged(&db, b"theirs"), Some(b"\x01x".to_vec()), "{name}");
            assert_eq!(trust_value(&db, OTHER_VAULT), None, "{name}: nothing written over a database the copy doesn't match");
            if name == "a newer log appeared" {
                assert_eq!(fs::read(db.join("000003.log")).unwrap(), planned_log, "{name}: the planned log untouched");
            }
        }
    }

    #[test]
    fn a_failed_undo_says_so_names_the_copy_and_keeps_the_first_cause() {
        // Kills: a failed undo returning only its own error, or only the first one.
        let appdata = made("undo");
        let db = appdata.db();
        let log = db.join("000003.log");
        let mut seams = Seams {
            write: Box::new(move |file, bytes| {
                real_write(file, &bytes[..bytes.len() - 1])?;
                // Swapped for a read-only handle, so cutting the log back fails.
                *file = File::open(&log)?;
                Ok(())
            }),
            ..Seams::default()
        };
        let failure = turn_on_plugins_with(&appdata.0, OTHER_VAULT, &mut seams).unwrap_err().to_string();
        assert!(failure.contains("couldn't undo"), "{failure}");
        assert!(failure.contains(&db.with_file_name(BACKUP).display().to_string()), "names the copy: {failure}");
        assert!(failure.contains("didn't read back as written"), "keeps the first cause: {failure}");
    }

    #[test]
    fn a_new_database_that_fails_is_taken_back_to_only_a_lock() {
        // Kills: create's undo removed; create's read-back removed (the second case writes a log that doesn't
        // read back, and only the read-back sees it).
        let calls = Rc::new(RefCell::new(0));
        let count = calls.clone();
        let cases: [(&str, WriteStep); 2] = [
            (
                "the MANIFEST can't be written",
                Box::new(move |file, bytes| {
                    *count.borrow_mut() += 1;
                    if *count.borrow() == 2 { Err(std::io::Error::other("the disk said no")) } else { real_write(file, bytes) }
                }),
            ),
            (
                "the log doesn't read back",
                Box::new(|file, bytes| {
                    let mut wrong = bytes.to_vec();
                    // Only the log (88 bytes; the MANIFEST is 41): a payload byte its checksum covers.
                    if bytes.len() > 80 {
                        wrong[40] ^= 1;
                    }
                    real_write(file, &wrong)
                }),
            ),
        ];
        for (name, write) in cases {
            let appdata = AppData::new(&name.replace(' ', "-").replace('\'', ""));
            let mut seams = Seams { write, ..Seams::default() };
            assert!(turn_on_plugins_with(&appdata.0, VAULT, &mut seams).is_err(), "{name}");
            assert_eq!(names(&appdata.db()), ["LOCK"], "{name}");
        }
    }

    #[test]
    fn a_new_database_that_cant_be_taken_back_says_so_and_keeps_the_first_cause() {
        // Kills: create's failed undo returning only its own error.
        use std::os::windows::fs::OpenOptionsExt;
        let appdata = AppData::new("cantremove");
        let log = appdata.db().join("000003.log");
        let holder = Rc::new(RefCell::new(None));
        let held = holder.clone();
        let mut seams = Seams {
            write: Box::new(move |file, bytes| {
                // From the second write (the MANIFEST; the log's own handle is closed by then), the log is held
                // open sharing nothing: the read-back can't read it, and the undo can't remove it.
                if bytes.len() < 80 && held.borrow().is_none() {
                    *held.borrow_mut() = Some(File::options().read(true).share_mode(0).open(&log)?);
                }
                real_write(file, bytes)
            }),
            ..Seams::default()
        };
        let failure = turn_on_plugins_with(&appdata.0, VAULT, &mut seams).unwrap_err().to_string();
        holder.borrow_mut().take();
        assert!(failure.contains("couldn't remove the Obsidian settings it had started to make"), "{failure}");
        assert!(failure.contains("Couldn't read Obsidian's settings"), "keeps the first cause: {failure}");
    }

    #[test]
    fn a_database_that_appears_before_the_lock_is_left_alone() {
        // Kills: create's second look under the lock removed.
        let appdata = AppData::new("appears");
        let mut seams = Seams { before_lock: Box::new(|db| fs::write(db.join("CURRENT"), b"MANIFEST-000009\n").unwrap()), ..Seams::default() };
        let refused = turn_on_plugins_with(&appdata.0, VAULT, &mut seams).unwrap_err().to_string();
        assert!(refused.contains("changed"), "{refused}");
        assert_eq!(files(&appdata.db()), BTreeMap::from([("CURRENT".to_string(), b"MANIFEST-000009\n".to_vec())]));
    }

    #[test]
    fn a_failed_copy_leaves_no_half_copy_and_writes_nothing() {
        // Kills: the half-made copy left in place when copying fails.
        use std::os::windows::fs::OpenOptionsExt;
        let appdata = made("copy");
        let db = appdata.db();
        fs::write(db.join("000100.ldb"), b"a table").unwrap();
        let before = files(&db);
        // Held open sharing nothing, so copying it fails (after the files before it in the folder were copied).
        let held = File::options().read(true).share_mode(0).open(db.join("000100.ldb")).unwrap();
        let failure = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string();
        drop(held);
        assert!(failure.contains("Couldn't make a copy"), "{failure}");
        assert!(!db.with_file_name(format!("{BACKUP}.new")).exists(), "no half copy");
        assert!(!db.with_file_name(BACKUP).exists());
        assert_eq!(files(&db), before, "nothing written");
    }

    #[test]
    fn a_copy_older_than_30_days_goes_at_the_start_of_a_run() {
        let appdata = made("old");
        turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap();
        let storage = appdata.0.join("obsidian").join("Local Storage");
        let backup = appdata.db().with_file_name(BACKUP);
        let staged = appdata.db().with_file_name(format!("{BACKUP}.new"));
        fs::create_dir(&staged).unwrap();

        let now = SystemTime::now();
        assert!(!remove_old_backup(&appdata.0, now).unwrap());
        assert!(backup.exists(), "a fresh copy stays");
        assert!(!staged.exists(), "a half-made copy always goes");
        assert!(!remove_old_backup(&appdata.0, now - Duration::from_secs(86_400)).unwrap(), "a copy dated after `now` stays");
        assert!(!remove_old_backup(&appdata.0, now + Duration::from_secs(29 * 86_400)).unwrap());
        assert!(remove_old_backup(&appdata.0, now + Duration::from_secs(31 * 86_400)).unwrap());
        assert!(!backup.exists());
        assert!(storage.join("leveldb").join("CURRENT").exists(), "the database itself is never touched");
        assert!(!remove_old_backup(&appdata.0, now).unwrap(), "nothing to remove");
        assert!(!remove_old_backup(&AppData::new("none").0, now).unwrap(), "no Obsidian at all");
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

        // Newer Chromium's SQLite store (a file), and a rebuild Chromium didn't finish (a folder).
        for (path, said) in [("LocalStorage", "newer form"), ("Local Storage/leveldb__tmp_for_rebuild", "rebuilt")] {
            let path = appdata.0.join("obsidian").join(path);
            if said == "rebuilt" { fs::create_dir_all(&path).unwrap() } else { fs::write(&path, b"SQLite format 3\0").unwrap() }
            let refused = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string();
            assert!(refused.contains(said), "{refused}");
            assert_eq!(files(&db), good);
            if said == "rebuilt" { fs::remove_dir_all(&path).unwrap() } else { fs::remove_file(&path).unwrap() }
        }
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_ok(), "restored, it works");
    }

    #[test]
    fn a_folder_holding_only_a_lock_is_a_new_database() {
        let appdata = AppData::new("lockonly");
        fs::create_dir_all(appdata.db()).unwrap();
        fs::write(appdata.db().join("LOCK"), b"").unwrap();
        assert!(matches!(turn_on_plugins(&appdata.0, VAULT).unwrap(), Trusted::Created { .. }));
        assert_eq!(trust_value(&appdata.db(), VAULT), Some(TRUE.to_vec()));
    }

    #[test]
    fn a_database_chromium_has_compacted_is_added_to_at_its_live_log() {
        // The shape every used database reaches (the owner's own: log 45, three tables), and every database
        // once Chromium stops reusing logs: CURRENT names a later MANIFEST whose log number is past 0, tables
        // beside it, an older MANIFEST and an older log left over. Only the live log changes.
        let appdata = AppData::new("compacted");
        let db = appdata.db();
        fs::create_dir_all(&db).unwrap();
        let mut edit = vec![1, 26];
        edit.extend_from_slice(leveldb::BYTEWISE_COMPARATOR.as_bytes());
        // log 7, next file 9, last sequence 40, then table 6 at level 0 (size 5, two internal keys).
        edit.extend_from_slice(&[2, 7, 3, 9, 4, 40, 7, 0, 6, 5, 9]);
        edit.extend_from_slice(b"a\x01\x01\x00\x00\x00\x00\x00\x00");
        edit.push(9);
        edit.extend_from_slice(b"z\x01\x28\x00\x00\x00\x00\x00\x00");
        let live = leveldb::log_record(0, &WriteBatch { sequence: 41, ops: vec![Op::Put(b"a".to_vec(), b"1".to_vec()), Op::Put(b"b".to_vec(), b"2".to_vec())] }.encode());
        let stale = leveldb::log_record(0, &WriteBatch { sequence: 30, ops: vec![Op::Put(b"c".to_vec(), b"3".to_vec())] }.encode());
        for (name, bytes) in [
            ("CURRENT", &b"MANIFEST-000005\n"[..]),
            ("MANIFEST-000005", &leveldb::log_record(0, &edit)),
            ("MANIFEST-000001", &leveldb::new_manifest()),
            ("000004.log", &stale),
            ("000006.ldb", b"a table setup never reads"),
            ("000007.log", &live),
        ] {
            fs::write(db.join(name), bytes).unwrap();
        }
        let before = files(&db);

        assert!(matches!(turn_on_plugins(&appdata.0, VAULT).unwrap(), Trusted::Added { .. }));
        let after = files(&db);
        for (name, bytes) in &before {
            if name != "000007.log" {
                assert_eq!(&after[name], bytes, "{name} untouched");
            }
        }
        let batches = leveldb::read_log(&after["000007.log"]).unwrap();
        assert_eq!(WriteBatch::decode(batches.last().unwrap()).unwrap().sequence, 43, "past the live log's 41 and 42");
        assert_eq!(trust_value(&db, VAULT), Some(TRUE.to_vec()));

        // Without the live log (the MANIFEST says 7, only 4 is there): refused, nothing copied or changed.
        fs::remove_file(db.join("000007.log")).unwrap();
        fs::remove_dir_all(db.with_file_name(BACKUP)).unwrap();
        let state = files(&db);
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).is_err());
        assert_eq!(files(&db), state);
        assert!(!db.with_file_name(BACKUP).exists());
    }

    /** A database's name and its files (name, bytes): CURRENT, its MANIFEST and its log. */
    type Fixture<const FILES: usize> = (&'static str, [(&'static str, &'static [u8]); FILES]);

    /**
     * Databases exactly as Chromium left them, from Windows Sandbox (2026-12-12), each after Obsidian stored
     * `language` = "de" and a marker holding a ✓ (which Chromium keeps as UTF-16):
     * - Obsidian 1.7.6 (Electron 32.2.3, Chromium 128) on its first start made its own database;
     * - Obsidian 1.15.1 (Electron 43.8.9, Chromium 150) started on one setup had made, and added to it.
     */
    const CHROMIUM: [Fixture<3>; 2] = [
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

            let Trusted::Added { backup, .. } = turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap() else { panic!("{name}: a database exists") };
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
    fn a_database_chromium_compacted_takes_the_answer_at_its_live_log() {
        // Chromium 150's own, from Windows Sandbox (2026-12-12): after a 70 000-character value outgrew its
        // 64 KiB write buffer, the next start moved log 3 into table 000003.ldb, started log 4 and added to the
        // MANIFEST. "compacted" is that, as copied (in the Sandbox setup then added a vault to it, and Obsidian
        // opened that vault without asking); "big-log" is the same database later, setup's batch in log 4
        // followed by a second 70 000-character value over three blocks.
        let fixtures: [Fixture<4>; 2] = [
            (
                "compacted",
                [
                    ("CURRENT", include_bytes!("../tests/fixtures/local-storage-chromium-150-compacted/CURRENT")),
                    ("MANIFEST-000001", include_bytes!("../tests/fixtures/local-storage-chromium-150-compacted/MANIFEST-000001")),
                    ("000003.ldb", include_bytes!("../tests/fixtures/local-storage-chromium-150-compacted/000003.ldb")),
                    ("000004.log", include_bytes!("../tests/fixtures/local-storage-chromium-150-compacted/000004.log")),
                ],
            ),
            (
                "big-log",
                [
                    ("CURRENT", include_bytes!("../tests/fixtures/local-storage-chromium-150-big-log/CURRENT")),
                    ("MANIFEST-000001", include_bytes!("../tests/fixtures/local-storage-chromium-150-big-log/MANIFEST-000001")),
                    ("000003.ldb", include_bytes!("../tests/fixtures/local-storage-chromium-150-big-log/000003.ldb")),
                    ("000004.log", include_bytes!("../tests/fixtures/local-storage-chromium-150-big-log/000004.log")),
                ],
            ),
        ];
        for (name, fixture) in fixtures {
            let appdata = AppData::new(&format!("chromium-{name}"));
            let db = appdata.db();
            fs::create_dir_all(&db).unwrap();
            for (file, bytes) in fixture {
                fs::write(db.join(file), bytes).unwrap();
            }
            let before = files(&db);
            let on_disk = OnDisk::read(&db).unwrap();
            assert!(on_disk.manifest.log_number > 0, "{name}: Chromium moved its first log into a table");

            assert!(matches!(turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap(), Trusted::Added { .. }), "{name}");
            let after = files(&db);
            for file in ["CURRENT", "MANIFEST-000001", "000003.ldb"] {
                assert_eq!(after[file], before[file], "{name}: {file} untouched");
            }
            assert!(after["000004.log"].starts_with(&before["000004.log"]) && after["000004.log"].len() > before["000004.log"].len(), "{name}");
            assert_eq!(trust_value(&db, OTHER_VAULT), Some(TRUE.to_vec()), "{name}");
        }
    }

    /*
        ──────────────────────────────
            Several items in one batch
        ──────────────────────────────
    */

    /** @description A pairing's JSON for VAULT, with a name Blink keeps as UTF-16. */
    fn pairing() -> zeroize::Zeroizing<String> {
        let device = crate::vault_api::DeviceInfo { server: "https://s.example".into(), vault: "family".into(), person_id: "p1".into(), device_id: "d1".into() };
        crate::pairing::pairing_json(&device, &crate::device_keys::DeviceKeys::from_seed(&[9; 32]), "Łukasz-PC", &crate::pairing::JoinChoices::default())
    }

    /** @description The pairing's LevelDB key for a vault. */
    fn pairing_key(vault: &str) -> Vec<u8> {
        local_storage_key(&crate::pairing::item_name(vault))
    }

    #[test]
    fn the_pairing_the_answer_and_the_marker_go_in_one_batch() {
        // Kills: the pairing in a batch of its own; the marker left out when a pairing is in the batch; Latin-1
        // chosen for a pairing that needs UTF-16; the trust key written when it wasn't asked for.
        let appdata = made("onebatch");
        let db = appdata.db();
        let json = pairing();
        assert!(matches!(store(&appdata.0, OTHER_VAULT, &[Item::Pairing(&json), Item::Trust]).unwrap(), Trusted::Added { .. }));
        let log = fs::read(db.join("000003.log")).unwrap();
        let last = WriteBatch::decode(leveldb::read_log(&log).unwrap().last().unwrap()).unwrap();
        let keys: Vec<&[u8]> = last.ops.iter().map(|op| match op { Op::Put(key, _) => key.as_slice(), Op::Delete(key) => key.as_slice() }).collect();
        assert_eq!(keys, [pairing_key(OTHER_VAULT).as_slice(), storage_key(OTHER_VAULT).as_slice(), local_storage_key(MARKER).as_slice()], "one batch: pairing, answer, marker");
        let stored = logged(&db, &pairing_key(OTHER_VAULT)).unwrap();
        assert_eq!(stored[0], 0, "UTF-16 for a \"Ł\"");
        assert_eq!(crate::pairing::decode_blink_value(&stored).as_deref(), Some(json.as_str()));
        assert_eq!(trust_value(&db, OTHER_VAULT), Some(TRUE.to_vec()));

        // The box unticked: the pairing (and the marker of a new copy) only.
        let third = "aaaaaaaaaaaaaaaa";
        fs::remove_dir_all(db.with_file_name(BACKUP)).unwrap();
        store(&appdata.0, third, &[Item::Pairing(&json)]).unwrap();
        let log = fs::read(db.join("000003.log")).unwrap();
        let last = WriteBatch::decode(leveldb::read_log(&log).unwrap().last().unwrap()).unwrap();
        assert_eq!(last.ops.len(), 2, "pairing and marker");
        assert_eq!(trust_value(&db, third), None, "no answer to the trust question");
        assert!(logged(&db, &pairing_key(third)).is_some());
    }

    #[test]
    fn a_new_database_holds_the_pairing_and_reads_it_back() {
        let appdata = AppData::new("newpairing");
        let json = pairing();
        assert!(matches!(store(&appdata.0, VAULT, &[Item::Pairing(&json), Item::Trust]).unwrap(), Trusted::Created { .. }));
        let db = appdata.db();
        let batch = WriteBatch::decode(&leveldb::read_log(&fs::read(db.join("000003.log")).unwrap()).unwrap()[0]).unwrap();
        assert_eq!(batch.ops.len(), 3, "VERSION, the pairing, the answer; no marker for a database with nothing to copy");
        assert_eq!(crate::pairing::decode_blink_value(&logged(&db, &pairing_key(VAULT)).unwrap()).as_deref(), Some(json.as_str()));
        assert_eq!(trust_value(&db, VAULT), Some(TRUE.to_vec()));
    }

    #[test]
    fn a_failed_pairing_write_leaves_the_log_exactly_as_it_was() {
        // Kills: the undo or the read-back skipped for a batch carrying a pairing (a value spanning more bytes).
        let appdata = made("pairingundo");
        let db = appdata.db();
        let before = files(&db);
        let json = pairing();
        let mut seams = Seams {
            write: Box::new(|file, bytes| {
                let mut wrong = bytes.to_vec();
                wrong[bytes.len() / 2] ^= 1;
                real_write(file, &wrong)
            }),
            ..Seams::default()
        };
        let stopped = store_with(&appdata.0, OTHER_VAULT, &[Item::Pairing(&json), Item::Trust], &mut seams).unwrap_err();
        assert_eq!(stopped.why, Why::Other);
        assert_eq!(files(&db), before);
        assert_eq!(logged(&db, &pairing_key(OTHER_VAULT)), None);

        // And a new database that doesn't read back is taken back to only a lock.
        let fresh = AppData::new("pairingcreate");
        let mut seams = Seams {
            write: Box::new(|file, bytes| {
                let mut wrong = bytes.to_vec();
                if bytes.len() > 200 {
                    wrong[100] ^= 1;
                }
                real_write(file, &wrong)
            }),
            ..Seams::default()
        };
        assert!(store_with(&fresh.0, VAULT, &[Item::Pairing(&json)], &mut seams).is_err());
        assert_eq!(names(&fresh.db()), ["LOCK"]);
    }

    #[test]
    fn a_refusal_says_why_so_the_caller_can_wait_or_plan_again() {
        let appdata = made("why");
        let db = appdata.db();
        let json = pairing();
        let obsidian = File::options().read(true).write(true).open(db.join("LOCK")).unwrap();
        obsidian.try_lock().unwrap();
        let open = store(&appdata.0, OTHER_VAULT, &[Item::Pairing(&json)]).unwrap_err();
        assert_eq!(open.why, Why::ObsidianOpen);
        assert!(open.to_string().contains("this computer's key"), "{open}");
        assert!(turn_on_plugins(&appdata.0, OTHER_VAULT).unwrap_err().to_string().contains("turn on the vault's plugins"), "the trust answer's own words");
        drop(obsidian);

        let mut seams = Seams { before_lock: Box::new(|db| append_foreign(db, "000003.log", 50, "theirs")), ..Seams::default() };
        assert_eq!(store_with(&appdata.0, OTHER_VAULT, &[Item::Pairing(&json)], &mut seams).unwrap_err().why, Why::Changed);
        assert_eq!(logged(&db, &pairing_key(OTHER_VAULT)), None);
        assert!(store(&appdata.0, OTHER_VAULT, &[Item::Pairing(&json)]).is_ok(), "planned again, it works");
    }

    #[test]
    fn a_batch_of_nothing_or_two_pairings_is_refused() {
        let appdata = made("items");
        let before = files(&appdata.db());
        let json = pairing();
        for items in [&[][..], &[Item::Pairing(&json), Item::Pairing(&json)]] {
            assert_eq!(store(&appdata.0, OTHER_VAULT, items).unwrap_err().why, Why::Other);
        }
        assert_eq!(files(&appdata.db()), before);
        assert!(!appdata.db().with_file_name(BACKUP).exists());
    }

    #[test]
    fn the_preflight_writes_nothing_and_sees_what_store_would_refuse() {
        // Never started: nothing to read, and nothing is made.
        let none = AppData::new("preflightnone");
        assert!(preflight(&none.0, false).is_ok() && preflight(&none.0, true).is_ok());
        assert!(!none.0.join("obsidian").exists());

        let appdata = made("preflight");
        let db = appdata.db();
        let before = files(&db);
        assert!(preflight(&appdata.0, false).is_ok());
        assert!(preflight(&appdata.0, true).is_ok());
        assert_eq!(files(&db), before, "nothing written");
        assert!(!db.with_file_name(BACKUP).exists(), "nothing copied");

        // Obsidian open: the full check refuses (it can't take the lock); the light one reads CURRENT and the MANIFEST.
        let obsidian = File::options().read(true).write(true).open(db.join("LOCK")).unwrap();
        obsidian.try_lock().unwrap();
        assert_eq!(preflight(&appdata.0, false).unwrap_err().why, Why::ObsidianOpen);
        assert!(preflight(&appdata.0, true).is_ok());
        drop(obsidian);

        // A damaged log: only the full check reads the logs.
        let mut damaged = before["000003.log"].clone();
        damaged[10] ^= 0x40;
        fs::write(db.join("000003.log"), &damaged).unwrap();
        assert_eq!(preflight(&appdata.0, false).unwrap_err().why, Why::Other);
        assert!(preflight(&appdata.0, true).is_ok());
        fs::write(db.join("000003.log"), &before["000003.log"]).unwrap();

        // A CURRENT naming no MANIFEST, and the SQLite store: both refuse.
        fs::write(db.join("CURRENT"), b"MANIFEST-000009\n").unwrap();
        assert!(preflight(&appdata.0, true).is_err() && preflight(&appdata.0, false).is_err());
        fs::write(db.join("CURRENT"), &before["CURRENT"]).unwrap();
        fs::write(appdata.0.join("obsidian").join("LocalStorage"), b"SQLite format 3\0").unwrap();
        assert!(preflight(&appdata.0, true).unwrap_err().to_string().contains("newer form"));
        assert!(preflight(&appdata.0, false).is_err());
        fs::remove_file(appdata.0.join("obsidian").join("LocalStorage")).unwrap();
        assert_eq!(files(&db), before);
    }

    #[test]
    fn a_new_database_is_the_one_chromium_makes() {
        // Chromium 128 made its own database on Obsidian 1.7.6's first start: the same CURRENT and MANIFEST,
        // byte for byte, and its first log is number 3, as setup's is.
        let [(_, current), (_, manifest), (log, _)] = CHROMIUM[0].1;
        assert_eq!(current, b"MANIFEST-000001\n");
        assert_eq!(manifest, leveldb::new_manifest().as_slice());
        assert_eq!(log, leveldb::log_name(FIRST_LOG));

        // Chromium 150 read the database setup made for the vault 088221ec9713b551 and added after it: its
        // log starts with setup's 88 bytes. Setup makes those same bytes today.
        let appdata = AppData::new("same");
        turn_on_plugins(&appdata.0, "088221ec9713b551").unwrap();
        let chromium_150_log = CHROMIUM[1].1[2].1;
        assert_eq!(fs::read(appdata.db().join("000003.log")).unwrap(), chromium_150_log[..0x58]);
        assert_eq!(fs::read(appdata.db().join("MANIFEST-000001")).unwrap(), manifest);
        assert_eq!(fs::read(appdata.db().join("CURRENT")).unwrap(), current);
    }
}
