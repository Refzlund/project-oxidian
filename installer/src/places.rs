/*
    ──────────────────────────────
           Where things live
    ──────────────────────────────
    The folders setup reads and writes (Obsidian's settings, its install folders, Documents, a temp
    folder) and how it behaves, all decided once at start from the environment.

    → KEY: tests never touch the real computer. `OXIDIAN_SETUP_SANDBOX=<dir>` moves every folder under
      <dir> (AppData\Roaming, AppData\Local, Program Files, Documents, Temp), stops reading the registry,
      and skips the "is Obsidian open?" check (a running Obsidian can't rewrite a sandboxed obsidian.json).
      `OXIDIAN_SETUP_DRY_RUN=1` launches nothing: no Obsidian installer, no Obsidian.
      `OXIDIAN_SETUP_UNATTENDED=1` shows no dialog: messages go to stderr and every question takes its
      default; a link the program would ask for comes from `OXIDIAN_SETUP_LINK`.
      `OXIDIAN_SETUP_RELEASES=<url>` (read ONLY with OXIDIAN_SETUP_SANDBOX) replaces Obsidian's release list
      on GitHub with a test's own, so tests never ask api.github.com.
    → KEY: `OXIDIAN_SETUP_PRESYNC=0` makes setup leave joining to Oxidian, as before it could join itself (design
      setup-sync.md §4, step 8): for tests of that flow, and as a way out for a person it fails for.
    → KEY: test hooks for joining before Obsidian opens, read ONLY with OXIDIAN_SETUP_SANDBOX (`TestHooks`):
      `OXIDIAN_SETUP_TEST_QUICK=1` waits no time between tries; `OXIDIAN_SETUP_TEST_EXIT_AFTER_FILES=<n>` ends the
      process (exit code 3) once n files have come down, as a crash would; `OXIDIAN_SETUP_TEST_SKIP_AFTER_FILES=<n>`
      presses Skip then, as the person would; `OXIDIAN_SETUP_TEST_CLOCK_MS=<ms>` sets
      the clock setup signs in with that far off (negative: behind).
*/

use std::path::PathBuf;

use crate::failure::{Result, fail};
use crate::obsidian_release::RELEASES;

/** Every folder setup uses, and how it runs. */
#[derive(Debug, Clone)]
pub struct Places {
    /** `%APPDATA%`: Obsidian's settings are in `obsidian\` under it. */
    pub appdata: PathBuf,
    /** `%LOCALAPPDATA%`: a per-user Obsidian is in `Programs\Obsidian\`. */
    pub local_appdata: PathBuf,
    /** The Program Files folders a machine-wide Obsidian may be in. */
    pub program_files: Vec<PathBuf>,
    /** The suggested parent of the new vault. */
    pub documents: PathBuf,
    /** Where the Obsidian installer is downloaded to (in a fresh folder of its own). */
    pub temp: PathBuf,
    /** Every folder above is under a test sandbox: no registry, no process check. */
    pub sandboxed: bool,
    /** Launch nothing (`OXIDIAN_SETUP_DRY_RUN=1`). */
    pub dry_run: bool,
    /** Show no dialog (`OXIDIAN_SETUP_UNATTENDED=1`). */
    pub unattended: bool,
    /** Obsidian's release list: GitHub's, or in a test sandbox the test's own (`OXIDIAN_SETUP_RELEASES`). */
    pub releases: String,
    /** Setup may join the vault and download its files itself (unless `OXIDIAN_SETUP_PRESYNC=0`). */
    pub presync: bool,
    /** What a test sandbox asks of the join (always the default outside one). */
    pub hooks: TestHooks,
}

/** Test hooks for joining before Obsidian opens: read only in a test sandbox (see the file's header). */
#[derive(Debug, Clone, Default)]
pub struct TestHooks {
    /** Wait no time between tries (claims, downloads): `OXIDIAN_SETUP_TEST_QUICK=1`. */
    pub quick: bool,
    /** End the process (exit code 3), as a crash would, once this many files have come down. */
    pub exit_after_files: Option<u64>,
    /** Press Skip, as the person would, once this many files have come down. */
    pub skip_after_files: Option<u64>,
    /** Sign in with the clock this far off, in milliseconds (negative: behind). */
    pub clock_offset_ms: i64,
}

impl TestHooks {
    /** @description The hooks a sandboxed run's environment asks for. */
    fn from_env() -> TestHooks {
        let number = |name: &str| std::env::var(name).ok().and_then(|v| v.trim().parse::<i64>().ok());
        TestHooks {
            quick: flag("OXIDIAN_SETUP_TEST_QUICK"),
            exit_after_files: number("OXIDIAN_SETUP_TEST_EXIT_AFTER_FILES").and_then(|n| u64::try_from(n).ok()),
            skip_after_files: number("OXIDIAN_SETUP_TEST_SKIP_AFTER_FILES").and_then(|n| u64::try_from(n).ok()),
            clock_offset_ms: number("OXIDIAN_SETUP_TEST_CLOCK_MS").unwrap_or(0),
        }
    }
}

fn flag(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|v| v == "1")
}

/** @description Whether to show no dialog (`OXIDIAN_SETUP_UNATTENDED=1`); read before anything else can fail. */
pub fn unattended() -> bool {
    flag("OXIDIAN_SETUP_UNATTENDED")
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

impl Places {
    /** @description Reads the folders from the environment (or the sandbox), and the run flags. */
    pub fn from_env() -> Result<Places> {
        let dry_run = flag("OXIDIAN_SETUP_DRY_RUN");
        let unattended = unattended();
        let presync = std::env::var_os("OXIDIAN_SETUP_PRESYNC").is_none_or(|v| v != "0");

        if let Some(root) = env_dir("OXIDIAN_SETUP_SANDBOX") {
            return Ok(Places {
                appdata: root.join("AppData").join("Roaming"),
                local_appdata: root.join("AppData").join("Local"),
                program_files: vec![root.join("Program Files")],
                documents: root.join("Documents"),
                temp: root.join("Temp"),
                sandboxed: true,
                dry_run,
                unattended,
                releases: std::env::var("OXIDIAN_SETUP_RELEASES").ok().filter(|url| !url.is_empty()).unwrap_or_else(|| RELEASES.to_string()),
                presync,
                hooks: TestHooks::from_env(),
            });
        }

        let appdata = env_dir("APPDATA").ok_or_else(|| fail("Windows didn't say where your AppData folder is (APPDATA)."))?;
        let local_appdata = env_dir("LOCALAPPDATA").ok_or_else(|| fail("Windows didn't say where your local AppData folder is (LOCALAPPDATA)."))?;
        // ProgramW6432 is the 64-bit Program Files even for a 32-bit process; the x86 one holds a 32-bit Obsidian.
        let program_files = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"].into_iter().filter_map(env_dir).collect();
        let documents = crate::win::documents_folder()
            .or_else(|| env_dir("USERPROFILE").map(|home| home.join("Documents")))
            .ok_or_else(|| fail("Windows didn't say where your Documents folder is."))?;
        Ok(Places { appdata, local_appdata, program_files, documents, temp: std::env::temp_dir(), sandboxed: false, dry_run, unattended, releases: RELEASES.to_string(), presync, hooks: TestHooks::default() })
    }

    /** Obsidian's vault list. */
    pub fn obsidian_json(&self) -> PathBuf {
        self.appdata.join("obsidian").join("obsidian.json")
    }

    /** Where a per-user Obsidian (the kind setup installs) puts its program. */
    pub fn per_user_obsidian(&self) -> PathBuf {
        self.local_appdata.join("Programs").join("Obsidian").join("Obsidian.exe")
    }
}
