/*
    ──────────────────────────────
       Installing Obsidian itself
    ──────────────────────────────
    Finds the newest Obsidian for Windows on Obsidian's own GitHub releases, downloads it (checked against
    the size and SHA-256 GitHub lists for it), and runs it silently: for this user, or, to update an Obsidian
    installed for everyone, for everyone (as administrator).

    → KEY (checked 2026-12-12 against the GitHub API): since v1.6.5 each release has ONE Windows installer,
      `Obsidian-<version>.exe` (~340 MB, for every CPU). Up to v1.6.3 there were four: `Obsidian.<v>.exe`,
      `-32.exe`, `-arm64.exe` and `-allusers.exe`; only the first is the plain per-user installer. Not every
      release carries one (v1.13.8 has none), so the newest that does is used.
    → KEY: the installer is NSIS ("Nullsoft Install System v3.04" in its manifest, requestedExecutionLevel
      asInvoker) built by electron-builder (Obsidian's uninstall entry is a UUID key with
      `QuietUninstallString … /S`, electron-builder's layout). So `/S` is NSIS's silent switch, and
      `/currentuser` and `/allusers` are electron-builder's per-user and machine-wide switches. Read
      2026-12-12 from electron-builder's templates/nsis/assistedInstaller.nsh (initMultiUser): with neither,
      the mode follows the install already recorded (HKLM or HKCU `InstallLocation`); `/allusers` forces
      machine-wide (Program Files, needs an administrator) and `/currentuser` per-user
      (%LOCALAPPDATA%\Programs\Obsidian, none needed). So an update passes the mode of the install it
      replaces, which `scope_of` reads from the uninstall list that records it. The uninstall entry of an
      Obsidian installed for everyone reads `"…\Uninstall Obsidian.exe" /allusers /S`.
    → KEY: run over an installed Obsidian, the installer replaces the program and keeps everything else:
      settings and the vault list are in %APPDATA%\obsidian, vaults wherever they are. Checked in Windows
      Sandbox 2026-12-12, 1.7.6 → 1.15.1: obsidian.json, a file of our own in %APPDATA%\obsidian and a
      vault's note were all still there. An older app update left in that folder (`obsidian-1.7.6.asar`)
      was gone, and Obsidian's first start logged that it loaded the installed `resources\obsidian.asar`,
      "Latest version is 1.15.1", so the vault's first start already runs the new app.
    → GOTCHA: electron-builder's installer checks for the running app and, in silent mode, answers its own
      "close it?" question with yes, then kills it (templates/nsis/include/allowOnlyOneInstallerInstance.nsh,
      _CHECK_APP_RUNNING_BODY: `MessageBox … /SD IDOK`, then KILL_PROCESS; read 2026-12-12, not tried against
      Obsidian's build). That would close Obsidian with unsaved work, so the flow (main.rs) waits for the
      person to close Obsidian right before it runs the installer, and never closes it itself.
    → KEY: between its checks and its start, nobody may swap the installer: it lies in a temp folder this
      user (and so any program they run) can write. `Checked` holds the FILE open, denying writes, renames and
      deletes, from before its size, SHA-256 and signature are read off the disk through that handle until it
      has run. The handle pins the file, not the PATH: a junction in the path can be re-pointed meanwhile. So
      the installer starts from the path Windows reports for the held handle (`win::final_path`), read
      right before it starts, in that file's own folder.
    → KEY: before it runs, the installer's Authenticode signature must be valid and its signer Obsidian's
      company, "Dynalist Inc" (read 2026-12-12 with Get-AuthenticodeSignature from the published
      Obsidian-1.15.1.exe: CN=Dynalist Inc, O=Dynalist Inc, issued by "Microsoft ID Verified CS EOC CA 03";
      the installed Obsidian.exe is signed by the same name). The certificate itself is short-lived and
      changes, so the NAME is checked, not a thumbprint. A new signer name means setup refuses and points at
      obsidian.md, which fails safe.
*/

use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use ureq::Agent;

