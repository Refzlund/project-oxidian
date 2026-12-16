/*
    The join flow over every row of design setup-sync.md §4 (and resume flow R), with a stand-in for everything
    outside the process (`Fake`) and a Ui that records what it was told (`Seen`). The journal and the vault folder
    are real files under a temp folder: what the flow leaves on disk (journal state, join file, pending marker) is
    part of each row's verdict.
*/

use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use super::*;
use crate::join_choices::{Answers, Mode, Questions};
use crate::places::TestHooks;
use crate::presync::Refusal;
use crate::ui::{Choice, CloseAnswer, Finished, Offer, Progress};

/*
    ──────────────────────────────
           The stand-ins
    ──────────────────────────────
*/

/** One test's folders (removed at its end), the link, and the ready vault. */
struct World {
    root: PathBuf,
    places: Places,
    target: JoinTarget,
}

impl World {
    fn new(name: &str) -> World {
        let root = std::env::temp_dir().join(format!("oxidian-setup-joining-{name}-{}", std::process::id()));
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
            hooks: TestHooks::default(),
        };
        let target = JoinTarget { server: "https://s.example".into(), vault: "family".into(), code: "AbCd1234efGH".into() };
        World { root, places, target }
    }

    /** @description The link's journal, held (as main.rs's `earlier` hands it over). */
    fn hold(&self) -> (Held, Option<Journal>) {
        match journal::open(&journal::folder(&self.places.local_appdata), &self.target.server, &self.target.vault, &self.target.code).unwrap() {
            Opened::Held { held, journal } => (held, journal.map(|j| *j)),
            Opened::Busy => panic!("held by another"),
        }
    }

    /** @description The journal on disk now (None: deleted). */
    fn journal(&self) -> Option<Journal> {
        let (held, journal) = self.hold();
        drop(held);
        journal
    }

    /** @description How many files the journal folder holds (a deleted journal leaves none, its lock file neither). */
    fn journal_files(&self) -> usize {
        std::fs::read_dir(journal::folder(&self.places.local_appdata)).map_or(0, |entries| entries.count())
    }

    fn folder(&self) -> PathBuf {
        self.places.documents.join("Family")
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/** The ready vault as the server zips it: its join file and Oxidian's manifest. */
fn ready_vault() -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file("Family/.oxidian/join.json", options).unwrap();
    zip.write_all(br#"{"server":"https://s.example","vault":"family","code":"AbCd1234efGH","vaultName":"Family"}"#).unwrap();
    zip.start_file("Family/.obsidian/plugins/project-oxidian/manifest.json", options).unwrap();
    zip.write_all(br#"{"id":"project-oxidian","version":"0.2.1"}"#).unwrap();
    zip.finish().unwrap().into_inner()
}

/** The person's answers: a name, this computer's name, one folder skipped. */
fn choices() -> Choices {
    Choices { person_name: Some("Basia".into()), device_name: Some("BASIA-PC".into()), folders: vec![FolderChoice { path: "Archive".into(), mode: Mode::Skip }], quiet_days: None }
}

fn device() -> DeviceInfo {
    DeviceInfo { server: "https://s.example".into(), vault: "family".into(), person_id: "p1".into(), device_id: "d1".into() }
}

/** A download's report: `done` of `total` files, ended as said. */
fn report(ended: Ended, done: u64, total: u64, refusal: Option<Refusal>) -> Report {
    Report {
        files_total: total,
        files_done: done,
        bytes_total: 0,
        bytes_done: 0,
        invalid_names: 2,
        case_clashes: 0,
        given_up: 0,
        left_in_place: 1,
        removed: 0,
        old_copies_left: 0,
        lookalikes: 0,
        large_notes: 0,
        notes_only: false,
        notes_route_missing: false,
        ended,
        refusal,
    }
}

/** What the stand-in's "Files" step does. */
enum Files {
    Ran(Report),
    /** Presses Cancel while it runs (the person's Skip), then ends as Skipped if the flow took it as one. */
    CancelPressed,
    /** Cancel arrives as the download ends, too late for it to ask `skip`. */
    CancelAtTheEnd,
    NoList(ApiError),
}

/** The outside world, as each row sets it; records each call in order. */
struct Fake {
    calls: Mutex<Vec<String>>,
    preflight: Option<Why>,
    claims: Mutex<VecDeque<Claimed>>,
    files: Mutex<Option<Files>>,
    stores: Mutex<VecDeque<std::result::Result<(), Why>>>,
    register_fails: bool,
    /** How many of the next "is Obsidian running?" checks say yes (`u32::MAX`: always). */
    running: AtomicU32,
    /** What the vault folder held when the files step ran: the pending marker and the join file. */
    at_files: Mutex<Option<(bool, bool)>>,
    /** The public keys the claims carried. */
    keys: Mutex<Vec<String>>,
    progress: Mutex<Option<&'static Progress>>,
    /** The progress words while the files came down. */
    shown: Mutex<Option<String>>,
    /** The flow answered the download's `skip` with yes (the person's Cancel, taken as Skip). */
    skipped: AtomicBool,
    /** What the Obsidian check does: Ok, the person cancels it, or presses Cancel while it runs (and it ends). */
    ensure: Ensure,
    /** The id Obsidian's vault list holds the folder under (`listed_as`), if any. */
    listed: Option<String>,
}

/** How the stand-in's Obsidian check (a resumed join's first step) goes. */
#[derive(Clone, Copy, PartialEq)]
enum Ensure {
    Fine,
    /** The check itself ends in Cancel (e.g. the person cancels Obsidian's update). */
    Cancelled,
    /** Cancel is pressed while it runs; the check itself ends fine. */
    CancelPressed,
}

impl Default for Fake {
    fn default() -> Fake {
        Fake {
            calls: Mutex::default(),
            preflight: None,
            claims: Mutex::new(VecDeque::from([Claimed::Joined(device())])),
            files: Mutex::new(Some(Files::Ran(report(Ended::Finished, 12, 12, None)))),
            stores: Mutex::default(),
            register_fails: false,
            running: AtomicU32::new(0),
            at_files: Mutex::default(),
            keys: Mutex::default(),
            progress: Mutex::default(),
            shown: Mutex::default(),
            skipped: AtomicBool::new(false),
            ensure: Ensure::Fine,
            listed: None,
        }
    }
}

impl Fake {
    fn call(&self, what: impl Into<String>) {
        self.calls.lock().unwrap().push(what.into());
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl Effects for Fake {
    fn preflight(&self) -> std::result::Result<(), Stopped> {
        self.call("preflight");
        match self.preflight {
            None => Ok(()),
            Some(why) => Err(Stopped { why, failure: fail("This Obsidian keeps its settings in a newer form, which setup leaves alone.") }),
        }
    }

    fn claim(&self, target: &JoinTarget, request: &ClaimRequest) -> Claimed {
        assert_eq!((target.server.as_str(), request.code), ("https://s.example", "AbCd1234efGH"));
        assert_eq!((request.person_name, request.device_name), (Some("Basia"), "BASIA-PC"));
        self.keys.lock().unwrap().push(request.public_key.to_string());
        self.call("claim");
        self.claims.lock().unwrap().pop_front().expect("a claim the row expects")
    }

    fn files(&self, download: Download, progress: OnProgress, skip: &dyn Fn() -> bool) -> Fetched {
        let Download { device, build, vault, settings, .. } = download;
        assert_eq!(device.device_id, "d1");
        assert_eq!(settings, [FolderChoice { path: "Archive".into(), mode: Mode::Skip }], "the person's folder choices");
        *self.at_files.lock().unwrap() = Some((vault.join(PENDING_FILE).exists(), vault.join(JOIN_FILE).exists()));
        self.call(format!("files {build}"));
        progress(3, 12, 0, 0);
        *self.shown.lock().unwrap() = self.progress.lock().unwrap().map(|p| p.text().1);
        match self.files.lock().unwrap().take().expect("one download") {
            Files::Ran(report) => Fetched::Ran { report, clock_skew_ms: None },
            Files::NoList(error) => Fetched::NoList { error, clock_skew_ms: None },
            Files::CancelAtTheEnd => {
                assert!(self.progress.lock().unwrap().expect("the test hands over its progress").request_cancel());
                Fetched::Ran { report: report(Ended::Finished, 12, 12, None), clock_skew_ms: None }
            }
            Files::CancelPressed => {
                let given = self.progress.lock().unwrap().expect("the test hands over its progress").request_cancel();
                assert!(given, "Cancel is open while the files come down");
                let skipped = skip();
                self.skipped.store(skipped, Ordering::SeqCst);
                let ended = if skipped { Ended::Skipped } else { Ended::Finished };
                Fetched::Ran { report: report(ended, 3, 12, None), clock_skew_ms: Some(-600_000) }
            }
        }
    }

    fn obsidian(&self, ui: &dyn Ui) -> Result<crate::obsidian_step::Obsidian> {
        match self.ensure {
            Ensure::Cancelled => return Err(Failure::Cancelled),
            Ensure::CancelPressed => assert!(ui.progress().request_cancel(), "Cancel is open while Obsidian is checked"),
            Ensure::Fine => {}
        }
        Ok(crate::obsidian_step::Obsidian { exe: PathBuf::from(r"C:\\Obsidian.exe"), old: None })
    }

    fn obsidian_running(&self) -> bool {
        let left = self.running.load(Ordering::SeqCst);
        if left != u32::MAX && left > 0 {
            self.running.store(left - 1, Ordering::SeqCst);
        }
        left > 0
    }

    fn close_obsidian(&self) {
        self.call("close obsidian");
    }

    fn store(&self, app_id: &str, items: &[Item]) -> std::result::Result<Trusted, Stopped> {
        let names: Vec<&str> = items.iter().map(|item| if matches!(item, Item::Trust) { "trust" } else { "pairing" }).collect();
        if let Some(Item::Pairing(json)) = items.first() {
            let pairing: serde_json::Value = serde_json::from_str(json).unwrap();
            assert_eq!(pairing["device"]["deviceId"], "d1");
            assert_eq!(pairing["deviceName"], "BASIA-PC");
            assert_eq!(pairing["joinChoices"]["folders"][0]["mode"], "skip");
        }
        self.call(format!("store {app_id} {}", names.join("+")));
        match self.stores.lock().unwrap().pop_front().unwrap_or(Ok(())) {
            Ok(()) => Ok(Trusted::Created { locked_for: Duration::ZERO }),
            Err(why) => {
                if why == Why::ObsidianOpen {
                    // Obsidian holds its settings: it runs, until the person closes it (one look later).
                    self.running.store(1, Ordering::SeqCst);
                }
                Err(Stopped { why, failure: fail("Obsidian is still open, so setup couldn't save this computer's key in its settings.") })
            }
        }
    }

    fn register_as(&self, vault: &Path, app_id: &str) -> Result<()> {
        self.call(format!("register {app_id} {}", vault.file_name().unwrap().to_string_lossy()));
        if self.register_fails { Err(fail("Obsidian's vault list isn't readable.")) } else { Ok(()) }
    }

    fn listed_as(&self, _vault: &Path, app_id: &str) -> bool {
        self.listed.as_deref() == Some(app_id)
    }
}

/** A Ui that records the plans and steps it is told, answers the close question as set, and asks nothing else. */
struct Seen {
    progress: &'static Progress,
    plans: Mutex<Vec<Vec<Step>>>,
    /** Each step reported, with the plan current then (its index in `plans`). */
    steps: Mutex<Vec<(usize, Step, StepState)>>,
    close: CloseAnswer,
    /** How often the close question was put. */
    asked_to_close: AtomicU32,
}

impl Seen {
    fn new() -> Seen {
        // Leaked: the fake's Cancel needs the same Progress for the test's whole life.
        Seen::closing(CloseAnswer::Cancel)
    }

    /** @description A Ui that answers the close question with `close`. */
    fn closing(close: CloseAnswer) -> Seen {
        Seen { progress: Box::leak(Box::default()), plans: Mutex::default(), steps: Mutex::default(), close, asked_to_close: AtomicU32::new(0) }
    }

    /** @description Every step reported was one of the plan current then. */
    fn steps_follow_the_plans(&self) {
        let plans = self.plans.lock().unwrap();
        for (at, step, state) in self.steps.lock().unwrap().iter() {
            assert!(plans[*at].contains(step), "{step:?} {state:?} reported under the plan {:?}", plans[*at]);
        }
    }

    fn last_plan(&self) -> Vec<Step> {
        self.plans.lock().unwrap().last().cloned().unwrap_or_default()
    }

    fn state_of(&self, step: Step) -> Option<StepState> {
        self.steps.lock().unwrap().iter().rev().find(|(_, s, _)| *s == step).map(|(_, _, state)| *state)
    }
}

impl Ui for Seen {
    fn link_text(&self, _again: bool) -> Result<String> {
        unreachable!("the join asks nothing")
    }
    fn checking(&self, _server: &str) {}
    fn welcome(&self, _offer: &Offer) -> Choice {
        unreachable!("the join asks nothing")
    }
    fn questions(&self, _questions: &Questions) -> Result<Option<Answers>> {
        unreachable!("the join asks nothing")
    }
    fn plan(&self, _vault: &str, steps: &[Step]) {
        self.plans.lock().unwrap().push(steps.to_vec());
    }
    fn step(&self, step: Step, state: StepState) {
        let at = self.plans.lock().unwrap().len().checked_sub(1).expect("a step before any plan");
        self.steps.lock().unwrap().push((at, step, state));
    }
    fn progress(&self) -> &Progress {
        self.progress
    }
    fn obsidian_is_open(&self, _updating: bool, _wait: Duration) -> CloseAnswer {
        self.asked_to_close.fetch_add(1, Ordering::SeqCst);
        self.close
    }
    fn obsidian_did_not_close(&self) {}
    fn note(&self, _text: &str) {}
    fn done(&self, _finished: &Finished) -> bool {
        unreachable!("main.rs shows the finish")
    }
    fn failed(&self, _message: &str) {}
}

/** @description Runs a fresh join as main.rs starts it (the steps planned, Cancel open), with the box `trust`. */
fn fresh(world: &World, fake: &Fake, ui: &Seen, trust: bool) -> Result<Joined> {
    *fake.progress.lock().unwrap() = Some(ui.progress);
    let (held, earlier) = world.hold();
    assert!(earlier.is_none());
    let zip = ready_vault();
    let choices = choices();
    let start = Start {
        target: &world.target,
        vault_name: "Family",
        vault_label: "Family",
        ready_vault: &zip,
        chosen: &world.folder(),
        parent: &world.places.documents,
        name: "Family",
        trust,
        choices: &choices,
        claim: ClaimNames { person_name: Some("Basia".into()), device_name: "BASIA-PC".into() },
        build: "0.2.1".into(),
    };
    ui.plan("Family", &Step::ALL);
    ui.progress.open_cancel();
    join(ui, fake, &world.places, held, &start)
}

/** @description Resumes the journal on disk, as main.rs does when it finds one. */
fn again(world: &World, fake: &Fake, ui: &Seen) -> Result<Joined> {
    *fake.progress.lock().unwrap() = Some(ui.progress);
    let (held, journal) = world.hold();
    ui.plan("Family", &[Step::Obsidian, Step::Join, Step::Files, Step::List]);
    resume(ui, fake, held, journal.expect("a journal to resume")).map(|(_, joined)| joined)
}

fn message(result: Result<Joined>) -> String {
    match result {
        Err(Failure::Error { message, .. }) => message,
        other => panic!("expected a stop, got {other:?}"),
    }
}

/*
    ──────────────────────────────
         §4, row by row
    ──────────────────────────────
*/

/// Steps 10-19 with nothing in the way: the folder, the claim, the pending marker in place of the join file while the
/// files come down, ONE batch (pairing, and trust when ticked), the vault listed under the id chosen before the
/// claim, then no journal and no marker.
#[test]
fn a_join_runs_to_the_end_and_leaves_nothing_of_itself() {
    for trust in [false, true] {
        let world = World::new(&format!("happy-{trust}"));
        let (fake, ui) = (Fake::default(), Seen::new());
        let Joined::Done { vault, app_id, plugins, synced } = fresh(&world, &fake, &ui, trust).unwrap() else { panic!("joined") };

        assert_eq!(vault, world.folder());
        assert!(app_id.len() == 16 && app_id.bytes().all(|b| b.is_ascii_hexdigit()), "{app_id}");
        let items = if trust { "pairing+trust" } else { "pairing" };
        assert_eq!(fake.calls(), ["preflight", "claim", "files 0.2.1", &format!("store {app_id} {items}"), &format!("register {app_id} Family")]);
        assert_eq!(plugins.is_some(), trust, "the trust answer went in the pairing's batch only when ticked");
        assert_eq!(synced, Synced { files_total: Some(12), files_here: 12, invalid_names: 2, left_in_place: 1, notes_only: false, clock_skew_ms: None });
        assert_eq!(*fake.at_files.lock().unwrap(), Some((true, false)), "while the files come down: the pending marker, no join file (it holds the used code)");
        assert!(!vault.join(PENDING_FILE).exists() && !vault.join(JOIN_FILE).exists());
        assert_eq!(world.journal_files(), 0, "no journal, no lock file");
        assert_eq!(ui.last_plan(), Step::ALL);
        for step in [Step::Join, Step::Files, Step::List] {
            assert_eq!(ui.state_of(step), Some(StepState::Done), "{step:?}");
        }
        ui.steps_follow_the_plans();
    }
}

/// Step 9 refuses (Obsidian's settings, or its vault list): today's flow, before anything is written or claimed.
#[test]
fn a_refused_preflight_or_vault_list_turns_back_before_anything_is_written() {
    let world = World::new("preflight");
    let (fake, ui) = (Fake { preflight: Some(Why::Other), ..Fake::default() }, Seen::new());
    assert!(matches!(fresh(&world, &fake, &ui, true).unwrap(), Joined::AsBefore { written: None }));
    assert_eq!(fake.calls(), ["preflight"]);
    assert!(!world.folder().exists() && world.journal_files() == 0);
    assert_eq!(ui.last_plan(), Step::PLAIN, "Join and Files are no longer shown");
    ui.steps_follow_the_plans();

    let world = World::new("vault-list");
    std::fs::create_dir_all(world.places.obsidian_json().parent().unwrap()).unwrap();
    std::fs::write(world.places.obsidian_json(), r#"{"vaults":[]}"#).unwrap();
    let (fake, ui) = (Fake::default(), Seen::new());
    assert!(matches!(fresh(&world, &fake, &ui, false).unwrap(), Joined::AsBefore { written: None }));
    assert!(!fake.calls().contains(&"claim".to_string()) && !world.folder().exists());
}

/// Step 11: a journal that can't be written turns back with the folder written (its join file has the answers), and
/// the code unclaimed.
#[test]
fn a_journal_that_cant_be_written_turns_back_with_the_vault_written() {
    let world = World::new("journal");
    // A folder where the journal is staged (`.oxidian-setup-new`): writing it fails.
    let dir = journal::folder(&world.places.local_appdata);
    let name = journal::file_name(&world.target.server, &world.target.vault, &world.target.code);
    std::fs::create_dir_all(dir.join(name).with_extension("oxidian-setup-new")).unwrap();
    let (fake, ui) = (Fake::default(), Seen::new());
    let Joined::AsBefore { written: Some((vault, None)) } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("turned back, written") };
    assert_eq!(fake.calls(), ["preflight"], "never claimed");
    let join_file: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(vault.join(JOIN_FILE)).unwrap()).unwrap();
    assert_eq!((join_file["personName"].as_str(), join_file["code"].as_str()), (Some("Basia"), Some("AbCd1234efGH")));
    assert_eq!(ui.last_plan(), Step::PLAIN);
    ui.steps_follow_the_plans();
}

/// Step 12b: the code was used meanwhile: stop with the used-link words; the folder setup wrote and the journal go.
#[test]
fn a_code_used_meanwhile_stops_and_takes_back_the_folder_and_journal() {
    let world = World::new("used");
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([Claimed::InviteUsed])), ..Fake::default() }, Seen::new());
    assert_eq!(message(fresh(&world, &fake, &ui, false)), crate::USED_LINK);
    assert!(!world.folder().exists());
    assert_eq!(world.journal_files(), 0);
}

