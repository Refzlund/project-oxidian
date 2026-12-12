/*
    ──────────────────────────────
        Oxidian setup for Windows
    ──────────────────────────────
    `Oxidian setup ~https~host~vault~code.exe`: joins a vault from a join link with no other step. It finds
    the link (its own file name), checks it with the vault's server, fetches the ready vault, installs
    Obsidian if missing, asks where the vault goes, adds it to Obsidian's vault list and opens it. The
    Oxidian plugin inside the vault then joins by itself on its first start (it reads `.oxidian/join.json`).
    See Docs/Easy setup (design).md → "The desktop installer".

    Build: `cargo build --release` in this folder → target/release/oxidian-setup.exe. Test: `cargo test`;
    end to end against a local server: `bun installer/scripts/e2e-local.ts` from the repository root.

    → KEY: the join code is only LOOKED at here (`/info`, `/vault.zip`); nothing in this program uses it up.
    → KEY: test switches (no dialogs, no launches, a sandbox instead of the real AppData): see places.rs.
*/
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod failure;
mod http;
mod join;
mod join_server;
mod join_source;
mod obsidian_app;
mod obsidian_release;
mod places;
mod ui;
mod vault_files;
mod vault_list;
mod win;

use std::path::{Path, PathBuf};

use failure::{Context, Failure, Result, fail};
use join::JoinTarget;
use join_server::{CodeState, JoinInfo};
use places::Places;
use ui::{Answer, Ui};

fn main() {
    // DLLs this program loads later come from System32 only, not from the Downloads folder it runs in.
    // SAFETY: a process-wide setting with no pointers.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_SYSTEM32);
    }

    let ui = Ui { unattended: places::unattended() };
    std::panic::set_hook(Box::new(move |info| ui.error(&format!("Setup stopped unexpectedly. Please tell the person who sent you the link.\n\nDetails: {info}"))));

    let code = match Places::from_env().and_then(|places| run(&ui, &places)) {
        Ok(()) => 0,
        Err(Failure::Cancelled) => 2,
        Err(failure) => {
            ui.error(&failure.to_string());
            1
        }
    };
    std::process::exit(code);
}

/// The whole flow, in the order the person meets it.
fn run(ui: &Ui, places: &Places) -> Result<()> {
    let exe = std::env::current_exe().context("Setup can't find its own file.")?;
    let target = join_source::find_join_target(ui, &exe)?;
    let agent = http::agent();

    let info = match join_server::code_state(&agent, &target)? {
        CodeState::Usable(info) => info,
        CodeState::Unusable => {
            return Err(fail("This link has been used or has expired. Join links work once.\n\nAsk the person who sent it to make a new one."));
        }
    };
    if !ui.confirm(&welcome(&info, &target)) {
        return Err(Failure::Cancelled);
    }

    // Fetched before anything is installed, so a vault the server can't hand out stops setup at once.
    let ready_vault = ui.with_progress("Getting your vault", |progress| {
        progress.update(&format!("Downloading the vault from {}", target.server), None);
        join_server::ready_vault(&agent, &target, &info.by_label())
    })?;

    let obsidian = ensure_obsidian(ui, places, &agent)?;
    let vault = choose_vault_folder(ui, places, &join::vault_folder_name(&info.vault_name))?;
    wait_for_obsidian_to_close(ui, places)?;
    write_vault(&ready_vault, &vault)?;

    let listed = vault_list::register(&places.obsidian_json(), &vault);
    finish(ui, places, &obsidian, &vault, &info, listed)
}

/// The first question. The server's address leads, because it is the one line the server can't choose: the
/// names after it are the server's own words (made dialog-safe by `join_server::label`).
fn welcome(info: &JoinInfo, target: &JoinTarget) -> String {
    let (by, vault) = (info.by_label(), info.vault_label());
    let who = if info.kind == "device" {
        format!("{by} made this link to add this computer for {} to the Obsidian vault \u{ab}{vault}\u{bb}.", info.person_label())
    } else {
        format!("{by} invited you to the Obsidian vault \u{ab}{vault}\u{bb}.")
    };
    format!(
        "The vault's server: {}\n\n{who}\n\nSetup will:\n\u{2022} install Obsidian, if this computer doesn't have it yet\n\u{2022} ask where to put the vault\n\u{2022} open it in Obsidian, ready to sync\n\nContinue?",
        target.server
    )
}

