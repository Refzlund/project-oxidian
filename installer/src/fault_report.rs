/*
    ──────────────────────────────
           When setup itself fails
    ──────────────────────────────
    The last resort for a fault in this program: a panic, or an access violation inside a Windows call (which no
    panic hook sees, and which used to end setup without a word). It writes a short report beside setup's journals
    and says so in a plain Windows message box. Then the program ends.

    → KEY: nothing private goes into the report. A panic's message can quote what it failed on (a file's name), so
      only its place in the source is written. And setup's own file name holds the join code (join.rs), so this program
      is always called "setup" there, never by its name.
    → KEY: the box is shown by a thread of its own while the failed one waits. On the failed thread its message loop
      would paint the window again, and a fault in painting would then end setup before anyone could read the box.
    → KEY (drawing): Windows itself calls the window to be painted, and a fault there isn't expected to reach the
      last-chance filter: Windows is said to end the program (0xC000041D), and Wine ignores the fault and goes on. So in the two
      calls that are handed our pixels and words (`drawing`), a fault is taken at its first chance. Not anywhere else:
      a fault that somebody handles (another program's part in our window or in the folder picker) is no end of setup.
    → NOTE: so not every fault is told: one in another message Windows sends the window, or memory that runs out, still
      ends setup without a word.
    → NOTE: a stack overflow comes here too, but whether enough stack is left to report it is untested (Wine, where
      these tests also run, fails at it before asking anybody).
*/

use std::cell::Cell;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::{Once, OnceLock, mpsc};
use std::time::Duration;

use windows_sys::Win32::Foundation::{EXCEPTION_ACCESS_VIOLATION, HMODULE};
use windows_sys::Win32::System::Diagnostics::Debug::{AddVectoredExceptionHandler, EXCEPTION_POINTERS, RtlCaptureStackBackTrace, SetUnhandledExceptionFilter};
use windows_sys::Win32::System::LibraryLoader::{
    GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, GetModuleFileNameW, GetModuleHandleExW, GetModuleHandleW,
};
use windows_sys::Win32::System::SystemInformation::GetSystemTime;

/** The report's file name; each fault replaces the one before. */
const FILE: &str = "fault-report.txt";

/** The most calls the report names. */
const CALLS: usize = 32;

/** How long the reporting thread gets to start: where none can, the program ends rather than stay without a word. */
const START: Duration = Duration::from_secs(10);

/** How setup runs, for whichever thread fails. */
struct Settings {
    /** Say it on stderr, with no box. */
    unattended: bool,
    /** Where the report goes; None when Windows didn't say where that is. */
    folder: Option<PathBuf>,
}

static SETTINGS: OnceLock<Settings> = OnceLock::new();
/** The one report: the first fault is the one to tell. */
static REPORTED: Once = Once::new();

thread_local! {
    /** This thread failed or writes the report: a (further) fault of its own must not wait for itself. */
    static REPORTER: Cell<bool> = const { Cell::new(false) };
    /** Windows is drawing our pixels or words on this thread (`drawing`). */
    static DRAWING: Cell<bool> = const { Cell::new(false) };
}

/** What failed, and the calls that led there (addresses in this process; 0 where there is none). */
struct Fault {
    what: String,
    calls: [usize; CALLS],
}

/**
 * @description From here on a fault in this program is reported before it ends. Call once, at the start.
 * @param unattended - say it on stderr, with no box
 * @param folder - where the report is written (made when missing)
 */
pub fn install(unattended: bool, folder: Option<PathBuf>) {
    if SETTINGS.set(Settings { unattended, folder }).is_err() {
        return;
    }
    std::panic::set_hook(Box::new(|info| {
        let place = info.location().map_or("an unknown place".to_string(), |at| format!("{}:{}", at.file(), at.line()));
        report(Fault { what: format!("panic at {place}"), calls: calls() });
    }));
    // SAFETY: process-wide settings; both handlers live as long as the program.
    unsafe {
        SetUnhandledExceptionFilter(Some(unhandled));
        AddVectoredExceptionHandler(1, Some(first_chance));
    }
}

/**
 * @description Runs `draw`: a fault in it is reported and ends the program, even one that somebody would handle.
 *   → KEY: only for the one call that hands Windows our pixels or words. A whole paint is too much: it sends messages,
 *     in which other programs' code can run.
 */
