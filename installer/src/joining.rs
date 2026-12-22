/*
    ──────────────────────────────
       Joining before Obsidian opens
    ──────────────────────────────
    When the vault's server and the vault's own Oxidian are new enough and the person answered setup's questions,
    setup joins the vault itself: it claims the invite with a device key of its own, downloads the files this
    computer keeps, and stores the plugin's pairing in Obsidian's settings, so Oxidian starts already paired with
    the files in place (design setup-sync.md §4, steps 8-19, and resume flow R).

    → KEY: everything before the claim may fall back to today's flow (Oxidian joins on its first start, from the
      join file with the answers): an old server or plugin, no answers, Obsidian's settings or vault list in a shape
      setup can't add to, a journal it can't write, a claim refused without using the code. The person sees no
      error, only Oxidian joining later.
    → KEY: from the claim on the code may be used, so nothing falls back: a stop after it is RESUMABLE. The journal
      (journal.rs: the device key, the answers, how far it got) lets the same setup file finish the join later with
      the same device, never a second one, and says so in its message (a Cancel after the claim too). The journal
      ends only with the join done, with the code found used by a claim, with a resumed claim refused (the code
      wasn't used: today's flow from the folder written), or with the server removing this device (`REVOKED`).
    → KEY: Obsidian is closed whenever setup writes its settings or its vault list, a resumed join's last step too:
      Obsidian rewrites the list from memory when it quits, dropping an entry written while it ran.
    → KEY: the order is the design's: the vault folder before the claim (its join file holds the answers, for the
      fallback), the claim, the download (Obsidian may be open: the vault isn't listed yet), Obsidian closed, then ONE
      batch in Obsidian's settings (pairing, trust answer when ticked, the copy's marker), then the vault list under
      the id chosen before the claim, and only then the journal and the pending marker go.
    → KEY: Cancel during the download means Skip (the plugin fetches the rest): `Progress::take_cancel`. Cancel while
      Obsidian must close stops, resumable.
    → GOTCHA: every effect outside this process goes through `Effects`, so the flow is tested over each of §4's rows
      with a stand-in (tests below); the journal and the vault folder are real files in those tests.
*/

use std::path::{Path, PathBuf};

use serde_json::json;

use crate::device_keys::DeviceKeys;
use crate::failure::{Context, Failure, Result, fail};
use crate::join::JoinTarget;
use crate::join_choices::{Choices, FolderChoice};
use crate::journal::{self, ClaimNames, Held, Journal, Opened, State};
use crate::obsidian_step::Obsidian;
use crate::obsidian_version::Version;
use crate::pairing::JoinChoices;
use crate::places::Places;
use crate::plugin_trust::{Item, Stopped, Trusted, Why};
use crate::presync::{Ended, Report};
use crate::ui::{Step, StepState, Synced, Ui, count, size};
use crate::vault_api::{ApiError, ClaimRequest, Claimed, DeviceInfo, Health, PROTOCOL_VERSION};

/** The first server setup joins through (`SETUP_SYNC_SERVER` in packages/protocol/src/index.ts; a test reads it). */
pub const SETUP_SYNC_SERVER: &str = "0.1.33";

/** The first Oxidian that imports setup's file list (`SETUP_SYNC_PLUGIN`; a test reads it). */
pub const SETUP_SYNC_PLUGIN: &str = "0.2.1";

/** The vault's own copy of Oxidian's manifest, inside the vault. */
pub const OWN_MANIFEST: &str = ".obsidian/plugins/project-oxidian/manifest.json";

/** The join file, replaced after the claim (`JOIN_FILE`). */
const JOIN_FILE: &str = ".oxidian/join.json";

/** Left between the claim and the end (`SETUP_PENDING_FILE`; a test reads it): no code in it. */
pub const PENDING_FILE: &str = ".oxidian/setup-pending.json";

/** How often setup tries the batch in Obsidian's settings when it changed or was held meanwhile. */
const STORE_TRIES: u32 = 3;

/*
    ──────────────────────────────
         What the person reads
    ──────────────────────────────
*/

/** A second setup for the same link while the first still runs. */
pub const BUSY: &str = "Setup is already joining this vault in another window. Finish there, or close that window and run this setup file again.";

/** The server removed this computer from the vault after setup joined it. */
pub const REVOKED: &str = "This computer was removed from the vault meanwhile, so setup stopped.\n\nAsk the person who sent you the link to make a new one.";

/** The resumable ending every stop after the claim shares. */
const RUN_AGAIN: &str = "Run this setup file again to finish; nothing downloads twice.";

/** @description Cancel after the claim: this computer may be in the vault already, so the stop says how to finish. */
fn cancelled_after_claim(vault: &str) -> String {
    format!("Setup stopped before it finished joining \u{ab}{vault}\u{bb}, which may already count this computer as one of its devices. {RUN_AGAIN}")
}

/**
 * @description A stop after the claim, as the person reads it: Cancel becomes `cancelled_after_claim` (a silent
 *   Cancel would leave a used code and an unlisted vault with no word of how to finish); anything else is as it was.
 */
