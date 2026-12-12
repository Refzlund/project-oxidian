/*
    ──────────────────────────────
        Oxidian setup for Windows
    ──────────────────────────────
    `Oxidian setup ~https~host~vault~code.exe`: joins a vault from a join link with no other step. It finds
    the link (its own file name), checks it with the vault's server, asks once (join this vault, into this
    folder?), fetches the ready vault, installs Obsidian if missing or updates it if older than the newest
    (obsidian_step.rs), adds the vault to Obsidian's vault list and opens it. The Oxidian plugin inside the
    vault then joins by itself on its first start (it reads `.oxidian/join.json`). See Docs/Easy setup (design).md → "The desktop installer".

    The flow below is the engine: it speaks to the person only through `ui::Ui`, so it runs the same behind
    the setup window (window.rs, on its own thread) and unattended in tests (no window at all).

    Build: `cargo build --release` in this folder → target/release/oxidian-setup.exe. Test: `cargo test`;
    end to end against a local server: `bun test ./installer/tests/local-join.test.ts` from the repository
    root. Screenshots of every screen: see shots.rs (the `screenshots` feature).

    → KEY: the join code is only LOOKED at here (`/info`, `/vault.zip`); nothing in this program uses it up.
    → KEY: test switches (no window, no launches, a sandbox instead of the real AppData): see places.rs.
*/
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod failure;
mod http;
mod join;
mod join_server;
mod join_source;
// → TODO(feat/trust-plugins): drop both allows once the setup window's consent box calls
//   plugin_trust::turn_on_plugins (see that file's header).
#[allow(dead_code)]
mod leveldb;
mod obsidian_app;
mod obsidian_release;
mod obsidian_step;
mod obsidian_version;
mod paint;
mod places;
#[allow(dead_code)]
mod plugin_trust;
mod screens;
#[cfg(feature = "screenshots")]
mod shots;
mod ui;
mod vault_files;
mod vault_list;
mod win;
mod window;

use std::path::{Path, PathBuf};

use failure::{Context, Failure, Result, fail};
use join::JoinTarget;
use join_server::{CodeState, JoinInfo};
use obsidian_step::Obsidian;
use places::Places;
use ui::{Choice, Finished, Offer, SERVER_CAPTION, SETUP_WILL, Step, StepState, Ui, Unattended};

fn main() {
    // DLLs this program loads later come from System32 only, not from the Downloads folder it runs in.
    // SAFETY: a process-wide setting with no pointers.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_SYSTEM32);
    }

    let unattended = places::unattended();
    std::panic::set_hook(Box::new(move |info| ui::fatal(&format!("Setup stopped unexpectedly. Please tell the person who sent you the link.\n\nDetails: {info}"), unattended)));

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
    let agent = http::agent();

    ui.checking(&target.server);
    let info = match join_server::code_state(&agent, &target)? {
        CodeState::Usable(info) => info,
        CodeState::Unusable => {
            return Err(fail("This link has been used or has expired. Join links work once.\n\nAsk the person who sent it to make a new one."));
        }
    };
    let name = join::vault_folder_name(&info.vault_name);
    let (chosen, parent) = choose_vault_folder(ui, places, &info, &target, &name)?;

    let progress = ui.progress();
    progress.open_cancel();
    ui.step(Step::Link, StepState::Done);

    // Fetched before anything is installed, so a vault the server can't hand out stops setup at once.
    ui.step(Step::Vault, StepState::Running);
    let ready_vault = join_server::ready_vault(&agent, &target, &info.by_label(), progress)?;
    ui.step(Step::Vault, StepState::Done);
    progress.stop_if_cancelled()?;

    // The vaults Close Obsidian closes (on either close question) reopen as before (vault_list.rs).
    let obsidian = obsidian_step::ensure(ui, places, &agent, reopen)?;
    progress.stop_if_cancelled()?;
    obsidian_step::wait_for_obsidian_to_close(ui, || obsidian_app::is_running(places), || obsidian_step::close_obsidian(places, reopen), false)?;

    // From here on nothing stops halfway; a Cancel that came in just before still counts.
    progress.close_cancel()?;
    ui.step(Step::List, StepState::Running);
    // Minutes may have passed since the offer: take the next free name if the chosen folder filled up.
    let vault = if vault_files::is_free(&chosen) { chosen } else { vault_files::free_folder(&parent, &name) };
    progress.update(&format!("Writing the vault into {}", vault.display()), None);
    write_vault(&ready_vault, &vault)?;
    // → NOTE: no test grades this hand-over (unattended end-to-end runs never press Close Obsidian); the
    //   button's own test calls `register` with `Reopen::ids` itself (obsidian_step.rs).
    let listed = vault_list::register(&places.obsidian_json(), &vault, &reopen.ids());
    if listed.is_err() {
        reopen_closed_vaults(places, reopen);
    }
    ui.step(Step::List, StepState::Done);

    finish(ui, places, &obsidian, &vault, &info, listed, !reopen.ids().is_empty())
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
    format!(
        "{SERVER_CAPTION}: {}\n\n{}\n\n{SETUP_WILL}\n\nContinue?",
        target.server,
        who(info)
    )
}

