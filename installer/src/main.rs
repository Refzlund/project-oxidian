/*
    ──────────────────────────────
        Oxidian setup for Windows
    ──────────────────────────────
    `Oxidian setup ~https~host~vault~code.exe`: joins a vault from a join link with no other step. It finds
    the link (its own file name), checks it with the vault's server, asks once (join this vault, into this
    folder? turn on its plugins?), asks a newcomer's few questions when the server offers them (their name,
    this computer's name, what it keeps of each folder: join_choices.rs), fetches the ready vault, installs
    Obsidian if missing or updates it if older than the newest (obsidian_step.rs), adds the vault to
    Obsidian's vault list, turns its plugins on when the person ticked that, and opens it.
    When the server and the vault's own Oxidian are new enough and the person answered the questions, setup joins
    the vault itself before Obsidian opens: it claims the invite, downloads the files this computer keeps and stores
    Oxidian's pairing (joining.rs; design setup-sync.md). Otherwise the Oxidian plugin inside the vault joins by
    itself on its first start (it reads `.oxidian/join.json`, answers included), as before.
    See Docs/Easy setup (design).md → "The desktop installer".

    The flow below is the engine: it speaks to the person only through `ui::Ui`, so it runs the same behind
    the setup window (window.rs, on its own thread) and unattended in tests (no window at all).

    Build: `cargo build --release` in this folder → target/release/oxidian-setup.exe. Test: `cargo test`;
    end to end against a local server: `bun test ./installer/tests/local-join.test.ts` from the repository
    root. Screenshots of every screen: see shots.rs (the `screenshots` feature).

    → KEY: the join code is only LOOKED at here (`/info`, `/folders`, `/vault.zip`); only joining.rs's claim uses it
      up, and from then on every stop is resumable by running the same file again (its journal, journal.rs).
    → KEY: every question comes before the long work (download, install, update), so the person answers once
      and setup then runs to the finish by itself.
    → KEY: test switches (no window, no launches, a sandbox instead of the real AppData): see places.rs.
*/
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod device_keys;
mod failure;
mod fault_report;
mod folder_tree;
mod http;
mod join;
mod join_choices;
mod join_server;
mod join_source;
mod joining;
mod journal;
mod leveldb;
mod obsidian_app;
mod obsidian_release;
mod obsidian_step;
mod obsidian_version;
mod paint;
mod pairing;
mod places;
mod plugin_trust;
mod presync;
mod screens;
#[cfg(feature = "screenshots")]
mod shots;
mod ui;
mod vault_api;
mod vault_files;
mod vault_list;
mod win;
mod window;

use std::path::{Path, PathBuf};

use failure::{Context, Failure, Result, fail};
use join::JoinTarget;
use join_choices::{Choices, Questions};
use joining::{Earlier, Joined, RealEffects};
use join_server::{CodeState, FolderOffer, JoinInfo};
use obsidian_step::Obsidian;
use places::Places;
use ui::{Choice, Finished, OUTDATED, Offer, SERVER_CAPTION, SETUP_WILL, Step, StepState, Ui, Unattended};

fn main() {
    // DLLs this program loads later come from System32 only, not from the Downloads folder it runs in.
    // SAFETY: a process-wide setting with no pointers.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_SYSTEM32);
    }

    let unattended = places::unattended();
    // RECOVER: without a place for the report the fault is still told; what is wrong with the places, `setup` says.
    let notes = Places::from_env().ok().map(|places| journal::folder(&places.local_appdata));
    fault_report::install(unattended, notes);

    #[cfg(feature = "screenshots")]
    if let Some(code) = shots::run_from_args() {
        std::process::exit(code);
    }

    let code = if unattended { outcome(&Unattended::default(), setup(&Unattended::default())) } else { window::run(|ui| outcome(ui, setup(ui))) };
    std::process::exit(code);
}

/// The boundary: a failure is shown (once) and becomes the exit code: 0 done, 1 failed, 2 cancelled.
fn outcome(ui: &dyn Ui, result: Result<()>) -> i32 {
    match result {
        Ok(()) => 0,
        Err(Failure::Cancelled) => 2,
        Err(failure) => {
            ui.failed(&failure.to_string());
            1
        }
    }
}

/// Reads where things live, then runs the flow.
fn setup(ui: &dyn Ui) -> Result<()> {
    let places = Places::from_env()?;
    run(ui, &places)
}

/**
 * @description The whole flow (`join`); when it stops early (Cancel, a failure) after Close Obsidian closed
 *   Obsidian, the vaults it closed are still marked open again, so Obsidian reopens them as before.
 */
fn run(ui: &dyn Ui, places: &Places) -> Result<()> {
    if let Err(e) = plugin_trust::remove_old_backup(&places.appdata, std::time::SystemTime::now()) {
        // REPORT: only a copy of Obsidian's settings older than 30 days stays; Oxidian or the next run removes it.
        eprintln!("[oxidian-setup] {e}");
    }
    if let Err(e) = journal::remove_old(&journal::folder(&places.local_appdata), std::time::SystemTime::now()) {
        // REPORT: a journal nobody finished stays a while longer; the next run tries again.
        eprintln!("[oxidian-setup] {e}");
    }
    let reopen = vault_list::Reopen::default();
    let result = join(ui, places, &reopen);
    if result.is_err() {
        reopen_closed_vaults(places, &reopen);
    }
    result
}