/// Step 12c: another refusal rolls the claim back (the code isn't used): today's flow, journal gone, the folder kept
/// with its join file and answers.
#[test]
fn a_refused_claim_turns_back_with_the_join_file_and_no_journal() {
    let world = World::new("refused");
    let refused = Claimed::Refused(ApiError::Status { status: 400, code: Some("bad-request".into()), retry_after: None });
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([refused])), ..Fake::default() }, Seen::new());
    let Joined::AsBefore { written: Some((vault, _)) } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("turned back") };
    assert_eq!(fake.calls(), ["preflight", "claim"]);
    assert!(vault.join(JOIN_FILE).exists() && !vault.join(PENDING_FILE).exists());
    assert_eq!(world.journal_files(), 0);
    assert_eq!(ui.last_plan(), Step::PLAIN);
    ui.steps_follow_the_plans();
}

/// Step 12d: no answer after every try: a resumable stop, the journal kept as `claiming` with its key; the run
/// after it claims again with THE SAME key and goes on to the end.
#[test]
fn a_lost_claim_answer_stops_resumably_and_the_next_run_claims_with_the_same_key() {
    let world = World::new("no-answer");
    let lost = Claimed::NoAnswer(ApiError::Network("timed out".into()));
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, Seen::new());
    let stop = message(fresh(&world, &fake, &ui, false));
    assert!(stop.starts_with("Setup asked the vault's server to add this computer to \u{ab}Family\u{bb}, but no answer came back (no answer from the server (timed out))."), "{stop}");
    assert!(stop.contains("Run this setup file again"), "{stop}");
    let kept = world.journal().expect("kept");
    assert_eq!((kept.state, kept.device.is_none()), (State::Claiming, true));
    assert!(world.folder().join(JOIN_FILE).exists(), "nothing replaced yet");

    let (next, ui) = (Fake::default(), Seen::new());
    let Joined::Done { .. } = again(&world, &next, &ui).unwrap() else { panic!("finished") };
    assert_eq!(next.calls()[0], "claim");
    assert_eq!(*next.keys.lock().unwrap(), *fake.keys.lock().unwrap(), "the same key: the server answers the same device");
    assert_eq!(world.journal_files(), 0);
    ui.steps_follow_the_plans();
}