/// The installed Obsidian.exe, installing Obsidian first when there is none.
fn ensure_obsidian(ui: &Ui, places: &Places, agent: &ureq::Agent) -> Result<PathBuf> {
    if let Some(exe) = obsidian_app::find_installed(places) {
        return Ok(exe);
    }

    ui.with_progress("Installing Obsidian", |progress| {
        progress.update("Looking for the newest Obsidian", None);
        let asset = obsidian_release::find_installer(agent)?;
        if places.dry_run {
            ui.inform(&format!("Dry run: would download and run {} ({} bytes, {}) from {}.", asset.name, asset.size, asset.digest.as_deref().unwrap_or("no digest"), asset.browser_download_url));
            return Ok(());
        }
        // A folder of our own: Obsidian's installer runs from it, and nothing else is in it.
        let dir = places.temp.join(format!("oxidian-setup-{}", win::random_bytes::<6>().iter().map(|b| format!("{b:02x}")).collect::<String>()));
        std::fs::create_dir_all(&dir).context("Couldn't create a temp folder for Obsidian's installer.")?;
        let installed = obsidian_release::download_installer(agent, &asset, &dir, progress).and_then(|installer| obsidian_release::run_installer(&installer, progress));
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            // RECOVER: a leftover installer in the temp folder harms nothing; Windows' disk clean-up removes it.
            eprintln!("[oxidian-setup] couldn't remove {}: {e}", dir.display());
        }
        installed
    })?;

    if places.dry_run {
        return Ok(places.per_user_obsidian());
    }
    obsidian_app::find_installed(places).ok_or_else(|| fail("Obsidian's installer finished, but setup can't find Obsidian. Install it from obsidian.md, then run this setup again."))
}

/// `Documents\<name>` (or a free variant), unless the person picks another parent folder.
fn choose_vault_folder(ui: &Ui, places: &Places, name: &str) -> Result<PathBuf> {
    let suggested = vault_files::free_folder(&places.documents, name);
    let question = format!("Put the vault here?\n\n{}\n\nYes: put it there.\nNo: choose another place.", suggested.display());
    match ui.ask(&question) {
        Answer::Yes => Ok(suggested),
        Answer::Cancel => Err(Failure::Cancelled),
        Answer::No => {
            let parent = ui.pick_folder(&format!("Choose where the vault \u{ab}{name}\u{bb} goes"), &places.documents).ok_or(Failure::Cancelled)?;
            Ok(vault_files::free_folder(&parent, name))
        }
    }
}

/// Obsidian rewrites its vault list when it quits, so it must be closed before setup adds the vault.
fn wait_for_obsidian_to_close(ui: &Ui, places: &Places) -> Result<()> {
    while obsidian_app::is_running(places) {
        let ask = "Obsidian is open. Please close it (every Obsidian window, and its icon by the clock if it has one), then click Retry.\n\nSetup needs it closed to add the new vault to Obsidian's list.";
        if !ui.retry(ask) {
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

/// Tells the person what happens next, then opens the vault (or Obsidian, when the vault list couldn't be written).
fn finish(ui: &Ui, places: &Places, obsidian: &Path, vault: &Path, info: &JoinInfo, listed: Result<String>) -> Result<()> {
    let trust = "If Obsidian asks whether you trust the author of this vault, choose \u{ab}Trust author and enable plugins\u{bb}: that turns on Oxidian, which then joins by itself.";
    let launch = match &listed {
        Ok(_) => {
            ui.inform(&format!("Your vault \u{ab}{}\u{bb} is ready in\n{}\n\nObsidian opens it when you click OK. {trust}", info.vault_label(), vault.display()));
            Some(obsidian_app::open_url(vault))
        }
        Err(failure) => {
            ui.warn(&format!(
                "Your vault \u{ab}{}\u{bb} is ready in\n{}\n\nbut setup couldn't add it to Obsidian's list of vaults ({failure}).\n\nWhen Obsidian opens, choose \u{ab}Open folder as vault\u{bb} and pick that folder. {trust}",
                info.vault_label(),
                vault.display()
            ));
            None
        }
    };

    if places.unattended {
        let id = listed.as_ref().map_or("no", String::as_str);
        eprintln!("[oxidian-setup] done: vault={} listed={id} obsidian={}", vault.display(), obsidian.display());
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
}