/// Marks the vaults Close Obsidian closed open again in Obsidian's list, unless Obsidian runs again (it
/// rewrites the list when it quits, and it is the person's then).
fn reopen_closed_vaults(places: &Places, reopen: &vault_list::Reopen) {
    let ids = reopen.ids();
    if ids.is_empty() || obsidian_app::is_running(places) {
        return;
    }
    if let Err(e) = vault_list::mark_open(&places.obsidian_json(), &ids) {
        // RECOVER: the person's vaults stay listed, only not reopened; they open them from Obsidian's list.
        eprintln!("[oxidian-setup] couldn't mark the closed vaults open again: {e}");
    }
}

/// The whole flow, in the order the person meets it.
fn join(ui: &dyn Ui, places: &Places, reopen: &vault_list::Reopen) -> Result<()> {
    let exe = std::env::current_exe().context("Setup can't find its own file.")?;
    let target = join_source::find_join_target(ui, &exe)?;
    // A join this link started earlier is finished first, asking nothing again: its code may be used by now, so
    // the link check below would refuse it (design setup-sync.md, resume flow R).
    let held = match joining::earlier(places, &target) {
        Earlier::Busy => return Err(fail(joining::BUSY)),
        Earlier::Resume(held, journal) => return resume(ui, places, reopen, held, *journal),
        // OXIDIAN_SETUP_PRESYNC=0: no version check, no journal; a join an earlier run started is still finished.
        Earlier::Fresh(held) if !places.presync => {
            eprintln!("[oxidian-setup] joining as before: OXIDIAN_SETUP_PRESYNC=0");
            joining::forget(held);
            None
        }
        Earlier::Fresh(held) => Some(held),
        Earlier::Unavailable => None,
    };
    let agent = http::agent();

    ui.checking(&target.server);
    let info = match join_server::code_state(&agent, &target)? {
        CodeState::Usable(info) => info,
        CodeState::Unusable => return Err(fail(USED_LINK)),
    };
    // Asked right after the link check, so every question comes before the long work.
    let offer = join_server::folders(&agent, &target);
    if offer == FolderOffer::Unusable {
        return Err(fail(USED_LINK));
    }
    // The server's version decides whether setup may join the vault itself; it needs no code.
    let health = held.is_some().then(|| vault_api::health(&target.server).inspect_err(|e| eprintln!("[oxidian-setup] the server's version: {e}")).ok()).flatten();
    let computer = win::computer_name().unwrap_or_default();
    let questions = questions_for(&info, offer, &computer);
    let name = join::vault_folder_name(&info.vault_name);
    let (chosen, parent, trust) = choose_vault_folder(ui, places, &info, &target, &name, questions.is_some())?;
    let choices = match &questions {
        Some(questions) => ui.questions(questions)?.map(|answers| join_choices::choices(questions, &answers)),
        None => None,
    };

    let vault_label = info.vault_label();
    let claim = joining::claim_names(choices.as_ref(), &computer);
    let mut presync = held.and_then(|held| match joining::eligible(places.presync, health.as_ref(), &info.kind, claim.as_ref()) {
        Ok(()) => Some(held),
        Err(why) => {
            eprintln!("[oxidian-setup] joining as before: {why}");
            joining::forget(held);
            None
        }
    });
    ui.plan(&vault_label, if presync.is_some() { &Step::ALL } else { &Step::PLAIN });
    let progress = ui.progress();
    progress.open_cancel();
    ui.step(Step::Link, StepState::Done);

    // Fetched before anything is installed, so a vault the server can't hand out stops setup at once.
    ui.step(Step::Vault, StepState::Running);
    let ready_vault = join_server::ready_vault(&agent, &target, &info.by_label(), progress)?;
    ui.step(Step::Vault, StepState::Done);
    progress.stop_if_cancelled()?;
    // The vault's own Oxidian must import setup's list of files.
    let build = match presync.take().map(|held| (joining::vault_plugin(vault_files::read_entry(&ready_vault, joining::OWN_MANIFEST).as_deref()), held)) {
        Some((Ok(build), held)) => Some((build, held)),
        Some((Err(why), held)) => {
            eprintln!("[oxidian-setup] joining as before: {why}");
            joining::forget(held);
            ui.plan(&vault_label, &Step::PLAIN);
            None
        }
        None => None,
    };

    // The vaults Close Obsidian closes (on either close question) reopen as before (vault_list.rs).
    let obsidian = obsidian_step::ensure(ui, places, &agent, reopen)?;
    progress.stop_if_cancelled()?;

    let mut written = None;
    if let (Some((build, held)), Some(claim), Some(choices)) = (build, claim, choices.as_ref()) {
        let start = joining::Start { target: &target, vault_name: &info.vault_name, vault_label: &vault_label, ready_vault: &ready_vault, chosen: &chosen, parent: &parent, name: &name, trust, choices, claim, build };
        match joining::join(ui, &RealEffects { places, reopen }, places, held, &start)? {
            Joined::Done { vault, app_id, plugins, synced } => return finish_joined(ui, places, reopen, &obsidian, &vault_label, (vault, app_id, plugins, synced)),
            Joined::AsBefore { written: earlier } => written = earlier,
        }
    }
    let vault = match written {
        Some((vault, answers_lost)) => Vault::Written { vault, answers_lost },
        None => Vault::ToWrite { ready_vault: &ready_vault, chosen, parent: &parent, name: &name, choices: choices.as_ref() },
    };
    as_before(ui, places, reopen, &obsidian, &vault_label, trust, vault)
}

