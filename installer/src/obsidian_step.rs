/*
    ──────────────────────────────
         The "Obsidian" step
    ──────────────────────────────
    Makes sure this computer has an Obsidian that isn't older than the newest release: installs it when
    there is none, updates it when its installer version is older (obsidian_version.rs: the owner's rule of
    2026-12-12), and keeps it otherwise.

    → KEY (decided 2026-12-12, the owner may change it): when setup can't CHECK (GitHub unreachable or rate
      limited) or the UPDATE fails or can't be done (download, checks, installer, a No to Windows'
      administrator question, an update for everyone in unattended mode, another user running it), setup
      goes on with the Obsidian that is there and says so on the finish screen. The vault is fetched by then
      and may well work, and a failed join keeps its join file, so installing Obsidian by hand later finishes
      the job. Only Cancel stops setup, and a failed update that leaves no Obsidian at all.
    → KEY: the order of an update is fixed: download → check (held, see obsidian_release.rs) → wait for the
      person to close Obsidian → look once more → run. Checking first means the close screen only comes up
      for an installer that will run; looking once more right before it runs catches an Obsidian opened
      again meanwhile. `Computer` is the one seam, so tests grade that order without a real installer.
    → KEY: unattended mode never shows a dialog: an update that needs an administrator is not attempted (a
      note instead), and an open Obsidian stops setup before anything is downloaded (as the vault list's
      wait does: unattended, Retry answers Cancel).
*/

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::failure::{Context, Failure, Result, fail};
use crate::obsidian_app;
use crate::obsidian_release::{self, Asset, Checked, Scope};
use crate::obsidian_version::{self, Version};
use crate::places::Places;
use crate::ui::{Step, StepState, Ui};
use crate::win;

/** The Obsidian the vault opens in, and what the finish screen says about it. */
pub struct Obsidian {
    pub exe: PathBuf,
    /** Why it may be older than the newest, when setup couldn't check or update it (`Finished::old_obsidian`). */
    pub old: Option<String>,
}

/** @description Installs, updates or keeps Obsidian (see the KEYs above). @returns the Obsidian to open */
pub fn ensure(ui: &dyn Ui, places: &Places, agent: &ureq::Agent) -> Result<Obsidian> {
    let machine = Machine { ui, places, agent, dir: places.temp.join(format!("oxidian-setup-{}", hex(&win::random_bytes::<6>()))) };
    let Some(exe) = obsidian_app::find_installed(places) else {
        let exe = install(ui, places, &machine)?;
        return Ok(Obsidian { exe, old: None });
    };

    let installed = obsidian_version::installed(&exe);
    ui.step(Step::Obsidian, StepState::Running);
    ui.progress().update("Checking whether this computer's Obsidian is the newest", None);
    let newest = match obsidian_release::find_installer(agent, &places.releases) {
        Ok(asset) => asset,
        Err(e) => {
            // RECOVER: the Obsidian that is there may be new enough; the finish screen says it wasn't checked.
            eprintln!("[oxidian-setup] couldn't check for a newer Obsidian: {e}");
            ui.step(Step::Obsidian, StepState::Skipped);
            return Ok(Obsidian { exe, old: Some(format!("Setup couldn't check whether {} is the newest ({}).", which(installed), short(&e))) });
        }
    };
    let version = obsidian_release::installer_version(&newest.name).expect("pick_installer only picks a versioned installer");
    if !obsidian_version::needs_update(installed, version) {
        eprintln!("[oxidian-setup] kept Obsidian {}: not older than the newest, {version}", shown(installed));
        ui.step(Step::Obsidian, StepState::Skipped);
        return Ok(Obsidian { exe, old: None });
    }

    ui.step(Step::Obsidian, StepState::Updating);
    let scope = obsidian_release::scope_of(&exe, obsidian_app::registered_for_everyone(&exe, places), &places.program_files);
    let update = Update { exe: &exe, installed, newest: &newest, version, scope };
    match update.run(ui, places, &machine) {
        Ok(old) => {
            ui.step(Step::Obsidian, StepState::Updated);
            let exe = obsidian_app::find_installed(places).unwrap_or(exe);
            Ok(Obsidian { exe, old })
        }
        Err(Failure::Cancelled) => Err(Failure::Cancelled),
        Err(e) => {
            // RECOVER (see the first KEY): go on with the old Obsidian, unless the failed installer took it away.
            eprintln!("[oxidian-setup] couldn't update Obsidian: {e}");
            let Some(exe) = obsidian_app::find_installed(places) else { return Err(e) };
            // An installer that reported a failure may still have replaced the program: say only what is so.
            let now = obsidian_version::installed(&exe);
            if !obsidian_version::needs_update(now, version) {
                eprintln!("[oxidian-setup] Obsidian reads {} after all: updated", shown(now));
                ui.step(Step::Obsidian, StepState::Updated);
                return Ok(Obsidian { exe, old: None });
            }
            ui.step(Step::Obsidian, StepState::Skipped);
            Ok(Obsidian { exe, old: Some(format!("Setup couldn't update {} to the newest, {version} ({}), so the vault opens in the one it has.", which(now), short(&e))) })
        }
    }
}