fn after_claim<T>(result: Result<T>, vault: &str) -> Result<T> {
    result.map_err(|failure| match failure {
        Failure::Cancelled => fail(cancelled_after_claim(vault)),
        failure => failure,
    })
}

/** @description No answer to the claim: it may have landed, so the same key tries again next run. */
fn no_answer(vault: &str, why: &dyn std::fmt::Display) -> String {
    format!("Setup asked the vault's server to add this computer to \u{ab}{vault}\u{bb}, but no answer came back ({why}). Run this setup file again to finish: it adds this computer only once.")
}

/** @description The batch in Obsidian's settings didn't go in (design §4, step 16). */
fn not_stored(vault: &str, why: &dyn std::fmt::Display) -> String {
    format!("Setup joined \u{ab}{vault}\u{bb} and downloaded its files, but couldn't save this computer's key in Obsidian's settings ({why}). {RUN_AGAIN}")
}

/** @description A resumed join's folder holds something that isn't setup's now: left alone, the join kept. */
fn not_setups(vault: &str, folder: &Path) -> String {
    format!(
        "Setup didn't finish joining \u{ab}{vault}\u{bb}, and the folder it was putting the vault in, {}, now holds other files, so setup left it alone. Move that folder away (or rename it), then run this setup file again.",
        folder.display()
    )
}

/**
 * @description A resumed claim refused with its folder gone. The code wasn't used and the journal is gone, so a new
 *   run starts afresh, unless the server no longer has the vault (404): then a new run can't help either.
 */
fn refused_and_gone(vault: &str, why: &ApiError) -> String {
    let gone = format!("Setup couldn't finish joining \u{ab}{vault}\u{bb}: the folder it was putting the vault in is gone.");
    if why.status() == Some(404) {
        format!("{gone} The vault's server no longer has this vault ({why}). Ask the person who sent you the link.")
    } else {
        format!("{gone} Run this setup file again: the link still works.")
    }
}

/** @description The vault list couldn't take the vault under setup's id (step 17). */
fn not_listed(vault: &str, why: &dyn std::fmt::Display) -> String {
    format!("Setup joined \u{ab}{vault}\u{bb} and saved this computer's key, but couldn't add the vault to Obsidian's list of vaults ({why}). {RUN_AGAIN}")
}

/*
    ──────────────────────────────
              Eligibility
    ──────────────────────────────
*/

/**
 * @description Whether setup may join the vault itself, from what it knows before downloading the ready vault
 *   (design §4, step 8): the switch, the server's version, and names to claim with.
 * @param presync - `Places::presync` (`OXIDIAN_SETUP_PRESYNC` isn't `0`)
 * @param health - the server's `/api/health`, None when it couldn't be read
 * @param kind - the code's kind (`JoinInfo::kind`)
 * @param claim - the names to claim with; None when the person gave no answers
 * @returns why not, for the log (the person sees nothing: Oxidian joins as before)
 */
pub fn eligible(presync: bool, health: Option<&Health>, kind: &str, claim: Option<&ClaimNames>) -> std::result::Result<(), String> {
    if !presync {
        return Err("OXIDIAN_SETUP_PRESYNC=0".into());
    }
    let Some(health) = health else { return Err("the server's version couldn't be read".into()) };
    let new_enough = Version::parse(&health.version).zip(Version::parse(SETUP_SYNC_SERVER)).is_some_and(|(server, first)| server >= first);
    if !new_enough || health.protocol != PROTOCOL_VERSION {
        return Err(format!("the server is {} (protocol {}), older than {SETUP_SYNC_SERVER}", health.version, health.protocol));
    }
    if kind != "person" && kind != "device" {
        return Err(format!("a {kind} code"));
    }
    let Some(claim) = claim else { return Err("no answers to join with".into()) };
    if kind == "person" && claim.person_name.is_none() {
        return Err("no name for the new person".into());
    }
    Ok(())
}

/**
 * @description The vault's own Oxidian version, when it is one that imports setup's file list (step 8).
 * @param manifest - the ready vault's `OWN_MANIFEST`, None when it has none
 * @returns the version (it is the `build` setup signs in with), or why not
 */
pub fn vault_plugin(manifest: Option<&[u8]>) -> std::result::Result<String, String> {
    let version = manifest
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
        .and_then(|json| json.get("version").and_then(|v| v.as_str()).map(str::to_string))
        .ok_or("the ready vault has no Oxidian version")?;
    let new_enough = Version::parse(&version).zip(Version::parse(SETUP_SYNC_PLUGIN)).is_some_and(|(plugin, first)| plugin >= first);
    if new_enough { Ok(version) } else { Err(format!("the vault's Oxidian is {version}, older than {SETUP_SYNC_PLUGIN}")) }
}

/**
 * @description The names a claim sends, from the person's answers; None when there are none, or no usable
 *   computer name.
 * @param computer - the name offered (this computer's), for a device name left empty
 */
