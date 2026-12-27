/*
    ──────────────────────────────
         What the person sees
    ──────────────────────────────
    The flow (main.rs) talks to the person only through the `Ui` trait: it says what is happening, asks
    its few questions and gets plain answers back. It never knows how they are shown. Two answer it: the
    setup window (window.rs), and `Unattended` for tests, which shows nothing.

    → KEY: unattended mode shows nothing: messages go to stderr, a question takes its default, and every
      default is chosen so a test can't loop: "Close Obsidian?" answers Cancel, a missing link is an error.
      The plugins box stays unticked unless OXIDIAN_SETUP_TRUST_PLUGINS=1; the newcomer's questions are
      skipped unless a test gives answers (`unattended_answers`).
    → KEY: the sentences the person must read (the server's caption, what setup will do, what to choose in
      Obsidian, why Obsidian must close) are the constants and functions below, used by both the window
      (screens.rs) and the unattended log, so the two can't drift apart.
*/

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU8, AtomicU32, Ordering};
use std::time::Duration;

use crate::failure::{Result, fail};
use crate::join_choices::{Answers, Mode, QUIET_DAYS_DEFAULT, Questions};

/** @description A bidirectional override, isolate or mark: it can reorder the text around it. */
pub fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/**
 * @description `text` fit to show on screen: every control character but a line break, and every
 *   bidirectional control, becomes U+FFFD (�), so the text can't hide, end early or reorder what is
 *   around it. For text that may hold them in its own right, e.g. a folder named after the vault (its name
 *   rule, shared with the other apps, keeps them) or an error naming that folder.
 */
pub fn shown(text: &str) -> String {
    text.chars().map(|c| if (c.is_control() && c != '\n') || is_bidi_control(c) { '\u{FFFD}' } else { c }).collect()
}

/** The steps setup works through after the person clicks Set up, in the order it runs them. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /** The join link, checked with the vault's server before the first question. */
    Link,
    /** Downloading the ready vault (before anything is installed, so a bad vault stops setup at once). */
    Vault,
    /** Installing Obsidian when this computer has none, or updating it when it is older than the newest. */
    Obsidian,
    /** Joining before Obsidian opens: writing the vault's folder, this computer's key, claiming the invite. */
    Join,
    /** Downloading the vault's files before Obsidian opens (Cancel here means Skip: the rest comes later). */
    Files,
    /** Adding the vault to Obsidian's vault list (today's flow: writing its files first). */
    List,
}

impl Step {
    /** Every step, in order. */
    pub const ALL: [Step; 6] = [Step::Link, Step::Vault, Step::Obsidian, Step::Join, Step::Files, Step::List];
    /** The steps of a run that leaves joining to Oxidian (today's flow): no Join, no Files. */
    pub const PLAIN: [Step; 4] = [Step::Link, Step::Vault, Step::Obsidian, Step::List];
}

/** Where a step is. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepState {
    Waiting,
    Running,
    Done,
    /** Nothing to do: Obsidian was already installed (and up to date, or setup couldn't update it). */
    Skipped,
    /** Obsidian only: running, and what runs is an update of an older Obsidian (it is named so). */
    Updating,
    /** Obsidian only: done updating. */
    Updated,
}

impl StepState {
    /** @description Whether the step is under way (a spinner, a bold name, a progress line and bar). */
    pub fn is_running(self) -> bool {
        matches!(self, StepState::Running | StepState::Updating)
    }

    /** @description Whether the step is over (a tick). */
    pub fn is_over(self) -> bool {
        matches!(self, StepState::Done | StepState::Skipped | StepState::Updated)
    }
}

/** What the first question shows: who invites the person to what, from where, and where it would go. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /** The vault server's address: the one line the server can't word, so it is shown prominently. */
    pub server: String,
    /** The vault's name, made dialog-safe (`join_server::label`). */
    pub vault: String,
    /** "Arthur invited you to the Obsidian vault «Family»." from dialog-safe names. */
    pub who: String,
    /** The server calls this program too old (`JoinInfo::outdated`): the question says `OUTDATED`. */
    pub outdated: bool,
    /** The folder the vault goes into: free now, under Documents unless the person picked another place. */
    pub folder: PathBuf,
    /** The offer as one plain text, server first (what unattended mode logs). */
    pub plain: String,
    /** The box "turn on this vault's plugins" is ticked (unticked at first; kept when the folder changes). */
    pub trust: bool,
    /** Questions follow (the newcomer's name, the folders): the button says Continue, not Set up. */
    pub more: bool,
}

/** The answer to the first question. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    /** Set up, into the offered folder. `trust`: turn on the vault's plugins (the box was ticked). */
    SetUp { trust: bool },
    /** Put the vault under this folder instead; the flow offers again with a free folder there, and the box as it was. */
    Elsewhere { folder: PathBuf, trust: bool },
    Cancel,
}