/// Resume flow R, claiming: the code was used since and the earlier claim never landed: the used-link words, and
/// the journal goes (nothing can finish it).
#[test]
fn a_resumed_claim_meeting_a_used_code_stops_and_forgets_the_journal() {
    let world = World::new("resume-used");
    let lost = Claimed::NoAnswer(ApiError::Network("reset".into()));
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, Seen::new());
    assert!(fresh(&world, &fake, &ui, false).is_err());
    let (next, ui) = (Fake { claims: Mutex::new(VecDeque::from([Claimed::InviteUsed])), ..Fake::default() }, Seen::new());
    assert_eq!(message(again(&world, &next, &ui)), crate::USED_LINK);
    assert_eq!(world.journal_files(), 0);
}

/// Step 13: Cancel during the download is Skip: what came down stays, the rest is the plugin's, and setup goes on
/// to the end (Cancel works again afterwards).
#[test]
fn cancel_during_the_download_is_a_skip_and_the_join_goes_on() {
    let world = World::new("skip");
    let (fake, ui) = (Fake { files: Mutex::new(Some(Files::CancelPressed)), ..Fake::default() }, Seen::new());
    let Joined::Done { synced, .. } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("joined after a Skip") };
    assert_eq!((synced.files_here, synced.files_total, synced.clock_skew_ms), (3, Some(12), Some(-600_000)));
    assert!(fake.calls().iter().any(|c| c.starts_with("register")));
    assert!(fake.skipped.load(Ordering::SeqCst), "the download heard the Cancel as its Skip");
    assert!(!ui.progress.cancelled(), "the Cancel was taken back as a Skip");
    assert_eq!(fake.shown.lock().unwrap().as_deref(), Some("3 of 12 files"), "the download's own progress words");
}

