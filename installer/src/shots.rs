/*
    ──────────────────────────────
             Screenshots
    ──────────────────────────────
    Only in a build with the `screenshots` feature (`cargo build --release --features screenshots`), never
    in the shipped one. Two ways to picture the window:

    `oxidian-setup.exe --screenshots <dir>`: shows every screen with sample words, in the light and the dark
    look at 100% and some at 150%, and saves each as `setup-ui-<look>-<scale>-<nn>-<screen>.png`. No flow
    runs: nothing is downloaded, written or launched.

    `OXIDIAN_SETUP_SHOTS=<dir>` on a real run (with OXIDIAN_SETUP_SANDBOX and OXIDIAN_SETUP_DRY_RUN, against
    a local server): saves each screen the run reaches as `setup-ui-run-<nn>-<screen>.png` once it has
    settled, then presses its primary button, so the run goes through to the end by itself.

    → NOTE: a capture is the window as Windows composes it (PrintWindow with PW_RENDERFULLCONTENT), title
      bar included. At a forced 150% only the window's own content is scaled; its title bar stays at the
      monitor's scale.
*/

use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, HGDIOBJ, ReleaseDC,
    SelectObject,
};
use windows_sys::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BM_CLICK, DestroyWindow, DispatchMessageW, GetWindowRect, KillTimer, MSG, PM_REMOVE, PW_RENDERFULLCONTENT, PeekMessageW, SendMessageW, SetTimer,
    TranslateMessage,
};

use crate::join_choices::Mode;
use crate::screens::{FolderRow, FoldersForm, NamesForm, Screen};
use crate::ui::{Finished, Offer, Step, StepState};
use crate::window::{self, Update};

/** The autopilot's timer on the window (window.rs uses 1). */
const TIMER_SHOT: usize = 77;
/** How long a screen must stay before the autopilot captures it. */
const SETTLE_MS: u32 = 700;

/** @description Runs `--screenshots <dir>` when it was given. @returns the exit code, or None to run setup */
pub fn run_from_args() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let at = args.iter().position(|arg| arg == "--screenshots")?;
    let dir = PathBuf::from(args.get(at + 1)?);
    Some(match sample_all(&dir) {
        Ok(count) => {
            eprintln!("[oxidian-setup] saved {count} screenshots in {}", dir.display());
            0
        }
        Err(e) => {
            eprintln!("[oxidian-setup] screenshots failed: {e}");
            1
        }
    })
}

/// Every screen with sample words, in each look; returns how many files were saved.
fn sample_all(dir: &Path) -> std::io::Result<usize> {
    std::fs::create_dir_all(dir)?;
    let mut saved = 0;
    for (dark, dpi, all) in [(false, 96, true), (true, 96, true), (false, 144, false)] {
        let (hwnd, progress) = window::open_for_screenshots(dark, dpi);
        let look = if dark { "dark" } else { "light" };
        let scale = dpi * 100 / 96;
        for (index, (name, updates, step_text)) in samples().into_iter().enumerate() {
            if !all && !["welcome", "working", "done", "names", "folders", "folders-paged", "welcome-ticked", "done-plugins-on"].contains(&name) {
                continue;
            }
            if let Some((text, fraction)) = step_text {
                progress.open_cancel();
                progress.update(text, fraction);
            }
            for update in updates {
                window::apply(update);
            }
            pump_for(Duration::from_millis(450));
            capture(hwnd, &dir.join(format!("setup-ui-{look}-{scale}-{:02}-{name}.png", index + 1)))?;
            saved += 1;
        }
        // SAFETY: our own window; its WM_QUIT is drained by the next pump.
        unsafe { DestroyWindow(hwnd) };
        pump_for(Duration::from_millis(50));
    }
    Ok(saved)
}

