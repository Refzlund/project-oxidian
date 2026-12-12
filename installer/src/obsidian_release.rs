/*
    ──────────────────────────────
       Installing Obsidian itself
    ──────────────────────────────
    Finds the newest Obsidian for Windows on Obsidian's own GitHub releases, downloads it (checked against
    the size and SHA-256 GitHub lists for it), and runs it silently for this user.

    → KEY (checked 2026-12-12 against the GitHub API): since v1.6.5 each release has ONE Windows installer,
      `Obsidian-<version>.exe` (~340 MB, for every CPU). Up to v1.6.3 there were four: `Obsidian.<v>.exe`,
      `-32.exe`, `-arm64.exe` and `-allusers.exe`; only the first is the plain per-user installer. Not every
      release carries one (v1.13.8 has none), so the newest that does is used.
    → KEY: the installer is NSIS ("Nullsoft Install System v3.04" in its manifest, requestedExecutionLevel
      asInvoker) built by electron-builder (Obsidian's uninstall entry is a UUID key with
      `QuietUninstallString … /S`, electron-builder's layout). So `/S` is NSIS's silent switch, and
      `/currentuser` is electron-builder's per-user switch (nsisScriptGenerator.ts → isForCurrentUser):
      a per-user install in %LOCALAPPDATA%\Programs\Obsidian, with no administrator prompt.
    → KEY: before it runs, the installer's Authenticode signature must be valid and its signer Obsidian's
      company, "Dynalist Inc" (read 2026-12-12 with Get-AuthenticodeSignature from the published
      Obsidian-1.15.1.exe: CN=Dynalist Inc, O=Dynalist Inc, issued by "Microsoft ID Verified CS EOC CA 03";
      the installed Obsidian.exe is signed by the same name). The certificate itself is short-lived and
      changes, so the NAME is checked, not a thumbprint. A new signer name means setup refuses and points at
      obsidian.md, which fails safe.
*/

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use ureq::Agent;

use crate::failure::{Context, Result, fail};
use crate::http::{self, Downloaded, JsonReply};
use crate::ui::Progress;

const RELEASES: &str = "https://api.github.com/repos/obsidianmd/obsidian-releases/releases";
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
 * @description Whether `name` is the plain Windows installer: `Obsidian-1.15.1.exe` (since v1.6.5) or
 *   `Obsidian.1.6.3.exe` (before), but not `-32`, `-arm64` or `-allusers`.
 */