/// What the first question shows. The address is the link's own (`target.server`), never a name the server
/// sent; every name is the server's words made dialog-safe (`join_server::label`).
fn offer(info: &JoinInfo, target: &JoinTarget, folder: PathBuf) -> Offer {
    Offer { server: target.server.clone(), vault: info.vault_label(), who: who(info), folder, plain: welcome(info, target) }
}

/// What the finish screen shows; `listed` is how adding the vault to Obsidian's list went.
fn finished(info: &JoinInfo, vault: &Path, listed: &Result<String>, obsidian: &Obsidian) -> Finished {
    Finished { vault: info.vault_label(), folder: vault.to_path_buf(), unlisted: listed.as_ref().err().map(ToString::to_string), old_obsidian: obsidian.old.clone() }
}

/// The first question, until it is answered: `Documents\<name>` (or a free variant), or a free folder under
/// whatever parent the person picks instead.
/// @returns (the chosen folder, the parent it was picked under)
fn choose_vault_folder(ui: &dyn Ui, places: &Places, info: &JoinInfo, target: &JoinTarget, name: &str) -> Result<(PathBuf, PathBuf)> {
    let mut parent = places.documents.clone();
    loop {
        let offer = offer(info, target, vault_files::free_folder(&parent, name));
        match ui.welcome(&offer) {
            Choice::SetUp => return Ok((offer.folder, parent)),
            Choice::Elsewhere(elsewhere) => parent = elsewhere,
            Choice::Cancel => return Err(Failure::Cancelled),
        }
    }
}

/// Unpacks the ready vault; on failure, removes what was written (the folder was new or empty).
fn write_vault(ready_vault: &[u8], vault: &Path) -> Result<()> {
    let existed = vault.exists();
    vault_files::unpack(ready_vault, vault).inspect_err(|_| {
        let cleaned = std::fs::remove_dir_all(vault).and_then(|()| if existed { std::fs::create_dir(vault) } else { Ok(()) });
        if let Err(e) = cleaned {
            // RECOVER: the error below is what the person sees; a half-written new folder only costs a "2".
            eprintln!("[oxidian-setup] couldn't clean up {}: {e}", vault.display());
        }
    })?;
    Ok(())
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

/// Tells the person what happens next (what to choose in Obsidian's trust question), then opens the vault
/// when they ask for it (or only Obsidian, when the vault list couldn't be written).
fn finish(ui: &dyn Ui, places: &Places, obsidian: &Obsidian, vault: &Path, info: &JoinInfo, listed: Result<String>, reopening: bool) -> Result<()> {
    let open = ui.done(&finished(info, vault, &listed, obsidian));
    let obsidian = obsidian.exe.as_path();
    let launch = launch_link(listed.is_ok(), reopening, vault);

    if places.unattended {
        let id = listed.as_ref().map_or("no", String::as_str);
        eprintln!("[oxidian-setup] done: vault={} listed={id} obsidian={}", vault.display(), obsidian.display());
    }
    if !open {
        return Ok(());
    }
    if places.dry_run {
        eprintln!("[oxidian-setup] dry run: would start {} {}", obsidian.display(), launch.as_deref().unwrap_or(""));
        return Ok(());
    }
    match launch {
        Some(_) => obsidian_app::open_vault(obsidian, vault),
        None => obsidian_app::start(obsidian),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(kind: &str, by: &str, vault: &str, person: Option<&str>) -> JoinInfo {
        JoinInfo { kind: kind.into(), person_name: person.map(Into::into), by: by.into(), vault_name: vault.into() }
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

        let shown = offer(&hostile, &target, PathBuf::from(r"C:\Docs\Family"));
        assert_eq!(shown.server, target.server, "the address is the link's, never a server-chosen name");
        for field in [&shown.vault, &shown.who] {
            assert!(!field.chars().any(unsafe_char), "{field:?} carries a control or bidirectional character");
        }
        assert_eq!(shown.vault, "ylimaF x");
        assert!(shown.who.starts_with("Eve The vault's server: https://safe.example.com made this link to add this computer for Mallory to"), "{}", shown.who);

        let current = Obsidian { exe: PathBuf::from(r"C:\Obsidian.exe"), old: None };
        let done = finished(&hostile, Path::new(r"C:\Docs\Family"), &Err(fail("access denied")), &current);
        assert!(!done.vault.chars().any(unsafe_char) && !done.ready().chars().any(unsafe_char), "{:?}", done.vault);
        assert_eq!(done.vault, shown.vault);
        assert_eq!(done.unlisted.as_deref(), Some("access denied"));
        assert_eq!(finished(&hostile, Path::new("C:\\x"), &Ok("0123".into()), &current).unlisted, None);
        assert_eq!(done.old_obsidian, None);
    }
}