use crate::failure::{Context, Result, fail};
use crate::http::{self, Downloaded, JsonReply};
use crate::obsidian_version::Version;
use crate::ui::Progress;

/** Obsidian's release list on GitHub's API. */
pub const RELEASES: &str = "https://api.github.com/repos/obsidianmd/obsidian-releases/releases";
/** Whose Authenticode signature Obsidian's installer carries (Obsidian's company). */
const OBSIDIAN_SIGNER: &str = "Dynalist Inc";

/** Every Obsidian download must come from here (GitHub then redirects to its file storage). */
const DOWNLOAD_PREFIX: &str = "https://github.com/obsidianmd/obsidian-releases/releases/download/";
const MAX_INSTALLER: u64 = 1 << 30;

/** A GitHub release, as much of it as setup reads. */
#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

/** One downloadable file of a release. */
#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub name: String,
    /** Bytes. */
    pub size: u64,
    /** `sha256:<hex>`, on files GitHub has hashed (every file uploaded since mid-2025). */
    pub digest: Option<String>,
    pub browser_download_url: String,
}

/**
 * @description The version of the plain Windows installer `name`: `Obsidian-1.15.1.exe` (since v1.6.5) or
 *   `Obsidian.1.6.3.exe` (before). The version it installs is the one Obsidian.exe then carries.
 * @returns None for any other file, `-32`, `-arm64` and `-allusers` included
 */
pub fn installer_version(name: &str) -> Option<Version> {
    let version = name.strip_prefix("Obsidian")?.strip_suffix(".exe")?.strip_prefix(['-', '.'])?;
    Version::parse(version)
}

/** @description Whether `name` is the plain Windows installer (see `installer_version`). */
pub fn is_windows_installer(name: &str) -> bool {
    installer_version(name).is_some()
}

/** Who an Obsidian is installed for, and so how its installer must run. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /** This user only (%LOCALAPPDATA%\Programs\Obsidian): no administrator needed. What setup installs. */
    ThisUser,
    /** Everyone on the computer (Program Files): only an administrator may update it. */
    Everyone,
}

impl Scope {
    /** @description How the screen and the log name it. */
    pub fn label(self) -> &'static str {
        match self {
            Scope::ThisUser => "for this user",
            Scope::Everyone => "for everyone, as administrator",
        }
    }
}

/**
 * @description The installer's whole command line after its name, for `scope`: NSIS's silent switch and
 *   electron-builder's mode switch (see the KEY above).
 */
pub fn installer_args(scope: Scope) -> &'static str {
    match scope {
        Scope::ThisUser => "/S /currentuser",
        Scope::Everyone => "/S /allusers",
    }
}

/**
 * @description Who the Obsidian at `exe` was installed for: what the uninstall lists record
 *   (`obsidian_app::registered_for_everyone`), and only when they say nothing, its folder: everyone when it
 *   is in a Program Files folder, else this user.
 * @param registered - Some(true) when the machine's uninstall list names it, Some(false) the user's, None neither
 * @param program_files - the computer's Program Files folders (`Places::program_files`)
 */
pub fn scope_of(exe: &Path, registered: Option<bool>, program_files: &[PathBuf]) -> Scope {
    if let Some(everyone) = registered {
        return if everyone { Scope::Everyone } else { Scope::ThisUser };
    }
    // Compared without letter case: Windows paths are, and the registry may spell a folder differently.
    let lower = |path: &Path| path.to_string_lossy().to_lowercase();
    let exe = lower(exe);
    let everyone = program_files.iter().any(|dir| {
        let dir = lower(dir);
        let dir = dir.trim_end_matches('\\');
        exe.strip_prefix(dir).is_some_and(|rest| rest.starts_with('\\'))
    });
    if everyone { Scope::Everyone } else { Scope::ThisUser }
}