/// The sample screens, each as the updates that lead to it and the running step's words.
#[allow(clippy::type_complexity)]
fn samples() -> Vec<(&'static str, Vec<Update>, Option<(&'static str, Option<f64>)>)> {
    let server = "https://sync.example.com";
    let offer = Offer {
        server: server.into(),
        vault: "Family Home".into(),
        who: "Arthur invited you to the Obsidian vault \u{ab}Family Home\u{bb}.".into(),
        folder: PathBuf::from(r"C:\Users\Basia\Documents\Family Home"),
        plain: String::new(),
        trust: false,
        more: true,
    };
    let ticked = Offer { trust: true, ..offer.clone() };
    let finished = Finished { vault: "Family Home".into(), folder: offer.folder.clone(), unlisted: None, old_obsidian: None, plugins_on: false, trust_failed: None, answers_lost: None };
    let plugins_on = Finished { plugins_on: true, ..finished.clone() };
    let trust_failed = Finished { trust_failed: Some("Obsidian's settings aren't in a shape setup knows, so it left them alone.".into()), ..finished.clone() };
    let names = NamesForm { vault: "Family Home".into(), ask_person: true, person: "Basia".into(), device: "BASIA-LAPTOP".into(), missing: false, more: true };
    let missing = NamesForm { person: String::new(), missing: true, ..names.clone() };
    let device = NamesForm { ask_person: false, person: String::new(), more: false, ..names.clone() };
    let row = |name: &str, files: u64, bytes: u64, mode: Mode| FolderRow { name: name.into(), files, bytes, mode };
    let folders = FoldersForm {
        vault: "Family Home".into(),
        rows: vec![row("Archive", 1204, 3_400_000_000, Mode::Skip), row("Journal", 312, 0, Mode::Keep), row("Photos", 86, 412_000_000, Mode::Demand), row("Recipes", 41, 2_100_000, Mode::Keep)],
        quiet_days: 7,
        page: 0,
    };
    let many = FoldersForm { rows: (1..=11).map(|i| row(&format!("Project {i:02}"), i * 3, i << 20, Mode::Keep)).collect(), ..folders.clone() };
    let kept_old = Finished {
        old_obsidian: Some("Setup couldn't update this computer's Obsidian 1.7.6 to the newest, 1.15.1 (Couldn't download Obsidian: GitHub answered 503), so the vault opens in the one it has.".into()),
        ..finished.clone()
    };
    vec![
        ("checking", vec![Update::Show { ask: 0, screen: Screen::Checking { server: server.into() } }], None),
        ("welcome", vec![Update::Show { ask: 1, screen: Screen::Welcome(offer) }], None),
        (
            "working",
            vec![Update::Step(Step::Link, StepState::Done), Update::Step(Step::Vault, StepState::Done), Update::Step(Step::Obsidian, StepState::Running)],
            Some(("Downloading Obsidian: 41 of 98 MB", Some(0.42))),
        ),
        ("close-obsidian", vec![Update::Show { ask: 2, screen: Screen::CloseObsidian { closing: crate::screens::CloseState::Asked, updating: false } }], None),
        ("done", vec![Update::Show { ask: 3, screen: Screen::Done(finished) }], None),
        (
            "error",
            vec![Update::Show { ask: 4, screen: Screen::Failed { message: "This link has been used or has expired. Join links work once.\n\nAsk the person who sent it to make a new one.".into() } }],
            None,
        ),
        ("ask-link", vec![Update::Show { ask: 5, screen: Screen::AskLink { again: true } }], None),
        (
            "working-update",
            vec![Update::Step(Step::Link, StepState::Done), Update::Step(Step::Vault, StepState::Done), Update::Step(Step::Obsidian, StepState::Updating)],
            Some(("Obsidian 1.7.6 is older than the newest, 1.15.1. Downloading it: 141 of 324 MB", Some(0.44))),
        ),
        ("close-obsidian-update", vec![Update::Show { ask: 6, screen: Screen::CloseObsidian { closing: crate::screens::CloseState::Closing, updating: true } }], None),
        ("close-obsidian-did-not-close", vec![Update::Show { ask: 8, screen: Screen::CloseObsidian { closing: crate::screens::CloseState::DidNotClose, updating: false } }], None),
        (
            "working-updated",
            vec![Update::Step(Step::Obsidian, StepState::Updated), Update::Step(Step::List, StepState::Running)],
            Some(("Writing the vault into C:\\Users\\Basia\\Documents\\Family Home", None)),
        ),
        ("done-old-obsidian", vec![Update::Show { ask: 7, screen: Screen::Done(kept_old) }], None),
        ("welcome-ticked", vec![Update::Show { ask: 9, screen: Screen::Welcome(ticked) }], None),
        ("names", vec![Update::Show { ask: 10, screen: Screen::Names(names) }], None),
        ("names-missing", vec![Update::Show { ask: 11, screen: Screen::Names(missing) }], None),
        ("names-device", vec![Update::Show { ask: 12, screen: Screen::Names(device) }], None),
        ("folders", vec![Update::Show { ask: 13, screen: Screen::Folders(folders) }], None),
        ("folders-paged", vec![Update::Show { ask: 14, screen: Screen::Folders(many) }], None),
        ("done-plugins-on", vec![Update::Show { ask: 15, screen: Screen::Done(plugins_on) }], None),
        ("done-trust-failed", vec![Update::Show { ask: 16, screen: Screen::Done(trust_failed) }], None),
    ]
}

