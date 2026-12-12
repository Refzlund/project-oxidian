/*
    ──────────────────────────────
        Oxidian setup for Windows
    ──────────────────────────────
    `Oxidian setup ~https~host~vault~code.exe`: joins a vault from a join link with no other step. It finds
    the link (its own file name), checks it with the vault's server, asks once (join this vault, into this
    folder?), fetches the ready vault, installs Obsidian if missing or updates it if older than the newest
    (obsidian_version.rs), adds the vault to Obsidian's vault list and opens it. The Oxidian plugin inside the vault then joins by itself on its first start (it reads
    `.oxidian/join.json`). See Docs/Easy setup (design).md → "The desktop installer".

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
use std::time::Duration;

use failure::{Context, Failure, Result, fail};
use join::JoinTarget;
use join_server::{CodeState, JoinInfo};
use obsidian_release::{Asset, Scope};
use obsidian_version::Version;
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

/// The whole flow, in the order the person meets it.
fn run(ui: &dyn Ui, places: &Places) -> Result<()> {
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

    let obsidian = ensure_obsidian(ui, places, &agent)?;
    progress.stop_if_cancelled()?;
    wait_for_obsidian_to_close(ui, places, false)?;

    // From here on nothing stops halfway; a Cancel that came in just before still counts.
    progress.close_cancel()?;
    ui.step(Step::List, StepState::Running);
    // Minutes may have passed since the offer: take the next free name if the chosen folder filled up.
    let vault = if vault_files::is_free(&chosen) { chosen } else { vault_files::free_folder(&parent, &name) };
    progress.update(&format!("Writing the vault into {}", vault.display()), None);
    write_vault(&ready_vault, &vault)?;
    let listed = vault_list::register(&places.obsidian_json(), &vault);
    ui.step(Step::List, StepState::Done);

    finish(ui, places, &obsidian, &vault, &info, listed)
}

/** The Obsidian the vault opens in, and what the finish screen says about it. */
struct Obsidian {
    exe: PathBuf,
    /** Why it may be too old for the vault, when setup couldn't check or update it (`Finished::old_obsidian`). */
    old: Option<String>,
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

/**
 * @description Makes sure Obsidian is installed and not older than the newest release: installs it when
 *   there is none, updates it when its installer version is older (obsidian_version.rs), and keeps it as it
 *   is when it is current.
 *
 * → KEY (decided 2026-12-12, the owner may change it): when setup can't CHECK (GitHub unreachable or rate
 *   limited) or the UPDATE fails (download, signature, installer, a No to Windows' administrator question),
 *   setup goes on with the Obsidian that is there and says so on the finish screen. The vault is fetched by
 *   then and may well work (the old Obsidian may be new enough), and a failed join keeps its join file, so
 *   installing Obsidian by hand later finishes the job. Only Cancel stops setup, and a failed update that
 *   leaves no Obsidian at all.
 */
fn ensure_obsidian(ui: &dyn Ui, places: &Places, agent: &ureq::Agent) -> Result<Obsidian> {
    let Some(exe) = obsidian_app::find_installed(places) else {
        let exe = install_obsidian(ui, places, agent)?;
        return Ok(Obsidian { exe, old: None });
    };

    let installed = obsidian_version::installed(&exe);
    ui.step(Step::Obsidian, StepState::Running);
    let progress = ui.progress();
    progress.update("Checking whether this computer's Obsidian is the newest", None);
    let newest = match obsidian_release::find_installer(agent) {
        Ok(asset) => asset,
        Err(e) => {
            // RECOVER: the Obsidian that is there may be new enough; the finish screen says it wasn't checked.
            eprintln!("[oxidian-setup] couldn't check for a newer Obsidian: {e}");
            ui.step(Step::Obsidian, StepState::Skipped);
            let which = installed.map_or_else(|| "this computer's Obsidian".to_string(), |v| format!("this computer's Obsidian {v}"));
            return Ok(Obsidian { exe, old: Some(format!("Setup couldn't check whether {which} is the newest ({}).", short(&e))) });
        }
    };
    let newest_version = obsidian_release::installer_version(&newest.name).expect("pick_installer only picks a versioned installer");
    if !obsidian_version::needs_update(installed, newest_version) {
        ui.step(Step::Obsidian, StepState::Skipped);
        return Ok(Obsidian { exe, old: None });
    }

    ui.step(Step::Obsidian, StepState::Updating);
    match update_obsidian(ui, places, agent, &exe, installed, &newest, newest_version) {
        Ok(Obsidian { exe, old }) => {
            ui.step(Step::Obsidian, StepState::Updated);
            Ok(Obsidian { exe, old })
        }
        Err(Failure::Cancelled) => Err(Failure::Cancelled),
        Err(e) => {
            // RECOVER (see KEY above): go on with the old Obsidian, unless the failed installer took it away.
            eprintln!("[oxidian-setup] couldn't update Obsidian: {e}");
            let Some(exe) = obsidian_app::find_installed(places) else { return Err(e) };
            ui.step(Step::Obsidian, StepState::Skipped);
            let from = installed.map_or_else(|| "this computer's Obsidian".to_string(), |v| format!("this computer's Obsidian {v}"));
            Ok(Obsidian { exe, old: Some(format!("Setup couldn't update {from} to the newest, {newest_version} ({}), so the vault opens in the one it has.", short(&e))) })
        }
    }
}

/// A failure's first sentence, for a note in parentheses: what went wrong, without its advice ("…, or install
/// Obsidian from obsidian.md first", which the note gives in its own words) or its "Details".
fn short(failure: &Failure) -> String {
    let text = failure.to_string();
    let paragraph = text.split("\n\n").next().unwrap_or_default();
    let sentence = paragraph.split(". ").next().unwrap_or_default();
    sentence.trim_end_matches('.').to_string()
}

/// Installs the newest Obsidian on a computer that has none. @returns the installed Obsidian.exe
fn install_obsidian(ui: &dyn Ui, places: &Places, agent: &ureq::Agent) -> Result<PathBuf> {
    ui.step(Step::Obsidian, StepState::Running);
    let progress = ui.progress();
    progress.update("Looking for the newest Obsidian", None);
    let asset = obsidian_release::find_installer(agent)?;
    if places.dry_run {
        ui.note(&format!("Dry run: would download and run {} ({} bytes, {}) from {}.", asset.name, asset.size, asset.digest.as_deref().unwrap_or("no digest"), asset.browser_download_url));
        ui.step(Step::Obsidian, StepState::Done);
        return Ok(places.per_user_obsidian());
    }

    download_and_run(ui, places, agent, &asset, Scope::ThisUser, "Installing Obsidian.", None)?;
    let exe = obsidian_app::find_installed(places).ok_or_else(|| fail("Obsidian's installer finished, but setup can't find Obsidian. Install it from obsidian.md, then run this setup again."))?;
    ui.step(Step::Obsidian, StepState::Done);
    Ok(exe)
}

/**
 * @description Runs `newest`'s installer over the older Obsidian at `exe`, for whoever it was installed for
 *   (`obsidian_release::scope_of`), once Obsidian is closed.
 * @returns the Obsidian to open, with a note when the installer ran but Obsidian still reports an older
 *   version (so the finish screen doesn't claim an update that didn't take)
 */
fn update_obsidian(ui: &dyn Ui, places: &Places, agent: &ureq::Agent, exe: &Path, installed: Option<Version>, newest: &Asset, version: Version) -> Result<Obsidian> {
    let from = installed.map_or_else(|| "Setup can't tell which Obsidian this is, so it installs the newest over it".to_string(), |v| format!("Obsidian {v} is older than the newest, {version}"));
    if places.dry_run {
        ui.note(&format!("Dry run: {from}. Would download and run {} ({} bytes, {}) from {} over {}.", newest.name, newest.size, newest.digest.as_deref().unwrap_or("no digest"), newest.browser_download_url, exe.display()));
        return Ok(Obsidian { exe: exe.to_path_buf(), old: None });
    }

    let scope = obsidian_release::scope_of(exe, &places.program_files);
    download_and_run(ui, places, agent, newest, scope, &format!("Updating Obsidian to {version}."), Some(&from))?;
    let exe = obsidian_app::find_installed(places).ok_or_else(|| fail("Obsidian's installer finished, but setup can't find Obsidian. Install it from obsidian.md, then run this setup again."))?;
    let now = obsidian_version::installed(&exe);
    eprintln!("[oxidian-setup] updated Obsidian at {}: {} -> {}", exe.display(), installed.map_or("unknown".into(), |v| v.to_string()), now.map_or("unknown".into(), |v| v.to_string()));
    let old = obsidian_version::needs_update(now, version).then(|| match now {
        Some(now) => format!("Obsidian's installer finished, but this computer's Obsidian still says it is {now}, older than the newest, {version}."),
        None => format!("Obsidian's installer finished, but setup can't tell whether this computer's Obsidian is now the newest, {version}."),
    });
    Ok(Obsidian { exe, old })
}

/**
 * @description Downloads `asset` into a temp folder of its own, then runs it silently for `scope`, and
 *   removes the folder again.
 * @param doing - what the screen says while the installer runs
 * @param updating - for an update, why (the download line leads with it); setup then also waits for
 *   Obsidian to close before the installer runs, as the installer would close it unasked
 */
fn download_and_run(ui: &dyn Ui, places: &Places, agent: &ureq::Agent, asset: &Asset, scope: Scope, doing: &str, updating: Option<&str>) -> Result<()> {
    let progress = ui.progress();
    // A folder of our own: Obsidian's installer runs from it, and nothing else is in it.
    let dir = places.temp.join(format!("oxidian-setup-{}", win::random_bytes::<6>().iter().map(|b| format!("{b:02x}")).collect::<String>()));
    std::fs::create_dir_all(&dir).context("Couldn't create a temp folder for Obsidian's installer.")?;
    let installed = obsidian_release::download_installer(agent, asset, &dir, updating, progress).and_then(|installer| {
        if updating.is_some() {
            wait_for_obsidian_to_close(ui, places, true)?;
            // Back from the close screen (if it showed) to the steps.
            ui.step(Step::Obsidian, StepState::Updating);
        }
        obsidian_release::run_installer(&installer, scope, doing, progress)
    });
    if let Err(e) = std::fs::remove_dir_all(&dir) {
        // RECOVER: a leftover installer in the temp folder harms nothing; Windows' disk clean-up removes it.
        eprintln!("[oxidian-setup] couldn't remove {}: {e}", dir.display());
    }
    installed
}

/// Obsidian rewrites its vault list when it quits, so it must be closed before setup adds the vault; and
/// Obsidian's installer closes it unasked (unsaved work and all), so it must be closed before an update.
/// Never closed by setup itself. Looks again every second, so setup goes on by itself once the person has
/// closed it. `updating`: it must close for an update (the screen says so).
fn wait_for_obsidian_to_close(ui: &dyn Ui, places: &Places, updating: bool) -> Result<()> {
    while obsidian_app::is_running(places) {
        if ui.obsidian_is_open(updating, Duration::from_secs(1)) == Some(false) {
            return Err(Failure::Cancelled);
        }
    }
    Ok(())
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

/// Tells the person what happens next (what to choose in Obsidian's trust question), then opens the vault
/// when they ask for it (or only Obsidian, when the vault list couldn't be written).
fn finish(ui: &dyn Ui, places: &Places, obsidian: &Obsidian, vault: &Path, info: &JoinInfo, listed: Result<String>) -> Result<()> {
    let open = ui.done(&finished(info, vault, &listed, obsidian));
    let obsidian = obsidian.exe.as_path();
    let launch = listed.as_ref().ok().map(|_| obsidian_app::open_url(vault));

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

    #[test]
    fn a_note_quotes_only_what_went_wrong() {
        let advice = fail("Obsidian's download list (GitHub) answered 403. Try again in a little while, or install Obsidian from obsidian.md first.");
        assert_eq!(short(&advice), "Obsidian's download list (GitHub) answered 403");
        let detailed = fail("Couldn't download Obsidian: GitHub answered 503.\n\nDetails: connection reset");
        assert_eq!(short(&detailed), "Couldn't download Obsidian: GitHub answered 503");
    }
}