/// A Cancel given as the download ended was meant for the download too: a Skip of nothing, never a stop of the join.
#[test]
fn a_cancel_as_the_download_ends_is_still_a_skip() {
    let world = World::new("late-skip");
    let (fake, ui) = (Fake { files: Mutex::new(Some(Files::CancelAtTheEnd)), ..Fake::default() }, Seen::new());
    assert!(matches!(fresh(&world, &fake, &ui, false), Ok(Joined::Done { .. })));
    assert!(!ui.progress.cancelled());
}

/// Step 13: the server removed this device meanwhile (`revoked`, on the list or partway): stop, journal gone.
#[test]
fn a_device_removed_meanwhile_stops_the_join_and_forgets_it() {
    let revoked = || ApiError::Status { status: 403, code: Some("revoked".into()), retry_after: None };
    for (name, files) in [
        ("revoked-list", Files::NoList(revoked())),
        ("revoked-partway", Files::Ran(report(Ended::Refused, 4, 12, Some(Refusal { status: 403, code: Some("revoked".into()) })))),
    ] {
        let world = World::new(name);
        let (fake, ui) = (Fake { files: Mutex::new(Some(files)), ..Fake::default() }, Seen::new());
        assert_eq!(message(fresh(&world, &fake, &ui, false)), REVOKED, "{name}");
        assert_eq!(world.journal_files(), 0, "{name}");
        assert!(!fake.calls().iter().any(|c| c.starts_with("store")), "{name}: no pairing stored");
    }
}

/// A 401 partway (signed out, not removed) or a 403 that isn't `revoked` ends the download, never the join: only
/// `revoked` forgets the journal.
#[test]
fn a_refusal_that_isnt_revoked_ends_only_the_download() {
    for (name, files) in [
        ("unauthorized-partway", Files::Ran(report(Ended::Refused, 4, 12, Some(Refusal { status: 401, code: Some("unauthorized".into()) })))),
        ("forbidden-list", Files::NoList(ApiError::Status { status: 403, code: Some("forbidden".into()), retry_after: None })),
    ] {
        let world = World::new(name);
        let (fake, ui) = (Fake { files: Mutex::new(Some(files)), ..Fake::default() }, Seen::new());
        assert!(matches!(fresh(&world, &fake, &ui, false), Ok(Joined::Done { .. })), "{name}");
        assert_eq!(world.journal_files(), 0, "{name}");
    }
}