/** The vault is in place: what the finish screen says. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finished {
    /** The vault's name, made dialog-safe. */
    pub vault: String,
    /** Where its files are. */
    pub folder: PathBuf,
    /** Why it isn't in Obsidian's vault list, when setup couldn't add it (the person opens it by hand). */
    pub unlisted: Option<String>,
    /** Why this computer's Obsidian may be too old, when setup couldn't check or update it (`obsidian_text`). */
    pub old_obsidian: Option<String>,
    /** Setup turned on the vault's plugins (the box was ticked, and it worked): Obsidian won't ask. */
    pub plugins_on: bool,
    /** Why setup couldn't turn them on, when the box was ticked and it failed (Obsidian then asks, as before). */
    pub trust_failed: Option<String>,
    /** Why the person's answers (name, folders) couldn't be added to the vault's join file, when they couldn't. */
    pub answers_lost: Option<String>,
    /** What setup downloaded, when it joined the vault itself before Obsidian opens; None when Oxidian joins. */
    pub synced: Option<Synced>,
}

/** What the "Files" step brought, for the finish screen (setup joined the vault itself). */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Synced {
    /**
     * The files this computer keeps: those setup set out to download, and those it left to Oxidian because their
     * names clash on this disk (counted as not here); None when it couldn't get the vault's list.
     */
    pub files_total: Option<u64>,
    /** How many of them are here now. */
    pub files_here: u64,
    /** Files this computer keeps whose names Windows can't hold. */
    pub invalid_names: usize,
    /** Files setup found in the vault already and left as they were (Oxidian syncs them). */
    pub left_in_place: u64,
    /**
     * The disk had no room for the attachments: setup downloaded the notes only (and Oxidian's own files). The finish
     * then names no count, only that the notes are here (`files_text`) and that the rest wasn't (`space_text`).
     */
    pub notes_only: bool,
    /**
     * How far this computer's clock is from the server's, in milliseconds (positive: the computer is behind), when
     * it is far enough off that sync is about to fail (`vault_api::CLOCK_SKEW_WARN_MS`).
     */
    pub clock_skew_ms: Option<i64>,
}

/** The caption over the server's address, the one line the server can't word. */
pub const SERVER_CAPTION: &str = "The vault's server";
/** What Set up will do, under the first question. */
pub const SETUP_WILL: &str = "Setup installs Obsidian if this computer doesn't have it yet, or updates it if it's older than the newest, puts the vault in the folder you choose with as many of its files as it can download, and opens it in Obsidian, ready to sync.";

/** What the first question adds when the server calls this program too old. Going on stays possible, so nobody is stuck. */
pub const OUTDATED: &str = "This setup program is old. Download it again from the page your link opens.";

/** Obsidian's trust question, what to choose in it, and why: shown on the finish screen and logged unattended. */
pub const TRUST_ASK: &str = "Obsidian will ask whether you trust the author of this vault. Choose:";
pub const TRUST_CHOICE: &str = "Trust author and enable plugins";
pub const TRUST_WHY: &str = "That turns on Oxidian, which then joins the vault by itself.";
/** `TRUST_WHY` once setup joined the vault itself: Oxidian is already paired, and only needs turning on. */
pub const TRUST_WHY_JOINED: &str = "That turns on Oxidian, which then keeps the vault in sync.";
/** The finish screen's note instead of the three above, once setup turned the plugins on itself. */
pub const PLUGINS_ON: &str = "The vault's plugins are on, so Obsidian won't ask about them: Oxidian joins the vault by itself when Obsidian opens.";
/** `PLUGINS_ON` once setup joined the vault itself. */
pub const PLUGINS_ON_JOINED: &str = "The vault's plugins are on, so Obsidian won't ask about them: Oxidian keeps the vault in sync from the moment Obsidian opens.";

/** @description `n` with a comma between thousands, as the finish screen and the download's progress write it: "5,678". */
pub fn count(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/** @description A size as the screens write it: "820 KB", "3.4 MB", "120 MB", "1.2 GB" (one decimal under 10). */
pub fn size(bytes: u64) -> String {
    let (value, unit) = match bytes {
        b if b >= 1 << 30 => (b as f64 / (1u64 << 30) as f64, "GB"),
        b if b >= 1 << 20 => (b as f64 / (1u64 << 20) as f64, "MB"),
        b => ((b as f64 / 1024.0).max(1.0), "KB"),
    };
    let value = if value < 10.0 { format!("{value:.1}") } else { format!("{value:.0}") };
    format!("{value} {unit}")
}


/** The first screen's box, and the note under it (both from the person who knows plugin_trust.rs). */
pub const TRUST_BOX: &str = "Turn on this vault's plugins, so Obsidian doesn't ask whether to trust them";
pub const TRUST_NOTE: &str = "The vault comes from the person who invited you. This turns on its plugins, Oxidian among them, as Obsidian's Trust button would.";

/** Why setup waits for Obsidian to close, and what to do. */
pub const CLOSE_OBSIDIAN: &str = "Obsidian is open. Please close it (every Obsidian window, and its icon by the clock if it has one), or choose Close Obsidian.";
/** Under the close question, once Close Obsidian was chosen and Obsidian hasn't closed yet. */
pub const CLOSING_OBSIDIAN: &str = "Closing Obsidian\u{2026}";
/** Under the close question, when Close Obsidian didn't close it (setup never forces it: that could lose work). */
pub const OBSIDIAN_DID_NOT_CLOSE: &str = "Obsidian didn't close. Close it yourself: every Obsidian window, and its icon by the clock if it has one.";

/** The answer to the close question. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAnswer {
    /** Close Obsidian was chosen: setup asks Obsidian to close, as its windows' close box would. */
    CloseIt,
    Cancel,
    /** No answer within the wait (the flow then looks again by itself). */
    Waited,
}