pub fn claim_names(choices: Option<&Choices>, computer: &str) -> Option<ClaimNames> {
    let choices = choices?;
    let device_name = choices.device_name.clone().or_else(|| crate::join_choices::clean_name(computer))?;
    Some(ClaimNames { person_name: choices.person_name.clone(), device_name })
}

/*
    ──────────────────────────────
        What the flow acts on
    ──────────────────────────────
*/

/** How the "Files" step went, for the flow. */
pub enum Fetched {
    /** The download ran: to the end, Skip, a stall, or a refusal partway (`Report::ended`). */
    Ran { report: Report, clock_skew_ms: Option<i64> },
    /** Signing in or the vault's list failed: nothing came down. */
    NoList { error: ApiError, clock_skew_ms: Option<i64> },
    /** The list of files setup wrote couldn't be written (the vault's folder): what came down stays unlisted. */
    Failed(String),
}

/** The download's progress: (files done, files total, attachment bytes done, attachment bytes total). */
pub type OnProgress<'a> = &'a mut dyn FnMut(u64, u64, u64, u64);

/** What the "Files" step downloads for: the pairing, its key, and where. */
pub struct Download<'a> {
    pub device: &'a DeviceInfo,
    pub keys: DeviceKeys,
    /** The vault's own Oxidian version: the build setup signs in as. */
    pub build: &'a str,
    /** The vault's folder. */
    pub vault: &'a Path,
    /** The person's folder choices. */
    pub settings: &'a [FolderChoice],
}

/** Everything the join does outside this process; `RealEffects` is setup's, the tests have a stand-in. */
pub trait Effects: Sync {
    /** @description `plugin_trust::preflight`: Obsidian's settings are ones setup can add to. */
    fn preflight(&self) -> std::result::Result<(), Stopped>;
    /** @description `vault_api::claim`, with its retries. */
    fn claim(&self, target: &JoinTarget, request: &ClaimRequest) -> Claimed;
    /** @description Signs in, reads the vault's list and downloads what this computer keeps (`presync::download`). */
    fn files(&self, download: Download, progress: OnProgress, skip: &dyn Fn() -> bool) -> Fetched;
    /** @description `obsidian_step::ensure`: Obsidian installed and current (a resumed join checks it again). */
    fn obsidian(&self, ui: &dyn Ui) -> Result<Obsidian>;
    /** @description Whether Obsidian runs now. */
    fn obsidian_running(&self) -> bool;
    /** @description Close Obsidian (remembering the vaults it had open). */
    fn close_obsidian(&self);
    /** @description `plugin_trust::store`: the batch in Obsidian's settings. */
    fn store(&self, app_id: &str, items: &[Item]) -> std::result::Result<Trusted, Stopped>;
    /** @description `vault_list::register_as`: the vault in Obsidian's list under `app_id`. */
    fn register_as(&self, vault: &Path, app_id: &str) -> Result<()>;
    /** @description `vault_list::lists`: Obsidian's list holds `vault` under `app_id` now. */
    fn listed_as(&self, vault: &Path, app_id: &str) -> bool;
}

/** Setup's own effects: the vault's server, Obsidian's settings and vault list under `places`. */
pub struct RealEffects<'a> {
    pub places: &'a Places,
    /** Where Close Obsidian remembers the vaults it closed (marked open again in the list). */
    pub reopen: &'a crate::vault_list::Reopen,
}