/// Resume flow R, stored: Obsidian may have started since the earlier run; it closes before its vault list is
/// written (it rewrites the list from memory when it quits). Cancel there stops resumably, the list untouched.
#[test]
fn a_resumed_join_lists_the_vault_only_once_obsidian_is_closed() {
    let world = World::new("stored-running");
    assert!(fresh(&world, &Fake { register_fails: true, ..Fake::default() }, &Seen::new(), false).is_err());
    let (next, ui) = (Fake { running: AtomicU32::new(u32::MAX), ..Fake::default() }, Seen::new());
    let (held, journal) = world.hold();
    ui.plan("Family", &[Step::Obsidian, Step::List]);
    let stop = message(resume(&ui, &next, held, journal.unwrap()).map(|(_, joined)| joined));
    assert!(stop.contains("Run this setup file again"), "{stop}");
    assert!(next.calls().is_empty(), "nothing listed while Obsidian runs: {:?}", next.calls());
    assert_eq!(world.journal().expect("kept").state, State::Stored);
}

/// No room for the attachments: the download brings the notes only, and the finish is told so (it warns).
#[test]
fn a_notes_only_download_reaches_the_finish() {
    let world = World::new("notes-only");
    let files = Files::Ran(Report { notes_only: true, ..report(Ended::Finished, 7, 7, None) });
    let (fake, ui) = (Fake { files: Mutex::new(Some(files)), ..Fake::default() }, Seen::new());
    let Ok(Joined::Done { synced, .. }) = fresh(&world, &fake, &ui, false) else { panic!("joined") };
    assert!(synced.notes_only);
}

/// Step 13: any other way the download ends (signed out, no list, a 401 partway) leaves the rest to the plugin and
/// the join goes on: partial is fine.
#[test]
fn a_download_that_gets_nothing_still_joins() {
    let world = World::new("no-list");
    let unauthorized = ApiError::Status { status: 401, code: Some("unauthorized".into()), retry_after: None };
    let (fake, ui) = (Fake { files: Mutex::new(Some(Files::NoList(unauthorized))), ..Fake::default() }, Seen::new());
    let Joined::Done { synced, .. } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("joined") };
    assert_eq!(synced.files_total, None, "the finish says Oxidian downloads what isn't here");
    assert_eq!(world.journal_files(), 0);
}

/// Step 14: Cancel while Obsidian must close stops RESUMABLY, and says so (a silent Cancel would leave a used code
/// and no word of how to finish): the journal stays `claimed`, nothing is stored; the next run claims nothing and
/// finishes.
#[test]
fn cancel_while_obsidian_must_close_stops_resumably() {
    let world = World::new("close-cancel");
    let fake = Fake { running: AtomicU32::new(u32::MAX), ..Fake::default() };
    let ui = Seen::new();
    let stop = message(fresh(&world, &fake, &ui, false));
    assert_eq!(stop, "Setup stopped before it finished joining \u{ab}Family\u{bb}, which may already count this computer as one of its devices. Run this setup file again to finish; nothing downloads twice.");
    assert!(!fake.calls().iter().any(|c| c.starts_with("store") || c.starts_with("register")));
    assert_eq!(world.journal().expect("kept").state, State::Claimed);
    assert!(world.folder().join(PENDING_FILE).exists(), "the plugin, started meanwhile, says to run setup again");

    let (next, ui) = (Fake::default(), Seen::new());
    let Joined::Done { .. } = again(&world, &next, &ui).unwrap() else { panic!("finished") };
    assert_eq!(next.calls()[0], "files 0.2.1", "claimed already: straight to the files");
    assert!(!next.calls().contains(&"claim".to_string()));
    ui.steps_follow_the_plans();
}

/// Step 16: the batch is tried again while Obsidian holds its settings (after it closes) or they changed; after the
/// last try, or at once for anything else, the stop is resumable with §4's words, the journal still `claimed`.
#[test]
fn a_batch_that_cant_go_in_is_tried_again_then_stops_resumably_with_the_designs_words() {
    let world = World::new("store-retry");
    let fake = Fake { stores: Mutex::new(VecDeque::from([Err(Why::ObsidianOpen), Err(Why::Changed)])), ..Fake::default() };
    let ui = Seen::closing(CloseAnswer::Waited);
    let Joined::Done { app_id, .. } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("stored on the third try") };
    assert_eq!(fake.calls().iter().filter(|c| c.starts_with(&format!("store {app_id}"))).count(), 3);
    assert_eq!(ui.asked_to_close.load(Ordering::SeqCst), 1, "held by Obsidian: setup waited for it to close before trying again");

    let world = World::new("store-fails");
    let fake = Fake { stores: Mutex::new(VecDeque::from([Err(Why::Changed), Err(Why::Changed), Err(Why::Changed)])), ..Fake::default() };
    let ui = Seen::new();
    let stop = message(fresh(&world, &fake, &ui, false));
    assert_eq!(
        stop,
        "Setup joined \u{ab}Family\u{bb} and downloaded its files, but couldn't save this computer's key in Obsidian's settings (Obsidian is still open, so setup couldn't save this computer's key in its settings.). Run this setup file again to finish; nothing downloads twice."
    );
    assert_eq!(world.journal().expect("kept").state, State::Claimed);
    assert!(!fake.calls().iter().any(|c| c.starts_with("register")));

    let world = World::new("store-other");
    let fake = Fake { stores: Mutex::new(VecDeque::from([Err(Why::Other)])), ..Fake::default() };
    assert!(fresh(&world, &fake, &Seen::new(), false).is_err());
    assert_eq!(fake.calls().iter().filter(|c| c.starts_with("store")).count(), 1, "a shape setup doesn't know isn't tried again");
}

/// Step 17: the vault list refuses: a resumable stop with the journal `stored` (the pairing is in); the next run
/// only lists the vault (no claim, no download, no second batch) and finishes.
#[test]
fn a_vault_list_that_refuses_stops_resumably_and_the_next_run_only_lists() {
    let world = World::new("register");
    let (fake, ui) = (Fake { register_fails: true, ..Fake::default() }, Seen::new());
    let stop = message(fresh(&world, &fake, &ui, true));
    assert!(stop.starts_with("Setup joined \u{ab}Family\u{bb} and saved this computer's key, but couldn't add the vault to Obsidian's list of vaults"), "{stop}");
    let kept = world.journal().expect("kept");
    assert_eq!(kept.state, State::Stored);

    let (next, ui) = (Fake::default(), Seen::new());
    let (held, journal) = world.hold();
    ui.plan("Family", &[Step::Obsidian, Step::List]);
    let Joined::Done { app_id, plugins, synced, .. } = resume(&ui, &next, held, journal.unwrap()).unwrap().1 else { panic!("finished") };
    assert_eq!(next.calls(), [format!("register {app_id} Family")]);
    assert_eq!(app_id, kept.app_id, "the id the pairing was stored under");
    assert!(plugins.is_some(), "ticked: the earlier batch carried the trust answer");
    assert_eq!(synced.files_total, None);
    assert_eq!(world.journal_files(), 0);
    ui.steps_follow_the_plans();
}