/**
 * @description Why setup needs Obsidian closed.
 * @param updating - setup is about to update Obsidian (whose installer would otherwise close it, unsaved work and all)
 */
pub fn close_obsidian_why(updating: bool) -> &'static str {
    if updating {
        "Setup needs it closed to update Obsidian, which is older than the newest version, and then to add the vault to Obsidian's list. It goes on by itself once Obsidian has closed."
    } else {
        "Setup needs it closed to add the new vault to Obsidian's list. It goes on by itself once Obsidian has closed."
    }
}

impl Finished {
    /** @description The finish screen's words as one plain text (what unattended mode logs). */
    pub fn plain(&self) -> String {
        let trust = if self.plugins_on { self.plugins_on_text().to_string() } else { format!("{TRUST_ASK} \u{ab}{TRUST_CHOICE}\u{bb}. {}", self.trust_why()) };
        let ready = format!("{}\n{}", self.ready(), shown(&self.folder.display().to_string()));
        let notes = [self.files_text(), self.invalid_names_text(), self.left_in_place_text(), self.space_text(), self.clock_text(), self.unlisted_text(), self.obsidian_text(), self.answers_lost_text(), self.trust_failed_text()];
        let parts: Vec<&str> = std::iter::once(ready.as_str()).chain(notes.iter().flatten().map(String::as_str)).chain([trust.as_str()]).collect();
        parts.join("\n\n")
    }

    /** @description Whether the finish screen carries a warning (unattended mode logs it as one). */
    pub fn warns(&self) -> bool {
        let clock = self.synced.as_ref().is_some_and(|synced| synced.clock_skew_ms.is_some() || synced.notes_only);
        self.unlisted.is_some() || self.old_obsidian.is_some() || self.trust_failed.is_some() || self.answers_lost.is_some() || clock
    }

    /** @description Why to choose Trust in Obsidian's question: Oxidian joins, or (setup joined) keeps it in sync. */
    pub fn trust_why(&self) -> &'static str {
        if self.synced.is_some() { TRUST_WHY_JOINED } else { TRUST_WHY }
    }

    /** @description The note once the plugins are on: Oxidian joins, or (setup joined) keeps it in sync. */
    pub fn plugins_on_text(&self) -> &'static str {
        if self.synced.is_some() { PLUGINS_ON_JOINED } else { PLUGINS_ON }
    }

    /**
     * @description How many of the vault's files are here: "All 5,678 files are here." or "5,000 of 5,678 files are
     *   here; Oxidian downloads the rest when Obsidian opens." None when setup didn't join the vault itself, or there
     *   was nothing for this computer to keep.
     */
    pub fn files_text(&self) -> Option<String> {
        let synced = self.synced.as_ref()?;
        let Some(total) = synced.files_total else { return Some("Oxidian downloads whatever of the vault's files isn't here yet when Obsidian opens.".to_string()) };
        let things = |n: u64| if n == 1 { "1 file".to_string() } else { format!("{} files", count(n)) };
        match (total, synced.files_here.min(total)) {
            (0, _) => None,
            // Notes only (no room): the count also holds Oxidian's own files, so none is named; `space_text` warns.
            (total, here) if synced.notes_only && here == total => Some("The vault's notes are here.".to_string()),
            (1, 1) => Some("The vault's 1 file is here.".to_string()),
            (total, here) if here == total => Some(format!("All {} are here.", things(total))),
            (total, here) => Some(format!("{} of {} are here; Oxidian downloads the rest when Obsidian opens.", count(here), things(total))),
        }
    }

    /** @description "12 files have names Windows can't use."; None when every name is one Windows can hold. */
    pub fn invalid_names_text(&self) -> Option<String> {
        match self.synced.as_ref()?.invalid_names {
            0 => None,
            1 => Some("1 file has a name Windows can't use.".to_string()),
            n => Some(format!("{} files have names Windows can't use.", count(n as u64))),
        }
    }

    /** @description "3 files were already here and were left as they were; …"; None when setup found none. */
    pub fn left_in_place_text(&self) -> Option<String> {
        let n = self.synced.as_ref()?.left_in_place;
        let (files, left, them) = if n == 1 { ("1 file was".to_string(), "it was", "it") } else { (format!("{} files were", count(n)), "they were", "them") };
        (n > 0).then(|| format!("{files} already here and left as {left}; Oxidian syncs {them} when Obsidian opens."))
    }

    /** @description That the disk had no room for the vault's attachments; None when it had. */
    pub fn space_text(&self) -> Option<String> {
        self.synced.as_ref().filter(|synced| synced.notes_only).map(|_| {
            "This computer's disk hasn't room for the vault's pictures and other attachments, so setup downloaded only its notes. Make room on the disk: Oxidian downloads the rest when Obsidian opens.".to_string()
        })
    }

    /** @description That this computer's clock is off and sync needs it right; None when it is near enough. */
    pub fn clock_text(&self) -> Option<String> {
        let skew = self.synced.as_ref()?.clock_skew_ms?;
        let minutes = (skew.unsigned_abs() + 30_000) / 60_000;
        let way = if skew > 0 { "behind" } else { "ahead of" };
        let amount = if minutes == 1 { "1 minute".to_string() } else { format!("{} minutes", count(minutes)) };
        Some(format!(
            "This computer's clock is {amount} {way} the vault's server, and Oxidian can't sync until it is right. In Windows' Settings, under Time & language, turn on \u{ab}Set time automatically\u{bb}."
        ))
    }

    /** @description That Oxidian asks again what setup couldn't save, and why; None when the answers were saved. */
    pub fn answers_lost_text(&self) -> Option<String> {
        let why = self.answers_lost.as_ref()?;
        Some(format!("Setup couldn't save your answers into the vault, so Oxidian asks your name again when it starts. {why}"))
    }

    /** @description Why the ticked box didn't turn the plugins on, and that Obsidian asks instead; None otherwise. */
    pub fn trust_failed_text(&self) -> Option<String> {
        let why = self.trust_failed.as_ref()?;
        Some(format!("Setup couldn't turn on the vault's plugins itself, so Obsidian will ask. {why}"))
    }

    /** @description "«Family» is in this folder:", the line over the vault's folder. */
    pub fn ready(&self) -> String {
        format!("\u{ab}{}\u{bb} is in this folder:", self.vault)
    }

    /** @description What to do when setup couldn't add the vault to Obsidian's list; None when it did. */
    pub fn unlisted_text(&self) -> Option<String> {
        let why = self.unlisted.as_ref()?;
        Some(format!("Setup couldn't add it to Obsidian's list of vaults ({why}). When Obsidian opens, choose \u{ab}Open folder as vault\u{bb} and pick that folder."))
    }

    /**
     * @description What to do when setup couldn't check or update Obsidian; None when it could. A failed join
     *   keeps the vault's join file, so Oxidian tries again on Obsidian's next start (plugin: join-file.ts).
     */
    pub fn obsidian_text(&self) -> Option<String> {
        let why = self.old_obsidian.as_ref()?;
        Some(format!("{why} If Oxidian can't join the vault, install the newest Obsidian from obsidian.md, then start Obsidian again: Oxidian tries again by itself."))
    }
}

