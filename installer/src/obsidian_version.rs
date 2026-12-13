/*
    ──────────────────────────────
       Which Obsidian is installed
    ──────────────────────────────
    Whether this computer's Obsidian is older than the newest one, and so must be updated before the vault
    can join.

    → KEY: Obsidian updates its APP by itself (a downloaded `obsidian-<version>.asar` in %APPDATA%\obsidian,
      which is what Obsidian's "About" shows), but never the PROGRAM around it (Electron: Chromium and Node,
      in the install folder). Only running a newer installer replaces that, so an Obsidian installed years ago
      runs today's app on years-old Chromium (found on a computer whose Obsidian came from the 1.7.6
      installer and showed 1.15.1 in "About").
    → KEY: so the version compared is the INSTALLER's, which is Obsidian.exe's own version resource: the
      installer stamps it, and the app's self-updates are written to %APPDATA%\obsidian, not to the install
      folder. Checked in Windows Sandbox (2026-12-12): Obsidian.exe read 1.7.6.0 after the 1.7.6 installer
      (also after Obsidian 1.7.6 had run for 90 s), and 1.15.1.0 once setup had run the 1.15.1 installer
      over it. (That sandbox run didn't catch the app updating itself within those 90 s.)
    → The owner's rule (2026-12-12): setup updates Obsidian whenever the installed installer version is
      older than the newest Obsidian release. A version that can't be read counts as older (see
      `needs_update`).
*/

use std::fmt;
use std::path::Path;

/** A version as Windows stamps it on a program: four numbers, compared in order (1.7.6 is 1.7.6.0). */
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(pub [u32; 4]);

impl Version {
    /**
     * @description Reads `1.15.1`, `1.7.6.0` or `1.6`: one to four dot-separated numbers, the missing ones 0.
     * @returns None for anything else (an empty part, a letter, a fifth part)
     */
    pub fn parse(text: &str) -> Option<Version> {
        let pieces: Vec<&str> = text.split('.').collect();
        if pieces.len() > 4 {
            return None;
        }
        let mut parts = [0u32; 4];
        for (slot, piece) in parts.iter_mut().zip(pieces) {
            // Digits only: `parse` alone would take a leading `+`.
            if piece.is_empty() || !piece.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            *slot = piece.parse().ok()?;
        }
        Some(Version(parts))
    }
}

impl fmt::Display for Version {
    /// `1.15.1`, as Obsidian names its releases; a fourth number only when it isn't 0.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let [major, minor, patch, build] = self.0;
        write!(f, "{major}.{minor}.{patch}")?;
        if build != 0 {
            write!(f, ".{build}")?;
        }
        Ok(())
    }
}

/**
 * @description The installer version of the Obsidian at `exe`: the file version Windows reads from its
 *   version resource.
 * @returns None when the file has no readable version (not a real program, or Windows can't read it)
 */
pub fn installed(exe: &Path) -> Option<Version> {
    crate::win::file_version(exe).map(|parts| Version(parts.map(u32::from)))
}

/**
 * @description Whether Obsidian must be updated: its installer version is older than `newest`'s. That is the
 *   owner's rule (2026-12-12, see the header): setup updates any Obsidian older than the newest release. One
 *   whose version can't be read counts as older, by the same rule: re-running Obsidian's installer over an
 *   Obsidian that turns out to be current only costs the download (settings and vaults live outside the
 *   install folder).
 */
pub fn needs_update(installed: Option<Version>, newest: Version) -> bool {
    installed.is_none_or(|version| version < newest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    #[test]
    fn versions_read_as_windows_and_obsidian_write_them() {
        assert_eq!(v("1.15.1"), Version([1, 15, 1, 0]));
        assert_eq!(v("1.7.6.0"), v("1.7.6"), "Windows adds a fourth number; it is the same version");
        assert_eq!(v("1"), Version([1, 0, 0, 0]));
        for bad in ["", "1..2", ".1", "1.", "v1.2.3", "1.2.3-beta", "1.2.3.4.5", "1.x", "+1.2", "99999999999"] {
            assert_eq!(Version::parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn versions_compare_number_by_number_not_as_text() {
        assert!(v("1.7.6") < v("1.15.1"), "7 < 15, though \"7\" > \"1\" as text");
        assert!(v("1.15.1") < v("1.15.1.1"));
        assert!(v("1.9.20") < v("1.10.0"));
        assert!(v("2.0") > v("1.99.99.99"));
    }

    #[test]
    fn shown_as_obsidian_names_its_releases() {
        assert_eq!(v("1.7.6.0").to_string(), "1.7.6");
        assert_eq!(v("1.15").to_string(), "1.15.0");
        assert_eq!(v("1.2.3.4").to_string(), "1.2.3.4");
    }

    /// The owner's rule: update whenever the installer is older than the newest, and when it can't be told.
    #[test]
    fn an_older_or_unknown_obsidian_is_updated_and_a_current_or_newer_one_kept() {
        let newest = v("1.15.1");
        assert!(needs_update(Some(v("1.7.6")), newest), "the computer this was found on");
        assert!(needs_update(Some(v("1.15.0")), newest));
        assert!(needs_update(None, newest), "a version that can't be read counts as older");
        assert!(!needs_update(Some(v("1.15.1.0")), newest));
        assert!(!needs_update(Some(v("1.16.0")), newest), "a newer one (an early-access build) is never downgraded");
    }

    /// Windows' own reading of real files (read only, nothing runs). A file with no version resource reads as
    /// unknown; the installed Obsidian, where there is one, reads as a real version.
    #[test]
    fn the_version_of_real_files() {
        let text = std::env::temp_dir().join(format!("oxidian-setup-noversion-{}.exe", std::process::id()));
        std::fs::write(&text, b"MZ not really a program").unwrap();
        assert_eq!(installed(&text), None);
        std::fs::remove_file(&text).unwrap();
        assert_eq!(installed(Path::new(r"C:\no\such\Obsidian.exe")), None);

        let notepad = Path::new(r"C:\Windows\System32\notepad.exe");
        if notepad.is_file() {
            assert!(installed(notepad).is_some_and(|version| version.0[0] >= 10), "{:?}", installed(notepad));
        }
        let obsidian = Path::new(r"C:\Program Files\Obsidian\Obsidian.exe");
        if obsidian.is_file() {
            assert!(installed(obsidian).is_some_and(|version| version >= v("1.0")), "{:?}", installed(obsidian));
        }
    }
}