/// "this computer's Obsidian 1.7.6", or without the version when it can't be read.
fn which(version: Option<Version>) -> String {
    version.map_or_else(|| "this computer's Obsidian".to_string(), |v| format!("this computer's Obsidian {v}"))
}

/// A version for the log ("unknown" when it can't be read).
fn shown(version: Option<Version>) -> String {
    version.map_or_else(|| "unknown".to_string(), |v| v.to_string())
}

/// A failure's first sentence, for a note in parentheses: what went wrong, without its advice ("…, or install
/// Obsidian from obsidian.md first", which the note gives in its own words) or its "Details".
fn short(failure: &Failure) -> String {
    let text = failure.to_string();
    let paragraph = text.split("\n\n").next().unwrap_or_default();
    let sentence = paragraph.split(". ").next().unwrap_or_default();
    sentence.trim_end_matches('.').to_string()
}

/// Bytes as lower-case hex (a temp folder's random name).
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Installs the newest Obsidian on a computer that has none. @returns the installed Obsidian.exe
fn install(ui: &dyn Ui, places: &Places, computer: &impl Computer) -> Result<PathBuf> {
    ui.step(Step::Obsidian, StepState::Running);
    ui.progress().update("Looking for the newest Obsidian", None);
    let asset = obsidian_release::find_installer(computer.agent(), &places.releases)?;
    if places.dry_run {
        ui.note(&format!("Dry run: would download and run {} ({} bytes, {}) from {}.", asset.name, asset.size, asset.digest.as_deref().unwrap_or("no digest"), asset.browser_download_url));
        ui.step(Step::Obsidian, StepState::Done);
        return Ok(places.per_user_obsidian());
    }

    download_and_run(ui, computer, &asset, Scope::ThisUser, "Installing Obsidian.", None)?;
    let exe = obsidian_app::find_installed(places).ok_or_else(|| fail("Obsidian's installer finished, but setup can't find Obsidian. Install it from obsidian.md, then run this setup again."))?;
    ui.step(Step::Obsidian, StepState::Done);
    Ok(exe)
}

/** An update that is due: which Obsidian, from what, to what, and for whom. */
struct Update<'a> {
    exe: &'a Path,
    /** Its installer version now (None: unreadable, which counts as older). */
    installed: Option<Version>,
    newest: &'a Asset,
    version: Version,
    scope: Scope,
}