impl Effects for RealEffects<'_> {
    fn preflight(&self) -> std::result::Result<(), Stopped> {
        crate::plugin_trust::preflight(&self.places.appdata, self.obsidian_running())
    }

    fn claim(&self, target: &JoinTarget, request: &ClaimRequest) -> Claimed {
        let quick = self.places.hooks.quick;
        crate::vault_api::claim(&target.server, &target.vault, request, &mut |wait| if !quick { std::thread::sleep(wait) })
    }

    fn files(&self, download: Download, progress: OnProgress, skip: &dyn Fn() -> bool) -> Fetched {
        use crate::vault_api::{VaultApi, system_clock_ms};
        let Download { device, keys, build, vault, settings } = download;
        let hooks = self.places.hooks.clone();
        let offset = hooks.clock_offset_ms;
        let api = VaultApi::with_clock(device.clone(), keys, build.to_string(), Box::new(move || system_clock_ms().saturating_add_signed(offset)));
        let listing = std::time::Instant::now();
        let snapshot = match api.snapshot() {
            Ok(snapshot) => snapshot,
            Err(error) => return Fetched::NoList { error, clock_skew_ms: api.clock_skew_ms() },
        };
        // Counts and times only: the log never holds a token, a code or a file's name.
        eprintln!("[oxidian-setup] files: signed in and read the list of {} files in {} ms", snapshot.files.len(), listing.elapsed().as_millis());
        let mut tuning = crate::presync::Tuning::default();
        if hooks.quick {
            (tuning.retry_base, tuning.stall) = (std::time::Duration::from_millis(5), std::time::Duration::from_secs(30));
        }
        let options = crate::presync::Options { vault, device, settings, now_ms: system_clock_ms(), free_bytes: None, tuning };
        let mut report = |done: u64, total: u64, bytes_done: u64, bytes_total: u64| {
            if hooks.exit_after_files.is_some_and(|after| done >= after) {
                eprintln!("[oxidian-setup] test: ends here, as a crash would, after {done} files");
                std::process::exit(3);
            }
            progress(done, total, bytes_done, bytes_total);
        };
        let skip_after = hooks.skip_after_files;
        let done = std::sync::atomic::AtomicU64::new(0);
        let mut counted = |files_done: u64, total: u64, bytes_done: u64, bytes_total: u64| {
            done.store(files_done, std::sync::atomic::Ordering::Relaxed);
            report(files_done, total, bytes_done, bytes_total);
        };
        let skip = || skip() || skip_after.is_some_and(|after| done.load(std::sync::atomic::Ordering::Relaxed) >= after);
        match crate::presync::download(&snapshot, &api, &options, &mut counted, &skip) {
            Ok(report) => Fetched::Ran { report, clock_skew_ms: api.clock_skew_ms() },
            Err(e) => Fetched::Failed(e.to_string()),
        }
    }

    fn obsidian(&self, ui: &dyn Ui) -> Result<Obsidian> {
        crate::obsidian_step::ensure(ui, self.places, &crate::http::agent(), self.reopen)
    }

    // → NOTE: untested here: a test sandbox never sees Obsidian running (places.rs), so the flow's tests answer this
    //   through their stand-in, and only a Windows Sandbox run grades the real check.
    fn obsidian_running(&self) -> bool {
        crate::obsidian_app::is_running(self.places)
    }

    fn close_obsidian(&self) {
        crate::obsidian_step::close_obsidian(self.places, self.reopen);
    }

    fn store(&self, app_id: &str, items: &[Item]) -> std::result::Result<Trusted, Stopped> {
        crate::plugin_trust::store(&self.places.appdata, app_id, items)
    }

    fn register_as(&self, vault: &Path, app_id: &str) -> Result<()> {
        crate::vault_list::register_as(&self.places.obsidian_json(), vault, app_id, &self.reopen.ids())
    }

    fn listed_as(&self, vault: &Path, app_id: &str) -> bool {
        crate::vault_list::lists(&self.places.obsidian_json(), vault, app_id)
    }
}

/*
    ──────────────────────────────
             The journal
    ──────────────────────────────
*/

/** What a link's journal says at the start of a run (design §4, step 2). */
pub enum Earlier {
    /** Another setup runs for this link now. */
    Busy,
    /** A join this link started earlier: resume it (flow R). */
    Resume(Held, Box<Journal>),
    /** None: this run holds the link's journal, empty. */
    Fresh(Held),
    /** The journal couldn't be opened or read: this run leaves joining to Oxidian. */
    Unavailable,
}

/** @description Opens the link's journal (`%LOCALAPPDATA%\Oxidian\setup`), as `Earlier` says. */
pub fn earlier(places: &Places, target: &JoinTarget) -> Earlier {
    match journal::open(&journal::folder(&places.local_appdata), &target.server, &target.vault, &target.code) {
        Ok(Opened::Busy) => Earlier::Busy,
        Ok(Opened::Held { held, journal: Some(journal) }) => Earlier::Resume(held, journal),
        Ok(Opened::Held { held, journal: None }) => Earlier::Fresh(held),
        Err(e) => {
            // REPORT: Oxidian then joins from the join file as before; only an earlier stopped join (rare) is lost.
            eprintln!("[oxidian-setup] joining as before: setup's notes about this link can't be used ({e})");
            Earlier::Unavailable
        }
    }
}

/** @description Lets a journal go: deletes it (and its lock file). Reported only: an old one goes at 30 days. */
pub fn forget(held: Held) {
    if let Err(e) = held.delete() {
        eprintln!("[oxidian-setup] {e}");
    }
}

/** @description Writes the journal; a failure after the claim is only reported (the key is what matters, and is in it from before). */
fn note(held: &Held, journal: &Journal) {
    if let Err(e) = held.write(journal) {
        // REPORT: a re-run then claims again with the key the journal holds, which the server answers with the same ids.
        eprintln!("[oxidian-setup] {e}");
    }
}

/*
    ──────────────────────────────
               The flow
    ──────────────────────────────
*/

/** What the fresh join starts from: what setup learned and was told before the long work. */
pub struct Start<'a> {
    pub target: &'a JoinTarget,
    /** The vault's name as the server sent it (the pending marker carries it). */
    pub vault_name: &'a str,
    /** The same, made dialog-safe (for messages). */
    pub vault_label: &'a str,
    /** The ready vault's zip. */
    pub ready_vault: &'a [u8],
    /** The folder offered and chosen, the parent it was chosen under, and the vault's folder name there. */
    pub chosen: &'a Path,
    pub parent: &'a Path,
    pub name: &'a str,
    /** The person ticked "turn on this vault's plugins". */
    pub trust: bool,
    pub choices: &'a Choices,
    pub claim: ClaimNames,
    /** The vault's own Oxidian version (`vault_plugin`): the build setup signs in as. */
    pub build: String,
}