/** @description The newest published (not draft, not pre-release) release's Windows installer, from a newest-first list. */
pub fn pick_installer(releases: &[Release]) -> Option<&Asset> {
    releases
        .iter()
        .filter(|r| !r.draft && !r.prerelease)
        .find_map(|r| r.assets.iter().find(|a| is_windows_installer(&a.name) && a.browser_download_url.starts_with(DOWNLOAD_PREFIX)))
}

/**
 * @description Asks GitHub for the newest Obsidian installer: the latest release first, the recent ones if it has none.
 * @param releases - the release list's address: `RELEASES`, or a test's stand-in (`Places::releases`)
 */
pub fn find_installer(agent: &Agent, releases: &str) -> Result<Asset> {
    let what = "Obsidian's download list (GitHub)";
    if let JsonReply::Ok(latest) = http::get_json::<Release>(agent, &format!("{releases}/latest"), what)? {
        if let Some(asset) = pick_installer(std::slice::from_ref(&latest)) {
            return Ok(asset.clone());
        }
    }
    match http::get_json::<Vec<Release>>(agent, &format!("{releases}?per_page=20"), what)? {
        JsonReply::Ok(releases) => pick_installer(&releases).cloned().ok_or_else(|| fail("Couldn't find Obsidian's Windows installer among its recent releases.")),
        JsonReply::Status(status) => Err(fail(format!("{what} answered {status}. Try again in a little while, or install Obsidian from obsidian.md first."))),
    }
}

/**
 * @description Downloads `asset` into `dir` (a new folder of setup's own). Nothing is checked here but the
 *   byte count: `check_installer` checks what is on disk, once it holds the file.
 * @param lead - for an update, why it is downloaded ("Obsidian 1.7.6 is older than the newest, 1.15.1"),
 *   which the progress line leads with
 * @returns the installer's path
 */
pub fn download_installer(agent: &Agent, asset: &Asset, dir: &Path, lead: Option<&str>, progress: &Progress) -> Result<PathBuf> {
    let path = dir.join(&asset.name);
    let file = File::create(&path).context("Couldn't save Obsidian's installer in the temp folder.")?;
    let mut sink = BufWriter::new(file);
    let mb = |bytes: u64| bytes as f64 / 1_048_576.0;

    progress.open_cancel();
    let ended = http::download(agent, &asset.browser_download_url, "Obsidian", &mut sink, MAX_INSTALLER, |done, total| {
        let total = total.unwrap_or(asset.size).max(1);
        let text = match lead {
            Some(lead) => format!("{lead}. Downloading it: {:.0} of {:.0} MB", mb(done), mb(total)),
            None => format!("Downloading Obsidian: {:.0} of {:.0} MB", mb(done), mb(total)),
        };
        progress.update(&text, Some(done as f64 / total as f64));
        !progress.cancelled()
    })?;
    let written = match ended {
        Downloaded::Bytes(written) => written,
        Downloaded::Status(status) => return Err(fail(format!("Couldn't download Obsidian: GitHub answered {status}."))),
    };
    sink.flush().context("Couldn't save Obsidian's installer in the temp folder.")?;
    if written != asset.size {
        return Err(fail(format!("Obsidian's installer arrived incomplete ({written} of {} bytes). Try again.", asset.size)));
    }
    Ok(path)
}

/**
 * An installer that passed every check, held open so it can't change before it runs: no other handle may
 * write, rename or delete it while this one is open (only reading and running it are shared). Dropped once
 * the installer has run.
 */
pub struct Checked {
    /** The handle that holds it (`FILE_SHARE_READ` only). */
    held: File,
}

impl Checked {
    /**
     * @description Where to start it from: the held file itself, wherever the path's junctions point by now
     *   (see the KEY above). Read anew each time, right before it is used.
     */
    pub fn launch_path(&self) -> Result<PathBuf> {
        crate::win::final_path(&self.held).context("Couldn't tell where Obsidian's installer is.")
    }
}

/** `share_mode` for a held installer: others may read (and so run) it, never write, rename or delete it. */
const FILE_SHARE_READ: u32 = 1;