impl Update<'_> {
    /**
     * @description Runs the newest installer over the older Obsidian, once it may (`blocker`) and once
     *   Obsidian is closed.
     * @returns a note when the installer ran but Obsidian still reports an older version (so the finish
     *   screen doesn't claim an update that didn't take); None when it took
     */
    fn run(&self, ui: &dyn Ui, places: &Places, computer: &impl Computer) -> Result<Option<String>> {
        self.may_start(ui, places.unattended, computer)?;
        let why = self.why();
        if places.dry_run {
            ui.note(&format!(
                "Dry run: {why}. Would download and run {} ({} bytes, {}) from {} over {}, {} ({}).",
                self.newest.name,
                self.newest.size,
                self.newest.digest.as_deref().unwrap_or("no digest"),
                self.newest.browser_download_url,
                self.exe.display(),
                self.scope.label(),
                obsidian_release::installer_args(self.scope)
            ));
            return Ok(None);
        }

        download_and_run(ui, computer, self.newest, self.scope, &format!("Updating Obsidian to {}.", self.version), Some((self.exe, &why)))?;
        let exe = obsidian_app::find_installed(places).ok_or_else(|| fail("Obsidian's installer finished, but setup can't find Obsidian. Install it from obsidian.md, then run this setup again."))?;
        let now = obsidian_version::installed(&exe);
        eprintln!("[oxidian-setup] updated Obsidian at {}: {} -> {}", exe.display(), shown(self.installed), shown(now));
        let version = self.version;
        Ok(obsidian_version::needs_update(now, version).then(|| match now {
            Some(now) => format!("Obsidian's installer finished, but this computer's Obsidian still says it is {now}, older than the newest, {version}."),
            None => format!("Obsidian's installer finished, but setup can't tell whether this computer's Obsidian is now the newest, {version}."),
        }))
    }

    /** @description Why it is updated, for the screen and the log. */
    fn why(&self) -> String {
        match self.installed {
            Some(v) => format!("Obsidian {v} is older than the newest, {}", self.version),
            None => "Setup can't tell which Obsidian this is, so it installs the newest over it".to_string(),
        }
    }

    /**
     * @description What must hold before anything is downloaded: no update for everyone in unattended mode
     *   (it would ask Windows' administrator question) or while another user runs that Obsidian, and,
     *   unattended, no open Obsidian (it can't be asked to close, so setup stops, as the vault list's wait
     *   would anyway).
     * @throws a failure the flow turns into a note; `Failure::Cancelled` for an open Obsidian, unattended
     */
    fn may_start(&self, ui: &dyn Ui, unattended: bool, computer: &impl Computer) -> Result<()> {
        if self.scope == Scope::Everyone && unattended {
            return Err(fail("Obsidian is installed for everyone on this computer, and updating it needs an administrator, which unattended setup doesn't ask for."));
        }
        if self.scope == Scope::Everyone && computer.open_for_another_user(self.exe) {
            return Err(fail(OPEN_FOR_ANOTHER_USER));
        }
        if unattended {
            wait_for_obsidian_to_close(ui, || computer.obsidian_running(), true)?;
        }
        Ok(())
    }
}

/** Why an update for everyone isn't run while another user may be using that Obsidian. */
const OPEN_FOR_ANOTHER_USER: &str = "Obsidian is installed for everyone on this computer and may be open for another user, whose unsaved work its installer would close.";

/**
 * @description Downloads `asset`, checks it, and runs it for `scope`. For an update, it then waits for the
 *   person to close Obsidian (whose installer would close it unasked) and looks once more right before it
 *   runs (see the KEYs above).
 * @param updating - for an update: the Obsidian it replaces, and why (the download line leads with it)
 */
fn download_and_run(ui: &dyn Ui, computer: &impl Computer, asset: &Asset, scope: Scope, doing: &str, updating: Option<(&Path, &str)>) -> Result<()> {
    let installer = computer.fetch(asset, updating.map(|(_, why)| why))?;
    if let Some((exe, _)) = updating {
        loop {
            wait_for_obsidian_to_close(ui, || computer.obsidian_running(), true)?;
            // Back from the close screen (if it showed) to the steps.
            ui.step(Step::Obsidian, StepState::Updating);
            // Looked at once more right before the installer starts: it may have been opened again meanwhile.
            if !computer.obsidian_running() {
                break;
            }
        }
        if scope == Scope::Everyone && computer.open_for_another_user(exe) {
            return Err(fail(OPEN_FOR_ANOTHER_USER));
        }
    }
    computer.run(&installer, scope, doing)
}