/// Resume flow R, claimed, with the vault's folder gone meanwhile: made again, and the files come down into it.
#[test]
fn a_resumed_join_whose_folder_is_gone_makes_it_again() {
    let world = World::new("folder-gone");
    let (fake, ui) = (Fake { running: AtomicU32::new(u32::MAX), ..Fake::default() }, Seen::new());
    assert!(fresh(&world, &fake, &ui, false).is_err());
    std::fs::remove_dir_all(world.folder()).unwrap();
    let (next, ui) = (Fake::default(), Seen::new());
    let Joined::Done { vault, .. } = again(&world, &next, &ui).unwrap() else { panic!("finished") };
    assert!(vault.is_dir());
    assert_eq!(next.calls()[0], "files ", "no manifest to read the build from: an empty build");
}

/// Resume flow R, claiming, refused (the code wasn't used): today's flow from the folder written before.
#[test]
fn a_resumed_claim_refused_turns_back_to_the_written_folder() {
    let world = World::new("resume-refused");
    let lost = Claimed::NoAnswer(ApiError::Network("reset".into()));
    assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, &Seen::new(), false).is_err());
    let refused = Claimed::Refused(ApiError::Status { status: 400, code: None, retry_after: None });
    let (next, ui) = (Fake { claims: Mutex::new(VecDeque::from([refused])), ..Fake::default() }, Seen::new());
    let Joined::AsBefore { written: Some((vault, _)) } = again(&world, &next, &ui).unwrap() else { panic!("turned back") };
    assert_eq!(vault, world.folder());
    assert_eq!(ui.last_plan(), [Step::Obsidian, Step::List], "Join and Files dropped");
    assert_eq!(world.journal_files(), 0);
    ui.steps_follow_the_plans();
}

/*
    ──────────────────────────────
     Eligibility and the words
    ──────────────────────────────
*/