/** @description Opens `path` for reading so that, while the handle lives, no one may write, rename or delete it. */
fn hold(path: &Path) -> std::io::Result<File> {
    File::options().read(true).share_mode(FILE_SHARE_READ).open(path)
}

/**
 * @description Opens the installer at `path` so it can't change any more, then checks what is on disk
 *   through that handle: its size and SHA-256 against what GitHub lists for `asset`, and its Authenticode
 *   signature (Windows reads the same handle), which must be Obsidian's maker's. The person may still Cancel
 *   until `run_installer`.
 */
pub fn check_installer(path: &Path, asset: &Asset, progress: &Progress) -> Result<Checked> {
    check_installer_for(path, asset, OBSIDIAN_SIGNER, progress)
}

/** @description `check_installer`, with the signer it must carry passed in (tests check other signed files). */
fn check_installer_for(path: &Path, asset: &Asset, signer: &str, progress: &Progress) -> Result<Checked> {
    progress.update("Checking Obsidian's installer", None);
    let held = hold(path).context("Couldn't open Obsidian's installer to check it.")?;
    verify(held, path, asset, signer)
}

/**
 * @description Checks the file behind `held` (opened from `path`): size and SHA-256 read through the handle,
 *   and the signature Windows reads through it too, so a path re-pointed meanwhile changes nothing.
 */
fn verify(held: File, path: &Path, asset: &Asset, signer: &str) -> Result<Checked> {

    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buffer = vec![0u8; 1 << 20];
    let mut reader = &held;
    loop {
        let n = reader.read(&mut buffer).context("Couldn't read Obsidian's installer to check it.")?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        size += n as u64;
    }
    check_contents(asset, size, &format!("sha256:{}", hex(&hash.finalize())))?;
    check_signature(path, crate::win::authenticode_signer(path, Some(&held)), signer)?;
    Ok(Checked { held })
}

/**
 * @description Accepts the bytes on disk only when they are the file GitHub lists: its size, and its
 *   SHA-256 when GitHub lists one (every file uploaded since mid-2025).
 * @param actual - the file's SHA-256 as `sha256:<lower-case hex>`
 */
fn check_contents(asset: &Asset, size: u64, actual: &str) -> Result<()> {
    if size != asset.size {
        return Err(fail(format!("Obsidian's installer on disk isn't the file GitHub lists ({size} instead of {} bytes), so setup won't run it.", asset.size)));
    }
    match &asset.digest {
        Some(expected) if !expected.eq_ignore_ascii_case(actual) => {
            Err(fail(format!("Obsidian's installer isn't the file GitHub lists ({actual} instead of {expected}), so setup won't run it.")))
        }
        _ => Ok(()),
    }
}

/**
 * @description Runs the checked installer silently for `scope` and waits for it. Not cancellable: an
 *   installer stopped halfway leaves a broken Obsidian. It starts in its own folder.
 * @param doing - what the screen says while it runs ("Installing Obsidian…", "Updating Obsidian…")
 * @param owner - the setup window (0: none), which Windows' administrator question belongs to
 */
pub fn run_installer(installer: &Checked, scope: Scope, doing: &str, owner: isize, progress: &Progress) -> Result<()> {
    // A Cancel that came in while the download or the checks ran still counts: nothing is installed yet.
    progress.close_cancel()?;
    // Started from the file the handle holds, in that file's own folder (see the KEY above).
    let launch = installer.launch_path()?;
    let folder = launch.parent().unwrap_or(Path::new("."));
    let code = match scope {
        Scope::ThisUser => {
            progress.update(&format!("{doing} This takes a minute or two."), None);
            // Command starts the installer directly (CreateProcessW): no shell parses these arguments.
            let status = Command::new(&launch)
                .args(installer_args(scope).split(' '))
                .current_dir(folder)
                .status()
                .context("Couldn't start Obsidian's installer.")?;
            status.code().unwrap_or(-1)
        }
        Scope::Everyone => {
            progress.update(&format!("{doing} Windows asks for an administrator's permission first, as Obsidian is installed for everyone on this computer."), None);
            elevated_outcome(crate::win::run_elevated(owner, &launch, installer_args(scope)))?
        }
    };
    if code != 0 {
        return Err(fail(format!("Obsidian's installer stopped with code {code}. Try installing Obsidian from obsidian.md, then run this setup again.")));
    }
    Ok(())
}