/** Everything the flow shows the person or asks them. Called from the flow's own thread. */
pub trait Ui: Sync {
    /**
     * @description Asks the person for their join link (this file was renamed, so its name holds none).
     * @param again - the last answer held no link
     * @returns text that may hold the link (the window reads the clipboard once the person says it's there)
     * @throws `Failure::Cancelled` when the person cancels; unattended, a failure when there is no link
     */
    fn link_text(&self, again: bool) -> Result<String>;

    /** @description The link is being checked with its server (a moment, then `welcome`). */
    fn checking(&self, server: &str);

    /** @description The first question: join this vault, into this folder? */
    fn welcome(&self, offer: &Offer) -> Choice;

    /**
     * @description The newcomer's questions (their name, this computer's name, the folders), after the first one.
     * @returns the answers; None to ask nothing (unattended without answers to give)
     * @throws `Failure::Cancelled` when the person cancels
     */
    fn questions(&self, questions: &Questions) -> Result<Option<Answers>>;

    /**
     * @description The steps this run shows, in order, under «vault» (the steps screen's heading). Called when the
     *   work starts and again when the run changes course (setup joins the vault itself, or leaves it to Oxidian);
     *   a step already shown keeps its state. Until it is called the window shows `Step::PLAIN`.
     */
    fn plan(&self, vault: &str, steps: &[Step]);

    /** @description A step started, finished, or wasn't needed; only for a step of the last `plan`. */
    fn step(&self, step: Step, state: StepState);

    /** @description Where the running step reports its progress and hears about Cancel. */
    fn progress(&self) -> &Progress;

    /**
     * @description Obsidian is running and must close. Shows that (or keeps showing it) and waits up to
     *   `wait` for the person.
     * @param updating - it must close for an update (the screen says why; `close_obsidian_why`)
     */
    fn obsidian_is_open(&self, updating: bool, wait: Duration) -> CloseAnswer;

    /** @description Close Obsidian didn't close it in time: the close question says so (and stays). */
    fn obsidian_did_not_close(&self);

    /** @description A remark for whoever runs a test build (dry runs); not a question. */
    fn note(&self, text: &str);

    /**
     * @description The window a question from Windows itself (the administrator question) belongs to, as an
     *   HWND; 0 when there is none (unattended).
     */
    fn owner(&self) -> isize {
        0
    }

    /** @description The finish screen. @returns whether to open the vault in Obsidian now */
    fn done(&self, finished: &Finished) -> bool;

    /** @description Shows why setup stopped; returns once the person has read it. */
    fn failed(&self, message: &str);
}

/** What a long step reports to the screen, and how it hears about Cancel. */
#[derive(Default)]
pub struct Progress {
    /** `CANCEL_CLOSED`, `CANCEL_OPEN` or `CANCELLED`: one value, so taking a Cancel and closing to it can't race. */
    cancel: AtomicU8,
    /** 0–100, or `MARQUEE` for "busy, no measure". */
    percent: AtomicU32,
    /** What the step is doing; `text_version` moves on each change so the screen only redraws then. */
    text: Mutex<String>,
    text_version: AtomicU32,
}

/** `Progress::percent` for a busy bar with no measure. */
const MARQUEE: u32 = u32::MAX;

/** Cancel is refused now (before the steps, and while something that mustn't be cut runs). */
const CANCEL_CLOSED: u8 = 0;
/** Cancel is taken now. */
const CANCEL_OPEN: u8 = 1;
/** Cancel was taken: the running step stops at its next chance, and setup with it. Final. */
const CANCELLED: u8 = 2;