/// Step 8: every reason a run leaves joining to Oxidian, and the one combination that joins.
#[test]
fn setup_joins_only_a_new_enough_server_and_plugin_with_answers() {
    let health = |version: &str| Health { version: version.into(), protocol: PROTOCOL_VERSION };
    let person = ClaimNames { person_name: Some("Basia".into()), device_name: "PC".into() };
    let device = ClaimNames { person_name: None, device_name: "PC".into() };
    assert_eq!(eligible(true, Some(&health("0.1.33")), "person", Some(&person)), Ok(()));
    assert_eq!(eligible(true, Some(&health("0.2.0")), "device", Some(&device)), Ok(()));
    assert!(eligible(false, Some(&health("0.1.33")), "person", Some(&person)).unwrap_err().contains("OXIDIAN_SETUP_PRESYNC=0"));
    assert!(eligible(true, None, "person", Some(&person)).is_err(), "no version: not eligible");
    assert!(eligible(true, Some(&health("0.1.32")), "person", Some(&person)).unwrap_err().contains("older than 0.1.33"));
    assert!(eligible(true, Some(&health("0.1.33-beta")), "person", Some(&person)).is_err(), "a version setup can't read");
    assert!(eligible(true, Some(&Health { protocol: 2, ..health("0.1.33") }), "person", Some(&person)).is_err(), "another protocol");
    assert!(eligible(true, Some(&health("0.1.33")), "person", None).unwrap_err().contains("no answers"));
    assert!(eligible(true, Some(&health("0.1.33")), "person", Some(&device)).unwrap_err().contains("no name"), "a person code needs the person's name (people.ts)");
    assert!(eligible(true, Some(&health("0.1.33")), "phone", Some(&person)).is_err());

    assert_eq!(vault_plugin(Some(br#"{"version":"0.2.1"}"#)), Ok("0.2.1".into()));
    assert_eq!(vault_plugin(Some(br#"{"version":"0.10.0"}"#)), Ok("0.10.0".into()), "numbers, not text");
    assert!(vault_plugin(Some(br#"{"version":"0.2.0"}"#)).unwrap_err().contains("older than 0.2.1"));
    assert!(vault_plugin(Some(b"not json")).is_err() && vault_plugin(None).is_err());

    let answered = Choices { person_name: Some("Basia".into()), device_name: None, ..Choices::default() };
    assert_eq!(claim_names(Some(&answered), "BASIA-PC"), Some(ClaimNames { person_name: Some("Basia".into()), device_name: "BASIA-PC".into() }), "no device name typed: the computer's");
    assert_eq!(claim_names(None, "BASIA-PC"), None);
    assert_eq!(claim_names(Some(&answered), "  "), None, "no usable name at all");
}

/// The versions setup gates on are the protocol's own (packages/protocol/src/index.ts), read from the source, and the
/// plugin setup needs is no newer than the plugin in this repository.
#[test]
fn the_gates_are_the_protocols_and_the_plugin_meets_its_own() {
    let index = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/index.ts")).unwrap();
    assert!(index.contains(&format!("export const SETUP_SYNC_SERVER = '{SETUP_SYNC_SERVER}';")));
    assert!(index.contains(&format!("export const SETUP_SYNC_PLUGIN = '{SETUP_SYNC_PLUGIN}';")));
    let join = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/join.ts")).unwrap();
    assert!(join.contains(&format!("export const SETUP_PENDING_FILE = '{PENDING_FILE}';")));
    let manifest: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../plugin/manifest.json")).unwrap()).unwrap();
    assert!(vault_plugin(Some(manifest.to_string().as_bytes())).is_ok(), "plugin/manifest.json is at least SETUP_SYNC_PLUGIN");
}

#[test]
fn the_download_says_files_and_bytes_and_weighs_a_file_like_a_mib() {
    assert_eq!(files_progress(0, 0, 0, 0), ("0 of 0 files".to_string(), None));
    assert_eq!(files_progress(1234, 5678, 0, 0), ("1,234 of 5,678 files".to_string(), Some(1234.0 / 5678.0)));
    let (text, fraction) = files_progress(10, 30, 120 << 20, 3_650_722_201);
    assert_eq!(text, "10 of 30 files \u{b7} 120 MB of 3.4 GB");
    assert_eq!(files_progress(0, 1, 0, 0).0, "0 of 1 file");
    let whole = 30.0 + 3_650_722_201.0 / 1_048_576.0;
    assert!((fraction.unwrap() - (10.0 + 120.0) / whole).abs() < 1e-9);
}


/*
    ──────────────────────────────
     The second review's rows
    ──────────────────────────────
*/

/// Step 10: a chosen folder that filled up meanwhile isn't written into: the vault goes into "Family 2". A used code
/// then removes only what setup wrote, never the folder that was there.
#[test]
fn a_chosen_folder_that_filled_up_is_left_alone_and_survives_a_used_code() {
    let world = World::new("filled");
    std::fs::create_dir_all(world.folder()).unwrap();
    std::fs::write(world.folder().join("mine.md"), "already here").unwrap();
    let (fake, ui) = (Fake::default(), Seen::new());
    let Joined::Done { vault, .. } = fresh(&world, &fake, &ui, false).unwrap() else { panic!("joined") };
    assert_eq!(vault, world.places.documents.join("Family 2"));
    assert_eq!(std::fs::read_to_string(world.folder().join("mine.md")).unwrap(), "already here");
    assert_eq!(std::fs::read_dir(world.folder()).unwrap().count(), 1, "nothing of the vault in the chosen folder");

    let world = World::new("filled-used");
    std::fs::create_dir_all(world.folder()).unwrap();
    std::fs::write(world.folder().join("mine.md"), "already here").unwrap();
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([Claimed::InviteUsed])), ..Fake::default() }, Seen::new());
    assert_eq!(message(fresh(&world, &fake, &ui, false)), crate::USED_LINK);
    assert_eq!(std::fs::read_to_string(world.folder().join("mine.md")).unwrap(), "already here");
    assert!(!world.places.documents.join("Family 2").exists(), "what setup wrote is gone");
}

/// A used code takes back what setup wrote: an empty folder the person chose stays, as the empty folder it was.
#[test]
fn a_used_code_leaves_a_chosen_empty_folder_as_it_was() {
    let world = World::new("empty-used");
    std::fs::create_dir_all(world.folder()).unwrap();
    let (fake, ui) = (Fake { claims: Mutex::new(VecDeque::from([Claimed::InviteUsed])), ..Fake::default() }, Seen::new());
    assert_eq!(message(fresh(&world, &fake, &ui, false)), crate::USED_LINK);
    assert!(world.folder().is_dir(), "the folder the person chose is still there");
    assert_eq!(std::fs::read_dir(world.folder()).unwrap().count(), 0, "and empty");
}

/// A Cancel given before the join starts writing (while Obsidian was checked, say) stops it there: nothing written,
/// nothing claimed.
#[test]
fn a_cancel_before_the_folder_is_written_stops_with_nothing_written() {
    let world = World::new("cancel-first");
    let (fake, ui) = (Fake::default(), Seen::new());
    *fake.progress.lock().unwrap() = Some(ui.progress);
    let (held, _) = world.hold();
    let (zip, choices) = (ready_vault(), choices());
    let start = Start {
        target: &world.target,
        vault_name: "Family",
        vault_label: "Family",
        ready_vault: &zip,
        chosen: &world.folder(),
        parent: &world.places.documents,
        name: "Family",
        trust: false,
        choices: &choices,
        claim: ClaimNames { person_name: Some("Basia".into()), device_name: "BASIA-PC".into() },
        build: "0.2.1".into(),
    };
    ui.plan("Family", &Step::ALL);
    ui.progress.open_cancel();
    assert!(ui.progress.request_cancel());
    assert!(matches!(join(&ui, &fake, &world.places, held, &start), Err(Failure::Cancelled)));
    assert!(!world.folder().exists());
    assert!(!fake.calls().contains(&"claim".to_string()));
}

/// Resume flow R: a Cancel while Obsidian is checked again (the check cancelled, or Cancel pressed meanwhile) says
/// how to finish, like every stop after a claim.
#[test]
fn a_cancel_while_a_resumed_join_checks_obsidian_says_how_to_finish() {
    for (name, ensure) in [("ensure-cancelled", Ensure::Cancelled), ("ensure-cancel-pressed", Ensure::CancelPressed)] {
        let world = World::new(name);
        let lost = Claimed::NoAnswer(ApiError::Network("reset".into()));
        assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, &Seen::new(), false).is_err());
        let (next, ui) = (Fake { ensure, ..Fake::default() }, Seen::new());
        let stop = message(again(&world, &next, &ui));
        assert!(stop.starts_with("Setup stopped before it finished joining \u{ab}Family\u{bb}") && stop.contains("Run this setup file again"), "{name}: {stop}");
        assert!(next.calls().is_empty(), "{name}: nothing claimed");
        assert_eq!(world.journal().expect("kept").state, State::Claiming, "{name}");
    }
}

/// Resume flow R writes only into a folder that is still setup's for this join: missing, empty, or holding its
/// pending marker, its seed or its join file. Anything else stops, says why, and keeps the journal.
#[test]
fn a_resumed_join_writes_only_into_a_folder_that_is_still_its_own() {
    // Claimed, stopped at the close question: the folder holds the pending marker (and the vault).
    let claimed = |name: &str| {
        let world = World::new(name);
        let fake = Fake { running: AtomicU32::new(u32::MAX), ..Fake::default() };
        assert!(fresh(&world, &fake, &Seen::new(), false).is_err());
        world
    };

    // The person reused the folder: setup's files gone, theirs in it.
    let world = claimed("reused");
    std::fs::remove_dir_all(world.folder()).unwrap();
    std::fs::create_dir_all(world.folder()).unwrap();
    std::fs::write(world.folder().join("theirs.md"), "mine now").unwrap();
    let (next, ui) = (Fake::default(), Seen::new());
    let stop = message(again(&world, &next, &ui));
    assert!(stop.contains("now holds other files, so setup left it alone") && stop.contains("run this setup file again"), "{stop}");
    assert!(next.calls().is_empty(), "nothing downloaded, stored or listed");
    assert_eq!(world.journal().expect("kept").state, State::Claimed);
    assert_eq!(std::fs::read_dir(world.folder()).unwrap().count(), 1);

    // Another vault's pending marker is not this join's.
    let world = claimed("other-pending");
    std::fs::write(world.folder().join(PENDING_FILE), r#"{"server":"https://s.example","vault":"other","deviceId":"d1"}"#).unwrap();
    let stop = message(again(&world, &Fake::default(), &Seen::new()));
    assert!(stop.contains("now holds other files"), "{stop}");
    assert!(stop.contains("Move that folder away (or rename it)") && !stop.contains("Empty"), "never: empty a folder of the person's files");
    // The same vault's marker from another join (another device): not this one's.
    let world = claimed("other-device-pending");
    let marker: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(world.folder().join(PENDING_FILE)).unwrap()).unwrap();
    assert_eq!(marker["deviceId"], "d1", "setup's own marker names its device");
    std::fs::write(world.folder().join(PENDING_FILE), r#"{"server":"https://s.example","vault":"family","deviceId":"d9"}"#).unwrap();
    assert!(message(again(&world, &Fake::default(), &Seen::new())).contains("now holds other files"));

    // Its own seed (the marker gone) is enough; so is an empty folder, or none.
    let world = claimed("own-seed");
    std::fs::remove_file(world.folder().join(PENDING_FILE)).unwrap();
    std::fs::write(world.folder().join(crate::presync::SEED_FILE), "{\"v\":1,\"server\":\"https://s.example\",\"vault\":\"family\",\"deviceId\":\"d1\",\"made\":1}\n").unwrap();
    assert!(matches!(again(&world, &Fake::default(), &Seen::new()), Ok(Joined::Done { .. })));
    let world = claimed("other-seed");
    std::fs::remove_file(world.folder().join(PENDING_FILE)).unwrap();
    std::fs::write(world.folder().join(crate::presync::SEED_FILE), "{\"v\":1,\"server\":\"https://s.example\",\"vault\":\"family\",\"deviceId\":\"d9\",\"made\":1}\n").unwrap();
    assert!(message(again(&world, &Fake::default(), &Seen::new())).contains("now holds other files"));
    let world = claimed("emptied");
    std::fs::remove_dir_all(world.folder()).unwrap();
    std::fs::create_dir_all(world.folder()).unwrap();
    assert!(matches!(again(&world, &Fake::default(), &Seen::new()), Ok(Joined::Done { .. })));

    // Claiming: the join file setup wrote, with this link's code, is its own; another code's is not.
    let lost = || Claimed::NoAnswer(ApiError::Network("reset".into()));
    let world = World::new("claiming-own");
    assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost()])), ..Fake::default() }, &Seen::new(), false).is_err());
    assert!(matches!(again(&world, &Fake::default(), &Seen::new()), Ok(Joined::Done { .. })));
    let world = World::new("claiming-other");
    assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost()])), ..Fake::default() }, &Seen::new(), false).is_err());
    std::fs::write(world.folder().join(JOIN_FILE), r#"{"server":"https://s.example","vault":"family","code":"OTHERcode123"}"#).unwrap();
    assert!(message(again(&world, &Fake::default(), &Seen::new())).contains("now holds other files"));
}