pub fn is_windows_installer(name: &str) -> bool {
    let Some(version) = name.strip_prefix("Obsidian").and_then(|rest| rest.strip_suffix(".exe")) else { return false };
    let Some(version) = version.strip_prefix(['-', '.']) else { return false };
    !version.is_empty() && version.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

/** @description The newest published (not draft, not pre-release) release's Windows installer, from a newest-first list. */
pub fn pick_installer(releases: &[Release]) -> Option<&Asset> {
    releases
        .iter()
        .filter(|r| !r.draft && !r.prerelease)
        .find_map(|r| r.assets.iter().find(|a| is_windows_installer(&a.name) && a.browser_download_url.starts_with(DOWNLOAD_PREFIX)))
}

/** @description Asks GitHub for the newest Obsidian installer: the latest release first, the recent ones if it has none. */
pub fn find_installer(agent: &Agent) -> Result<Asset> {
    let what = "Obsidian's download list (GitHub)";
    if let JsonReply::Ok(latest) = http::get_json::<Release>(agent, &format!("{RELEASES}/latest"), what)? {
        if let Some(asset) = pick_installer(std::slice::from_ref(&latest)) {
            return Ok(asset.clone());
        }
    }
    match http::get_json::<Vec<Release>>(agent, &format!("{RELEASES}?per_page=20"), what)? {
        JsonReply::Ok(releases) => pick_installer(&releases).cloned().ok_or_else(|| fail("Couldn't find Obsidian's Windows installer among its recent releases.")),
        JsonReply::Status(status) => Err(fail(format!("{what} answered {status}. Try again in a little while, or install Obsidian from obsidian.md first."))),
    }
}

/**
 * @description Downloads `asset` into `dir` (a folder of setup's own), checking its size and SHA-256.
 * @returns the installer's path
 */
pub fn download_installer(agent: &Agent, asset: &Asset, dir: &Path, progress: &Progress) -> Result<PathBuf> {
    let path = dir.join(&asset.name);
    let file = File::create(&path).context("Couldn't save Obsidian's installer in the temp folder.")?;
    let mut sink = HashingWriter { inner: BufWriter::new(file), hash: Sha256::new() };
    let mb = |bytes: u64| bytes as f64 / 1_048_576.0;

    progress.set_cancellable(true);
    let ended = http::download(agent, &asset.browser_download_url, "Obsidian", &mut sink, MAX_INSTALLER, |done, total| {
        let total = total.unwrap_or(asset.size).max(1);
        progress.update(&format!("Downloading Obsidian: {:.0} of {:.0} MB", mb(done), mb(total)), Some(done as f64 / total as f64));
        !progress.cancelled()
    })?;
    let written = match ended {
        Downloaded::Bytes(written) => written,
        Downloaded::Status(status) => return Err(fail(format!("Couldn't download Obsidian: GitHub answered {status}."))),
    };
    sink.inner.flush().context("Couldn't save Obsidian's installer in the temp folder.")?;

    if written != asset.size {
        return Err(fail(format!("Obsidian's installer arrived incomplete ({written} of {} bytes). Try again.", asset.size)));
    }
    let actual = format!("sha256:{}", hex(&sink.hash.finalize()));
    if let Some(expected) = &asset.digest {
        if !expected.eq_ignore_ascii_case(&actual) {
            return Err(fail(format!("Obsidian's installer isn't the file GitHub lists ({actual} instead of {expected}), so setup won't run it.")));
        }
    }
    Ok(path)
}

/**
 * @description Runs Obsidian's installer silently for this user and waits for it. Not cancellable: an
 *   installer stopped halfway leaves a broken Obsidian.
 */
pub fn run_installer(installer: &Path, progress: &Progress) -> Result<()> {
    progress.update("Checking Obsidian's signature", None);
    check_signature(installer, crate::win::authenticode_signer(installer))?;
    progress.set_cancellable(false);
    // A Cancel that came in while the download or the signature check ran still counts: nothing is installed yet.
    progress.stop_if_cancelled()?;
    progress.update("Installing Obsidian. This takes a minute or two.", None);
    // Command starts the installer directly (CreateProcessW): no shell parses these arguments.
    let status = Command::new(installer).args(["/S", "/currentuser"]).status().context("Couldn't start Obsidian's installer.")?;
    if !status.success() {
        return Err(fail(format!("Obsidian's installer stopped with code {}. Try installing Obsidian from obsidian.md, then run this setup again.", status.code().unwrap_or(-1))));
    }
    Ok(())
}

/**
 * @description Accepts an installer only when Windows trusts its signature and the signer is Obsidian's.
 * @param signer - what `win::authenticode_signer` said about `installer`
 */
fn check_signature(installer: &Path, signer: std::result::Result<String, i32>) -> Result<()> {
    let refuse = |why: String| fail(format!("{why} so setup won't run it. Install Obsidian from obsidian.md, then run this setup again.\n\n({})", installer.display()));
    match signer {
        Ok(name) if is_obsidian_signer(&name) => Ok(()),
        Ok(name) => Err(refuse(format!("Obsidian's installer is signed by \u{ab}{name}\u{bb}, not by Obsidian's maker ({OBSIDIAN_SIGNER}),"))),
        Err(code) => Err(refuse(format!("Windows doesn't trust the signature on Obsidian's installer (error {code:#010x}),"))),
    }
}

/// The signer's name as Obsidian's (case and a final "." aside: "Dynalist Inc." is the same company).
fn is_obsidian_signer(name: &str) -> bool {
    name.trim().trim_end_matches('.').eq_ignore_ascii_case(OBSIDIAN_SIGNER)
}

/// Writes through to a file while hashing what passes.
struct HashingWriter<W: Write> {
    inner: W,
    hash: Sha256,
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hash.update(&buf[..n]);
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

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
        assert!(check_signature(file, Ok("Dynalist Inc".into())).is_ok());
        assert!(check_signature(file, Ok("Dynalist Inc.".into())).is_ok());
        assert!(check_signature(file, Ok("DYNALIST INC".into())).is_ok());
        for other in ["Dynalist Incorporated", "Obsidian", "Dynalist Inc Evil", ""] {
            assert!(check_signature(file, Ok(other.into())).is_err(), "{other:?}");
        }
        // TRUST_E_NOSIGNATURE: an unsigned file.
        let unsigned = check_signature(file, Err(0x800B0100u32 as i32)).unwrap_err().to_string();
        assert!(unsigned.contains("0x800b0100"), "{unsigned}");
    }

    /// Windows' own check on real files (read only, nothing runs): an unsigned file and a file signed by
    /// someone else are refused; the installed Obsidian, where there is one, carries the accepted signer.
    #[test]
    fn the_signature_check_on_real_files() {
        let me = std::env::current_exe().unwrap();
        assert!(check_signature(&me, crate::win::authenticode_signer(&me)).is_err());
        let git = Path::new(r"C:\Program Files\Git\bin\git.exe");
        if git.is_file() {
            assert!(check_signature(git, crate::win::authenticode_signer(git)).is_err());
        }
        let obsidian = Path::new(r"C:\Program Files\Obsidian\Obsidian.exe");
        if obsidian.is_file() {
            assert!(check_signature(obsidian, crate::win::authenticode_signer(obsidian)).is_ok());
        }
    }

    #[test]
    fn the_digest_is_sha256_in_lower_case_hex() {
        assert_eq!(format!("sha256:{}", hex(&Sha256::digest(b"abc"))), "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