/**
 * @description Obsidian rewrites its vault list when it quits, so it must be closed before setup adds the
 *   vault; and Obsidian's installer closes it unasked (unsaved work and all), so it must be closed before
 *   an update. Never closed by setup itself. Looks again every second, so setup goes on by itself once the
 *   person has closed it.
 * @param running - whether Obsidian runs now (`obsidian_app::is_running`)
 * @param updating - it must close for an update (the screen says so)
 * @throws `Failure::Cancelled` when the person cancels (unattended: at once)
 */
pub fn wait_for_obsidian_to_close(ui: &dyn Ui, running: impl Fn() -> bool, updating: bool) -> Result<()> {
    while running() {
        if ui.obsidian_is_open(updating, Duration::from_secs(1)) == Some(false) {
            return Err(Failure::Cancelled);
        }
    }
    Ok(())
}

/*
    ──────────────────────────────
           The computer's side
    ──────────────────────────────
*/

/** What installing needs from the computer: one seam, so tests can grade the order of the steps. */
trait Computer {
    /** A downloaded installer that passed its checks and is held (`obsidian_release::Checked`). */
    type Installer;

    /** @description The HTTPS client for GitHub. */
    fn agent(&self) -> &ureq::Agent;

    /** @description Downloads `asset` and checks it. @param lead - for an update, why (the download line leads with it) */
    fn fetch(&self, asset: &Asset, lead: Option<&str>) -> Result<Self::Installer>;

    /** @description Whether Obsidian runs in this user's session. */
    fn obsidian_running(&self) -> bool;

    /** @description Whether the Obsidian at `exe` may run for another signed-in user. */
    fn open_for_another_user(&self, exe: &Path) -> bool;

    /** @description Runs the installer for `scope`. @param doing - what the screen says meanwhile */
    fn run(&self, installer: &Self::Installer, scope: Scope, doing: &str) -> Result<()>;
}

/** The real computer. Its temp folder (`dir`, made on the first download) goes when it does. */
struct Machine<'a> {
    ui: &'a dyn Ui,
    places: &'a Places,
    agent: &'a ureq::Agent,
    /** A new folder of setup's own for the installer, under the temp folder. */
    dir: PathBuf,
}

impl Computer for Machine<'_> {
    type Installer = Checked;

    fn agent(&self) -> &ureq::Agent {
        self.agent
    }

    fn fetch(&self, asset: &Asset, lead: Option<&str>) -> Result<Checked> {
        std::fs::create_dir_all(&self.dir).context("Couldn't create a temp folder for Obsidian's installer.")?;
        let path = obsidian_release::download_installer(self.agent, asset, &self.dir, lead, self.ui.progress())?;
        obsidian_release::check_installer(&path, asset, self.ui.progress())
    }

    fn obsidian_running(&self) -> bool {
        obsidian_app::is_running(self.places)
    }

    fn open_for_another_user(&self, exe: &Path) -> bool {
        obsidian_app::open_for_another_user(exe, self.places)
    }

    fn run(&self, installer: &Checked, scope: Scope, doing: &str) -> Result<()> {
        obsidian_release::run_installer(installer, scope, doing, self.ui.owner(), self.ui.progress())
    }
}