/** How joining ended, when it didn't stop. */
#[derive(Debug)]
pub enum Joined {
    /** Joined: the pairing is in Obsidian's settings and the vault in its list under `app_id`. */
    Done {
        vault: PathBuf,
        app_id: String,
        /** How the vault's plugins were turned on with the pairing (for the log); None when the box was unticked. */
        plugins: Option<String>,
        synced: Synced,
    },
    /**
     * Nothing was claimed and setup turned back to today's flow: Oxidian joins on its first start. `written`: the
     * vault folder setup already wrote, with its join file (and why the answers couldn't go into it, if so).
     */
    AsBefore { written: Option<(PathBuf, Option<String>)> },
}

/**
 * @description Steps 9-19 of a fresh join: preflight, the vault folder, keys and journal, the claim, the download,
 *   Obsidian closed, the batch in its settings, the vault list. Obsidian is installed and current by now.
 * @param held - the link's journal, held (empty)
 * @throws `USED_LINK` (the code was used meanwhile), a resumable stop after the claim, `REVOKED`, Cancel
 */
pub fn join(ui: &dyn Ui, effects: &dyn Effects, places: &Places, held: Held, start: &Start) -> Result<Joined> {
    let progress = ui.progress();
    // Step 9: anything that would refuse the pairing later refuses it now, before the code is used.
    let app_id = match effects.preflight().map_err(|stopped| stopped.failure).and_then(|()| crate::vault_list::free_id(&places.obsidian_json())) {
        Ok(id) => id,
        Err(e) => {
            eprintln!("[oxidian-setup] joining as before: {e}");
            forget(held);
            ui.plan(start.vault_label, &Step::PLAIN);
            return Ok(Joined::AsBefore { written: None });
        }
    };

    // Step 10: the folder now, with the answers in its join file, so a fallback needs nothing more.
    progress.close_cancel()?;
    ui.step(Step::Join, StepState::Running);
    let vault = if crate::vault_files::is_free(start.chosen) { start.chosen.to_path_buf() } else { crate::vault_files::free_folder(start.parent, start.name) };
    let existed = vault.exists();
    progress.update(&format!("Writing the vault into {}", vault.display()), None);
    let answers_lost = crate::write_vault(start.ready_vault, &vault, Some(start.choices))?;
    let as_before = |held: Held| -> Result<Joined> {
        forget(held);
        ui.plan(start.vault_label, &Step::PLAIN);
        Ok(Joined::AsBefore { written: Some((vault.clone(), answers_lost.clone())) })
    };

    // Step 11: the key, and the journal before the code can be used.
    let keys = DeviceKeys::generate();
    let choices = JoinChoices { folders: start.choices.folders.clone(), quiet_days: start.choices.quiet_days };
    let target = start.target;
    let now = crate::vault_api::system_clock_ms();
    let mut journal = Journal::new(now, &target.server, &target.vault, &target.code, start.vault_name, &vault, &app_id, start.trust, start.claim.clone(), &choices, &keys);
    if let Err(e) = held.write(&journal) {
        eprintln!("[oxidian-setup] joining as before: {e}");
        return as_before(held);
    }

    // Step 12: the claim.
    progress.update("Adding this computer to the vault", None);
    match claim(effects, &journal, &keys) {
        Claimed::Joined(device) => claimed(&held, &mut journal, device),
        Claimed::InviteUsed => {
            forget(held);
            remove_written(&vault, existed);
            return Err(fail(crate::USED_LINK));
        }
        Claimed::Refused(e) => {
            // The code isn't used: a refused claim rolls back (people.ts `claim` is one transaction).
            eprintln!("[oxidian-setup] joining as before: the claim was refused ({e})");
            return as_before(held);
        }
        Claimed::NoAnswer(e) => return Err(fail(no_answer(start.vault_label, &e))),
    }
    ui.step(Step::Join, StepState::Done);
    after_claim(finish_join(ui, effects, held, journal, start.vault_label, &start.build), start.vault_label)
}

/**
 * @description Resume flow R: finishes a join an earlier run of this setup file started, with its key and answers,
 *   asking nothing again. Obsidian is installed and current by now.
 * @throws as `join`; `USED_LINK` when an earlier claim never landed and the code was used since
 */
pub fn resume(ui: &dyn Ui, effects: &dyn Effects, held: Held, journal: Journal) -> Result<(Obsidian, Joined)> {
    let vault_label = crate::join_server::label(&journal.vault_name, "Vault");
    eprintln!("[oxidian-setup] resuming a join from {:?}", journal.state);
    let listed = journal.state == State::Stored && effects.listed_as(&journal.folder, &journal.app_id);
    if !listed && !still_setups(&journal.folder, &journal) {
        // The journal stays: once the folder is emptied or moved, the same file finishes the join.
        return Err(fail(not_setups(&vault_label, &journal.folder)));
    }
    // From here every stop may leave a used code behind: `after_claim` says how to finish, Cancel included.
    let progress = ui.progress();
    progress.open_cancel();
    let obsidian = after_claim(effects.obsidian(ui), &vault_label)?;
    // Reports a Cancel given while Obsidian was checked, in the same step that refuses one from now on.
    after_claim(progress.close_cancel(), &vault_label)?;
    resume_join(ui, effects, held, journal, &vault_label).map(|joined| (obsidian, joined))
}

