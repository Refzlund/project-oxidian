/*
    ──────────────────────────────
               Dialogs
    ──────────────────────────────
    Everything the person running setup sees: Windows message boxes, a folder picker, and a progress
    dialog (a Windows task dialog) for the long steps. No window of our own.

    → KEY: unattended mode (tests) shows nothing: messages go to stderr, a question takes its default, a
      picker returns its starting folder, and work runs without a dialog. Defaults are chosen so a test
      can't loop: "Retry?" answers no.
    → GOTCHA: the task dialog lives in Common Controls v6, which only a manifest selects (setup.manifest,
      embedded by build.rs into every binary, tests included). Without it, comctl32 v5 is loaded, which has
      no TaskDialogIndirect, and the program can't start.
*/

use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use windows_sys::Win32::Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM};
use windows_sys::Win32::UI::Controls::{
    TASKDIALOGCONFIG, TDCBF_CANCEL_BUTTON, TDE_CONTENT, TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_SHOW_PROGRESS_BAR, TDM_CLICK_BUTTON,
    TDM_SET_ELEMENT_TEXT, TDM_SET_MARQUEE_PROGRESS_BAR, TDM_SET_PROGRESS_BAR_MARQUEE, TDM_SET_PROGRESS_BAR_POS, TDN_BUTTON_CLICKED, TDN_CREATED,
    TDN_TIMER, TaskDialogIndirect,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDCANCEL, IDOK, IDRETRY, IDYES, IDNO, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONQUESTION, MB_ICONWARNING, MB_OK, MB_OKCANCEL, MB_RETRYCANCEL,
    MB_SETFOREGROUND, MB_YESNOCANCEL, MESSAGEBOX_STYLE, MessageBoxW, SendMessageW,
};

use crate::win::wide;

const TITLE: &str = "Oxidian setup";

/** The answer to a yes / no / cancel question. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Yes,
    No,
    Cancel,
}

/** The dialogs, or their unattended stand-ins. */
#[derive(Debug, Clone, Copy)]
pub struct Ui {
    /** Show nothing; answer every question with its default (see the header). */
    pub unattended: bool,
}

impl Ui {
    fn message_box(&self, text: &str, style: MESSAGEBOX_STYLE) -> i32 {
        let (text, title) = (wide(text), wide(TITLE));
        // SAFETY: both strings are NUL-terminated and outlive the (modal) call.
        unsafe { MessageBoxW(null_mut(), text.as_ptr(), title.as_ptr(), style | MB_SETFOREGROUND) }
    }

    fn log(&self, kind: &str, text: &str) {
        eprintln!("[oxidian-setup] {kind}: {}", text.replace('\n', " "));
    }

    /** @description Tells the person something; returns once they click OK. */
    pub fn inform(&self, text: &str) {
        if self.unattended {
            return self.log("info", text);
        }
        self.message_box(text, MB_OK | MB_ICONINFORMATION);
    }

    /** @description Tells the person something went wrong or needs their attention. */
    pub fn warn(&self, text: &str) {
        if self.unattended {
            return self.log("warning", text);
        }
        self.message_box(text, MB_OK | MB_ICONWARNING);
    }

    /** @description Reports why setup stopped. */
    pub fn error(&self, text: &str) {
        if self.unattended {
            return self.log("error", text);
        }
        self.message_box(text, MB_OK | MB_ICONERROR);
    }

    /** @description OK / Cancel; true for OK (the unattended answer). */
    pub fn confirm(&self, text: &str) -> bool {
        if self.unattended {
            self.log("confirm → OK", text);
            return true;
        }
        self.message_box(text, MB_OKCANCEL | MB_ICONQUESTION) == IDOK
    }

    /** @description Yes / No / Cancel (unattended: Yes). */
    pub fn ask(&self, text: &str) -> Answer {
        if self.unattended {
            self.log("ask → Yes", text);
            return Answer::Yes;
        }
        match self.message_box(text, MB_YESNOCANCEL | MB_ICONQUESTION) {
            IDYES => Answer::Yes,
            IDNO => Answer::No,
            _ => Answer::Cancel,
        }
    }

    /** @description Retry / Cancel; true for Retry (unattended: Cancel, so a test never loops). */
    pub fn retry(&self, text: &str) -> bool {
        if self.unattended {
            self.log("retry → Cancel", text);
            return false;
        }
        self.message_box(text, MB_RETRYCANCEL | MB_ICONWARNING) == IDRETRY
    }

    /** @description A folder picker opening at `start`; None when cancelled (unattended: `start`). */
    pub fn pick_folder(&self, title: &str, start: &Path) -> Option<PathBuf> {
        if self.unattended {
            self.log("pick folder", &start.display().to_string());
            return Some(start.to_path_buf());
        }
        rfd::FileDialog::new().set_title(title).set_directory(start).pick_folder()
    }

    /**
     * @description Runs `work` on its own thread while a progress dialog shows what it reports. The dialog
     *   stays until `work` returns: Cancel only asks it to stop (`Progress::cancelled`), so nothing is left
     *   half-done behind a closed dialog.
     * @param heading - the dialog's main line, e.g. "Installing Obsidian"
     */
    pub fn with_progress<R: Send>(&self, heading: &str, work: impl FnOnce(&Progress) -> R + Send) -> R {
        let progress = Progress::default();
        if self.unattended {
            self.log("progress", heading);
            return work(&progress);
        }
        std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                let result = work(&progress);
                progress.done.store(true, Ordering::Release);
                result
            });
            if !show_progress_dialog(heading, &progress) {
                // RECOVER: the work still runs to the end, only without a dialog to show it.
                eprintln!("[oxidian-setup] the progress dialog couldn't be shown");
            }
            match worker.join() {
                Ok(result) => result,
                Err(panic) => std::panic::resume_unwind(panic),
            }
        })
    }
}