/** What `win::run_elevated` reports when the person says No to Windows' administrator question. */
const ERROR_CANCELLED: i32 = 1223;

/**
 * @description The installer's exit code from how running it as administrator went; a No to Windows'
 *   question is a failure of its own, in words the person recognises.
 */
fn elevated_outcome(ran: std::io::Result<u32>) -> Result<i32> {
    match ran {
        Ok(code) => Ok(code as i32),
        Err(e) if e.raw_os_error() == Some(ERROR_CANCELLED) => Err(fail("Windows' administrator question was answered No, so Obsidian wasn't updated.")),
        Err(e) => Err(e).context("Couldn't start Obsidian's installer as administrator."),
    }
}

/**
 * @description Accepts an installer only when Windows trusts its signature and the signer is `expected`
 *   (Obsidian's maker, `OBSIDIAN_SIGNER`, outside tests).
 * @param signer - what `win::authenticode_signer` said about `installer`
 */
fn check_signature(installer: &Path, signer: std::result::Result<String, i32>, expected: &str) -> Result<()> {
    let refuse = |why: String| fail(format!("{why} so setup won't run it. Install Obsidian from obsidian.md, then run this setup again.\n\n({})", installer.display()));
    match signer {
        Ok(name) if is_signer(&name, expected) => Ok(()),
        Ok(name) => Err(refuse(format!("Obsidian's installer is signed by \u{ab}{name}\u{bb}, not by Obsidian's maker ({expected}),"))),
        Err(code) => Err(refuse(format!("Windows doesn't trust the signature on Obsidian's installer (error {code:#010x}),"))),
    }
}

/// The signer's name as `expected` (case and a final "." aside: "Dynalist Inc." is the same company).
fn is_signer(name: &str, expected: &str) -> bool {
    name.trim().trim_end_matches('.').eq_ignore_ascii_case(expected)
}