/**
 * @description Whether a resumed join may write into `folder`: it is missing or empty, or holds setup's own marks for
 *   THIS join (the pending marker or the seed naming its device, or the join file with its code). Anything else was
 *   put there since (the person reused the folder), and writing the vault list for it would take over its entry
 *   (`with_vault_as` drops an entry for the same folder).
 *   → GOTCHA: both device marks are short-lived: the marker goes at step 18 and the seed at the plugin's first
 *     start. So a join already `stored` and listed under its own id is its own whatever the folder holds (`resume`
 *     asks the list first), and the journal goes before the marker (`finish_join`), so a journal outlives it only
 *     when the run died between the two.
 */
fn still_setups(folder: &Path, journal: &Journal) -> bool {
    if crate::vault_files::is_free(folder) {
        return true;
    }
    let json = |file: &str| std::fs::read(folder.join(file)).ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    let server = journal.server.trim_end_matches('/');
    let this_device = |marks: &serde_json::Value| journal.device.as_ref().is_some_and(|device| marks["deviceId"] == device.device_id.as_str());
    let pending = json(PENDING_FILE).is_some_and(|p| p["server"].as_str().map(|s| s.trim_end_matches('/')) == Some(server) && p["vault"] == journal.vault.as_str() && this_device(&p));
    let seed = std::fs::read_to_string(folder.join(crate::presync::SEED_FILE))
        .ok()
        .and_then(|text| text.lines().next().and_then(|head| serde_json::from_str::<serde_json::Value>(head).ok()))
        .is_some_and(|head| this_device(&head));
    let join_file = json(JOIN_FILE).is_some_and(|j| j["code"] == journal.code.as_str() && j["vault"] == journal.vault.as_str());
    pending || seed || join_file
}

/** @description Resume flow R once Obsidian is checked: the claim again (`claiming`), then the rest. */
fn resume_join(ui: &dyn Ui, effects: &dyn Effects, held: Held, mut journal: Journal, vault_label: &str) -> Result<Joined> {
    let vault_label = vault_label.to_string();
    let build = std::fs::read(journal.folder.join(OWN_MANIFEST)).ok().and_then(|bytes| vault_plugin(Some(&bytes)).ok()).unwrap_or_default();
    if journal.state == State::Claiming {
        ui.step(Step::Join, StepState::Running);
        ui.progress().update("Adding this computer to the vault", None);
        let keys = journal.device_keys()?;
        match claim(effects, &journal, &keys) {
            Claimed::Joined(device) => claimed(&held, &mut journal, device),
            Claimed::InviteUsed => {
                forget(held);
                return Err(fail(crate::USED_LINK));
            }
            Claimed::Refused(e) => {
                eprintln!("[oxidian-setup] joining as before: the claim was refused ({e})");
                let folder = journal.folder.clone();
                forget(held);
                ui.plan(&vault_label, &[Step::Obsidian, Step::List]);
                return if folder.join(JOIN_FILE).exists() {
                    Ok(Joined::AsBefore { written: Some((folder, None)) })
                } else {
                    Err(fail(refused_and_gone(&vault_label, &e)))
                };
            }
            Claimed::NoAnswer(e) => return Err(fail(no_answer(&vault_label, &e))),
        }
    }
    // A join stored already shows neither Join nor Files (main.rs plans only what is left).
    if journal.state != State::Stored {
        ui.step(Step::Join, StepState::Done);
    }
    after_claim(finish_join(ui, effects, held, journal, &vault_label, &build), &vault_label)
}

/** @description The claim for the journal's join, with its key and names. */
fn claim(effects: &dyn Effects, journal: &Journal, keys: &DeviceKeys) -> Claimed {
    let public_key = keys.public_key();
    let request = ClaimRequest { code: &journal.code, person_name: journal.claim.person_name.as_deref(), device_name: &journal.claim.device_name, public_key: &public_key };
    let target = JoinTarget { server: journal.server.clone(), vault: journal.vault.clone(), code: journal.code.to_string() };
    effects.claim(&target, &request)
}

/**
 * @description Step 12a: the vault took this device. The journal holds its ids, and the join file (which holds the
 *   used code) becomes the pending marker, which tells a plugin started meanwhile to run setup again.
 */
fn claimed(held: &Held, journal: &mut Journal, device: DeviceInfo) {
    eprintln!("[oxidian-setup] joined: person={} device={}", device.person_id, device.device_id);
    journal.advance(State::Claimed, Some(device)).expect("claiming moves to claimed");
    note(held, journal);
    if let Err(e) = write_pending(&journal.folder, journal) {
        // REPORT: the plugin, once paired, removes a join file for its own vault (join-file.ts `planJoinFile`).
        eprintln!("[oxidian-setup] {e}");
    }
}