impl Progress {
    /**
     * @description Says what the running step is doing.
     * @param fraction - how far along, 0.0–1.0; None for a busy bar with no measure
     */
    pub fn update(&self, text: &str, fraction: Option<f64>) {
        let percent = fraction.map_or(MARQUEE, |f| (f.clamp(0.0, 1.0) * 100.0) as u32);
        self.percent.store(percent, Ordering::Relaxed);
        let mut current = self.text.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if *current != text {
            *current = text.to_string();
            self.text_version.fetch_add(1, Ordering::Release);
        }
    }

    /** @description Whether the person asked to stop. */
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire) == CANCELLED
    }

    /** @description `Failure::Cancelled` once the person asked to stop: for the flow, between steps. */
    pub fn stop_if_cancelled(&self) -> Result<()> {
        if self.cancelled() { Err(crate::failure::Failure::Cancelled) } else { Ok(()) }
    }

    /** @description Cancel is honoured from now on (a Cancel already taken stays taken). */
    pub fn open_cancel(&self) {
        // RECOVER: fails only when Cancel was taken already, which must stay so.
        let _ = self.cancel.compare_exchange(CANCEL_CLOSED, CANCEL_OPEN, Ordering::AcqRel, Ordering::Acquire);
    }

    /**
     * @description Cancel is refused from now on, because something that mustn't be cut is about to run; in
     *   the same atomic step, a Cancel taken before is reported, so it is never taken and then ignored.
     * @throws `Failure::Cancelled` when the person cancelled before this
     */
    pub fn close_cancel(&self) -> Result<()> {
        match self.cancel.compare_exchange(CANCEL_OPEN, CANCEL_CLOSED, Ordering::AcqRel, Ordering::Acquire) {
            Err(CANCELLED) => Err(crate::failure::Failure::Cancelled),
            Ok(_) | Err(_) => Ok(()),
        }
    }

    /**
     * @description Takes back a Cancel the person gave, for a step where Cancel means "stop this part and go on"
     *   (the download's Skip): Cancel is refused again from here, until the flow opens it once more.
     * @returns whether a Cancel was given
     */
    pub fn take_cancel(&self) -> bool {
        self.cancel.compare_exchange(CANCELLED, CANCEL_CLOSED, Ordering::AcqRel, Ordering::Acquire).is_ok()
    }

    /** @description Whether Cancel would be honoured now (the screen enables its Cancel button by it). */
    pub fn cancellable(&self) -> bool {
        self.cancel.load(Ordering::Acquire) == CANCEL_OPEN
    }

    /** @description The person clicked Cancel: taken only while it is open. @returns whether it was */
    pub fn request_cancel(&self) -> bool {
        self.cancel.compare_exchange(CANCEL_OPEN, CANCELLED, Ordering::AcqRel, Ordering::Acquire).is_ok()
    }

    /** @description How far along, 0.0–1.0, or None for "busy, no measure". */
    pub fn fraction(&self) -> Option<f64> {
        let percent = self.percent.load(Ordering::Relaxed);
        (percent != MARQUEE).then(|| f64::from(percent) / 100.0)
    }

    /** @description The current text with its version (which moves on each change). */
    pub fn text(&self) -> (u32, String) {
        let text = self.text.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        (self.text_version.load(Ordering::Acquire), text.clone())
    }
}

/** The stand-in for tests: shows nothing, logs to stderr, answers every question with its default. */
#[derive(Default)]
pub struct Unattended {
    progress: Progress,
}

impl Unattended {
    fn log(&self, kind: &str, text: &str) {
        eprintln!("[oxidian-setup] {kind}: {}", text.replace('\n', " "));
    }
}

impl Ui for Unattended {
    fn link_text(&self, again: bool) -> Result<String> {
        let link = std::env::var("OXIDIAN_SETUP_LINK").unwrap_or_default();
        if again {
            return Err(fail("No join link: this file was renamed, and OXIDIAN_SETUP_LINK holds none."));
        }
        Ok(link)
    }

    fn checking(&self, server: &str) {
        self.log("checking", server);
    }

    fn welcome(&self, offer: &Offer) -> Choice {
        self.log("confirm → OK", &offer.plain);
        self.log("folder", &shown(&offer.folder.display().to_string()));
        let trust = std::env::var_os("OXIDIAN_SETUP_TRUST_PLUGINS").is_some_and(|v| v == "1");
        self.log("turn on the vault's plugins", if trust { "yes" } else { "no" });
        Choice::SetUp { trust }
    }

    fn questions(&self, questions: &Questions) -> Result<Option<Answers>> {
        let answers = unattended_answers(questions, |name| std::env::var(name).ok())?;
        let names: Vec<String> = questions.folders.iter().map(|f| f.path.clone()).collect();
        let files: Vec<String> = questions.files.iter().map(|f| f.path.clone()).collect();
        self.log("questions", &format!("person name asked: {}, folders: {names:?}, files: {files:?} → {answers:?}", questions.ask_person));
        Ok(answers)
    }

    fn plan(&self, _vault: &str, steps: &[Step]) {
        self.log("steps", &format!("{steps:?}"));
    }

    fn step(&self, step: Step, state: StepState) {
        if state.is_running() {
            self.log("progress", &format!("{step:?} ({state:?})"));
        }
    }

