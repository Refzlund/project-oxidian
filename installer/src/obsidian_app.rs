/*
    ──────────────────────────────
         Obsidian on this computer
    ──────────────────────────────
    Is Obsidian installed (and where), is it running, and opening a vault in it.

    → KEY: "installed" means an Obsidian.exe that exists. An empty `Programs\Obsidian` folder (left by an
      uninstall) or an uninstall entry pointing at a deleted folder does not count.
*/

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::failure::{Context, Result};
use crate::places::Places;
use crate::win;

/** @description Obsidian.exe, if Obsidian is installed: per-user, machine-wide, or wherever its uninstall entry says. */
pub fn find_installed(places: &Places) -> Option<PathBuf> {
    let mut candidates = vec![places.per_user_obsidian()];
    candidates.extend(places.program_files.iter().map(|dir| dir.join("Obsidian").join("Obsidian.exe")));
    if !places.sandboxed {
        for entry in win::uninstall_entries(|name| name == "Obsidian") {
            candidates.extend(entry.display_icon.as_deref().and_then(icon_path));
            candidates.extend(entry.install_location.map(|dir| PathBuf::from(dir.trim_matches('"')).join("Obsidian.exe")));
        }
    }
    candidates.into_iter().find(|exe| exe.is_file())
}

/**
 * @description Whether the Obsidian at `exe` was installed for everyone (Some(true)), for this user
 *   (Some(false)), or can't be told (None: no uninstall entry names it, or a test sandbox). Read from which
 *   uninstall list names it: the machine's (HKLM) or the user's (HKCU). electron-builder's installer records
 *   each install in the list of its mode (installer.nsh: `SHELL_CONTEXT`), so this is the installer's own
 *   record, wherever the folder is.
 */
pub fn registered_for_everyone(exe: &Path, places: &Places) -> Option<bool> {
    if places.sandboxed {
        return None;
    }
    registration(&win::uninstall_entries(|name| name == "Obsidian"), exe)
}

/// `registered_for_everyone` over Obsidian's uninstall entries: Some(machine) of those naming `exe` (by their
/// icon or their install folder), the machine's list winning; None when none names it.
fn registration(entries: &[win::UninstallEntry], exe: &Path) -> Option<bool> {
    let names_exe = |entry: &&win::UninstallEntry| {
        let icon = entry.display_icon.as_deref().and_then(icon_path);
        let location = entry.install_location.as_ref().map(|dir| PathBuf::from(dir.trim_matches('"')).join("Obsidian.exe"));
        [icon, location].into_iter().flatten().any(|path| same_path(&path, exe))
    };
    // The machine's list wins: an install for everyone is the one only an administrator may update.
    entries.iter().filter(names_exe).map(|entry| entry.machine).max()
}

/// Whether two paths name the same file, as Windows compares them (letter case aside).
fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}

/**
 * @description Whether the Obsidian at `exe` may be running for ANOTHER signed-in user: an Obsidian.exe in
 *   another Windows session that runs from `exe`, or whose path Windows won't tell (another user's process,
 *   to a program that isn't an administrator), which counts as "may be", so setup doesn't update a program
 *   that someone else is using. Never in a test sandbox.
 */
pub fn open_for_another_user(exe: &Path, places: &Places) -> bool {
    if places.sandboxed {
        return false;
    }
    match (win::processes(), win::current_session()) {
        (Some(list), Some(session)) => obsidian_elsewhere(&list, session, exe, win::process_path),
        _ => true,
    }
}

/// `open_for_another_user` over a process list; `path_of` reads a process's executable (None: unknown).
fn obsidian_elsewhere(list: &[win::ProcessEntry], session: u32, exe: &Path, path_of: impl Fn(u32) -> Option<PathBuf>) -> bool {
    list.iter()
        .filter(|p| p.exe_name.eq_ignore_ascii_case("Obsidian.exe") && p.session != Some(session))
        .any(|p| path_of(p.pid).is_none_or(|path| same_path(&path, exe)))
}

/// The file in an uninstall entry's `DisplayIcon` (`"C:\…\Obsidian.exe",0` → `C:\…\Obsidian.exe`).
fn icon_path(icon: &str) -> Option<PathBuf> {
    let file = match icon.rsplit_once(',') {
        Some((file, index)) if index.trim().parse::<i32>().is_ok() => file,
        _ => icon,
    };
    let file = file.trim().trim_matches('"');
    Path::new(file).file_name().is_some_and(|n| n.eq_ignore_ascii_case("Obsidian.exe")).then(|| PathBuf::from(file))
}

/**
 * @description Whether Obsidian is running in THIS Windows session (in a sandbox: never, as a running
 *   Obsidian can't touch it). Another signed-in user's Obsidian writes their own vault list, not this
 *   user's, so it doesn't count. When Windows won't list processes, the answer is "running", so setup asks
 *   rather than risk Obsidian overwriting the list.
 */