/// Handles the window's messages for `time` (paints, timers), without blocking.
fn pump_for(time: Duration) {
    let until = Instant::now() + time;
    let mut message: MSG = unsafe { std::mem::zeroed() };
    while Instant::now() < until {
        // SAFETY: a standard non-blocking message loop.
        unsafe {
            while PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/** The autopilot's file counter. */
static SHOT: AtomicU32 = AtomicU32::new(0);

/**
 * @description Called by the window after each new screen: with OXIDIAN_SETUP_SHOTS set, captures it once
 *   it has stayed for `SETTLE_MS`, then presses its primary button.
 */
pub fn screen_shown(hwnd: HWND) {
    if std::env::var_os("OXIDIAN_SETUP_SHOTS").is_some() {
        // SAFETY: a timer on our own window; a newer screen restarts it.
        unsafe { SetTimer(hwnd, TIMER_SHOT, SETTLE_MS, Some(autopilot)) };
    }
}

unsafe extern "system" fn autopilot(hwnd: HWND, _message: u32, _id: usize, _time: u32) {
    unsafe { KillTimer(hwnd, TIMER_SHOT) };
    let Some(dir) = std::env::var_os("OXIDIAN_SETUP_SHOTS") else { return };
    let Some((kind, primary)) = window::showing() else { return };
    let path = Path::new(&dir).join(format!("setup-ui-run-{:02}-{kind}.png", SHOT.fetch_add(1, Ordering::Relaxed) + 1));
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|()| capture(hwnd, &path)) {
        eprintln!("[oxidian-setup] couldn't save {}: {e}", path.display());
    }
    if let Some(button) = primary {
        // SAFETY: our own button, pressed as a click would.
        unsafe { SendMessageW(button, BM_CLICK, 0, 0) };
    }
}

/// Saves the window as Windows composes it (title bar included, shadow excluded) as a PNG.
fn capture(hwnd: HWND, path: &Path) -> std::io::Result<()> {
    let mut window = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    let mut frame = window;
    // SAFETY: reads of our own window's rectangles into correctly sized structs.
    unsafe {
        GetWindowRect(hwnd, &mut window);
        if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS as u32, &mut frame as *mut RECT as *mut _, size_of::<RECT>() as u32) < 0 {
            frame = window;
        }
    }
    let (width, height) = (window.right - window.left, window.bottom - window.top);
    let mut pixels = vec![0u8; (width * height * 4) as usize];
    // SAFETY: a bitmap of our own, the window printed into it, read back as top-down 32-bit pixels into a
    // buffer of exactly that size, then every object freed.
    unsafe {
        let screen = GetDC(null_mut());
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let old = SelectObject(memory, bitmap as HGDIOBJ);
        PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT as PRINT_WINDOW_FLAGS);
        SelectObject(memory, old);
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..std::mem::zeroed() };
        GetDIBits(memory, bitmap, 0, height as u32, pixels.as_mut_ptr() as *mut _, &mut info, DIB_RGB_COLORS);
        DeleteObject(bitmap as HGDIOBJ);
        DeleteDC(memory);
        ReleaseDC(null_mut(), screen);
    }

    // Crop to the visible frame and turn BGRA into opaque RGBA.
    let (x0, y0) = (frame.left - window.left, frame.top - window.top);
    let (w, h) = (frame.right - frame.left, frame.bottom - frame.top);
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in y0..y0 + h {
        for x in x0..x0 + w {
            let at = ((y * width + x) * 4) as usize;
            rgba.extend_from_slice(&[pixels[at + 2], pixels[at + 1], pixels[at], 255]);
        }
    }
    let file = std::io::BufWriter::new(std::fs::File::create(path)?);
    let mut encoder = png::Encoder::new(file, w as u32, h as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().and_then(|mut writer| writer.write_image_data(&rgba)).map_err(std::io::Error::other)
}