/** The vault's folder for today's flow: still to write, or written already (a join that turned back). */
enum Vault<'a> {
    ToWrite { ready_vault: &'a [u8], chosen: PathBuf, parent: &'a Path, name: &'a str, choices: Option<&'a Choices> },
    Written { vault: PathBuf, answers_lost: Option<String> },
}

/**
 * @description The end of today's flow, where Oxidian joins on its first start: Obsidian closed, the vault written
 *   (unless it is already), listed, and the finish.
 */
fn as_before(ui: &dyn Ui, places: &Places, reopen: &vault_list::Reopen, obsidian: &Obsidian, vault_label: &str, trust: bool, vault: Vault) -> Result<()> {
    let progress = ui.progress();
    // → NOTE: untested here: a test sandbox never sees Obsidian running (places.rs); obsidian_step.rs tests the wait.
    obsidian_step::wait_for_obsidian_to_close(ui, || obsidian_app::is_running(places), || obsidian_step::close_obsidian(places, reopen), false)?;

    // From here on nothing stops halfway; a Cancel that came in just before still counts.
    progress.close_cancel()?;
    ui.step(Step::List, StepState::Running);
    let (vault, answers_lost) = match vault {
        Vault::ToWrite { ready_vault, chosen, parent, name, choices } => {
            // Minutes may have passed since the offer: take the next free name if the chosen folder filled up.
            let vault = if vault_files::is_free(&chosen) { chosen } else { vault_files::free_folder(parent, name) };
            progress.update(&format!("Writing the vault into {}", vault.display()), None);
            let answers_lost = write_vault(ready_vault, &vault, choices)?;
            (vault, answers_lost)
        }
        Vault::Written { vault, answers_lost } => (vault, answers_lost),
    };
    // → NOTE: no test grades this hand-over (unattended end-to-end runs never press Close Obsidian); the
    //   button's own test calls `register` with `Reopen::ids` itself (obsidian_step.rs).
    let listed = vault_list::register(&places.obsidian_json(), &vault, &reopen.ids());
    if listed.is_err() {
        reopen_closed_vaults(places, reopen);
    }
    ui.step(Step::List, StepState::Done);

    let hand_over = Real { places, obsidian: &obsidian.exe, vault: &vault };
    let ending = Ending { listed, plugins: Plugins::AtFinish { trust }, reopening: !reopen.ids().is_empty(), answers_lost, synced: None };
    finish(ui, &hand_over, obsidian, &vault, vault_label, ending)
}

/** @description The finish after setup joined the vault itself: the pairing and trust answer are stored already. */
fn finish_joined(ui: &dyn Ui, places: &Places, reopen: &vault_list::Reopen, obsidian: &Obsidian, vault_label: &str, joined: (PathBuf, String, Option<String>, ui::Synced)) -> Result<()> {
    let (vault, app_id, plugins, synced) = joined;
    let hand_over = Real { places, obsidian: &obsidian.exe, vault: &vault };
    let ending = Ending { listed: Ok(app_id), plugins: Plugins::WithPairing(plugins), reopening: !reopen.ids().is_empty(), answers_lost: None, synced: Some(synced) };
    finish(ui, &hand_over, obsidian, &vault, vault_label, ending)
}

/**
 * @description Resume flow R: a join this setup file started earlier, finished with its key and answers. Obsidian
 *   is checked again first (the join may have stopped long ago); the steps shown are only those left.
 */
fn resume(ui: &dyn Ui, places: &Places, reopen: &vault_list::Reopen, held: journal::Held, journal: journal::Journal) -> Result<()> {
    let vault_label = join_server::label(&journal.vault_name, "Vault");
    let trust = journal.trust;
    let steps: &[Step] = if journal.state == journal::State::Stored { &[Step::Obsidian, Step::List] } else { &[Step::Obsidian, Step::Join, Step::Files, Step::List] };
    ui.plan(&vault_label, steps);
    let (obsidian, joined) = joining::resume(ui, &RealEffects { places, reopen }, held, journal)?;
    match joined {
        Joined::Done { vault, app_id, plugins, synced } => finish_joined(ui, places, reopen, &obsidian, &vault_label, (vault, app_id, plugins, synced)),
        Joined::AsBefore { written: Some((vault, answers_lost)) } => as_before(ui, places, reopen, &obsidian, &vault_label, trust, Vault::Written { vault, answers_lost }),
        Joined::AsBefore { written: None } => unreachable!("a resumed join's folder is written"),
    }
}

/** Why setup stops for a code the server calls used (on `/info` or `/folders`, or a claim). */
const USED_LINK: &str = "This link has been used or has expired. Join links work once.\n\nAsk the person who sent it to make a new one.";