pub fn is_running(places: &Places) -> bool {
    if places.sandboxed {
        return false;
    }
    match (win::processes(), win::current_session()) {
        (Some(list), Some(session)) => obsidian_in_session(&list, session),
        _ => true,
    }
}

/**
 * @description Asks every Obsidian window in THIS Windows session to close, as its close box would
 *   (WM_CLOSE): Obsidian then closes as it always does, saving what it saves on close. Nothing is forced, so
 *   an Obsidian that keeps running (in the tray, say) stays open, and the close question says so. Another
 *   user's Obsidian is never touched. Nothing in a test sandbox.
 *
 * → Checked in Windows Sandbox (2026-12-12): Obsidian 1.7.6 with two vaults open, each with a pop-out window
 *   (4 windows), and 1.15.1 with two vaults and one pop-out (3 windows), both quit entirely, every process
 *   gone within a second. Closing its windows this way also marks those vaults not open in obsidian.json, as
 *   closing them by hand does. Not checked: an Obsidian kept in the tray by a plugin.
 * @returns how many windows were asked
 */
pub fn ask_to_close(places: &Places) -> usize {
    if places.sandboxed {
        return 0;
    }
    let (Some(list), Some(session)) = (win::processes(), win::current_session()) else { return 0 };
    let targets = windows_to_close(&win::top_level_windows(), &obsidian_pids(&list, session));
    eprintln!("[oxidian-setup] asking {} Obsidian window(s) to close", targets.len());
    targets.iter().for_each(|&hwnd| win::ask_to_close(hwnd));
    targets.len()
}

/// The ids of the Obsidian.exe processes in `session`.
fn obsidian_pids(list: &[win::ProcessEntry], session: u32) -> Vec<u32> {
    list.iter().filter(|p| p.exe_name.eq_ignore_ascii_case("Obsidian.exe") && p.session == Some(session)).map(|p| p.pid).collect()
}

/// The windows to ask to close: every visible, unowned top-level window of those processes (each vault's
/// window and each pop-out). Hidden helper windows and owned ones (dialogs, which close with their owner) are
/// left alone: they aren't what a person closes.
fn windows_to_close(windows: &[win::TopWindow], obsidian: &[u32]) -> Vec<isize> {
    windows.iter().filter(|w| w.visible && !w.owned && obsidian.contains(&w.pid)).map(|w| w.hwnd).collect()
}

/// Whether `list` holds an Obsidian.exe in `session`. A process whose session Windows won't tell can't be
/// this user's own (their processes always answer), so it doesn't count.
fn obsidian_in_session(list: &[win::ProcessEntry], session: u32) -> bool {
    list.iter().any(|p| p.exe_name.eq_ignore_ascii_case("Obsidian.exe") && p.session == Some(session))
}

/**
 * @description `obsidian://open?path=<path>`, the path encoded as JavaScript's encodeURIComponent does (the
 *   form Obsidian decodes).
 */
pub fn open_url(vault: &Path) -> String {
    const COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    format!("obsidian://open?path={}", percent_encoding::utf8_percent_encode(&vault.to_string_lossy(), COMPONENT))
}

/**
 * @description Opens the vault in Obsidian: starts Obsidian.exe with the `obsidian://open` link as its
 *   argument, as Windows does for that link. Starting the program directly also works before Obsidian has
 *   run once to register its link handler. Falls back to the shell (ShellExecuteW) if it can't be started.
 */
pub fn open_vault(obsidian: &Path, vault: &Path) -> Result<()> {
    let url = open_url(vault);
    // Command starts Obsidian directly (CreateProcessW): no cmd re-parses the link.
    match Command::new(obsidian).arg(&url).spawn() {
        Ok(_) => Ok(()),
        Err(_) => win::shell_open(&url).context("Couldn't open Obsidian."),
    }
}