/// Bytes as lower-case hex, as GitHub writes a digest.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Windows file names Obsidian's releases carried, as the GitHub API listed them on 2026-12-12.
    #[test]
    fn the_plain_windows_installer_and_nothing_else() {
        for name in ["Obsidian-1.15.1.exe", "Obsidian-1.6.5.exe", "Obsidian.1.6.3.exe", "Obsidian.1.4.16.exe"] {
            assert!(is_windows_installer(name), "{name}");
        }
        for name in [
            "Obsidian.1.6.3-32.exe",
            "Obsidian.1.6.3-allusers.exe",
            "Obsidian.1.6.3-arm64.exe",
            "Obsidian-1.15.1.dmg",
            "Obsidian-1.15.1.AppImage",
            "Obsidian-1.15.1.apk",
            "obsidian-1.15.1.asar.gz",
            "obsidian_1.15.1_amd64.deb",
            "Obsidian-.exe",
            "Obsidian-1..2.exe",
            "Obsidian-1.15.1-portable.exe",
        ] {
            assert!(!is_windows_installer(name), "{name}");
        }
    }

    #[test]
    fn the_installer_names_its_version() {
        assert_eq!(installer_version("Obsidian-1.15.1.exe"), Version::parse("1.15.1"));
        assert_eq!(installer_version("Obsidian.1.6.3.exe"), Version::parse("1.6.3"));
        assert_eq!(installer_version("Obsidian-1.7.6.exe").map(|v| v.to_string()).as_deref(), Some("1.7.6"));
        assert_eq!(installer_version("Obsidian.1.6.3-arm64.exe"), None);
    }

    #[test]
    fn the_uninstall_list_decides_who_an_obsidian_is_for_and_else_its_folder() {
        let program_files = [PathBuf::from(r"C:\Program Files"), PathBuf::from(r"C:\Program Files (x86)\")];
        let elsewhere = Path::new(r"D:\Apps\Obsidian\Obsidian.exe");
        assert_eq!(scope_of(elsewhere, Some(true), &program_files), Scope::Everyone, "the machine's list, whatever the folder");
        assert_eq!(scope_of(Path::new(r"C:\Program Files\Obsidian\Obsidian.exe"), Some(false), &program_files), Scope::ThisUser, "the user's list");
        assert_eq!(scope_of(Path::new(r"C:\Program Files\Obsidian\Obsidian.exe"), None, &program_files), Scope::Everyone);
        assert_eq!(scope_of(Path::new(r"c:\program files (x86)\Obsidian\Obsidian.exe"), None, &program_files), Scope::Everyone, "letter case and a final \\ aside");
        assert_eq!(scope_of(Path::new(r"C:\Users\Basia\AppData\Local\Programs\Obsidian\Obsidian.exe"), None, &program_files), Scope::ThisUser);
        assert_eq!(scope_of(Path::new(r"C:\Program Files Extra\Obsidian\Obsidian.exe"), None, &program_files), Scope::ThisUser, "a folder that only starts the same");
        assert_eq!(scope_of(elsewhere, None, &program_files), Scope::ThisUser);
    }

    /// The switches electron-builder reads (assistedInstaller.nsh, initMultiUser), each mode its own.
    #[test]
    fn each_scope_runs_the_installer_with_its_own_switch() {
        assert_eq!(installer_args(Scope::ThisUser), "/S /currentuser");
        assert_eq!(installer_args(Scope::Everyone), "/S /allusers");
    }

    #[test]
    fn a_no_to_windows_administrator_question_is_said_as_such() {
        assert_eq!(elevated_outcome(Ok(0)).ok(), Some(0));
        assert_eq!(elevated_outcome(Ok(5)).ok(), Some(5));
        let no = elevated_outcome(Err(std::io::Error::from_raw_os_error(1223))).unwrap_err().to_string();
        assert!(no.contains("answered No"), "{no}");
        let other = elevated_outcome(Err(std::io::Error::from_raw_os_error(2))).unwrap_err().to_string();
        assert!(other.starts_with("Couldn't start Obsidian's installer as administrator.") && !other.contains("answered No"), "{other}");
    }

    #[test]
    fn only_the_listed_size_and_digest_pass() {
        let mut listed = asset("Obsidian-1.15.1.exe");
        listed.size = 3;
        let abc = format!("sha256:{}", hex(&Sha256::digest(b"abc")));
        assert!(check_contents(&listed, 3, &abc).is_ok(), "no digest listed: the size decides");
        assert!(check_contents(&listed, 4, &abc).is_err());
        listed.digest = Some(abc.to_uppercase().replace("SHA256:", "sha256:"));
        assert!(check_contents(&listed, 3, &abc).is_ok(), "letter case aside");
        assert!(check_contents(&listed, 3, &format!("sha256:{}", hex(&Sha256::digest(b"abd")))).is_err());
    }

    /// A junction `link` to `target` (no administrator needed for one).
    fn junction(link: &Path, target: &Path) {
        let made = Command::new("cmd").args(["/c", "mklink", "/J"]).arg(link).arg(target).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    /// The path's real form, without `\\?\` (as `win::final_path` gives it), for comparing.
    fn real(path: &Path) -> String {
        std::fs::canonicalize(path).unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_lowercase()
    }

    /// A temp folder of the test's own: `a\setup.exe` a copy of git.exe (signed by "Johannes Schindelin"),
    /// `b\setup.exe` an unsigned file, and `link`, a junction to `a`.
    fn two_installers(name: &str) -> Option<(PathBuf, Asset)> {
        let git = Path::new(r"C:\Program Files\Git\bin\git.exe");
        if !git.is_file() {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("oxidian-setup-{name}-{}", std::process::id()));
        // RECOVER: a folder left by an earlier, interrupted run.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("a")).unwrap();
        std::fs::create_dir_all(dir.join("b")).unwrap();
        std::fs::copy(git, dir.join("a").join("setup.exe")).unwrap();
        std::fs::write(dir.join("b").join("setup.exe"), b"MZ not the checked file").unwrap();
        junction(&dir.join("link"), &dir.join("a"));
        let bytes = std::fs::read(dir.join("a").join("setup.exe")).unwrap();
        let listed = Asset { name: "setup.exe".into(), size: bytes.len() as u64, digest: Some(format!("sha256:{}", hex(&Sha256::digest(&bytes)))), browser_download_url: String::new() };
        Some((dir, listed))
    }

    /// Re-points `dir\link` at `b`, as another program could while the file is held.
    fn repoint(dir: &Path) {
        std::fs::remove_dir(dir.join("link")).unwrap();
        junction(&dir.join("link"), &dir.join("b"));
        assert_eq!(std::fs::read(dir.join("link").join("setup.exe")).unwrap(), b"MZ not the checked file", "premise: the path now names the other file");
    }

    /// A checked installer can't be written, renamed or deleted while it is held, and once its path is
    /// re-pointed it still starts from the file that was checked.
    #[test]
    fn a_checked_installer_is_held_and_starts_from_the_file_that_was_checked() {
        let Some((dir, listed)) = two_installers("held") else { return };
        let via_link = dir.join("link").join("setup.exe");
        let checked = check_installer_for(&via_link, &listed, "Johannes Schindelin", &Progress::default()).unwrap();
        let file = dir.join("a").join("setup.exe");
        assert!(File::options().write(true).open(&file).is_err(), "no writing while held");
        assert!(std::fs::rename(&file, dir.join("a").join("moved.exe")).is_err(), "no renaming while held");
        assert!(std::fs::remove_file(&file).is_err(), "no deleting while held");

        repoint(&dir);
        let launch = checked.launch_path().unwrap();
        assert_eq!(launch.to_string_lossy().to_lowercase(), real(&file), "starts from the checked file, not where the path points now");
        // Windows starts the held file (this copy of git's launcher then can't find the rest of Git, so only
        // the start is graded, not what it prints).
        let started = Command::new(&launch).arg("--version").current_dir(launch.parent().unwrap()).output();
        assert!(started.is_ok(), "Windows starts the held file: {started:?}");

        drop(checked);
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(dir.join("link")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Size, SHA-256 and signature are all read through the handle: a path re-pointed between opening and
    /// checking changes none of them.
    #[test]
    fn the_checks_read_the_held_file_not_the_path() {
        let Some((dir, listed)) = two_installers("verify") else { return };
        let via_link = dir.join("link").join("setup.exe");
        let held = hold(&via_link).unwrap();
        repoint(&dir);
        assert!(verify(held, &via_link, &listed, "Johannes Schindelin").is_ok());
        assert!(check_installer_for(&via_link, &listed, "Johannes Schindelin", &Progress::default()).is_err(), "the file the path names now fails");
        assert!(check_installer_for(&dir.join("a").join("setup.exe"), &listed, "Dynalist Inc", &Progress::default()).is_err(), "another signer is refused");
        std::fs::remove_dir(dir.join("link")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn asset(name: &str) -> Asset {
        Asset { name: name.into(), size: 1, digest: None, browser_download_url: format!("{DOWNLOAD_PREFIX}v1/{name}") }
    }

    fn release(_tag: &str, names: &[&str]) -> Release {
        Release { draft: false, prerelease: false, assets: names.iter().map(|n| asset(n)).collect() }
    }

    #[test]
    fn the_newest_published_release_that_has_one() {
        let mut beta = release("v1.16.0", &["Obsidian-1.16.0.exe"]);
        beta.prerelease = true;
        let releases = [
            beta,
            // v1.13.8 really had no Windows installer.
            release("v1.13.8", &["Obsidian-1.13.8.dmg"]),
            release("v1.13.7", &["Obsidian-1.13.7.dmg", "Obsidian-1.13.7.exe"]),
            release("v1.6.3", &["Obsidian.1.6.3-arm64.exe", "Obsidian.1.6.3.exe"]),
        ];
        assert_eq!(pick_installer(&releases).map(|a| a.name.as_str()), Some("Obsidian-1.13.7.exe"));
        assert_eq!(pick_installer(&releases[3..]).map(|a| a.name.as_str()), Some("Obsidian.1.6.3.exe"));
        assert!(pick_installer(&releases[1..2]).is_none());
    }

    #[test]
    fn a_download_from_anywhere_else_is_refused() {
        let mut elsewhere = release("v1.15.1", &["Obsidian-1.15.1.exe"]);
        elsewhere.assets[0].browser_download_url = "https://example.com/Obsidian-1.15.1.exe".into();
        assert!(pick_installer(&[elsewhere]).is_none());
    }

    #[test]
    fn a_real_release_answer_parses() {
        let json = r#"{"tag_name":"v1.15.1","draft":false,"prerelease":false,"assets":[
            {"name":"Obsidian-1.15.1.exe","size":339406872,"digest":"sha256:218c7d30acc065355ce94719dd996d5e2a2347cde3811ea5dc29380583f02b58",
             "browser_download_url":"https://github.com/obsidianmd/obsidian-releases/releases/download/v1.15.1/Obsidian-1.15.1.exe","content_type":"application/x-msdownload"}]}"#;
        let parsed: Release = serde_json::from_str(json).unwrap();
        let picked = pick_installer(std::slice::from_ref(&parsed)).unwrap();
        assert_eq!(picked.size, 339406872);
        assert!(picked.digest.as_deref().unwrap().starts_with("sha256:"));
    }

    #[test]
    fn only_obsidians_signature_is_accepted() {
        let file = Path::new(r"C:\Temp\Obsidian-1.15.1.exe");
        assert!(check_signature(file, Ok("Dynalist Inc".into()), OBSIDIAN_SIGNER).is_ok());
        assert!(check_signature(file, Ok("Dynalist Inc.".into()), OBSIDIAN_SIGNER).is_ok());
        assert!(check_signature(file, Ok("DYNALIST INC".into()), OBSIDIAN_SIGNER).is_ok());
        for other in ["Dynalist Incorporated", "Obsidian", "Dynalist Inc Evil", ""] {
            assert!(check_signature(file, Ok(other.into()), OBSIDIAN_SIGNER).is_err(), "{other:?}");
        }
        // TRUST_E_NOSIGNATURE: an unsigned file.
        let unsigned = check_signature(file, Err(0x800B0100u32 as i32), OBSIDIAN_SIGNER).unwrap_err().to_string();
        assert!(unsigned.contains("0x800b0100"), "{unsigned}");
    }

    /// Windows' own check on real files (read only, nothing runs): an unsigned file and a file signed by
    /// someone else are refused; the installed Obsidian, where there is one, carries the accepted signer.
    #[test]
    fn the_signature_check_on_real_files() {
        let me = std::env::current_exe().unwrap();
        assert!(check_signature(&me, crate::win::authenticode_signer(&me, None), OBSIDIAN_SIGNER).is_err());
        let git = Path::new(r"C:\Program Files\Git\bin\git.exe");
        if git.is_file() {
            assert!(check_signature(git, crate::win::authenticode_signer(git, None), OBSIDIAN_SIGNER).is_err());
        }
        let obsidian = Path::new(r"C:\Program Files\Obsidian\Obsidian.exe");
        if obsidian.is_file() {
            assert!(check_signature(obsidian, crate::win::authenticode_signer(obsidian, None), OBSIDIAN_SIGNER).is_ok());
        }
    }

    #[test]
    fn the_digest_is_sha256_in_lower_case_hex() {
        assert_eq!(format!("sha256:{}", hex(&Sha256::digest(b"abc"))), "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