/** @description Writes `PENDING_FILE` (beside, then renamed) and removes the join file. */
fn write_pending(folder: &Path, journal: &Journal) -> Result<()> {
    let device = journal.device.as_ref().expect("claimed");
    // `deviceId` beyond the protocol's `SetupPending` (its parser ignores it): a resumed run knows its own marker by it.
    let text = json!({ "server": device.server, "vault": device.vault, "vaultName": journal.vault_name, "deviceId": device.device_id }).to_string();
    let file = folder.join(PENDING_FILE);
    std::fs::create_dir_all(file.parent().expect("in .oxidian")).context("Couldn't write setup's note in the vault.")?;
    let staged = file.with_extension("json.new");
    std::fs::write(&staged, text).and_then(|()| std::fs::rename(&staged, &file)).context("Couldn't write setup's note in the vault.")?;
    match std::fs::remove_file(folder.join(JOIN_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).context("Couldn't remove the vault's join file."),
        _ => Ok(()),
    }
}

/** @description Removes the folder setup just wrote (it was new or empty), as `write_vault` does when unpacking fails. */
fn remove_written(vault: &Path, existed: bool) {
    let cleaned = std::fs::remove_dir_all(vault).and_then(|()| if existed { std::fs::create_dir(vault) } else { Ok(()) });
    if let Err(e) = cleaned {
        // RECOVER: the used-link error is what the person sees; a folder left only costs a "2" next time.
        eprintln!("[oxidian-setup] couldn't clean up {}: {e}", vault.display());
    }
}