pub fn drawing<R>(draw: impl FnOnce() -> R) -> R {
    let before = DRAWING.with(|drawing| drawing.replace(true));
    let result = draw();
    DRAWING.with(|drawing| drawing.set(before));
    result
}

/** EXCEPTION_CONTINUE_SEARCH: not handled here, so Windows goes on as without us. */
const NOT_OURS: i32 = 0;

/// Windows calls this on the failed thread for every fault, before anything can handle it.
unsafe extern "system" fn first_chance(pointers: *mut EXCEPTION_POINTERS) -> i32 {
    // SAFETY: Windows hands over valid records for the call's duration.
    let code = unsafe { (*(*pointers).ExceptionRecord).ExceptionCode };
    // 0xC…: Windows' own errors. A debugger's words (0x4…) and a program's own exceptions (0xE…, a panic) aren't.
    if (code as u32) >> 28 != 0xC || !DRAWING.with(Cell::get) {
        return NOT_OURS;
    }
    // SAFETY: as above.
    unsafe { faulted(pointers) };
    std::process::abort()
}

/// Windows calls this on the failed thread for a fault nothing handled.
unsafe extern "system" fn unhandled(pointers: *const EXCEPTION_POINTERS) -> i32 {
    // SAFETY: as Windows called us.
    unsafe { faulted(pointers) };
    NOT_OURS
}

/// Reports the fault in `pointers`.
unsafe fn faulted(pointers: *const EXCEPTION_POINTERS) {
    // SAFETY: Windows hands over valid records for the handler's duration.
    let (code, address, details) = unsafe {
        let record = &*(*pointers).ExceptionRecord;
        (record.ExceptionCode, record.ExceptionAddress as usize, record.ExceptionInformation)
    };
    let mut calls = calls();
    calls.rotate_right(1);
    calls[0] = address;
    report(Fault { what: exception(code, details), calls });
}

/// A Windows exception in words. `details`: for an access violation, how the memory was used and where.
fn exception(code: i32, details: [usize; 15]) -> String {
    let use_of = match details[0] {
        0 => "reading",
        1 => "writing",
        _ => "running",
    };
    match code {
        EXCEPTION_ACCESS_VIOLATION => format!("access violation {use_of} at address {:#x}", details[1]),
        other => format!("exception {:#010x}", other as u32),
    }
}

/// The calls this thread is in, innermost first.
fn calls() -> [usize; CALLS] {
    let mut frames = [null_mut::<c_void>(); CALLS];
    // SAFETY: room for exactly as many frames as asked for.
    unsafe { RtlCaptureStackBackTrace(0, CALLS as u32, frames.as_mut_ptr(), null_mut()) };
    frames.map(|frame| frame as usize)
}

/// Writes and shows the report on a thread of its own, and waits for it (this file's header says why). Another thread
/// that fails meanwhile waits too: ending the program would take the box away unread.
fn report(fault: Fault) {
    if REPORTER.with(|reporter| reporter.replace(true)) {
        return;
    }
    REPORTED.call_once_force(|_| {
        #[cfg(test)]
        tests::fail_again("twice");
        let (started, start) = mpsc::channel();
        let told = std::thread::Builder::new().spawn(move || {
            REPORTER.with(|reporter| reporter.set(true));
            let _ = started.send(());
            #[cfg(test)]
            tests::fail_again("teller");
            tell(&fault);
        });
        // RECOVER: a reporter that can't start, or fails itself, has nothing to say, and the program is ending anyway.
        if let Ok(teller) = told
            && start.recv_timeout(START).is_ok()
        {
            let _ = teller.join();
        }
    });
}

/// Writes the report, then says so.
fn tell(fault: &Fault) {
    let Some(settings) = SETTINGS.get() else { return };
    let written = settings.folder.as_deref().and_then(|folder| write(folder, &text(fault)).inspect_err(|e| eprintln!("[oxidian-setup] couldn't write the report: {e}")).ok());
    crate::ui::fatal(&words(fault, written.as_deref()), settings.unattended);
}

fn write(folder: &Path, text: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(folder)?;
    let path = folder.join(FILE);
    std::fs::write(&path, text)?;
    Ok(path)
}