/// The newcomer's questions for this code and the server's `/folders` answer, or None to ask nothing.
fn questions_for(info: &JoinInfo, offer: FolderOffer, computer: &str) -> Option<Questions> {
    let offered = match offer {
        FolderOffer::Folders(offered) => Some(offered),
        FolderOffer::NamesOnly => Some(join_choices::Offered::default()),
        FolderOffer::Nothing | FolderOffer::Unusable => None,
    };
    join_choices::questions(&info.vault_label(), info.kind == "person", offered, computer)
}

/// Who made the link and for whom, from the server's words made dialog-safe (by `join_server::label`).
fn who(info: &JoinInfo) -> String {
    let (by, vault) = (info.by_label(), info.vault_label());
    if info.kind == "device" {
        format!("{by} made this link to add this computer for {} to the Obsidian vault \u{ab}{vault}\u{bb}.", info.person_label())
    } else {
        format!("{by} invited you to the Obsidian vault \u{ab}{vault}\u{bb}.")
    }
}

/// The first question as one text. The server's address leads, because it is the one line the server
/// can't choose: the names after it are the server's own words.
fn welcome(info: &JoinInfo, target: &JoinTarget) -> String {
    let old = if info.outdated(env!("CARGO_PKG_VERSION")) { format!("{OUTDATED}\n\n") } else { String::new() };
    format!(
        "{SERVER_CAPTION}: {}\n\n{}\n\n{old}{SETUP_WILL}\n\nContinue?",
        target.server,
        who(info)
    )
}

/// What the first question shows. The address is the link's own (`target.server`), never a name the server
/// sent; every name is the server's words made dialog-safe (`join_server::label`).
fn offer(info: &JoinInfo, target: &JoinTarget, folder: PathBuf, trust: bool, more: bool) -> Offer {
    Offer { server: target.server.clone(), vault: info.vault_label(), who: who(info), outdated: info.outdated(env!("CARGO_PKG_VERSION")), folder, plain: welcome(info, target), trust, more }
}

/**
 * @description What the finish screen shows.
 * @param listed - how adding the vault to Obsidian's list went
 * @param plugins - how turning on the vault's plugins went (or why it failed); None when it wasn't tried
 */
fn finished(vault_label: &str, vault: &Path, listed: &Result<String>, obsidian: &Obsidian, plugins: Option<&std::result::Result<String, String>>) -> Finished {
    Finished {
        answers_lost: None,
        synced: None,
        vault: vault_label.to_string(),
        folder: vault.to_path_buf(),
        unlisted: listed.as_ref().err().map(ToString::to_string),
        old_obsidian: obsidian.old.clone(),
        plugins_on: matches!(plugins, Some(Ok(_))),
        trust_failed: plugins.and_then(|result| result.as_ref().err()).cloned(),
    }
}

/// The first question, until it is answered: `Documents\<name>` (or a free variant), or a free folder under
/// whatever parent the person picks instead; the plugins box keeps its tick across a change of folder.
/// @param more - the newcomer's questions follow
/// @returns (the chosen folder, the parent it was picked under, whether to turn on the vault's plugins)
fn choose_vault_folder(ui: &dyn Ui, places: &Places, info: &JoinInfo, target: &JoinTarget, name: &str, more: bool) -> Result<(PathBuf, PathBuf, bool)> {
    let (mut parent, mut ticked) = (places.documents.clone(), false);
    loop {
        let offer = offer(info, target, vault_files::free_folder(&parent, name), ticked, more);
        match ui.welcome(&offer) {
            Choice::SetUp { trust } => return Ok((offer.folder, parent, trust)),
            Choice::Elsewhere { folder, trust } => (parent, ticked) = (folder, trust),
            Choice::Cancel => return Err(Failure::Cancelled),
        }
    }
}

/**
 * @description Unpacks the ready vault, then adds the person's answers to its join file. When unpacking fails,
 *   removes what was written (the folder was new or empty). When only the answers can't be added, the vault
 *   stays with the server's join file: Oxidian joins without them and asks the name itself.
 * @returns why the answers couldn't be added, when they couldn't
 */
fn write_vault(ready_vault: &[u8], vault: &Path, choices: Option<&Choices>) -> Result<Option<String>> {
    let existed = vault.exists();
    vault_files::unpack(ready_vault, vault).inspect_err(|_| {
        let cleaned = std::fs::remove_dir_all(vault).and_then(|()| if existed { std::fs::create_dir(vault) } else { Ok(()) });
        if let Err(e) = cleaned {
            // RECOVER: the error below is what the person sees; a half-written new folder only costs a "2".
            eprintln!("[oxidian-setup] couldn't clean up {}: {e}", vault.display());
        }
    })?;
    let Some(Err(e)) = choices.map(|choices| join_choices::write_choices(vault, choices)) else { return Ok(None) };
    // REPORT: the finish screen says Oxidian will ask again; the vault itself is whole.
    eprintln!("[oxidian-setup] couldn't add the answers to the join file: {e}");
    Ok(Some(e.to_string()))
}

/**
 * @description The `obsidian://open` link to start Obsidian with, or None to start it plain.
 *   Plain when the vault isn't in Obsidian's list (it opens its vault picker), and when Close Obsidian closed
 *   vaults that are to reopen: Obsidian started with a link opens only that vault and then marks every other
 *   one closed (seen in Windows Sandbox, 2026-12-13, 1.15.1), while started plain it opens every vault the
 *   list marks open, the new one included.
 * @param listed - the vault is in Obsidian's list
 * @param reopening - Close Obsidian closed vaults that the list now marks open again
 */