/** @description Steps 13-18 for a join claimed now or earlier (`claimed` or `stored`). */
fn finish_join(ui: &dyn Ui, effects: &dyn Effects, held: Held, mut journal: Journal, vault_label: &str, build: &str) -> Result<Joined> {
    let progress = ui.progress();
    let synced = if journal.state == State::Claimed {
        let synced = download(ui, effects, &journal, build)?;
        let Some(synced) = synced else {
            forget(held);
            return Err(fail(REVOKED));
        };

        // Step 14: Obsidian closed (Cancel now stops, resumable), then nothing may cut the rest.
        progress.open_cancel();
        crate::obsidian_step::wait_for_obsidian_to_close(ui, || effects.obsidian_running(), || effects.close_obsidian(), false)?;
        progress.close_cancel()?;

        // Step 16: one batch in Obsidian's settings.
        ui.step(Step::List, StepState::Running);
        progress.update("Saving this computer's key in Obsidian's settings", None);
        let trusted = store(ui, effects, &journal).map_err(|stopped| match stopped.failure {
            // Cancel on the close question: `after_claim` words it.
            Failure::Cancelled => Failure::Cancelled,
            failure => fail(not_stored(vault_label, &failure)),
        })?;
        journal.advance(State::Stored, None).expect("claimed moves to stored");
        note(&held, &journal);
        eprintln!("[oxidian-setup] stored the pairing: {trusted:?}");
        Some((synced, trusted))
    } else {
        // Stored by an earlier run: Obsidian, perhaps started since, must close before its list is written.
        progress.open_cancel();
        crate::obsidian_step::wait_for_obsidian_to_close(ui, || effects.obsidian_running(), || effects.close_obsidian(), false)?;
        progress.close_cancel()?;
        ui.step(Step::List, StepState::Running);
        None
    };

    // Step 17: the vault in Obsidian's list, under the id the pairing was stored for.
    progress.update(&format!("Adding {} to Obsidian's list of vaults", journal.folder.display()), None);
    effects.register_as(&journal.folder, &journal.app_id).map_err(|e| fail(not_listed(vault_label, &e)))?;
    ui.step(Step::List, StepState::Done);

    // Step 18: the journal first, so one left behind (a crash between) still finds the marker naming its device.
    let (vault, app_id, trust) = (journal.folder.clone(), journal.app_id.clone(), journal.trust);
    forget(held);
    match std::fs::remove_file(vault.join(PENDING_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => eprintln!("[oxidian-setup] couldn't remove setup's note in the vault: {e}"),
        _ => {}
    }

    let (synced, plugins) = match synced {
        Some((synced, trusted)) => (synced, trust.then(|| format!("{trusted:?}"))),
        // Stored by an earlier run, with the trust answer when ticked: what came down then isn't counted again.
        None => (Synced { files_total: None, files_here: 0, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms: None }, trust.then(|| "stored by an earlier run".to_string())),
    };
    Ok(Joined::Done { vault, app_id, plugins, synced })
}

/**
 * @description Step 13, the "Files" step: what this computer keeps comes down, with progress; Cancel means Skip.
 *   A folder that's gone (resume) is made again: the vault's list has Oxidian's own code too.
 * @returns what came down; None when the server removed this device (`revoked`)
 */
fn download(ui: &dyn Ui, effects: &dyn Effects, journal: &Journal, build: &str) -> Result<Option<Synced>> {
    let progress = ui.progress();
    let device = journal.device.as_ref().expect("claimed");
    let keys = journal.device_keys()?;
    std::fs::create_dir_all(&journal.folder).context(format!("Couldn't create the folder {}. {RUN_AGAIN}", journal.folder.display()))?;
    ui.step(Step::Files, StepState::Running);
    progress.update("Getting the vault's list of files", None);
    progress.open_cancel();
    let settings = journal.choices.to_choices().folders;
    let mut on_progress = |done: u64, total: u64, bytes_done: u64, bytes_total: u64| {
        let (text, fraction) = files_progress(done, total, bytes_done, bytes_total);
        progress.update(&text, fraction);
    };
    let skip = || progress.take_cancel();
    let fetched = effects.files(Download { device, keys, build, vault: &journal.folder, settings: &settings }, &mut on_progress, &skip);
    // A Cancel given as the download ended was meant for it too: a Skip, never a stop.
    progress.take_cancel();
    progress.close_cancel()?;

    let synced = match fetched {
        Fetched::Ran { report, clock_skew_ms } => {
            eprintln!("[oxidian-setup] files: {} of {} here, {:?}{}", report.files_done, report.files_total, report.ended, report.refusal.as_ref().map_or(String::new(), |r| format!(" ({} {:?})", r.status, r.code)));
            if report.ended == Ended::Refused && report.refusal.as_ref().is_some_and(|r| r.code.as_deref() == Some("revoked")) {
                return Ok(None);
            }
            // Files the plugin fetches because their names clash on this disk count as not here yet.
            let left = (report.case_clashes + report.lookalikes) as u64;
            Synced {
                files_total: Some(report.files_total + left),
                files_here: report.files_done,
                invalid_names: report.invalid_names,
                left_in_place: report.left_in_place,
                notes_only: report.notes_only,
                clock_skew_ms,
            }
        }
        Fetched::NoList { error, clock_skew_ms } => {
            eprintln!("[oxidian-setup] files: none ({error})");
            if error.is_code("revoked") {
                return Ok(None);
            }
            Synced { files_total: None, files_here: 0, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms }
        }
        Fetched::Failed(why) => {
            // REPORT: what came down without a line is the plugin's to settle; it fetches the rest.
            eprintln!("[oxidian-setup] files: stopped ({why})");
            Synced { files_total: None, files_here: 0, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms: None }
        }
    };
    ui.step(Step::Files, StepState::Done);
    Ok(Some(synced))
}

/**
 * @description What the "Files" step shows under its name: "1,234 of 5,678 files · 120 MB of 3.4 GB" (the step's
 *   name says what downloads, so the line doesn't repeat it), and
 *   how far along, counting a file and a MiB alike (notes count no bytes, as the plugin's own count does).
 */
pub fn files_progress(done: u64, total: u64, bytes_done: u64, bytes_total: u64) -> (String, Option<f64>) {
    let noun = if total == 1 { "file" } else { "files" };
    let mut text = format!("{} of {} {noun}", count(done), count(total));
    if bytes_total > 0 {
        text.push_str(&format!(" \u{b7} {} of {}", size(bytes_done), size(bytes_total)));
    }
    let mib = |bytes: u64| bytes as f64 / (1u64 << 20) as f64;
    let whole = total as f64 + mib(bytes_total);
    let fraction = (whole > 0.0).then(|| (done as f64 + mib(bytes_done)) / whole);
    (text, fraction)
}

/**
 * @description Step 16: the pairing (and the trust answer when ticked) in ONE batch in Obsidian's settings. Held by
 *   Obsidian: waits for it to close again; changed under setup: plans again; at most `STORE_TRIES` tries.
 * @throws `Stopped` with why, after the last try; Cancel on the close question (resumable)
 */
fn store(ui: &dyn Ui, effects: &dyn Effects, journal: &Journal) -> std::result::Result<Trusted, Stopped> {
    let device = journal.device.as_ref().expect("claimed");
    let keys = journal.device_keys().map_err(Stopped::from)?;
    let pairing = crate::pairing::pairing_json(device, &keys, &journal.claim.device_name, &journal.choices.to_choices());
    let mut items = vec![Item::Pairing(&pairing)];
    if journal.trust {
        items.push(Item::Trust);
    }
    let mut tries = 1;
    loop {
        match effects.store(&journal.app_id, &items) {
            Ok(trusted) => return Ok(trusted),
            Err(stopped) if tries < STORE_TRIES && stopped.why != Why::Other => {
                eprintln!("[oxidian-setup] Obsidian's settings, try {tries}: {stopped}");
                if stopped.why == Why::ObsidianOpen {
                    ui.progress().open_cancel();
                    let waited = crate::obsidian_step::wait_for_obsidian_to_close(ui, || effects.obsidian_running(), || effects.close_obsidian(), false);
                    let closed = ui.progress().close_cancel();
                    waited.and(closed).map_err(Stopped::from)?;
                }
            }
            Err(stopped) => return Err(stopped),
        }
        tries += 1;
    }
}

#[cfg(test)]
mod tests;