/// What the person reads.
fn words(fault: &Fault, report: Option<&Path>) -> String {
    let start = "Setup stopped because of a fault in setup itself. It isn't anything you did.\n\nYou can run the same file again.";
    match report {
        Some(path) => format!("{start} If it stops again, send this report to the person who sent you the link. It holds none of your file names, and no web address or key:\n\n{}", path.display()),
        None => format!("{start} If it stops again, tell the person who sent you the link:\n\n{}", fault.what),
    }
}

/// The report: what failed, when, in which version, and the calls that led there.
fn text(fault: &Fault) -> String {
    // SAFETY: fills a plain struct.
    let now = unsafe {
        let mut now = std::mem::zeroed();
        GetSystemTime(&mut now);
        now
    };
    let mut text = format!(
        "Oxidian setup {} stopped by a fault\r\nWhen: {}-{:02}-{:02} {:02}:{:02} UTC\r\nWhat: {}\r\nWhere, innermost call first:\r\n",
        env!("CARGO_PKG_VERSION"),
        now.wYear,
        now.wMonth,
        now.wDay,
        now.wHour,
        now.wMinute,
        fault.what
    );
    // The first is 0 too when setup called an address that is nowhere: the calls that led there still follow.
    for call in fault.calls.into_iter().filter(|call| *call != 0) {
        text.push_str(&format!("  {}\r\n", place(call)));
    }
    text
}

