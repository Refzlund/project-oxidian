/*
    ──────────────────────────────
             Screenshots
    ──────────────────────────────
    Only in a build with the `screenshots` feature (`cargo build --release --features screenshots`), never
    in the shipped one. Two ways to picture the window:

    `oxidian-setup.exe --screenshots <dir>`: shows every screen with sample words, in the light and the dark
    look at 100% and some at 150%, on a desktop nobody sees, and saves each as
    `setup-ui-<look>-<scale>-<nn>-<screen>.png`. No flow
    runs: nothing is downloaded, written or launched. The folder question is also shot with its mode menu
    open (`folders-menu`): the menu's own window laid over the setup window's, on a transparent ground.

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

use crate::folder_tree::FolderTree;
use crate::join_choices::{Folder, Mode, VaultFile};
use crate::screens::{FoldersForm, NamesForm, Screen};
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
    // On a desktop of its own, which nobody sees: no window or menu shows up over what the person is doing, and
    // PrintWindow still gets every pixel. On failure the windows show (without taking the focus) as before.
    {
        use windows_sys::Win32::System::StationsAndDesktops::{CreateDesktopW, SetThreadDesktop};
        const GENERIC_ALL: u32 = 0x1000_0000;
        let name = crate::win::wide(format!("oxidian-setup-shots-{}", std::process::id()));
        // SAFETY: a desktop of our own, for this thread, which has no window yet; it goes when the program ends.
        let moved = unsafe {
            let desktop = CreateDesktopW(name.as_ptr(), std::ptr::null(), std::ptr::null(), 0, GENERIC_ALL, std::ptr::null());
            !desktop.is_null() && SetThreadDesktop(desktop) != 0
        };
        if !moved {
            eprintln!("[oxidian-setup] no desktop of its own for the screenshots: the windows show on this one");
        }
    }
    let mut saved = 0;
    for (dark, dpi, all) in [(false, 96, true), (true, 96, true), (false, 144, false), (true, 144, false)] {
        let (hwnd, progress) = window::open_for_screenshots(dark, dpi);
        let look = if dark { "dark" } else { "light" };
        let scale = dpi * 100 / 96;
        for (index, (name, updates, step_text)) in samples().into_iter().enumerate() {
            if !all && !["welcome", "working", "done", "names", "folders", "folders-menu", "folders-many", "welcome-ticked", "done-plugins-on", "joined-files", "done-joined-partial"].contains(&name) {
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
            let path = dir.join(format!("setup-ui-{look}-{scale}-{:02}-{name}.png", index + 1));
            if name == "folders-menu" {
                let result = std::rc::Rc::new(std::cell::RefCell::new(Ok(())));
                let shot = result.clone();
                window::with_menu_open(move |popup| *shot.borrow_mut() = capture_with(hwnd, popup, &path));
                result.replace(Ok(()))?;
            } else {
                capture(hwnd, &path)?;
            }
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
        outdated: false,
        folder: PathBuf::from(r"C:\Users\Basia\Documents\Family Home"),
        plain: String::new(),
        trust: false,
        more: true,
    };
    let ticked = Offer { trust: true, ..offer.clone() };
    let finished = Finished { vault: "Family Home".into(), folder: offer.folder.clone(), unlisted: None, old_obsidian: None, plugins_on: false, trust_failed: None, answers_lost: None, synced: None };
    let plugins_on = Finished { plugins_on: true, ..finished.clone() };
    let trust_failed = Finished { trust_failed: Some("Obsidian's settings aren't in a shape setup knows, so it left them alone.".into()), ..finished.clone() };
    let names = NamesForm { vault: "Family Home".into(), ask_person: true, person: "Basia".into(), device: "BASIA-LAPTOP".into(), missing: false, more: true };
    let missing = NamesForm { person: String::new(), missing: true, ..names.clone() };
    let device = NamesForm { ask_person: false, person: String::new(), more: false, ..names.clone() };
    let folders = FoldersForm { vault: "Family Home".into(), tree: sample_tree(), quiet_days: 7 };
    let many_folders: Vec<Folder> = (1..=30).map(|i| Folder { path: format!("Project {i:02}"), files: i * 3, bytes: i << 20, more: false }).collect();
    let mut many_tree = FolderTree::new(&many_folders);
    many_tree.selected = 17;
    many_tree.scroll_to_selected(crate::screens::TREE_ROWS_MAX);
    let many = FoldersForm { tree: many_tree, ..folders.clone() };
    let synced = |files_here: u64, invalid_names: usize, left_in_place: u64, clock_skew_ms: Option<i64>| crate::ui::Synced { files_total: Some(5678), files_here, invalid_names, left_in_place, notes_only: false, clock_skew_ms };
    let joined_all = Finished { plugins_on: true, synced: Some(synced(5678, 0, 0, None)), ..finished.clone() };
    let joined_partial = Finished { synced: Some(synced(5000, 12, 3, Some(-7 * 60_000))), ..finished.clone() };
    let joined_notes_only = Finished { synced: Some(crate::ui::Synced { files_total: Some(1040), files_here: 1040, notes_only: true, ..synced(0, 0, 0, None) }), ..finished.clone() };
    let joined_unticked = Finished { synced: Some(synced(5678, 0, 0, None)), ..finished.clone() };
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
        ("folders", vec![Update::Show { ask: 13, screen: Screen::Folders(folders.clone()) }], None),
        ("folders-many", vec![Update::Show { ask: 14, screen: Screen::Folders(many) }], None),
        ("done-plugins-on", vec![Update::Show { ask: 15, screen: Screen::Done(plugins_on) }], None),
        ("done-trust-failed", vec![Update::Show { ask: 16, screen: Screen::Done(trust_failed) }], None),
        ("folders-menu", vec![Update::Show { ask: 17, screen: Screen::Folders(folders) }], None),
        // Setup joins the vault itself: six steps, the claim, then the files (Cancel reads Skip), and the finishes.
        (
            "joined-join",
            vec![
                Update::Plan { vault: "Family Home".into(), steps: Step::ALL.to_vec() },
                Update::Step(Step::Link, StepState::Done),
                Update::Step(Step::Vault, StepState::Done),
                Update::Step(Step::Obsidian, StepState::Skipped),
                Update::Step(Step::Files, StepState::Waiting),
                Update::Step(Step::List, StepState::Waiting),
                Update::Step(Step::Join, StepState::Running),
            ],
            Some(("Adding this computer to the vault", None)),
        ),
        (
            "joined-files",
            vec![
                Update::Plan { vault: "Family Home".into(), steps: Step::ALL.to_vec() },
                Update::Step(Step::Link, StepState::Done),
                Update::Step(Step::Vault, StepState::Done),
                Update::Step(Step::Obsidian, StepState::Skipped),
                Update::Step(Step::Join, StepState::Done),
                Update::Step(Step::List, StepState::Waiting),
                Update::Step(Step::Files, StepState::Running),
            ],
            Some(("1,234 of 5,678 files \u{b7} 120 MB of 3.4 GB", Some(0.12))),
        ),
        ("done-joined-all", vec![Update::Show { ask: 18, screen: Screen::Done(joined_all) }], None),
        ("done-joined-partial", vec![Update::Show { ask: 19, screen: Screen::Done(joined_partial) }], None),
        ("done-joined-unticked", vec![Update::Show { ask: 20, screen: Screen::Done(joined_unticked) }], None),
        ("done-joined-notes-only", vec![Update::Show { ask: 21, screen: Screen::Done(joined_notes_only) }], None),
    ]
}

/// A vault's folders three levels deep and a file of its own, some open, in every mode (chosen here and followed),
/// a subfolder selected.
fn sample_tree() -> FolderTree {
    let folder = |path: &str, files: u64, bytes: u64| Folder { path: path.into(), files, bytes, more: false };
    let files = [VaultFile { path: "Photos/Trips/Lisbon/tickets.pdf".into(), size: 240_000 }, VaultFile { path: "Reading list.pdf".into(), size: 2_100_000 }];
    let mut tree = FolderTree::with_files(&[
        folder("Archive", 1204, 3_400_000_000),
        folder("Archive/2019", 402, 1_100_000_000),
        folder("Journal", 312, 0),
        folder("Journal/2024", 120, 0),
        folder("Journal/2025", 96, 0),
        folder("Photos", 86, 412_000_000),
        folder("Photos/Trips", 52, 380_000_000),
        folder("Photos/Trips/Lisbon", 21, 160_000_000),
        folder("Photos/Trips/Kyoto with a rather long name that cannot fit on its row", 31, 220_000_000),
        // Its subfolders were cut by the server's cap: the row says so.
        Folder { more: true, ..folder("Work", 17, 900_000) },
    ], &files);
    let at = |tree: &FolderTree, path: &str| (0..tree.len()).find(|&i| tree.node(i).path == path).expect("a sample folder");
    for (path, mode) in [("Archive", Mode::Skip), ("Photos", Mode::Demand), ("Photos/Trips/Lisbon", Mode::Keep), ("Reading list.pdf", Mode::Demand)] {
        let index = at(&tree, path);
        tree.choose(index, mode);
    }
    // Journal stays closed, so every row (Work's "more folders inside" too) fits without scrolling.
    for path in ["Photos", "Photos/Trips"] {
        let index = at(&tree, path);
        tree.set_open(index, true);
    }
    tree.selected = at(&tree, "Photos/Trips/Lisbon");
    tree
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
    let (frame, rgba) = grab(hwnd);
    save(path, frame.right - frame.left, frame.bottom - frame.top, &rgba)
}

/// Saves the window with an open menu (`popup`, its own window) laid over it where it shows, on a transparent
/// ground wherever neither is.
fn capture_with(hwnd: HWND, popup: HWND, path: &Path) -> std::io::Result<()> {
    let (window, below) = grab(hwnd);
    let (menu, above) = grab(popup);
    let all = RECT { left: window.left.min(menu.left), top: window.top.min(menu.top), right: window.right.max(menu.right), bottom: window.bottom.max(menu.bottom) };
    let (width, height) = (all.right - all.left, all.bottom - all.top);
    let mut rgba = vec![0u8; (width * height * 4) as usize];
    for (frame, pixels) in [(window, &below), (menu, &above)] {
        let row = ((frame.right - frame.left) * 4) as usize;
        for y in 0..frame.bottom - frame.top {
            let to = (((frame.top - all.top + y) * width + frame.left - all.left) * 4) as usize;
            rgba[to..to + row].copy_from_slice(&pixels[y as usize * row..(y as usize + 1) * row]);
        }
    }
    save(path, width, height, &rgba)
}

/// A window as Windows composes it: its visible frame on screen, and its pixels as opaque RGBA.
fn grab(hwnd: HWND) -> (RECT, Vec<u8>) {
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
    (frame, rgba)
}

/// Writes `width` × `height` RGBA pixels as a PNG.
fn save(path: &Path, width: i32, height: i32, rgba: &[u8]) -> std::io::Result<()> {
    let file = std::io::BufWriter::new(std::fs::File::create(path)?);
    let mut encoder = png::Encoder::new(file, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().and_then(|mut writer| writer.write_image_data(rgba)).map_err(std::io::Error::other)
}