/// Resume flow R, claiming, refused (the code wasn't used, the journal goes) with the folder gone: the stop says to
/// run the same file again, which starts afresh with the same link.
#[test]
fn a_refused_resumed_claim_with_no_folder_says_run_again() {
    let world = World::new("refused-gone");
    let lost = Claimed::NoAnswer(ApiError::Network("reset".into()));
    assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, &Seen::new(), false).is_err());
    std::fs::remove_dir_all(world.folder()).unwrap();
    let refused = Claimed::Refused(ApiError::Status { status: 400, code: None, retry_after: None });
    let stop = message(again(&world, &Fake { claims: Mutex::new(VecDeque::from([refused])), ..Fake::default() }, &Seen::new()));
    assert!(stop.ends_with("Run this setup file again: the link still works."), "{stop}");
    assert_eq!(world.journal_files(), 0);
}

/// Files the plugin fetches because their names clash on this disk (case, short names) count as not here yet: the
/// finish never says "All" while they are missing.
#[test]
fn clashing_names_count_as_not_here() {
    let world = World::new("clashes");
    let files = Files::Ran(Report { case_clashes: 2, lookalikes: 1, ..report(Ended::Finished, 6, 6, None) });
    let (fake, ui) = (Fake { files: Mutex::new(Some(files)), ..Fake::default() }, Seen::new());
    let Ok(Joined::Done { synced, .. }) = fresh(&world, &fake, &ui, false) else { panic!("joined") };
    assert_eq!((synced.files_here, synced.files_total), (6, Some(9)));
}

/// Resume flow R, stored: the device's marks are short-lived (the marker goes at step 18, the seed at the plugin's
/// first start), so a joined vault the person has used since holds neither. Listed under the join's own id, it is
/// still this join's: the resume finishes. Not listed, the same folder is left alone.
#[test]
fn a_stored_join_listed_under_its_own_id_is_its_own_whatever_the_folder_holds() {
    let stored = |name: &str| {
        let world = World::new(name);
        assert!(fresh(&world, &Fake { register_fails: true, ..Fake::default() }, &Seen::new(), false).is_err());
        // Used since: the marker and the seed gone, the person's notes in it.
        std::fs::remove_file(world.folder().join(PENDING_FILE)).unwrap();
        std::fs::write(world.folder().join("written since.md"), "mine").unwrap();
        world
    };
    let world = stored("stored-listed");
    let app_id = world.journal().unwrap().app_id;
    let fake = Fake { listed: Some(app_id.clone()), ..Fake::default() };
    let (held, journal) = world.hold();
    let ui = Seen::new();
    ui.plan("Family", &[Step::Obsidian, Step::List]);
    let Joined::Done { app_id: done, .. } = resume(&ui, &fake, held, journal.unwrap()).unwrap().1 else { panic!("finished") };
    assert_eq!(done, app_id);
    assert_eq!(world.journal_files(), 0);

    let world = stored("stored-unlisted");
    let fake = Fake { listed: Some("0000000000000000".into()), ..Fake::default() };
    let (held, journal) = world.hold();
    let ui = Seen::new();
    ui.plan("Family", &[Step::Obsidian, Step::List]);
    let stop = message(resume(&ui, &fake, held, journal.unwrap()).map(|(_, joined)| joined));
    assert!(stop.contains("now holds other files"), "{stop}");
    assert!(fake.calls().is_empty());
}

/// A resumed claim refused with its folder gone: "run again" only when that can work; a vault the server no longer
/// has (404) says so instead.
#[test]
fn a_refused_resumed_claim_for_a_vault_gone_from_its_server_says_so() {
    let world = World::new("refused-404");
    let lost = Claimed::NoAnswer(ApiError::Network("reset".into()));
    assert!(fresh(&world, &Fake { claims: Mutex::new(VecDeque::from([lost])), ..Fake::default() }, &Seen::new(), false).is_err());
    std::fs::remove_dir_all(world.folder()).unwrap();
    let gone = Claimed::Refused(ApiError::Status { status: 404, code: Some("not-found".into()), retry_after: None });
    let stop = message(again(&world, &Fake { claims: Mutex::new(VecDeque::from([gone])), ..Fake::default() }, &Seen::new()));
    assert!(stop.contains("no longer has this vault") && !stop.contains("the link still works"), "{stop}");
}