/// An address as a module's name and the distance from its start; this program is "setup" (its file name holds the
/// join code).
fn place(address: usize) -> String {
    let mut module: HMODULE = null_mut();
    let mut name = [0u16; 1024];
    // SAFETY: looks an address up without keeping the module; the name goes into a buffer of the size given.
    let read = unsafe {
        if GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, address as *const u16, &mut module) == 0 {
            return format!("{address:#x}");
        }
        if module == GetModuleHandleW(null()) { 0 } else { GetModuleFileNameW(module, name.as_mut_ptr(), name.len() as u32) as usize }
    };
    let path = String::from_utf16_lossy(&name[..read]);
    let name = if read == 0 { "setup" } else { path.rsplit('\\').next().unwrap_or("a module") };
    format!("{name}+{:#x}", address - module as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    /** Set in the child process: which fault to make. */
    const FAULT: &str = "OXIDIAN_SETUP_TEST_FAULT";
    /** Set in the child process: where its report goes. */
    const FOLDER: &str = "OXIDIAN_SETUP_TEST_FAULT_FOLDER";
    /** What a panic's message quotes: a made-up file name that no report may hold. */
    const PRIVATE: &str = "a private name";

    /// Not a test of its own: the process `failing` starts, which fails as it is told.
    #[test]
    fn child() {
        let (Ok(fault), Some(folder)) = (std::env::var(FAULT), std::env::var_os(FOLDER)) else { return };
        install(true, Some(folder.into()));
        match fault.as_str() {
            "panic" => panic!("couldn't show {PRIVATE}"),
            // SAFETY: none: the fault itself, in a process made for it. 2 is an empty `Vec<u16>`'s address.
            "read" | "twice" | "teller" => println!("{}", unsafe { std::ptr::read_volatile(std::hint::black_box(2) as *const u8) }),
            "paint" => fail_while_windows_calls(),
            // Reads the address itself and handles the fault, as other programs' code in our process may.
            "handled" => assert_ne!(unsafe { windows_sys::Win32::System::Memory::IsBadReadPtr(std::hint::black_box(2) as *const _, 1) }, 0, "premise: it can't be read"),
            other => unreachable!("no fault {other}"),
        }
    }

    /// Called while a fault is being reported, on the failed thread ("twice") and on the reporting one ("teller"): fails
    /// there too when that is the fault asked for.
    pub(super) fn fail_again(there: &str) {
        if std::env::var(FAULT).is_ok_and(|fault| fault == there) {
            // SAFETY: none: the second fault.
            println!("{}", unsafe { std::ptr::read_volatile(std::hint::black_box(2) as *const u8) });
        }
    }

    /// Draws a text that isn't there while Windows itself calls the window (as for a paint): WM_CREATE always comes that way.
    fn fail_while_windows_calls() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DefWindowProcW, HWND_MESSAGE, RegisterClassExW, WM_CREATE, WNDCLASSEXW};
        unsafe extern "system" fn failing_proc(hwnd: windows_sys::Win32::Foundation::HWND, message: u32, wparam: usize, lparam: isize) -> isize {
            if message == WM_CREATE {
                // SAFETY: none: the fault itself. One letter, said to be where an empty `Vec<u16>` points.
                unsafe {
                    let text = std::slice::from_raw_parts(std::hint::black_box(2) as *const u16, 1);
                    let dc = windows_sys::Win32::Graphics::Gdi::CreateCompatibleDC(null_mut());
                    crate::window::draw_text(dc, text, &mut std::mem::zeroed(), 0);
                }
            }
            // SAFETY: the message as it came.
            unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
        }
        let class = crate::win::wide("OxidianFaultTest");
        // SAFETY: a message-only window (never on a screen) of a class of our own.
        unsafe {
            let wc = WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: Some(failing_proc), hInstance: GetModuleHandleW(null()), lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
            RegisterClassExW(&wc);
            CreateWindowExW(0, class.as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), wc.hInstance, null());
        }
    }

    /// Runs `child` with `fault` from a copy named as a setup file is; returns (how it ended, its report, its stderr).
    fn failing(fault: &str) -> (std::process::ExitStatus, String, String) {
        let folder = std::env::temp_dir().join(format!("oxidian-setup-fault-{fault}-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let exe = folder.join("Oxidian setup ~SECRETcode12.exe");
        std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let mut child = std::process::Command::new(&exe)
            .args(["--exact", "fault_report::tests::child", "--nocapture"])
            .env(FAULT, fault)
            .env(FOLDER, &folder)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let began = std::time::Instant::now();
        while child.try_wait().unwrap().is_none() {
            if began.elapsed() > Duration::from_secs(30) {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("{fault}: still there after 30 seconds");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let run = child.wait_with_output().unwrap();
        let report = std::fs::read_to_string(folder.join(FILE)).unwrap_or_default();
        // RECOVER: a virus scanner may still hold the program that just ended; a leftover is no fault of setup's.
        let _ = std::fs::remove_dir_all(&folder);
        (run.status, report, String::from_utf8_lossy(&run.stderr).into_owned())
    }

    /// Every way to fail leaves a report that names the place, and the person is told; nothing private is in it.
    #[test]
    fn a_fault_is_told_and_its_report_holds_nothing_private() {
        for (fault, what) in [("panic", "panic at src"), ("read", "access violation reading at address 0x2"), ("paint", "access violation reading at address 0x2")] {
            let (status, report, said) = failing(fault);
            assert!(!status.success(), "{fault}: premise: it failed");
            assert!(report.contains(&format!("What: {what}")), "{fault}: {report:?}, said {said:?}");
            assert!(report.contains("  setup+0x"), "{fault}: names a place in setup: {report}");
            assert!(said.contains("Setup stopped because of a fault") && said.contains(FILE), "{fault}: {said}");
            for private in [PRIVATE, "SECRETcode12", "~"] {
                assert!(!report.contains(private), "{fault}: {private:?} is in {report}");
            }
        }
    }

    /// A fault that somebody handles is no end of setup, and nothing is said about it.
    #[test]
    fn a_fault_that_is_handled_changes_nothing() {
        let (status, report, said) = failing("handled");
        assert!(status.success() && report.is_empty() && !said.contains("Setup stopped"), "{status}: {report:?}, said {said:?}");
    }

    /// A fault while a fault is being reported ends the program, on either thread: nobody waits for themselves.
    #[test]
    fn a_fault_while_reporting_ends_setup() {
        for fault in ["twice", "teller"] {
            let (status, report, said) = failing(fault);
            assert!(!status.success(), "{fault}: it ended by its fault: {status}");
            assert!(report.is_empty() && !said.contains("Setup stopped"), "{fault}: premise: it failed again before it could tell: {report:?}, said {said:?}");
        }
    }

    /// Setup called an address that is nowhere (0): the report still names the calls that led there.
    #[test]
    fn a_call_to_nowhere_is_reported_with_its_callers() {
        let mut calls = [0; CALLS];
        calls[1] = text as *const () as usize;
        assert!(text(&Fault { what: "x".into(), calls }).contains("  setup+0x"));
    }

    /// A report that can't be written doesn't keep the fault from being told.
    #[test]
    fn without_a_report_the_person_hears_what_failed() {
        let fault = Fault { what: "panic at src/x.rs:1".into(), calls: [0; CALLS] };
        assert!(words(&fault, None).contains("panic at src/x.rs:1"));
        assert!(!words(&fault, Some(Path::new("report.txt"))).contains("panic at src/x.rs:1"));
    }
}