/** @description Starts Obsidian with no vault named (it opens the vault it had open, or its vault picker). */
pub fn start(obsidian: &Path) -> Result<()> {
    Command::new(obsidian).spawn().map(drop).context("Couldn't start Obsidian.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_obsidian_in_this_session_counts() {
        let process = |name: &str, session: Option<u32>| win::ProcessEntry { pid: 0, exe_name: name.into(), session };
        assert!(obsidian_in_session(&[process("explorer.exe", Some(1)), process("obsidian.EXE", Some(1))], 1));
        assert!(!obsidian_in_session(&[process("Obsidian.exe", Some(2)), process("Obsidian.exe", None)], 1));
        assert!(!obsidian_in_session(&[process("Obsidian Helper.exe", Some(1))], 1));
    }

    /// Every Obsidian window a person would close (each vault's, each pop-out) in this session, and nothing
    /// else: not hidden helpers, not owned dialogs, not another program's, not another session's Obsidian.
    #[test]
    fn close_obsidian_asks_each_of_its_windows_in_this_session_and_nothing_else() {
        let process = |pid, name: &str, session| win::ProcessEntry { pid, exe_name: name.into(), session: Some(session) };
        let list = [process(10, "Obsidian.exe", 1), process(11, "obsidian.exe", 1), process(20, "Obsidian.exe", 2), process(30, "notepad.exe", 1)];
        let pids = obsidian_pids(&list, 1);
        assert_eq!(pids, [10, 11]);
        let window = |hwnd, pid, visible, owned| win::TopWindow { hwnd, pid, visible, owned };
        let windows = [
            window(1, 10, true, false),
            window(2, 10, true, false),
            window(3, 11, true, false),
            window(4, 10, false, false),
            window(5, 10, true, true),
            window(6, 20, true, false),
            window(7, 30, true, false),
        ];
        assert_eq!(windows_to_close(&windows, &pids), [1, 2, 3], "every visible window of any Obsidian process (vaults, pop-outs); no hidden, owned, other session's or other program's");
    }

    /// Which uninstall list names an Obsidian decides who it is for, matched by its icon or folder; the
    /// machine's list wins; an entry for another folder says nothing.
    #[test]
    fn the_uninstall_list_naming_the_exe_says_who_it_is_for() {
        let exe = Path::new(r"D:\Apps\Obsidian\Obsidian.exe");
        let entry = |machine, icon: Option<&str>, location: Option<&str>| win::UninstallEntry { machine, display_icon: icon.map(Into::into), install_location: location.map(Into::into) };
        let machine_by_folder = entry(true, None, Some(r#""d:\apps\obsidian""#));
        let user_by_icon = entry(false, Some(r"D:\Apps\Obsidian\Obsidian.exe,0"), None);
        let elsewhere = entry(true, Some(r"C:\Program Files\Obsidian\Obsidian.exe,0"), None);
        assert_eq!(registration(std::slice::from_ref(&machine_by_folder), exe), Some(true), "by folder, quoted, letter case aside");
        assert_eq!(registration(std::slice::from_ref(&user_by_icon), exe), Some(false));
        assert_eq!(registration(&[user_by_icon, machine_by_folder], exe), Some(true), "the machine's list wins");
        assert_eq!(registration(&[elsewhere], exe), None, "another install says nothing about this one");
        assert_eq!(registration(&[], exe), None);
    }

    /// Another user's Obsidian counts when it runs from this install or its path can't be read; one from
    /// another folder, and this user's own (handled by the close screen), don't.
    #[test]
    fn another_users_obsidian_from_this_folder_counts() {
        let exe = Path::new(r"C:\Program Files\Obsidian\Obsidian.exe");
        let process = |pid, name: &str, session| win::ProcessEntry { pid, exe_name: name.into(), session: Some(session) };
        let paths = |pid: u32| match pid {
            1 => Some(PathBuf::from(r"c:\program files\obsidian\obsidian.exe")),
            2 => Some(PathBuf::from(r"D:\Other\Obsidian.exe")),
            _ => None,
        };
        assert!(obsidian_elsewhere(&[process(1, "Obsidian.exe", 2)], 1, exe, paths), "same file, letter case aside");
        assert!(obsidian_elsewhere(&[process(3, "Obsidian.exe", 2)], 1, exe, paths), "a path Windows won't tell counts");
        assert!(!obsidian_elsewhere(&[process(2, "Obsidian.exe", 2)], 1, exe, paths), "another install");
        assert!(!obsidian_elsewhere(&[process(1, "Obsidian.exe", 1)], 1, exe, paths), "this user's own");
        assert!(!obsidian_elsewhere(&[process(3, "explorer.exe", 2)], 1, exe, paths));
    }

    #[test]
    fn the_executable_in_an_uninstall_icon() {
        assert_eq!(icon_path(r"C:\Program Files\Obsidian\Obsidian.exe,0"), Some(PathBuf::from(r"C:\Program Files\Obsidian\Obsidian.exe")));
        assert_eq!(icon_path(r#""C:\Users\a, b\AppData\Local\Programs\Obsidian\Obsidian.exe",0"#), Some(PathBuf::from(r"C:\Users\a, b\AppData\Local\Programs\Obsidian\Obsidian.exe")));
        assert_eq!(icon_path(r"C:\Program Files\Obsidian\Obsidian.exe"), Some(PathBuf::from(r"C:\Program Files\Obsidian\Obsidian.exe")));
        assert_eq!(icon_path(r"C:\Program Files\Obsidian\icon.ico,0"), None);
    }

    #[test]
    fn the_open_link_encodes_the_path_like_encode_uri_component() {
        assert_eq!(open_url(Path::new(r"C:\Users\Ærø\Documents\Family & Home")), "obsidian://open?path=C%3A%5CUsers%5C%C3%86r%C3%B8%5CDocuments%5CFamily%20%26%20Home");
        assert_eq!(open_url(Path::new(r"D:\a-b_c.d!e~f*g'h(i)")), "obsidian://open?path=D%3A%5Ca-b_c.d!e~f*g'h(i)");
    }
}