impl Drop for Machine<'_> {
    fn drop(&mut self) {
        if !self.dir.exists() {
            return;
        }
        if let Err(e) = std::fs::remove_dir_all(&self.dir) {
            // RECOVER: a leftover installer in the temp folder harms nothing; Windows' disk clean-up removes it.
            eprintln!("[oxidian-setup] couldn't remove {}: {e}", self.dir.display());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::{Choice, Finished, Offer, Progress};
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A computer that records what is done, and answers "is Obsidian running?" from a script.
    struct Fake {
        events: RefCell<Vec<String>>,
        running: RefCell<VecDeque<bool>>,
        other_user: Cell<bool>,
        agent: ureq::Agent,
    }

    impl Fake {
        fn new(running: &[bool]) -> Fake {
            Fake { events: RefCell::default(), running: RefCell::new(running.iter().copied().collect()), other_user: Cell::new(false), agent: crate::http::agent() }
        }

        fn events(&self) -> Vec<String> {
            self.events.borrow().clone()
        }
    }

    impl Computer for Fake {
        type Installer = ();

        fn agent(&self) -> &ureq::Agent {
            &self.agent
        }

        fn fetch(&self, _asset: &Asset, _lead: Option<&str>) -> Result<()> {
            self.events.borrow_mut().push("fetch+check".into());
            Ok(())
        }

        fn obsidian_running(&self) -> bool {
            // Past the script, Obsidian stays closed.
            let running = self.running.borrow_mut().pop_front().unwrap_or(false);
            self.events.borrow_mut().push(format!("running? {running}"));
            running
        }

        fn open_for_another_user(&self, _exe: &Path) -> bool {
            self.events.borrow_mut().push("another user?".into());
            self.other_user.get()
        }

        fn run(&self, _installer: &(), scope: Scope, _doing: &str) -> Result<()> {
            self.events.borrow_mut().push(format!("run {}", obsidian_release::installer_args(scope)));
            Ok(())
        }
    }

    /// A person at the window: Retry on the close screen (`answer`), and nothing else asked.
    struct Person {
        answer: Option<bool>,
        asked: AtomicU32,
        progress: Progress,
    }

    impl Ui for Person {
        fn link_text(&self, _again: bool) -> Result<String> {
            unreachable!()
        }
        fn checking(&self, _server: &str) {}
        fn welcome(&self, _offer: &Offer) -> Choice {
            unreachable!()
        }
        fn step(&self, _step: Step, _state: StepState) {}
        fn progress(&self) -> &Progress {
            &self.progress
        }
        fn obsidian_is_open(&self, updating: bool, _wait: Duration) -> Option<bool> {
            assert!(updating, "the close screen says it is for an update");
            self.asked.fetch_add(1, Ordering::Relaxed);
            self.answer
        }
        fn note(&self, _text: &str) {}
        fn done(&self, _finished: &Finished) -> bool {
            unreachable!()
        }
        fn failed(&self, _message: &str) {}
    }

    fn person(answer: Option<bool>) -> Person {
        Person { answer, asked: AtomicU32::new(0), progress: Progress::default() }
    }

    fn asset() -> Asset {
        Asset { name: "Obsidian-1.15.1.exe".into(), size: 1, digest: None, browser_download_url: String::new() }
    }

    const EXE: &str = r"C:\Users\Basia\AppData\Local\Programs\Obsidian\Obsidian.exe";

    fn update(fake: &Fake, ui: &Person, scope: Scope) -> Result<()> {
        download_and_run(ui, fake, &asset(), scope, "Updating Obsidian to 1.15.1.", Some((Path::new(EXE), "why")))
    }

    /// The installer is checked first, then Obsidian must be closed, then looked at once more, then it runs.
    #[test]
    fn an_update_checks_waits_for_obsidian_to_close_looks_again_and_only_then_runs() {
        let fake = Fake::new(&[true, true, false, false]);
        let ui = person(Some(true));
        update(&fake, &ui, Scope::ThisUser).unwrap();
        assert_eq!(fake.events(), ["fetch+check", "running? true", "running? true", "running? false", "running? false", "run /S /currentuser"]);
        assert_eq!(ui.asked.load(Ordering::Relaxed), 2, "the person was asked while it ran");
    }

    /// Opened again between the close screen and the start: asked again, never run over an open Obsidian.
    #[test]
    fn an_obsidian_opened_again_before_the_installer_starts_is_waited_for_again() {
        let fake = Fake::new(&[false, true, true, false, false]);
        let ui = person(None);
        update(&fake, &ui, Scope::ThisUser).unwrap();
        assert_eq!(fake.events(), ["fetch+check", "running? false", "running? true", "running? true", "running? false", "running? false", "run /S /currentuser"]);
        assert_eq!(fake.running.borrow().len(), 0, "every answer was looked at before it ran");
    }

    #[test]
    fn cancel_on_the_close_screen_runs_nothing() {
        let fake = Fake::new(&[true]);
        assert!(matches!(update(&fake, &person(Some(false)), Scope::ThisUser), Err(Failure::Cancelled)));
        assert_eq!(fake.events(), ["fetch+check", "running? true"]);
    }

    /// An update for everyone looks for another user's Obsidian right before it runs, and won't run then.
    #[test]
    fn an_update_for_everyone_is_not_run_while_another_user_may_have_it_open() {
        let fake = Fake::new(&[]);
        update(&fake, &person(None), Scope::Everyone).unwrap();
        assert_eq!(fake.events(), ["fetch+check", "running? false", "running? false", "another user?", "run /S /allusers"]);

        let busy = Fake::new(&[]);
        busy.other_user.set(true);
        let refused = update(&busy, &person(None), Scope::Everyone).unwrap_err().to_string();
        assert_eq!(refused, OPEN_FOR_ANOTHER_USER);
        assert!(!busy.events().iter().any(|e| e.starts_with("run /")), "{:?}", busy.events());
    }

    /// A fresh install has no Obsidian to wait for.
    #[test]
    fn a_fresh_install_runs_once_checked() {
        let fake = Fake::new(&[true]);
        download_and_run(&person(None), &fake, &asset(), Scope::ThisUser, "Installing Obsidian.", None).unwrap();
        assert_eq!(fake.events(), ["fetch+check", "run /S /currentuser"]);
    }

    fn due(scope: Scope) -> Update<'static> {
        static NEWEST: std::sync::LazyLock<Asset> = std::sync::LazyLock::new(asset);
        Update { exe: Path::new(EXE), installed: Version::parse("1.7.6"), newest: &NEWEST, version: Version::parse("1.15.1").unwrap(), scope }
    }

    /// Unattended, nothing may ask: no administrator question (a note instead), and an open Obsidian stops
    /// setup before anything is downloaded.
    #[test]
    fn unattended_never_asks_and_never_downloads_for_an_open_obsidian() {
        let quiet = crate::ui::Unattended::default();
        let fake = Fake::new(&[]);
        let admin = due(Scope::Everyone).may_start(&quiet, true, &fake).unwrap_err().to_string();
        assert!(admin.contains("needs an administrator"), "{admin}");
        assert!(fake.events().is_empty(), "nothing looked at, nothing fetched");

        let open = Fake::new(&[true]);
        assert!(matches!(due(Scope::ThisUser).may_start(&quiet, true, &open), Err(Failure::Cancelled)));
        assert_eq!(open.events(), ["running? true"]);

        let closed = Fake::new(&[false]);
        assert!(due(Scope::ThisUser).may_start(&quiet, true, &closed).is_ok());
        let windowed = Fake::new(&[true]);
        assert!(due(Scope::ThisUser).may_start(&person(None), false, &windowed).is_ok(), "with a window, the person is asked after the download");
        assert!(windowed.events().is_empty());
    }

    #[test]
    fn an_update_for_everyone_isnt_started_while_another_user_may_have_it_open() {
        let busy = Fake::new(&[]);
        busy.other_user.set(true);
        assert_eq!(due(Scope::Everyone).may_start(&person(None), false, &busy).unwrap_err().to_string(), OPEN_FOR_ANOTHER_USER);
        assert!(due(Scope::ThisUser).may_start(&person(None), false, &busy).is_ok(), "another user can't be running this user's own Obsidian");
    }

    #[test]
    fn a_note_quotes_only_what_went_wrong() {
        let advice = fail("Obsidian's download list (GitHub) answered 403. Try again in a little while, or install Obsidian from obsidian.md first.");
        assert_eq!(short(&advice), "Obsidian's download list (GitHub) answered 403");
        let detailed = fail("Couldn't download Obsidian: GitHub answered 503.\n\nDetails: connection reset");
        assert_eq!(short(&detailed), "Couldn't download Obsidian: GitHub answered 503");
    }
}