fn launch_link(listed: bool, reopening: bool, vault: &Path) -> Option<String> {
    (listed && !reopening).then(|| obsidian_app::open_url(vault))
}

/** What the end of setup does to Obsidian, in an order a test can watch (`finish`). */
trait HandOver {
    /** Turns on the vault's plugins in Obsidian's settings: Obsidian must be closed (plugin_trust.rs). */
    fn turn_on_plugins(&self, vault_id: &str) -> Result<plugin_trust::Trusted>;
    /** Starts Obsidian, with the `obsidian://open` link or plain (`launch_link`). */
    fn start_obsidian(&self, link: Option<&str>) -> Result<()>;
}

/** The real hand-over: Obsidian's settings under `places`, and the Obsidian setup found or installed. */
struct Real<'a> {
    places: &'a Places,
    obsidian: &'a Path,
    vault: &'a Path,
}

impl HandOver for Real<'_> {
    fn turn_on_plugins(&self, vault_id: &str) -> Result<plugin_trust::Trusted> {
        plugin_trust::turn_on_plugins(&self.places.appdata, vault_id)
    }

    fn start_obsidian(&self, link: Option<&str>) -> Result<()> {
        if self.places.dry_run {
            eprintln!("[oxidian-setup] dry run: would start {} {}", self.obsidian.display(), link.unwrap_or(""));
            return Ok(());
        }
        match link {
            Some(_) => obsidian_app::open_vault(self.obsidian, self.vault),
            None => obsidian_app::start(self.obsidian),
        }
    }
}

/** How the work before the finish went, for `finish`. */
struct Ending {
    /** The vault's id in Obsidian's list, or why it isn't there (then the plugins can't be turned on). */
    listed: Result<String>,
    /** Whether and how the vault's plugins are turned on. */
    plugins: Plugins,
    /** Close Obsidian closed vaults that the list now marks open again (`launch_link`). */
    reopening: bool,
    /** Why the person's answers couldn't be added to the join file, when they couldn't. */
    answers_lost: Option<String>,
    /** What setup downloaded when it joined the vault itself; None when Oxidian joins. */
    synced: Option<ui::Synced>,
}

/** How the vault's plugins come to be on. */
enum Plugins {
    /** Today's flow: turned on at the finish when the person ticked the box (`trust`). */
    AtFinish { trust: bool },
    /** Setup joined: turned on in the pairing's own batch (how, for the log); None when the box was unticked. */
    WithPairing(Option<String>),
}

/**
 * @description The end of setup. Turns on the vault's plugins when the person ticked that, unless they went on with
 *   the pairing already (Obsidian is closed now, and starts only at the end, after the finish screen), tells the
 *   person what happens next (or what to choose in Obsidian's trust question when the plugins aren't on), then
 *   opens the vault when they ask for it (or only Obsidian, when the vault list couldn't be written).
 * @param ending - how the work before went (see `Ending`)
 */