    fn progress(&self) -> &Progress {
        &self.progress
    }

    fn obsidian_is_open(&self, updating: bool, _wait: Duration) -> CloseAnswer {
        self.log("close Obsidian? → Cancel", &format!("{CLOSE_OBSIDIAN}\n\n{}", close_obsidian_why(updating)));
        CloseAnswer::Cancel
    }

    fn obsidian_did_not_close(&self) {
        self.log("warning", OBSIDIAN_DID_NOT_CLOSE);
    }

    fn note(&self, text: &str) {
        self.log("info", text);
    }

    fn done(&self, finished: &Finished) -> bool {
        let kind = if finished.warns() { "warning" } else { "info" };
        self.log(kind, &finished.plain());
        true
    }

    fn failed(&self, message: &str) {
        self.log("error", message);
    }
}

/**
 * @description Unattended answers from the environment, for tests: `OXIDIAN_SETUP_PERSON_NAME`,
 *   `OXIDIAN_SETUP_DEVICE_NAME`, `OXIDIAN_SETUP_FOLDERS` (a JSON object of folder or file path → "keep" | "demand" |
 *   "skip"; a folder or file not named follows its folder, a top-level one is kept) and `OXIDIAN_SETUP_QUIET_DAYS`. With none of the first three set, None:
 *   nothing is asked, so join.json stays as the server wrote it.
 * @param var - reads one variable
 * @throws when OXIDIAN_SETUP_FOLDERS or OXIDIAN_SETUP_QUIET_DAYS can't be read (a broken test, said loudly)
 */
fn unattended_answers(questions: &Questions, var: impl Fn(&str) -> Option<String>) -> Result<Option<Answers>> {
    let (person, device, folders) = (var("OXIDIAN_SETUP_PERSON_NAME"), var("OXIDIAN_SETUP_DEVICE_NAME"), var("OXIDIAN_SETUP_FOLDERS"));
    if person.is_none() && device.is_none() && folders.is_none() {
        return Ok(None);
    }
    let chosen: std::collections::HashMap<String, String> = match folders {
        Some(json) => serde_json::from_str(&json).map_err(|e| fail(format!("OXIDIAN_SETUP_FOLDERS isn't a JSON object of folder → mode: {e}")))?,
        None => Default::default(),
    };
    // Chosen as the window would, parents first (the tree's order), so a choice that only repeats what its
    // folder follows anyway is dropped, as it is there.
    let mut tree = crate::folder_tree::FolderTree::with_files(&questions.folders, &questions.files);
    for index in 0..tree.len() {
        let Some(word) = chosen.get(&tree.node(index).path) else { continue };
        tree.choose(index, Mode::from_word(word).ok_or_else(|| fail(format!("OXIDIAN_SETUP_FOLDERS: {word:?} isn't keep, demand or skip")))?);
    }
    let quiet_days = match var("OXIDIAN_SETUP_QUIET_DAYS") {
        Some(days) => days.parse().map_err(|_| fail(format!("OXIDIAN_SETUP_QUIET_DAYS: {days:?} isn't a number of days")))?,
        None => QUIET_DAYS_DEFAULT,
    };
    Ok(Some(Answers { person_name: person, device_name: device.or_else(|| Some(questions.device_name.clone())), folders: tree.choices(), quiet_days }))
}

/**
 * @description The last resort for a fault in setup (fault_report.rs): a plain Windows message box, which needs no
 *   window of ours to be working. Unattended, it goes to stderr.
 */