/** What a long step reports to its progress dialog, and how it hears about Cancel. */
#[derive(Default)]
pub struct Progress {
    /** The step finished: the dialog closes at its next tick. */
    done: AtomicBool,
    /** The person clicked Cancel. */
    cancel: AtomicBool,
    /** Whether Cancel may stop the step now (not while Obsidian's own installer runs). */
    cancellable: AtomicBool,
    /** 0–100, or `MARQUEE` for "busy, no measure". */
    percent: AtomicU32,
    /** The dialog's text; `text_version` moves on each change so the dialog only redraws then. */
    text: Mutex<String>,
    text_version: AtomicU32,
    /** What the dialog shows now (UI thread only). */
    shown_percent: AtomicU32,
    shown_version: AtomicU32,
}

const MARQUEE: u32 = u32::MAX;

impl Progress {
    /**
     * @description Updates the dialog.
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
        self.cancel.load(Ordering::Relaxed)
    }

    /** @description Whether Cancel is honoured from now on (off while something that mustn't be cut runs). */
    pub fn set_cancellable(&self, yes: bool) {
        self.cancellable.store(yes, Ordering::Relaxed);
    }
}

/// Shows the dialog until the work is done; false when Windows couldn't show it at all.
fn show_progress_dialog(heading: &str, progress: &Progress) -> bool {
    let (title, heading, empty) = (wide(TITLE), wide(heading), wide(" "));
    progress.shown_percent.store(0, Ordering::Relaxed);
    progress.shown_version.store(u32::MAX, Ordering::Relaxed);

    let mut config = TASKDIALOGCONFIG::default();
    config.cbSize = size_of::<TASKDIALOGCONFIG>() as u32;
    config.dwFlags = TDF_SHOW_PROGRESS_BAR | TDF_CALLBACK_TIMER | TDF_ALLOW_DIALOG_CANCELLATION;
    config.dwCommonButtons = TDCBF_CANCEL_BUTTON;
    config.pszWindowTitle = title.as_ptr();
    config.pszMainInstruction = heading.as_ptr();
    config.pszContent = empty.as_ptr();
    config.pfCallback = Some(progress_callback);
    config.lpCallbackData = progress as *const Progress as isize;

    // SAFETY: `config` and every string it points at outlive the modal call; the callback only reads
    // `progress`, which outlives it too.
    let hr = unsafe { TaskDialogIndirect(&config, null_mut(), null_mut(), null_mut()) };
    hr >= 0
}

unsafe extern "system" fn progress_callback(hwnd: HWND, msg: u32, _wparam: WPARAM, _lparam: LPARAM, data: isize) -> i32 {
    // SAFETY: `data` is the `&Progress` set in show_progress_dialog, alive for the dialog's whole life.
    let progress = unsafe { &*(data as *const Progress) };
    let send = |message: i32, wparam: usize, lparam: isize| unsafe { SendMessageW(hwnd, message as u32, wparam, lparam) };

    match msg as i32 {
        TDN_CREATED | TDN_TIMER => {
            let percent = progress.percent.load(Ordering::Relaxed);
            let shown = progress.shown_percent.swap(percent, Ordering::Relaxed);
            if percent != shown || msg as i32 == TDN_CREATED {
                if percent == MARQUEE {
                    send(TDM_SET_MARQUEE_PROGRESS_BAR, 1, 0);
                    send(TDM_SET_PROGRESS_BAR_MARQUEE, 1, 30);
                } else {
                    if shown == MARQUEE {
                        send(TDM_SET_MARQUEE_PROGRESS_BAR, 0, 0);
                    }
                    send(TDM_SET_PROGRESS_BAR_POS, percent as usize, 0);
                }
            }
            let version = progress.text_version.load(Ordering::Acquire);
            if progress.shown_version.swap(version, Ordering::Relaxed) != version {
                let text = wide(&*progress.text.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
                send(TDM_SET_ELEMENT_TEXT, TDE_CONTENT as usize, text.as_ptr() as isize);
            }
            if progress.done.load(Ordering::Acquire) {
                send(TDM_CLICK_BUTTON, IDCANCEL as usize, 0);
            }
            S_OK
        }
        TDN_BUTTON_CLICKED => {
            if progress.done.load(Ordering::Acquire) {
                return S_OK;
            }
            if progress.cancellable.load(Ordering::Relaxed) {
                progress.cancel.store(true, Ordering::Relaxed);
            }
            // Keep the dialog open until the work has stopped.
            S_FALSE
        }
        _ => S_OK,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// Shows a real progress dialog for about a second: it must update, then close by itself when the work
    /// ends. Ignored by default because it opens a window (`cargo test -- --ignored` on a desktop).
    #[test]
    #[ignore]
    fn the_progress_dialog_closes_when_the_work_ends() {
        let started = Instant::now();
        let progress = Progress::default();
        let shown = std::thread::scope(|scope| {
            scope.spawn(|| {
                for step in 0..=10 {
                    progress.update(&format!("Step {step} of 10"), Some(step as f64 / 10.0));
                    std::thread::sleep(Duration::from_millis(80));
                }
                progress.update("Busy, with no measure", None);
                std::thread::sleep(Duration::from_millis(300));
                progress.done.store(true, Ordering::Release);
            });
            show_progress_dialog("Testing the progress dialog", &progress)
        });
        assert!(shown, "Windows showed the task dialog (Common Controls v6 is in the manifest)");
        assert!(started.elapsed() >= Duration::from_millis(1000), "it stayed until the work ended");
        assert!(started.elapsed() < Duration::from_secs(5), "then closed by itself");
    }
}