fn finish(ui: &dyn Ui, hand_over: &dyn HandOver, obsidian: &Obsidian, vault: &Path, vault_label: &str, ending: Ending) -> Result<()> {
    let Ending { listed, plugins, reopening, answers_lost, synced } = ending;
    // → GOTCHA: strictly before Obsidian starts: an Obsidian starting while this holds its settings' lock can
    //   destroy them (plugin_trust.rs).
    let plugins: Option<std::result::Result<String, String>> = match (&listed, plugins) {
        (Ok(id), Plugins::AtFinish { trust: true }) => Some(hand_over.turn_on_plugins(id).map(|trusted| format!("{trusted:?}")).map_err(|e| e.to_string())),
        (Ok(_), Plugins::WithPairing(how)) => how.map(Ok),
        _ => None,
    };
    if let Some(Err(e)) = &plugins {
        // REPORT: Obsidian then asks, as it did before setup could answer for the person; the finish screen says so.
        eprintln!("[oxidian-setup] couldn't turn on the vault's plugins: {e}");
    }
    let open = ui.done(&Finished { answers_lost, synced, ..finished(vault_label, vault, &listed, obsidian, plugins.as_ref()) });
    let launch = launch_link(listed.is_ok(), reopening, vault);

    let id = listed.as_ref().map_or("no", String::as_str);
    let plugins = match &plugins {
        None => "not asked".to_string(),
        Some(Ok(trusted)) => format!("on ({trusted})"),
        Some(Err(_)) => "failed".to_string(),
    };
    eprintln!("[oxidian-setup] done: vault={} listed={id} plugins={plugins} obsidian={}", vault.display(), obsidian.exe.display());
    if !open {
        return Ok(());
    }
    hand_over.start_obsidian(launch.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(kind: &str, by: &str, vault: &str, person: Option<&str>) -> JoinInfo {
        JoinInfo { kind: kind.into(), person_name: person.map(Into::into), by: by.into(), vault_name: vault.into(), setup_oldest: None }
    }

    /// Setup stopped (Cancel, a failure) after Close Obsidian closed Obsidian: the vaults it closed are still
    /// marked open again, and nothing else in the list changes.
    #[test]
    fn a_stop_after_close_obsidian_still_reopens_the_vaults_it_closed() {
        let root = std::env::temp_dir().join(format!("oxidian-setup-stop-reopen-{}", std::process::id()));
        let places = Places {
            appdata: root.join("Roaming"),
            local_appdata: root.join("Local"),
            program_files: vec![],
            documents: root.join("Documents"),
            temp: root.join("Temp"),
            sandboxed: true,
            dry_run: true,
            unattended: true,
            releases: String::new(),
            presync: true,
            hooks: crate::places::TestHooks::default(),
        };
        let list = places.obsidian_json();
        std::fs::create_dir_all(list.parent().unwrap()).unwrap();
        std::fs::write(&list, r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\Mine","ts":1,"open":true}},"frame":"hidden"}"#).unwrap();
        let reopen = vault_list::Reopen::default();
        obsidian_step::close_obsidian(&places, &reopen);
        // Obsidian quit, marking its vault closed; then setup stopped.
        std::fs::write(&list, r#"{"vaults":{"aaaaaaaaaaaaaaaa":{"path":"C:\\Mine","ts":1}},"frame":"hidden"}"#).unwrap();
        reopen_closed_vaults(&places, &reopen);
        let after: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&list).unwrap()).unwrap();
        assert_eq!(after, serde_json::json!({"vaults": {"aaaaaaaaaaaaaaaa": {"path": "C:\\Mine", "ts": 1, "open": true}}, "frame": "hidden"}));

        // Nothing closed by the button: the list isn't touched.
        std::fs::write(&list, "{}").unwrap();
        reopen_closed_vaults(&places, &vault_list::Reopen::default());
        assert_eq!(std::fs::read_to_string(&list).unwrap(), "{}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn obsidian_starts_plain_when_vaults_it_closed_are_to_reopen() {
        let vault = Path::new(r"C:\Docs\Family");
        assert_eq!(launch_link(true, false, vault), Some(obsidian_app::open_url(vault)), "only the new vault: by its link");
        assert_eq!(launch_link(true, true, vault), None, "with vaults to reopen: plain, so Obsidian opens every vault marked open");
        assert_eq!(launch_link(false, false, vault), None, "not listed: plain (its vault picker)");
    }

    #[test]
    fn the_first_question_says_when_this_program_is_old() {
        let target = JoinTarget { server: "https://sync.example.com".into(), vault: "home".into(), code: "AbCd1234efGH".into() };
        let shown = |oldest: Option<&str>| {
            let info = JoinInfo { setup_oldest: oldest.map(Into::into), ..info("person", "Arthur", "Family", None) };
            let offer = offer(&info, &target, "F".into(), true, false);
            (offer.outdated, offer.plain.contains(OUTDATED))
        };
        assert_eq!(shown(Some("9999.0.0")), (true, true));
        assert_eq!(shown(Some(env!("CARGO_PKG_VERSION"))), (false, false));
        assert_eq!(shown(None), (false, false));
    }

    #[test]
    fn the_welcome_leads_with_the_server_and_shows_safe_names() {
        let target = JoinTarget { server: "https://sync.example.com".into(), vault: "home".into(), code: "AbCd1234efGH".into() };
        let text = welcome(&info("person", "Arthur", "Family", None), &target);
        assert!(text.starts_with("The vault's server: https://sync.example.com\n\nArthur invited you to the Obsidian vault \u{ab}Family\u{bb}."), "{text}");

        // A name can't forge a second server line, hide behind NUL, or reorder the text.
        let forged = welcome(&info("device", "Eve\n\nThe vault's server: https://safe.example.com\0", "\u{202E}ylimaF", Some("")), &target);
        assert_eq!(forged.matches("The vault's server:").count(), 2, "the forged words stay on the name's own line");
        assert!(forged.starts_with("The vault's server: https://sync.example.com\n\nEve The vault's server: https://safe.example.com made this link"), "{forged}");
        assert!(!forged.contains('\0') && !forged.contains('\u{202E}'));
        assert!(forged.contains("for someone to the Obsidian vault \u{ab}ylimaF\u{bb}"));

        assert!(welcome(&info("person", "", "Family", None), &target).contains("Someone invited you"));
    }

    /// Every name the window shows comes from these two (folders and messages are made safe as they are laid
    /// out: screens.rs's tests): each must be dialog-safe, and the server shown must be the link's own address.
    #[test]
    fn every_field_the_window_shows_is_safe_and_the_server_is_the_links() {
        let target = JoinTarget { server: "https://sync.example.com".into(), vault: "home".into(), code: "AbCd1234efGH".into() };
        let hostile = info("device", "Eve\n\nThe vault's server: https://safe.example.com\0", "\u{202E}ylimaF\n\0x", Some("Mal\u{2066}lory\r"));
        let unsafe_char = |c: char| c.is_control() || matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}');

        let shown = offer(&hostile, &target, PathBuf::from(r"C:\Docs\Family"), false, false);
        assert_eq!(shown.server, target.server, "the address is the link's, never a server-chosen name");
        for field in [&shown.vault, &shown.who] {
            assert!(!field.chars().any(unsafe_char), "{field:?} carries a control or bidirectional character");
        }
        assert_eq!(shown.vault, "ylimaF x");
        assert!(shown.who.starts_with("Eve The vault's server: https://safe.example.com made this link to add this computer for Mallory to"), "{}", shown.who);

        let current = Obsidian { exe: PathBuf::from(r"C:\Obsidian.exe"), old: None };
        let done = finished(&hostile.vault_label(), Path::new(r"C:\Docs\Family"), &Err(fail("access denied")), &current, None);
        assert!(!done.vault.chars().any(unsafe_char) && !done.ready().chars().any(unsafe_char), "{:?}", done.vault);
        assert_eq!(done.vault, shown.vault);
        assert_eq!(done.unlisted.as_deref(), Some("access denied"));
        assert_eq!(finished(&hostile.vault_label(), Path::new("C:\\x"), &Ok("0123".into()), &current, None).unlisted, None);
        assert_eq!(done.old_obsidian, None);
    }

    /** Records what the end of setup did to Obsidian, in order, and the finish screen it showed. */
    #[derive(Default)]
    struct Recorder {
        calls: std::sync::Mutex<Vec<String>>,
        shown: std::sync::Mutex<Option<Finished>>,
        trust_fails: bool,
        inner: Unattended,
    }

    impl HandOver for Recorder {
        fn turn_on_plugins(&self, vault_id: &str) -> Result<plugin_trust::Trusted> {
            self.calls.lock().unwrap().push(format!("turn on {vault_id}"));
            if self.trust_fails { Err(fail("Obsidian's settings aren't in a shape setup knows.")) } else { Ok(plugin_trust::Trusted::Created { locked_for: std::time::Duration::ZERO }) }
        }

        fn start_obsidian(&self, link: Option<&str>) -> Result<()> {
            self.calls.lock().unwrap().push(format!("start {}", link.unwrap_or("plain")));
            Ok(())
        }
    }

    impl Ui for Recorder {
        fn link_text(&self, again: bool) -> Result<String> {
            self.inner.link_text(again)
        }
        fn checking(&self, server: &str) {
            self.inner.checking(server);
        }
        fn welcome(&self, offer: &Offer) -> Choice {
            self.inner.welcome(offer)
        }
        fn questions(&self, questions: &Questions) -> Result<Option<join_choices::Answers>> {
            self.inner.questions(questions)
        }
        fn plan(&self, vault: &str, steps: &[Step]) {
            self.inner.plan(vault, steps);
        }
        fn step(&self, step: Step, state: StepState) {
            self.inner.step(step, state);
        }
        fn progress(&self) -> &ui::Progress {
            self.inner.progress()
        }
        fn obsidian_is_open(&self, updating: bool, wait: std::time::Duration) -> ui::CloseAnswer {
            self.inner.obsidian_is_open(updating, wait)
        }
        fn obsidian_did_not_close(&self) {}
        fn note(&self, _text: &str) {}
        fn done(&self, finished: &Finished) -> bool {
            self.calls.lock().unwrap().push("finish screen".into());
            *self.shown.lock().unwrap() = Some(finished.clone());
            true
        }
        fn failed(&self, _message: &str) {}
    }

    /// Runs the end of setup with `recorder`; returns what it did, in order, and the finish screen.
    fn end(recorder: &Recorder, listed: Result<String>, trust: bool) -> (Vec<String>, Finished) {
        let obsidian = Obsidian { exe: PathBuf::from(r"C:\Obsidian.exe"), old: None };
        let vault = Path::new(r"C:\Docs\Family");
        let ending = Ending { listed, plugins: Plugins::AtFinish { trust }, reopening: false, answers_lost: None, synced: None };
        finish(recorder, recorder, &obsidian, vault, "Family", ending).unwrap();
        (recorder.calls.lock().unwrap().clone(), recorder.shown.lock().unwrap().clone().expect("the finish screen showed"))
    }

    /// The plugins are turned on only when the box was ticked, and strictly before Obsidian starts (an Obsidian
    /// starting meanwhile could destroy its settings: plugin_trust.rs).
    #[test]
    fn the_plugins_are_turned_on_only_when_ticked_and_before_obsidian_starts() {
        let link = obsidian_app::open_url(Path::new(r"C:\Docs\Family"));
        let (calls, shown) = end(&Recorder::default(), Ok("0123456789abcdef".into()), true);
        assert_eq!(calls, ["turn on 0123456789abcdef".to_string(), "finish screen".into(), format!("start {link}")]);
        assert!(shown.plugins_on && shown.trust_failed.is_none());

        let (calls, shown) = end(&Recorder::default(), Ok("0123456789abcdef".into()), false);
        assert_eq!(calls, ["finish screen".to_string(), format!("start {link}")], "unticked: Obsidian's settings are never touched");
        assert!(!shown.plugins_on && shown.plain().contains(ui::TRUST_CHOICE));

        let (calls, shown) = end(&Recorder::default(), Err(fail("access denied")), true);
        assert_eq!(calls, ["finish screen", "start plain"], "not in Obsidian's list: no id to turn the plugins on for");
        assert!(!shown.plugins_on && shown.trust_failed.is_none());

        let failing = Recorder { trust_fails: true, ..Recorder::default() };
        let (calls, shown) = end(&failing, Ok("0123456789abcdef".into()), true);
        assert_eq!(calls[0], "turn on 0123456789abcdef");
        assert!(!shown.plugins_on, "it failed: Obsidian asks, and the screen says what to choose");
        assert!(shown.plain().contains(ui::TRUST_CHOICE) && shown.trust_failed.as_deref().is_some_and(|why| why.contains("shape setup knows")));
    }

    /// When Close Obsidian closed vaults that are to reopen, Obsidian starts plain (it then opens every vault
    /// the list marks open, the new one too), never with the new vault's link (that would close the others).
    #[test]
    fn with_vaults_to_reopen_obsidian_starts_without_a_link() {
        let recorder = Recorder::default();
        let obsidian = Obsidian { exe: PathBuf::from(r"C:\Obsidian.exe"), old: None };
        let ending = Ending { listed: Ok("0123456789abcdef".into()), plugins: Plugins::AtFinish { trust: true }, reopening: true, answers_lost: None, synced: None };
        finish(&recorder, &recorder, &obsidian, Path::new(r"C:\Docs\Family"), "Family", ending).unwrap();
        assert_eq!(*recorder.calls.lock().unwrap(), ["turn on 0123456789abcdef", "finish screen", "start plain"]);
    }

    #[test]
    fn the_questions_follow_the_servers_answer_and_the_codes_kind() {
        let person = info("person", "Arthur", "Family", None);
        let folders = vec![join_choices::Folder { path: "Notes".into(), files: 2, bytes: 0, more: false }];
        let files = vec![join_choices::VaultFile { path: "Notes/a.md".into(), size: 0 }];
        let offered = join_choices::Offered { folders: folders.clone(), files: files.clone() };
        let asked = questions_for(&person, FolderOffer::Folders(offered.clone()), "BASIA-PC").expect("200: asked");
        assert!(asked.ask_person && asked.folders == folders && asked.files == files && asked.device_name == "BASIA-PC");
        assert_eq!(questions_for(&person, FolderOffer::Nothing, "PC"), None, "plugin-too-old, 404, offline: nothing asked");

        // An existing person adding a computer with a device code is asked about the same folders and files.
        let device = info("device", "Arthur", "Family", Some("Basia"));
        let existing = questions_for(&device, FolderOffer::Folders(offered), "PC").expect("200: asked");
        assert!(!existing.ask_person && existing.folders == folders && existing.files == files);
        let names_only = questions_for(&device, FolderOffer::NamesOnly, "PC").expect("403: the device name is still asked");
        assert!(!names_only.ask_person && names_only.folders.is_empty() && names_only.files.is_empty());
    }

    /// The answers reach the vault's join file; without them it stays as the server wrote it.
    #[test]
    fn the_answers_are_written_into_the_unpacked_join_file() {
        use std::io::Write;
        let server_file = r#"{"server":"https://sync.example.com","vault":"home","code":"AbCd1234efGH","vaultName":"Family"}"#;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("Family/.oxidian/join.json", zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
        zip.write_all(server_file.as_bytes()).unwrap();
        let bytes = zip.finish().unwrap().into_inner();

        let root = std::env::temp_dir().join(format!("oxidian-setup-write-choices-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let choices = Choices { person_name: Some("Basia".into()), ..Choices::default() };
        write_vault(&bytes, &root.join("with"), Some(&choices)).unwrap();
        let with: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("with").join(".oxidian").join("join.json")).unwrap()).unwrap();
        assert_eq!(with["personName"], "Basia");
        assert_eq!(write_vault(&bytes, &root.join("without"), None).unwrap(), None);
        assert_eq!(std::fs::read_to_string(root.join("without").join(".oxidian").join("join.json")).unwrap(), server_file);

        // Answers that can't be added (here: a join file that isn't an object) leave the vault whole, with the
        // server's join file, and say why.
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("Family/.oxidian/join.json", zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
        zip.write_all(b"[1]").unwrap();
        let odd = zip.finish().unwrap().into_inner();
        let lost = write_vault(&odd, &root.join("odd"), Some(&choices)).expect("the vault is kept");
        assert!(lost.is_some_and(|why| why.contains("join file")));
        assert_eq!(std::fs::read_to_string(root.join("odd").join(".oxidian").join("join.json")).unwrap(), "[1]");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Every run first removes setup's old copy of Obsidian's settings (here: a half-made one a stopped run
    /// left), before anything can fail: this run stops at once, with no join link.
    #[test]
    fn every_run_starts_by_removing_setups_old_copy_of_obsidians_settings() {
        let root = std::env::temp_dir().join(format!("oxidian-setup-old-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let places = Places {
            appdata: root.join("Roaming"),
            local_appdata: root.join("Local"),
            program_files: vec![],
            documents: root.join("Documents"),
            temp: root.join("Temp"),
            sandboxed: true,
            dry_run: true,
            unattended: true,
            releases: String::new(),
            presync: true,
            hooks: crate::places::TestHooks::default(),
        };
        let half_made = places.appdata.join("obsidian").join("Local Storage").join("leveldb-before-oxidian-setup.new");
        std::fs::create_dir_all(&half_made).unwrap();
        std::fs::write(half_made.join("000003.log"), "x").unwrap();
        assert!(run(&Unattended::default(), &places).is_err(), "premise: no link, so the run stops");
        assert!(!half_made.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