pub fn fatal(text: &str, unattended: bool) {
    if unattended {
        eprintln!("[oxidian-setup] error: {}", text.replace('\n', " "));
        return;
    }
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MessageBoxW};
    let (text, title) = (crate::win::wide(text), crate::win::wide("Oxidian setup"));
    // SAFETY: both strings are NUL-terminated and outlive the (modal) call.
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR | MB_SETFOREGROUND) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_is_only_honoured_while_cancellable() {
        let progress = Progress::default();
        assert!(!progress.request_cancel());
        assert!(!progress.cancelled() && progress.stop_if_cancelled().is_ok());
        progress.open_cancel();
        assert!(progress.close_cancel().is_ok(), "nothing was taken");
        assert!(!progress.request_cancel(), "closed again");
        progress.open_cancel();
        assert!(progress.request_cancel());
        assert!(matches!(progress.stop_if_cancelled(), Err(crate::failure::Failure::Cancelled)));
        progress.open_cancel();
        assert!(progress.cancelled(), "a taken Cancel stays taken");
        assert!(matches!(progress.close_cancel(), Err(crate::failure::Failure::Cancelled)), "and closing reports it");
    }

    /// The download's Skip: a Cancel given while it runs is taken back, so the steps after it go on, and Cancel
    /// works again once the flow opens it.
    #[test]
    fn a_cancel_taken_back_is_a_skip_and_cancel_opens_again() {
        let progress = Progress::default();
        assert!(!progress.take_cancel(), "nothing given");
        progress.open_cancel();
        assert!(!progress.take_cancel(), "open, but nothing given");
        assert!(progress.cancellable());
        assert!(progress.request_cancel());
        assert!(progress.take_cancel());
        assert!(!progress.cancelled() && progress.stop_if_cancelled().is_ok(), "taken back: the run goes on");
        assert!(!progress.cancellable() && !progress.request_cancel(), "refused until the flow opens it again");
        assert!(!progress.take_cancel(), "taken once");
        progress.open_cancel();
        assert!(progress.request_cancel());
        assert!(matches!(progress.close_cancel(), Err(crate::failure::Failure::Cancelled)), "a later Cancel is a Cancel again");
    }

    /// A Cancel clicked at the very moment the flow closes Cancel is either reported by `close_cancel` or
    /// refused (so the window keeps its Cancel disabled), never taken and then ignored.
    #[test]
    fn a_cancel_racing_the_close_is_reported_or_refused() {
        for _ in 0..2000 {
            let progress = Progress::default();
            progress.open_cancel();
            let (taken, closed) = std::thread::scope(|scope| {
                let clicker = scope.spawn(|| progress.request_cancel());
                let closed = progress.close_cancel();
                (clicker.join().expect("no panic"), closed)
            });
            assert_eq!(taken, closed.is_err(), "taken {taken}, close reported {}", closed.is_err());
        }
    }

    #[test]
    fn progress_reports_its_measure_and_moves_its_version_only_on_new_text() {
        let progress = Progress::default();
        progress.update("Downloading", Some(0.25));
        assert_eq!(progress.fraction(), Some(0.25));
        let (version, text) = progress.text();
        progress.update("Downloading", Some(2.0));
        assert_eq!(progress.fraction(), Some(1.0), "clamped");
        assert_eq!(progress.text(), (version, text));
        progress.update("Installing", None);
        assert_eq!(progress.fraction(), None);
        assert_ne!(progress.text().0, version);
    }

    #[test]
    fn unattended_takes_the_link_once_and_never_loops() {
        let ui = Unattended::default();
        assert!(ui.link_text(false).is_ok());
        assert!(ui.link_text(true).unwrap_err().to_string().contains("No join link"));
        assert_eq!(ui.obsidian_is_open(false, Duration::ZERO), CloseAnswer::Cancel);
        assert_eq!(ui.obsidian_is_open(true, Duration::ZERO), CloseAnswer::Cancel, "an update never closes Obsidian unattended either");
    }

    #[test]
    fn the_finish_text_names_the_trust_choice_either_way() {
        let mut finished = Finished { vault: "Family".into(), folder: PathBuf::from(r"C:\Docs\Family"), unlisted: None, old_obsidian: None, plugins_on: false, trust_failed: None, answers_lost: None, synced: None };
        assert!(finished.plain().starts_with("\u{ab}Family\u{bb} is in this folder:\nC:\\Docs\\Family\n\n"));
        assert!(finished.plain().contains("\u{ab}Trust author and enable plugins\u{bb}"));
        assert!(!finished.warns() && !finished.plain().contains("obsidian.md"));
        finished.unlisted = Some("access denied".into());
        assert!(finished.plain().contains("(access denied)") && finished.plain().contains("Open folder as vault"));
        assert!(finished.plain().contains(TRUST_CHOICE));
        assert!(finished.warns());

        finished.unlisted = None;
        finished.old_obsidian = Some("Setup couldn't update Obsidian 1.7.6.".into());
        let plain = finished.plain();
        assert!(finished.warns());
        assert!(plain.contains("Setup couldn't update Obsidian 1.7.6. If Oxidian can't join the vault, install the newest Obsidian from obsidian.md"), "{plain}");
        assert!(plain.ends_with(TRUST_WHY), "the trust choice stays last: {plain}");

        // The box was ticked and setup turned the plugins on: no word of Obsidian's question.
        finished.old_obsidian = None;
        finished.plugins_on = true;
        let on = finished.plain();
        assert!(!on.contains(TRUST_ASK) && !on.contains(TRUST_CHOICE) && !on.contains(TRUST_WHY), "{on}");
        assert!(on.ends_with(PLUGINS_ON) && !finished.warns(), "{on}");

        // Ticked, and it failed: Obsidian's question and what to choose in it, with why setup couldn't.
        finished.plugins_on = false;
        finished.trust_failed = Some("Obsidian's settings aren't in a shape setup knows, so it left them alone.".into());
        let failed = finished.plain();
        assert!(failed.contains("Setup couldn't turn on the vault's plugins itself, so Obsidian will ask. Obsidian's settings aren't"), "{failed}");
        assert!(failed.ends_with(TRUST_WHY) && finished.warns(), "{failed}");

        finished.trust_failed = None;
        finished.answers_lost = Some("Couldn't write the join file.".into());
        assert!(finished.warns() && finished.plain().contains("Oxidian asks your name again when it starts. Couldn't write the join file."));
    }

    #[test]
    fn counts_and_sizes_are_written_as_the_screens_write_them() {
        assert_eq!([count(0), count(999), count(1_000), count(5_678), count(1_234_567)], ["0", "999", "1,000", "5,678", "1,234,567"]);
        assert_eq!([size(0), size(500), size(3_400_000), size(120 << 20), size(3_650_722_201)], ["1.0 KB", "1.0 KB", "3.2 MB", "120 MB", "3.4 GB"]);
    }

    /// The joined finish: how many files are here (all, some, none known), names Windows can't hold, the clock;
    /// and the trust words for an Oxidian already paired. Today's finish says none of it.
    #[test]
    fn a_joined_finish_says_what_came_down_and_what_is_left() {
        let synced = |total: Option<u64>, here: u64| Some(Synced { files_total: total, files_here: here, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms: None });
        let mut finished = Finished { vault: "Family".into(), folder: PathBuf::from(r"C:\Docs\Family"), unlisted: None, old_obsidian: None, plugins_on: false, trust_failed: None, answers_lost: None, synced: None };
        assert_eq!((finished.files_text(), finished.invalid_names_text(), finished.clock_text()), (None, None, None), "today's flow: Oxidian joins");
        assert!(finished.plain().ends_with(TRUST_WHY));

        finished.synced = synced(Some(5678), 5678);
        assert_eq!(finished.files_text().as_deref(), Some("All 5,678 files are here."));
        assert!(finished.plain().ends_with(TRUST_WHY_JOINED) && !finished.warns(), "{}", finished.plain());
        finished.synced = synced(Some(5678), 5000);
        assert_eq!(finished.files_text().as_deref(), Some("5,000 of 5,678 files are here; Oxidian downloads the rest when Obsidian opens."));
        finished.synced = synced(Some(1), 1);
        assert_eq!(finished.files_text().as_deref(), Some("The vault's 1 file is here."));
        finished.synced = synced(Some(2), 0);
        assert_eq!(finished.files_text().as_deref(), Some("0 of 2 files are here; Oxidian downloads the rest when Obsidian opens."));
        finished.synced = synced(Some(0), 0);
        assert_eq!(finished.files_text(), None, "nothing for this computer to keep: no line");
        finished.synced = synced(None, 0);
        assert!(finished.files_text().unwrap().contains("when Obsidian opens"));

        finished.synced = Some(Synced { files_total: Some(3), files_here: 3, invalid_names: 12, left_in_place: 2, notes_only: false, clock_skew_ms: Some(7 * 60_000 + 20_000) });
        assert_eq!(finished.left_in_place_text().as_deref(), Some("2 files were already here and left as they were; Oxidian syncs them when Obsidian opens."));
        assert_eq!(finished.invalid_names_text().as_deref(), Some("12 files have names Windows can't use."));
        let clock = finished.clock_text().unwrap();
        assert!(clock.starts_with("This computer's clock is 7 minutes behind the vault's server"), "{clock}");
        assert!(finished.warns() && finished.plain().contains(&clock));
        finished.synced = Some(Synced { files_total: Some(3), files_here: 3, invalid_names: 1, left_in_place: 1, notes_only: false, clock_skew_ms: Some(-60_000) });
        assert_eq!(finished.left_in_place_text().as_deref(), Some("1 file was already here and left as it was; Oxidian syncs it when Obsidian opens."));
        assert_eq!(finished.invalid_names_text().as_deref(), Some("1 file has a name Windows can't use."));
        assert!(finished.clock_text().unwrap().starts_with("This computer's clock is 1 minute ahead of the vault's server"));

        // No room for the attachments: the counts are notes, and a warning says what to do.
        finished.synced = Some(Synced { files_total: Some(1040), files_here: 1040, invalid_names: 0, left_in_place: 0, notes_only: true, clock_skew_ms: None });
        assert_eq!(finished.files_text().as_deref(), Some("The vault's notes are here."));
        assert!(finished.space_text().unwrap().contains("downloaded only its notes") && finished.warns());
        finished.synced = Some(Synced { files_total: Some(3), files_here: 3, invalid_names: 0, left_in_place: 0, notes_only: false, clock_skew_ms: None });
        assert_eq!(finished.space_text(), None);

        finished.plugins_on = true;
        assert!(finished.plain().ends_with(PLUGINS_ON_JOINED));
    }

    fn asked(person: bool) -> Questions {
        let folder = |path: &str| crate::join_choices::Folder { path: path.into(), files: 1, bytes: 0, more: false };
        Questions { vault: "Family".into(), ask_person: person, device_name: "BASIA-PC".into(), folders: vec![folder("Archive"), folder("Notes"), folder("Notes/2024")], files: vec![] }
    }

    #[test]
    fn unattended_asks_nothing_without_answers_and_reads_them_when_given() {
        let none = |_: &str| None;
        assert_eq!(unattended_answers(&asked(true), none).unwrap(), None, "no answers given: the step is skipped");

        let env = |name: &str| match name {
            "OXIDIAN_SETUP_PERSON_NAME" => Some("Basia".to_string()),
            "OXIDIAN_SETUP_FOLDERS" => Some(r#"{"Notes/2024":"skip","Archive":"skip","Notes":"keep"}"#.to_string()),
            "OXIDIAN_SETUP_QUIET_DAYS" => Some("14".to_string()),
            _ => None,
        };
        let answers = unattended_answers(&asked(true), env).unwrap().unwrap();
        let chose = |path: &str, mode| crate::join_choices::FolderChoice { path: path.into(), mode };
        let folders = vec![chose("Archive", Mode::Skip), chose("Notes/2024", Mode::Skip)];
        assert_eq!(answers, Answers { person_name: Some("Basia".into()), device_name: Some("BASIA-PC".into()), folders, quiet_days: 14 }, "Notes: keep is the default, so it isn't written");

        let bad = |name: &str| (name == "OXIDIAN_SETUP_FOLDERS").then(|| r#"{"Archive":"later"}"#.to_string());
        assert!(unattended_answers(&asked(false), bad).is_err(), "a mistyped mode fails the test run loudly");
    }
}
