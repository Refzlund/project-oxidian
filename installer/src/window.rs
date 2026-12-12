/*
    ──────────────────────────────
           The setup window
    ──────────────────────────────
    One small window for the whole setup: the flow (main.rs) runs on its own thread and talks to it
    through `Shell`, the window's side of the `Ui` trait. Each screen comes from screens.rs; this file only
    turns it into Windows controls, paints the shapes, and turns clicks and keys back into answers.

    → NOTE (why hand-written Win32): the program must stay a small, single file that runs on any Windows
      10/11 with nothing installed first (its C runtime is linked in: .cargo/config.toml). egui/eframe
      draws through OpenGL, which a virtual machine or a remote desktop session often lacks, and adds ~3 MB;
      Slint adds a runtime and licence terms; WebView2 isn't on every Windows 10. Real Win32 controls
      (owner-drawn for the look) give Tab order, Enter/Esc, focus rings and screen-reader names from
      Windows itself.
    → KEY: one thread owns the window (this one, the program's first); `Shell` posts screens to it with
      PostMessageW and waits on a channel for the person's answer. Every answer carries the number of the
      question it answers, so a double click can't answer the next question too.
    → GOTCHA: window state lives in a thread-local RefCell, and many Win32 calls send messages straight
      back into `window_proc` (creating, destroying, focusing, resizing a control). So no borrow is ever
      held across such a call: work out what to do under the borrow, drop it, then call Windows.
    → GOTCHA: only steps that may be cut short honour Cancel (`Progress::open_cancel` / `close_cancel`); while one that
      mustn't (Obsidian's own installer, writing the vault) runs, Cancel and the close box do nothing.
*/

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CAPTION_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BeginPaint, BitBlt, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, CreateCompatibleBitmap, CreateCompatibleDC, CreateFontW,
    CreateSolidBrush, DEFAULT_CHARSET, DIB_RGB_COLORS, DT_CALCRECT, DT_CENTER, DT_EDITCONTROL, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DT_WORDBREAK, DeleteDC,
    DeleteObject, DrawTextW, EndPaint, FF_SWISS, GetMonitorInfoW, GetSysColor, HBRUSH, HDC, HFONT, HGDIOBJ, InvalidateRect, MONITOR_DEFAULTTONEAREST, MONITORINFO,
    MonitorFromPoint, OUT_DEFAULT_PRECIS, PAINTSTRUCT, RDW_ALLCHILDREN, RDW_ERASE, RDW_INVALIDATE, RedrawWindow, SRCCOPY, SelectObject, SetBkColor, SetBkMode,
    SetDIBitsToDevice, SetTextColor, TRANSPARENT, VARIABLE_PITCH,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemServices::{SS_EDITCONTROL, SS_ENDELLIPSIS, SS_LEFT, SS_NOPREFIX, SS_PATHELLIPSIS};
use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows_sys::Win32::UI::Controls::{
    DRAWITEMSTRUCT, EM_SETMARGINS, ICC_STANDARD_CLASSES, INITCOMMONCONTROLSEX, InitCommonControlsEx, LoadIconWithScaleDown, ODS_DISABLED, ODS_FOCUS,
    ODS_NOFOCUSRECT, ODS_SELECTED, SetWindowTheme, WM_MOUSELEAVE,
};
use windows_sys::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow, GetSystemMetricsForDpi};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetFocus, IsWindowEnabled, SetFocus, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent, VK_ESCAPE, VK_RETURN};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BM_CLICK, BS_OWNERDRAW, CW_USEDEFAULT, CreateWindowExW, DI_NORMAL, DefWindowProcW, DestroyIcon, DestroyWindow, DispatchMessageW, DrawIconEx, ES_AUTOVSCROLL,
    ES_MULTILINE, ES_READONLY, GetClientRect, GetCursorPos, GetMessageW, GetParent, GetWindowRect, HICON, IDCANCEL, IDOK, IsDialogMessageW,
    IsWindowVisible, KillTimer, MSG, PostMessageW, PostQuitMessage, RegisterClassExW, SM_CXICON, SM_CXSMICON, SPI_GETHIGHCONTRAST, SWP_NOACTIVATE,
    SWP_NOZORDER, SendMessageW, SetTimer, SetWindowPos, SetWindowTextW, ShowWindow, SystemParametersInfoW, TranslateMessage, WM_APP,
    WM_CLOSE, WM_COMMAND, WM_CTLCOLORSTATIC, WM_DESTROY, WM_DPICHANGED, WM_DRAWITEM, WM_ERASEBKGND, WM_KEYDOWN, WM_MOUSEMOVE, WM_NCDESTROY,
    WM_PAINT, WM_SETFONT, WM_SETICON, WM_SETTINGCHANGE, WM_SYSCOLORCHANGE, WM_TIMER, WNDCLASSEXW, WS_CAPTION, WS_CHILD, WS_CLIPCHILDREN, WS_MINIMIZEBOX,
    WS_OVERLAPPED, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE, WS_VSCROLL,
};

use crate::failure::{Failure, Result};
use crate::paint::{Canvas, Palette, Rect, Rgb, blend};
use crate::screens::{self, Action, Decision, Fit, Font, Ink, Label, Measure, Screen, Shape, Stripe, Surface, View};
use crate::ui::{Choice, CloseAnswer, Finished, Offer, Progress, Step, StepState, Ui};
use crate::win::wide;

const TITLE: &str = "Oxidian setup";
const CLASS: &str = "OxidianSetupWindow";
/** The resource id of Oxidian's icon (build.rs embeds it). */
const ICON: u16 = 1;
/** "The inbox has updates": a wake-up with no payload; the updates themselves wait in `Inbox`. */
const WM_UPDATE: u32 = WM_APP + 1;

/** Updates from the flow's thread, in order, until the window takes them. */
type Inbox = Arc<Mutex<VecDeque<Update>>>;
/** Animates the spinner and the bar, and follows the running step's progress. */
const TIMER_TICK: usize = 1;
/** Controls are numbered from here, in creation order (labels, then buttons in Tab order). */
const FIRST_ID: usize = 100;

/** What the flow's thread tells the window. */
pub enum Update {
    /** Show a screen. `ask`: the question's number (0 for a screen that asks nothing). */
    Show { ask: u32, screen: Screen },
    Step(Step, StepState),
    /** The close question moves on (Close Obsidian was chosen, or it didn't close): show that, and take answers again. */
    Closing(screens::CloseState),
    /** The flow ended with this exit code: close the window. */
    Finished(i32),
}

/** The person's answer to question `ask`. */
struct Reply {
    ask: u32,
    action: Action,
    /** The folder picked with Change…. */
    folder: Option<PathBuf>,
}

/*
    ──────────────────────────────
         The flow's side: Shell
    ──────────────────────────────
*/

/** How waiting for an answer ended. */
enum Waited {
    Answer(Reply),
    TimedOut,
    /** The window is gone: treated as Cancel. */
    Gone,
}

/** The window as the flow sees it: `Ui`, answered by posting screens and waiting for replies. */
struct Shell {
    /** The window (an HWND, which isn't Send as a raw pointer). */
    hwnd: isize,
    inbox: Inbox,
    replies: Mutex<Receiver<Reply>>,
    progress: Arc<Progress>,
    /** The last question's number. */
    asked: AtomicU32,
    /** The "close Obsidian" question's number while it is showing, else 0. */
    close_ask: AtomicU32,
    /** The last answer to it was Close Obsidian: the next look shows "Closing Obsidian…". */
    closing: AtomicBool,
}

impl Shell {
    fn post(&self, update: Update) {
        self.inbox.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push_back(update);
        // RECOVER: posting fails only once the window is gone, and then nothing reads the inbox any more.
        // SAFETY: a payload-free message to our own window.
        unsafe { PostMessageW(self.hwnd as HWND, WM_UPDATE, 0, 0) };
    }

    /// Shows `screen` as a new question; returns its number.
    fn show_question(&self, screen: Screen) -> u32 {
        let ask = self.asked.fetch_add(1, Ordering::Relaxed) + 1;
        self.post(Update::Show { ask, screen });
        ask
    }

    /// The answer to question `ask` (older answers are dropped), or why there is none.
    fn wait(&self, ask: u32, timeout: Option<Duration>) -> Waited {
        let replies = self.replies.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let deadline = timeout.map(|timeout| Instant::now() + timeout);
        loop {
            let reply = match deadline {
                None => replies.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some(deadline) => replies.recv_timeout(deadline.saturating_duration_since(Instant::now())),
            };
            match reply {
                Ok(reply) if reply.ask == ask => return Waited::Answer(reply),
                Ok(_) => continue,
                Err(RecvTimeoutError::Timeout) => return Waited::TimedOut,
                Err(RecvTimeoutError::Disconnected) => return Waited::Gone,
            }
        }
    }

    /// Asks `screen` and waits for the answer: None when the window is gone.
    fn ask(&self, screen: Screen) -> Option<Reply> {
        let ask = self.show_question(screen);
        match self.wait(ask, None) {
            Waited::Answer(reply) => Some(reply),
            Waited::TimedOut | Waited::Gone => None,
        }
    }
}

impl Ui for Shell {
    fn link_text(&self, again: bool) -> Result<String> {
        match self.ask(Screen::AskLink { again }) {
            Some(Reply { action: Action::Continue, .. }) => Ok(crate::win::clipboard_text().unwrap_or_default()),
            _ => Err(Failure::Cancelled),
        }
    }

    fn checking(&self, server: &str) {
        self.post(Update::Show { ask: 0, screen: Screen::Checking { server: server.to_string() } });
    }

    fn welcome(&self, offer: &Offer) -> Choice {
        match self.ask(Screen::Welcome(offer.clone())) {
            Some(Reply { action: Action::SetUp, .. }) => Choice::SetUp,
            Some(Reply { action: Action::Change, folder: Some(folder), .. }) => Choice::Elsewhere(folder),
            _ => Choice::Cancel,
        }
    }

    fn step(&self, step: Step, state: StepState) {
        self.close_ask.store(0, Ordering::Relaxed);
        self.post(Update::Step(step, state));
    }

    fn progress(&self) -> &Progress {
        &self.progress
    }

    fn obsidian_is_open(&self, updating: bool, wait: Duration) -> CloseAnswer {
        let mut ask = self.close_ask.load(Ordering::Relaxed);
        if ask == 0 {
            // A new close screen: a Close Obsidian chosen on an earlier one says nothing about this one.
            self.closing.store(false, Ordering::Relaxed);
            ask = self.show_question(Screen::CloseObsidian { closing: screens::CloseState::Asked, updating });
            self.close_ask.store(ask, Ordering::Relaxed);
        } else if self.closing.swap(false, Ordering::Relaxed) {
            self.post(Update::Closing(screens::CloseState::Closing));
        }
        match self.wait(ask, Some(wait)) {
            Waited::Answer(Reply { action: Action::CloseObsidian, .. }) => {
                self.closing.store(true, Ordering::Relaxed);
                CloseAnswer::CloseIt
            }
            Waited::Answer(_) | Waited::Gone => CloseAnswer::Cancel,
            Waited::TimedOut => CloseAnswer::Waited,
        }
    }

    fn obsidian_did_not_close(&self) {
        self.post(Update::Closing(screens::CloseState::DidNotClose));
    }

    fn note(&self, text: &str) {
        eprintln!("[oxidian-setup] {text}");
        self.progress.update(text, None);
    }

    fn owner(&self) -> isize {
        self.hwnd
    }

    fn done(&self, finished: &Finished) -> bool {
        matches!(self.ask(Screen::Done(finished.clone())), Some(Reply { action: Action::Open, .. }))
    }

    fn failed(&self, message: &str) {
        self.ask(Screen::Failed { message: message.to_string() });
    }
}

/**
 * @description Shows the setup window and runs `work` (the flow) on its own thread, talking to the window
 *   through the `Ui` it is given. Returns `work`'s exit code once the window has closed (2 when the person
 *   closed it while nothing was in progress).
 */
pub fn run(work: impl FnOnce(&dyn Ui) -> i32 + Send + 'static) -> i32 {
    let (replies_tx, replies_rx) = channel();
    let progress = Arc::new(Progress::default());
    let inbox = Inbox::default();
    let hwnd = open(replies_tx, inbox.clone(), progress.clone(), None);

    let shell = Shell { hwnd: hwnd as isize, inbox, replies: Mutex::new(replies_rx), progress, asked: AtomicU32::new(0), close_ask: AtomicU32::new(0), closing: AtomicBool::new(false) };
    std::thread::spawn(move || {
        // A panic has already been shown by the panic hook (and ends a release build at once).
        let code = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&shell))).unwrap_or(1);
        shell.post(Update::Finished(code));
    });

    pump();
    with(|state| state.exit).flatten().unwrap_or(2)
}

/** @description Runs the window's message loop until it closes, with Tab, Enter and Esc handled. */
pub fn pump() {
    let mut message: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: a standard message loop over a zeroed MSG.
    while unsafe { GetMessageW(&mut message, null_mut(), 0, 0) } > 0 {
        let Some(main) = with(|state| state.hwnd) else { break };
        if message.message == WM_KEYDOWN && (message.hwnd == main || unsafe { GetParent(message.hwnd) } == main) {
            let key = message.wParam as u16;
            if key == VK_RETURN || key == VK_ESCAPE {
                // Bit 30: the key was already down. A held key acts once, on its first press: a long Enter on
                // one screen must not also answer the next.
                if message.lParam & (1 << 30) == 0 {
                    press_key(main, key == VK_RETURN);
                }
                continue;
            }
        }
        // SAFETY: plain calls with the message just read.
        unsafe {
            if IsDialogMessageW(main, &message) != 0 {
                continue;
            }
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

/*
    ──────────────────────────────
        The window's side: State
    ──────────────────────────────
*/

/** What a control is, for colouring, drawing and clicking it. */
enum Control {
    Label { hwnd: HWND, ink: Ink, surface: Surface, live: bool },
    Button { hwnd: HWND, action: Action, label: String, primary: bool, surface: Surface },
}

impl Control {
    fn hwnd(&self) -> HWND {
        match self {
            Control::Label { hwnd, .. } | Control::Button { hwnd, .. } => *hwnd,
        }
    }
}

/** The look in use: colours, and whether the title bar is dark. */
#[derive(Clone)]
struct Theme {
    palette: Palette,
    dark: bool,
}

/** Everything the window knows, owned by its thread. */
struct State {
    hwnd: HWND,
    /** The monitor's DPI (96 = 100%). */
    dpi: u32,
    /** A theme forced for screenshots (true = dark), instead of the person's. */
    forced_dark: Option<bool>,
    /** The DPI was forced for screenshots: a monitor's DPI change doesn't apply. */
    forced_dpi: bool,
    theme: Theme,
    fonts: Vec<(Font, HFONT)>,
    /** Background brushes for the controls, one per colour (WM_CTLCOLORSTATIC returns them). */
    brushes: Vec<(Rgb, HBRUSH)>,
    /** Oxidian's icon at the logo's size. */
    logo: HICON,
    screen: Option<Screen>,
    /** The number of the question on screen (0: none), and whether it was answered already. */
    ask: u32,
    answered: bool,
    /** The vault's name (from the first question), for the steps' heading. */
    vault: String,
    steps: [StepState; 4],
    view: View,
    controls: Vec<Control>,
    /** The progress text shown now (its version), and whether Cancel is shown enabled. */
    shown_text: u32,
    shown_cancellable: Option<bool>,
    /** The folder picker is open: the window waits for it. */
    picking: bool,
    started: Instant,
    progress: Arc<Progress>,
    replies: Sender<Reply>,
    inbox: Inbox,
    /** The exit code, once the flow (or the person) has ended setup. */
    exit: Option<i32>,
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
    /** The button under the mouse (drawn lighter). */
    static HOVER: Cell<isize> = const { Cell::new(0) };
}

/// Runs `f` on the window's state; None when there is none, or it is borrowed further up this thread's
/// stack (a message sent back into the window while `f`'s caller holds it: see the header's GOTCHA).
fn with<R>(f: impl FnOnce(&mut State) -> R) -> Option<R> {
    STATE.with(|cell| cell.try_borrow_mut().ok().and_then(|mut state| state.as_mut().map(f)))
}

impl State {
    fn scale(&self) -> f32 {
        self.dpi as f32 / 96.0
    }

    fn px(&self, dip: f32) -> i32 {
        (dip * self.scale()).round() as i32
    }

    fn font(&self, font: Font) -> HFONT {
        self.fonts.iter().find(|(f, _)| *f == font).map_or(null_mut(), |(_, handle)| *handle)
    }

    fn surface(&self, surface: Surface) -> Rgb {
        let palette = &self.theme.palette;
        match surface {
            Surface::Window => palette.window,
            Surface::Card => palette.card,
            Surface::Tint => palette.tint,
            Surface::Danger => palette.danger_tint,
            Surface::Footer => palette.footer,
        }
    }

    fn ink(&self, ink: Ink) -> Rgb {
        let palette = &self.theme.palette;
        match ink {
            Ink::Text => palette.text,
            Ink::Muted => palette.muted,
            Ink::Accent => palette.accent_text,
            Ink::Danger => palette.danger,
        }
    }

    fn brush(&mut self, color: Rgb) -> HBRUSH {
        if let Some((_, brush)) = self.brushes.iter().find(|(c, _)| *c == color) {
            return *brush;
        }
        // SAFETY: a plain GDI object, deleted in `drop_gdi`.
        let brush = unsafe { CreateSolidBrush(colorref(color)) };
        self.brushes.push((color, brush));
        brush
    }

    fn control(&self, hwnd: HWND) -> Option<&Control> {
        self.controls.iter().find(|control| control.hwnd() == hwnd)
    }

    fn button(&self, action: Action) -> Option<HWND> {
        self.controls.iter().find_map(|control| match control {
            Control::Button { hwnd, action: a, .. } if *a == action => Some(*hwnd),
            _ => None,
        })
    }

    /// Frees the fonts, brushes and logo (before replacing them, and when the window closes).
    fn drop_gdi(&mut self) {
        // SAFETY: each handle was created by this window and is no longer selected anywhere.
        unsafe {
            for (_, font) in self.fonts.drain(..) {
                DeleteObject(font as HGDIOBJ);
            }
            for (_, brush) in self.brushes.drain(..) {
                DeleteObject(brush as HGDIOBJ);
            }
            if !self.logo.is_null() {
                DestroyIcon(self.logo);
                self.logo = null_mut();
            }
        }
    }

    /// Makes the fonts and the logo for the current DPI.
    fn make_gdi(&mut self) {
        self.drop_gdi();
        let dpi = self.dpi;
        self.fonts = Font::ALL.into_iter().map(|font| (font, create_font(font, dpi))).collect();
        self.logo = load_icon(self.px(48.0));
    }
}

fn colorref(color: Rgb) -> u32 {
    ((color & 0xFF) << 16) | (color & 0xFF00) | ((color >> 16) & 0xFF)
}

/// Segoe UI (Windows' own UI font on 10 and 11) at `font`'s size for `dpi`.
fn create_font(font: Font, dpi: u32) -> HFONT {
    let height = -((font.size() * dpi as f32 / 96.0).round() as i32);
    let weight = if font.semibold() { 600 } else { 400 };
    let face = wide("Segoe UI");
    // SAFETY: a plain GDI call with a NUL-terminated face name; deleted in `drop_gdi`.
    unsafe {
        CreateFontW(height, 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET as u32, OUT_DEFAULT_PRECIS as u32, CLIP_DEFAULT_PRECIS as u32, CLEARTYPE_QUALITY as u32, (VARIABLE_PITCH | FF_SWISS) as u32, face.as_ptr())
    }
}

/// Oxidian's icon at `size` pixels, scaled down from its largest image (crisp at any DPI); null when missing.
fn load_icon(size: i32) -> HICON {
    let mut icon: HICON = null_mut();
    // SAFETY: the resource is ours (build.rs); MAKEINTRESOURCE is the id as a pointer.
    let hr = unsafe { LoadIconWithScaleDown(GetModuleHandleW(null()), ICON as usize as *const u16, size, size, &mut icon) };
    if hr < 0 { null_mut() } else { icon }
}

/** Measures text with the window's fonts. */
struct GdiMeasure<'a> {
    fonts: &'a [(Font, HFONT)],
}

impl Measure for GdiMeasure<'_> {
    fn size(&self, text: &str, font: Font, wrap: Option<i32>) -> (i32, i32) {
        let handle = self.fonts.iter().find(|(f, _)| *f == font).map_or(null_mut(), |(_, handle)| *handle);
        let text: Vec<u16> = text.encode_utf16().collect();
        let mut rect = RECT { left: 0, top: 0, right: wrap.unwrap_or(0), bottom: 0 };
        let flags = DT_CALCRECT | DT_NOPREFIX | if wrap.is_some() { DT_WORDBREAK | DT_EDITCONTROL } else { DT_SINGLELINE };
        // SAFETY: a memory DC of our own, with our font selected for the measurement only.
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            let old = SelectObject(dc, handle as HGDIOBJ);
            DrawTextW(dc, text.as_ptr(), text.len() as i32, &mut rect, flags);
            SelectObject(dc, old);
            DeleteDC(dc);
        }
        (rect.right, rect.bottom)
    }
}

/// The person's look: their high-contrast colours, else light or dark as set for apps.
fn system_theme(forced_dark: Option<bool>) -> Theme {
    if forced_dark.is_none() {
        let mut contrast = HIGHCONTRASTW { cbSize: size_of::<HIGHCONTRASTW>() as u32, dwFlags: 0, lpszDefaultScheme: null_mut() };
        // SAFETY: `contrast` is sized as Windows expects.
        let read = unsafe { SystemParametersInfoW(SPI_GETHIGHCONTRAST, contrast.cbSize, &mut contrast as *mut _ as *mut _, 0) } != 0;
        if read && contrast.dwFlags & HCF_HIGHCONTRASTON != 0 {
            // GetSysColor answers COLORREF (0x00BBGGRR); the palette holds 0xRRGGBB.
            let system = |index| colorref(unsafe { GetSysColor(index) });
            use windows_sys::Win32::Graphics::Gdi::{COLOR_GRAYTEXT, COLOR_HIGHLIGHT, COLOR_HIGHLIGHTTEXT, COLOR_WINDOW, COLOR_WINDOWTEXT};
            let palette = Palette::high_contrast(system(COLOR_WINDOW), system(COLOR_WINDOWTEXT), system(COLOR_GRAYTEXT), system(COLOR_HIGHLIGHT), system(COLOR_HIGHLIGHTTEXT));
            let dark = luminance(palette.window) < 0.5;
            return Theme { palette, dark };
        }
    }
    let dark = forced_dark.unwrap_or_else(crate::win::apps_use_dark_theme);
    Theme { palette: if dark { Palette::dark() } else { Palette::light() }, dark }
}

fn luminance(color: Rgb) -> f32 {
    let channel = |shift: u32| ((color >> shift) & 0xFF) as f32 / 255.0;
    0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
}

/// Whether a WM_SETTINGCHANGE is about the look: light/dark ("ImmersiveColorSet") or high contrast.
fn theme_changed(wparam: WPARAM, lparam: LPARAM) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::SPI_SETHIGHCONTRAST;
    if wparam as u32 == SPI_SETHIGHCONTRAST {
        return true;
    }
    if lparam == 0 {
        return false;
    }
    let expected: Vec<u16> = "ImmersiveColorSet\0".encode_utf16().collect();
    // SAFETY: WM_SETTINGCHANGE's lparam, when set, is a NUL-terminated string. `all` stops at the first
    // unit that differs, so nothing past the string's NUL (which differs from any letter) is read.
    expected.iter().enumerate().all(|(i, unit)| unsafe { *(lparam as *const u16).add(i) } == *unit)
}

/// Dark title bar in the dark look, and the title bar in the window's own colour on Windows 11.
fn apply_title_bar(hwnd: HWND, theme: &Theme) {
    let dark: i32 = theme.dark.into();
    let caption = colorref(theme.palette.window);
    // SAFETY: plain attribute writes with correctly sized values.
    unsafe {
        // RECOVER: both are looks only. Windows 10 before 20H1 knows neither (the title bar stays light), and
        // Windows 10 has no caption colour at all.
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &dark as *const i32 as *const _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR as u32, &caption as *const u32 as *const _, 4);
    }
}

/**
 * @description Creates the window (hidden until its first screen arrives) and its state on this thread.
 * @param forced - a theme (true = dark) and DPI for screenshots, instead of the person's
 */
fn open(replies: Sender<Reply>, inbox: Inbox, progress: Arc<Progress>, forced: Option<(bool, u32)>) -> HWND {
    let instance = unsafe { GetModuleHandleW(null()) };
    let class = wide(CLASS);
    // SAFETY: registering and creating our own window class; every pointer outlives the calls.
    let hwnd = unsafe {
        let controls = INITCOMMONCONTROLSEX { dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32, dwICC: ICC_STANDARD_CLASSES };
        InitCommonControlsEx(&controls);
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hCursor: windows_sys::Win32::UI::WindowsAndMessaging::LoadCursorW(null_mut(), windows_sys::Win32::UI::WindowsAndMessaging::IDC_ARROW),
            lpszClassName: class.as_ptr(),
            ..std::mem::zeroed()
        };
        RegisterClassExW(&wc);
        // Created where the mouse is, so it opens on the monitor the person is looking at.
        let mut cursor = POINT { x: 0, y: 0 };
        GetCursorPos(&mut cursor);
        let work = work_area(cursor);
        CreateWindowExW(
            0,
            class.as_ptr(),
            wide(TITLE).as_ptr(),
            WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN,
            if work.right > work.left { work.left + 40 } else { CW_USEDEFAULT },
            if work.right > work.left { work.top + 40 } else { CW_USEDEFAULT },
            200,
            200,
            null_mut(),
            null_mut(),
            instance,
            null(),
        )
    };
    assert!(!hwnd.is_null(), "Windows couldn't create the setup window");

    let forced_dark = forced.map(|(dark, _)| dark);
    let dpi = forced.map_or_else(|| unsafe { GetDpiForWindow(hwnd) }.max(96), |(_, dpi)| dpi);
    let theme = system_theme(forced_dark);
    apply_title_bar(hwnd, &theme);
    let mut state = State {
        hwnd,
        dpi,
        forced_dark,
        forced_dpi: forced.is_some(),
        theme,
        fonts: Vec::new(),
        brushes: Vec::new(),
        logo: null_mut(),
        screen: None,
        ask: 0,
        answered: false,
        vault: String::new(),
        steps: [StepState::Done, StepState::Waiting, StepState::Waiting, StepState::Waiting],
        view: View { labels: Vec::new(), buttons: Vec::new(), shapes: Vec::new(), primary: None, escape: None, height: 0 },
        controls: Vec::new(),
        shown_text: u32::MAX,
        shown_cancellable: None,
        picking: false,
        started: Instant::now(),
        progress,
        replies,
        inbox,
        exit: None,
    };
    state.make_gdi();
    STATE.with(|cell| *cell.borrow_mut() = Some(state));
    set_window_icons(hwnd);
    // SAFETY: a timer on our own window, killed in WM_DESTROY.
    unsafe { SetTimer(hwnd, TIMER_TICK, 33, None) };
    hwnd
}

/// The work area of the monitor holding `point`.
fn work_area(point: POINT) -> RECT {
    let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = size_of::<MONITORINFO>() as u32;
    // SAFETY: `info` is sized as Windows expects.
    unsafe { GetMonitorInfoW(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST), &mut info) };
    info.rcWork
}

/// The title bar's and taskbar's icons, at the sizes Windows uses for this DPI.
fn set_window_icons(hwnd: HWND) {
    let dpi = with(|state| state.dpi).unwrap_or(96);
    // SAFETY: icons of our own handed to our window; WM_SETICON hands back the ones they replace (ours too,
    // from an earlier DPI), which nothing uses any more.
    unsafe {
        for (kind, metric) in [(0, SM_CXSMICON), (1, SM_CXICON)] {
            let icon = load_icon(GetSystemMetricsForDpi(metric, dpi));
            let replaced = SendMessageW(hwnd, WM_SETICON, kind, icon as LPARAM) as HICON;
            if !replaced.is_null() {
                DestroyIcon(replaced);
            }
        }
    }
}

/*
    ──────────────────────────────
           Screens and controls
    ──────────────────────────────
*/

/** @description Applies an update from the flow (or, for screenshots, from shots.rs). */
pub fn apply(update: Update) {
    let Some(hwnd) = with(|state| state.hwnd) else { return };
    let rebuild = with(|state| match update {
        Update::Show { ask, screen } => {
            if let Screen::Welcome(offer) = &screen {
                state.vault = offer.vault.clone();
            }
            (state.ask, state.answered) = (ask, false);
            state.screen = Some(screen);
            true
        }
        Update::Step(step, step_state) => {
            let index = Step::ALL.iter().position(|s| *s == step).expect("every step is listed");
            state.steps[index] = step_state;
            let cancelling = matches!(state.screen, Some(Screen::Working { cancelling: true, .. }));
            state.screen = Some(Screen::Working { vault: state.vault.clone(), steps: state.steps, cancelling });
            state.ask = 0;
            true
        }
        Update::Closing(closing) => {
            state.answered = false;
            let updating = matches!(state.screen, Some(Screen::CloseObsidian { updating: true, .. }));
            state.screen = Some(Screen::CloseObsidian { closing, updating });
            true
        }
        Update::Finished(code) => {
            state.exit = Some(code);
            false
        }
    });
    match rebuild {
        Some(true) => rebuild_controls(hwnd),
        // SAFETY: our own window; WM_DESTROY ends the message loop.
        Some(false) => unsafe {
            DestroyWindow(hwnd);
        },
        None => {}
    }
}

/// Replaces the controls with the current screen's, resizes and shows the window, and focuses the primary button.
fn rebuild_controls(hwnd: HWND) {
    let Some((old, view)) = with(|state| {
        let screen = state.screen.clone()?;
        let view = screens::layout(&screen, state.scale(), &GdiMeasure { fonts: &state.fonts });
        state.view = view.clone();
        state.shown_text = u32::MAX;
        state.shown_cancellable = None;
        Some((std::mem::take(&mut state.controls), view))
    })
    .flatten() else {
        return;
    };

    for control in old {
        // SAFETY: our own child controls.
        unsafe { DestroyWindow(control.hwnd()) };
    }
    let (controls, focus) = create_controls(hwnd, &view);
    let (dpi, width) = with(|state| {
        state.controls = controls;
        (state.dpi, state.px(screens::WIDTH))
    })
    .unwrap_or((96, 560));

    fit_window(hwnd, width, view.height, dpi);
    // SAFETY: our own window and controls.
    unsafe {
        RedrawWindow(hwnd, null(), null_mut(), RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
        if IsWindowVisible(hwnd) == 0 {
            show_first_time(hwnd);
        }
        SetFocus(focus);
    }
    tick(hwnd);
    #[cfg(feature = "screenshots")]
    crate::shots::screen_shown(hwnd);
}

/**
 * @description Creates `view`'s labels and buttons in `parent` (buttons last, in Tab order), with their fonts.
 * @returns the controls, and what takes the keyboard focus: the primary button, or `parent` itself on a
 *   screen without one (see `screens::initial_focus`), so Enter there can never reach Cancel
 */
fn create_controls(parent: HWND, view: &View) -> (Vec<Control>, HWND) {
    let mut controls = Vec::new();
    for label in &view.labels {
        let id = FIRST_ID + controls.len();
        controls.push(Control::Label { hwnd: create_label(parent, label, id), ink: label.ink, surface: label.surface, live: label.live });
    }
    for button in &view.buttons {
        let id = FIRST_ID + controls.len();
        let child = create_child(parent, "BUTTON", &button.label, WS_TABSTOP | BS_OWNERDRAW as u32, button.rect, id);
        // SAFETY: a subclass of our own button, removed when it is destroyed.
        unsafe { SetWindowSubclass(child, Some(button_proc), 1, 0) };
        controls.push(Control::Button { hwnd: child, action: button.action, label: button.label.clone(), primary: button.primary, surface: button.surface });
    }

    let fonts: Vec<(HWND, HFONT)> = with(|state| {
        let fonts = view.labels.iter().map(|l| l.font).chain(view.buttons.iter().map(|_| Font::Button)).map(|font| state.font(font)).collect::<Vec<_>>();
        controls.iter().map(Control::hwnd).zip(fonts).collect()
    })
    .unwrap_or_default();
    for (child, font) in fonts {
        // SAFETY: our own controls and fonts (the fonts outlive them: replaced only after a rebuild).
        unsafe { SendMessageW(child, WM_SETFONT, font as WPARAM, 0) };
    }
    let focus = screens::initial_focus(view).and_then(|action| {
        controls.iter().find_map(|control| match control {
            Control::Button { hwnd, action: a, .. } if *a == action => Some(*hwnd),
            _ => None,
        })
    });
    (controls, focus.unwrap_or(parent))
}

/// Shows the window in front: the person just started setup and is waiting for it.
#[cfg(not(feature = "screenshots"))]
unsafe fn show_first_time(hwnd: HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_SHOW, SetForegroundWindow};
    // SAFETY: our own window.
    unsafe {
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);
    }
}

/// Shows the window without taking the foreground: screenshots are taken while someone else may be using
/// this desktop, and PrintWindow captures a window that isn't in front.
#[cfg(feature = "screenshots")]
unsafe fn show_first_time(hwnd: HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE;
    // SAFETY: our own window.
    unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
}

/// Sizes the window to a `width` × `height` client area, centred on its monitor the first time.
fn fit_window(hwnd: HWND, width: i32, height: i32, dpi: u32) {
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: reads and moves our own window.
    unsafe {
        GetClientRect(hwnd, &mut client);
        if client.right == width && client.bottom == height {
            return;
        }
        let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
        let mut outer = RECT { left: 0, top: 0, right: width, bottom: height };
        AdjustWindowRectExForDpi(&mut outer, style, 0, 0, dpi);
        let (outer_width, outer_height) = (outer.right - outer.left, outer.bottom - outer.top);
        let mut now = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        GetWindowRect(hwnd, &mut now);
        let (x, y) = if IsWindowVisible(hwnd) == 0 {
            let work = work_area(POINT { x: now.left, y: now.top });
            (work.left + (work.right - work.left - outer_width) / 2, work.top + ((work.bottom - work.top - outer_height) / 2).max(0))
        } else {
            (now.left, now.top)
        };
        SetWindowPos(hwnd, null_mut(), x, y, outer_width, outer_height, SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

/// A static control for `label` (an edit box when it is selectable).
fn create_label(parent: HWND, label: &Label, id: usize) -> HWND {
    if label.selectable {
        // An edit box needs \r\n for its line breaks; it scrolls when the text is taller than the box.
        let text = label.text.replace("\r\n", "\n").replace('\n', "\r\n");
        let child = create_child(parent, "EDIT", &text, WS_TABSTOP | if label.scrolls { WS_VSCROLL } else { 0 } | (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32, label.rect, id);
        // SAFETY: our own edit control.
        unsafe { SendMessageW(child, EM_SETMARGINS, 3, 0) };
        // The scroll bar in the dark look too (Windows' own dark scroll bars, as Explorer uses).
        if with(|state| state.theme.dark).unwrap_or(false) {
            let theme = wide("DarkMode_Explorer");
            // RECOVER: looks only; an older Windows keeps a light scroll bar.
            unsafe { SetWindowTheme(child, theme.as_ptr(), null()) };
        }
        return child;
    }
    let fit = match label.fit {
        Fit::Wrap => SS_EDITCONTROL,
        Fit::Path => SS_PATHELLIPSIS,
        Fit::End => SS_ENDELLIPSIS,
    };
    // SS_NOPREFIX: a name with "&" in it is shown as typed, not as a keyboard shortcut.
    create_child(parent, "STATIC", &label.text, SS_LEFT | SS_NOPREFIX | fit, label.rect, id)
}

fn create_child(parent: HWND, class: &str, text: &str, style: u32, rect: Rect, id: usize) -> HWND {
    let (class, text) = (wide(class), wide(text));
    // SAFETY: a child of our own window; the strings outlive the call.
    unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            text.as_ptr(),
            WS_CHILD | WS_VISIBLE | style,
            rect.left,
            rect.top,
            rect.width(),
            rect.height(),
            parent,
            id as _,
            GetModuleHandleW(null()),
            null(),
        )
    }
}

/// Follows the running step: its text, whether Cancel is allowed; and moves the spinner and bar on.
fn tick(hwnd: HWND) {
    let Some((text, enable, animated)) = with(|state| {
        let (version, text) = state.progress.text();
        let live = state.controls.iter().find_map(|control| match control {
            Control::Label { hwnd, live: true, .. } => Some(*hwnd),
            _ => None,
        });
        let text = (live.is_some() && version != state.shown_text).then(|| {
            state.shown_text = version;
            (live.expect("checked"), text)
        });

        let working = matches!(state.screen, Some(Screen::Working { cancelling: false, .. }));
        let cancellable = !working || state.progress.cancellable();
        let enable = (state.shown_cancellable != Some(cancellable)).then(|| {
            state.shown_cancellable = Some(cancellable);
            (state.button(Action::Cancel), cancellable)
        });
        let animated: Vec<Rect> = state
            .view
            .shapes
            .iter()
            .filter_map(|shape| match shape {
                Shape::Bar(rect) => Some(*rect),
                Shape::Mark { rect, state } if state.is_running() => Some(*rect),
                _ => None,
            })
            .collect();
        (text, enable, animated)
    }) else {
        return;
    };

    // SAFETY: our own window and controls.
    unsafe {
        if let Some((label, text)) = text {
            SetWindowTextW(label, wide(crate::ui::shown(&text)).as_ptr());
        }
        if let Some((Some(cancel), enabled)) = enable {
            EnableWindow(cancel, enabled.into());
        }
        for rect in animated {
            let rect = RECT { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            InvalidateRect(hwnd, &rect, 0);
        }
    }
}

/*
    ──────────────────────────────
             Clicks and keys
    ──────────────────────────────
*/

/// Enter presses the focused button, else the screen's primary one; Esc does what the close box does.
fn press_key(hwnd: HWND, enter: bool) {
    if !enter {
        if let Some(Some(escape)) = with(|state| state.view.escape) {
            act(hwnd, escape);
        }
        return;
    }
    let focus = unsafe { GetFocus() };
    let target = with(|state| match state.control(focus) {
        Some(Control::Button { .. }) => Some(focus),
        _ => state.view.primary.and_then(|action| state.button(action)),
    })
    .flatten();
    if let Some(button) = target {
        // SAFETY: our own button; BM_CLICK presses it as a click would (nothing when disabled).
        unsafe {
            if IsWindowEnabled(button) != 0 {
                SendMessageW(button, BM_CLICK, 0, 0);
            }
        }
    }
}

/** What a click leads to, decided under the state's borrow and carried out after it. */
enum Outcome {
    Nothing,
    Reply(Reply),
    Pick { ask: u32, start: PathBuf, vault: String },
    Rebuild,
    Close,
}

/// Carries out `action` on the current screen.
fn act(hwnd: HWND, action: Action) {
    let outcome = with(|state| {
        if state.picking || state.exit.is_some() {
            return Outcome::Nothing;
        }
        let Some(screen) = &mut state.screen else { return Outcome::Nothing };
        match screens::decide(screen, state.ask != 0, state.answered, state.progress.cancellable(), action) {
            Decision::Nothing => Outcome::Nothing,
            // Nothing has been written yet: the flow's thread is only waiting for the server, so it can go.
            Decision::Abandon => {
                state.exit = Some(2);
                Outcome::Close
            }
            // `request_cancel` decides again atomically: the step may have become uncancellable meanwhile.
            Decision::RequestCancel => match screen {
                Screen::Working { cancelling, .. } if state.progress.request_cancel() => {
                    *cancelling = true;
                    Outcome::Rebuild
                }
                _ => Outcome::Nothing,
            },
            Decision::Pick => match screen {
                Screen::Welcome(offer) => {
                    state.picking = true;
                    let start = offer.folder.parent().map_or_else(|| offer.folder.clone(), Path::to_path_buf);
                    Outcome::Pick { ask: state.ask, start, vault: offer.vault.clone() }
                }
                _ => Outcome::Nothing,
            },
            Decision::Answer => {
                state.answered = true;
                Outcome::Reply(Reply { ask: state.ask, action, folder: None })
            }
        }
    })
    .unwrap_or(Outcome::Nothing);

    match outcome {
        Outcome::Nothing => {}
        Outcome::Reply(reply) => send(reply),
        Outcome::Rebuild => rebuild_controls(hwnd),
        // SAFETY: our own window.
        Outcome::Close => unsafe {
            DestroyWindow(hwnd);
        },
        Outcome::Pick { ask, start, vault } => {
            let picked = pick_folder(hwnd, &start, &vault);
            let answer = with(|state| {
                state.picking = false;
                let current = state.ask == ask && !state.answered;
                if current && picked.is_some() {
                    state.answered = true;
                }
                current
            });
            if let (Some(true), Some(folder)) = (answer, picked) {
                send(Reply { ask, action: Action::Change, folder: Some(folder) });
            }
        }
    }
}

fn send(reply: Reply) {
    if let Some(replies) = with(|state| state.replies.clone()) {
        // RECOVER: a send fails only when the flow has ended, and then nothing waits for the answer.
        let _ = replies.send(reply);
    }
}

/** The setup window as the folder picker's owner, so the picker is modal to it. */
struct Owner(HWND);

impl raw_window_handle::HasWindowHandle for Owner {
    fn window_handle(&self) -> std::result::Result<raw_window_handle::WindowHandle<'_>, raw_window_handle::HandleError> {
        let handle = std::num::NonZeroIsize::new(self.0 as isize).ok_or(raw_window_handle::HandleError::Unavailable)?;
        let raw = raw_window_handle::RawWindowHandle::Win32(raw_window_handle::Win32WindowHandle::new(handle));
        // SAFETY: the window outlives the (modal) picker that borrows it.
        Ok(unsafe { raw_window_handle::WindowHandle::borrow_raw(raw) })
    }
}

impl raw_window_handle::HasDisplayHandle for Owner {
    fn display_handle(&self) -> std::result::Result<raw_window_handle::DisplayHandle<'_>, raw_window_handle::HandleError> {
        Ok(raw_window_handle::DisplayHandle::windows())
    }
}

/// Windows' folder picker, opening at `start`; None when cancelled.
fn pick_folder(owner: HWND, start: &Path, vault: &str) -> Option<PathBuf> {
    rfd::FileDialog::new().set_title(format!("Choose where the vault \u{ab}{vault}\u{bb} goes")).set_directory(start).set_parent(&Owner(owner)).pick_folder()
}

/*
    ──────────────────────────────
                Painting
    ──────────────────────────────
*/

/// Paints the panels, marks, bar and logo of the damaged area into one buffer, then onto the window.
fn paint(hwnd: HWND) {
    let mut ps: PAINTSTRUCT = unsafe { std::mem::zeroed() };
    // SAFETY: BeginPaint/EndPaint pair on our own window; every GDI object made here is freed here.
    let dc = unsafe { BeginPaint(hwnd, &mut ps) };
    let area = Rect { left: ps.rcPaint.left, top: ps.rcPaint.top, right: ps.rcPaint.right, bottom: ps.rcPaint.bottom };
    with(|state| {
        if area.width() <= 0 || area.height() <= 0 {
            return;
        }
        let mut canvas = Canvas::new(area.width(), area.height(), state.theme.palette.window);
        let marquee_only = matches!(state.screen, Some(Screen::Checking { .. }));
        let fraction = if marquee_only { None } else { state.progress.fraction() };
        for shape in &state.view.shapes {
            draw_shape(&mut canvas, shape, area, &state.theme.palette, state.scale(), state.started.elapsed().as_secs_f32(), fraction);
        }
        let logo = state.view.shapes.iter().find_map(|shape| if let Shape::Logo(rect) = shape { Some(*rect) } else { None });
        unsafe {
            let memory = CreateCompatibleDC(dc);
            let bitmap = CreateCompatibleBitmap(dc, area.width(), area.height());
            let old = SelectObject(memory, bitmap as HGDIOBJ);
            blit(memory, &canvas, 0, 0);
            if let Some(logo) = logo.filter(|_| !state.logo.is_null()) {
                DrawIconEx(memory, logo.left - area.left, logo.top - area.top, state.logo, logo.width(), logo.height(), 0, null_mut(), DI_NORMAL);
            }
            BitBlt(dc, area.left, area.top, area.width(), area.height(), memory, 0, 0, SRCCOPY);
            SelectObject(memory, old);
            DeleteObject(bitmap as HGDIOBJ);
            DeleteDC(memory);
        }
    });
    unsafe { EndPaint(hwnd, &ps) };
}

/// Copies `canvas` onto `dc` at (x, y).
unsafe fn blit(dc: HDC, canvas: &Canvas, x: i32, y: i32) {
    let mut info: BITMAPINFO = unsafe { std::mem::zeroed() };
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: canvas.width,
        // Negative: the rows run top to bottom, as the canvas stores them.
        biHeight: -canvas.height,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB,
        ..unsafe { std::mem::zeroed() }
    };
    // SAFETY: the canvas holds width × height 32-bit pixels, as `info` says.
    unsafe {
        SetDIBitsToDevice(dc, x, y, canvas.width as u32, canvas.height as u32, 0, 0, 0, canvas.height as u32, canvas.pixels.as_ptr() as *const _, &info, DIB_RGB_COLORS);
    }
}

/// Draws one shape, shifted so `area`'s corner is the canvas's (0, 0).
fn draw_shape(canvas: &mut Canvas, shape: &Shape, area: Rect, palette: &Palette, scale: f32, seconds: f32, fraction: Option<f64>) {
    let shift = |rect: Rect| Rect { left: rect.left - area.left, top: rect.top - area.top, right: rect.right - area.left, bottom: rect.bottom - area.top };
    let surface = |surface: Surface| match surface {
        Surface::Window => palette.window,
        Surface::Card => palette.card,
        Surface::Tint => palette.tint,
        Surface::Danger => palette.danger_tint,
        Surface::Footer => palette.footer,
    };
    match shape {
        Shape::Panel { rect, surface: kind, stripe } => {
            let rect = shift(*rect);
            let radius = 8.0 * scale;
            canvas.round_rect(rect, radius, surface(*kind));
            if let Some(stripe) = stripe {
                let color = if *stripe == Stripe::Accent { palette.accent } else { palette.danger };
                canvas.round_rect_within(rect, radius, color, Rect { right: rect.left + (4.0 * scale).round() as i32, ..rect });
            }
            if *kind == Surface::Card || palette.card == palette.window {
                canvas.round_rect_edge(rect, radius, scale.max(1.0).round(), palette.card_edge);
            }
        }
        Shape::Footer(rect) => {
            let rect = shift(*rect);
            canvas.fill(rect, palette.footer);
            canvas.fill(Rect { bottom: rect.top + scale.max(1.0).round() as i32, ..rect }, palette.footer_edge);
        }
        Shape::Logo(_) => {}
        Shape::Mark { rect, state } => {
            let rect = shift(*rect);
            let (cx, cy, radius) = (rect.left as f32 + rect.width() as f32 / 2.0, rect.top as f32 + rect.height() as f32 / 2.0, rect.width() as f32 / 2.0);
            let stroke = 2.0 * scale;
            match state {
                StepState::Waiting => canvas.ring(cx, cy, radius - stroke / 2.0, stroke * 0.75, palette.track),
                StepState::Running | StepState::Updating => {
                    canvas.ring(cx, cy, radius - stroke / 2.0, stroke, blend(palette.window, palette.accent, 0.25));
                    canvas.arc(cx, cy, radius - stroke / 2.0, stroke, seconds * std::f32::consts::TAU * 1.2, 1.6, palette.accent);
                }
                StepState::Done | StepState::Skipped | StepState::Updated => {
                    canvas.disc(cx, cy, radius, palette.accent);
                    let d = radius * 2.0;
                    let (x0, y0) = (cx - radius, cy - radius);
                    let points = [(0.29, 0.52), (0.44, 0.66), (0.71, 0.37)].map(|(x, y)| (x0 + x * d, y0 + y * d));
                    canvas.line(points[0], points[1], stroke * 0.9, palette.on_accent);
                    canvas.line(points[1], points[2], stroke * 0.9, palette.on_accent);
                }
            }
        }
        Shape::Bar(rect) => {
            let rect = shift(*rect);
            let radius = rect.height() as f32 / 2.0;
            canvas.round_rect(rect, radius, palette.track);
            match fraction {
                Some(fraction) => {
                    let width = ((rect.width() as f64 * fraction).round() as i32).max(rect.height()).min(rect.width());
                    if fraction > 0.0 {
                        canvas.round_rect(Rect { right: rect.left + width, ..rect }, radius, palette.accent);
                    }
                }
                None => {
                    // A stripe a third as wide as the track, sliding across it every 1.4 s.
                    let stripe = rect.width() / 3;
                    let travel = (rect.width() + stripe) as f32;
                    let left = rect.left - stripe + ((seconds / 1.4).fract() * travel) as i32;
                    let piece = Rect { left: left.max(rect.left), right: (left + stripe).min(rect.right), ..rect };
                    if piece.width() > 0 {
                        canvas.round_rect(piece, radius, palette.accent);
                    }
                }
            }
        }
    }
}

/// Draws an owner-drawn button: its fill (by kind and state), edge, focus ring and label.
fn draw_button(item: &DRAWITEMSTRUCT) {
    let Some(Some((label, primary, surface, palette, scale, font))) = with(|state| {
        let Some(Control::Button { label, primary, surface, .. }) = state.control(item.hwndItem) else { return None };
        Some((label.clone(), *primary, state.surface(*surface), state.theme.palette.clone(), state.scale(), state.font(Font::Button)))
    }) else {
        return;
    };
    let rect = Rect { left: 0, top: 0, right: item.rcItem.right - item.rcItem.left, bottom: item.rcItem.bottom - item.rcItem.top };
    let (pressed, focused, disabled) = (item.itemState & ODS_SELECTED != 0, item.itemState & ODS_FOCUS != 0 && item.itemState & ODS_NOFOCUSRECT == 0, item.itemState & ODS_DISABLED != 0);
    let hovered = HOVER.with(Cell::get) == item.hwndItem as isize;

    let (fill, edge, text) = match (primary, disabled) {
        (_, true) => (palette.disabled, None, palette.disabled_text),
        (true, false) => (if pressed { palette.accent_pressed } else if hovered { palette.accent_hover } else { palette.accent }, None, palette.on_accent),
        (false, false) => (if pressed { palette.button_pressed } else if hovered { palette.button_hover } else { palette.button }, Some(palette.button_edge), palette.text),
    };
    let mut canvas = Canvas::new(rect.width(), rect.height(), surface);
    let radius = 6.0 * scale;
    // The focus ring sits outside the button's face: 2 px, with a 1 px gap of the surface.
    let face = rect.inset((3.0 * scale).round() as i32);
    canvas.round_rect(face, radius, fill);
    if let Some(edge) = edge {
        canvas.round_rect_edge(face, radius, scale.max(1.0).round(), edge);
    }
    if focused {
        canvas.round_rect_edge(rect, radius + 3.0 * scale, (2.0 * scale).round(), palette.focus);
    }

    let label: Vec<u16> = label.encode_utf16().collect();
    let mut text_rect = item.rcItem;
    // SAFETY: drawing into the DC Windows handed us for this item, with our own font.
    unsafe {
        blit(item.hDC, &canvas, item.rcItem.left, item.rcItem.top);
        let old = SelectObject(item.hDC, font as HGDIOBJ);
        SetBkMode(item.hDC, TRANSPARENT as i32);
        SetTextColor(item.hDC, colorref(text));
        DrawTextW(item.hDC, label.as_ptr(), label.len() as i32, &mut text_rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
        SelectObject(item.hDC, old);
    }
}

/*
    ──────────────────────────────
            Window procedures
    ──────────────────────────────
*/

/// Tracks the mouse over a button, so it is drawn lighter while hovered.
unsafe extern "system" fn button_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
    match message {
        WM_MOUSEMOVE if HOVER.with(Cell::get) != hwnd as isize => {
            HOVER.with(|hover| hover.set(hwnd as isize));
            let mut track = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
            // SAFETY: our own button.
            unsafe {
                TrackMouseEvent(&mut track);
                InvalidateRect(hwnd, null(), 0);
            }
        }
        WM_MOUSELEAVE => {
            HOVER.with(|hover| hover.set(0));
            unsafe { InvalidateRect(hwnd, null(), 0) };
        }
        WM_NCDESTROY => {
            if HOVER.with(Cell::get) == hwnd as isize {
                HOVER.with(|hover| hover.set(0));
            }
            unsafe { RemoveWindowSubclass(hwnd, Some(button_proc), id) };
        }
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_UPDATE => {
            // Every waiting update, in order; the lock is never held while one is applied.
            while let Some(update) = with(|state| state.inbox.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pop_front()).flatten() {
                apply(update);
                if with(|state| state.exit.is_some()) != Some(false) {
                    break;
                }
            }
            0
        }
        // Only clicks (BN_CLICKED, 0): an edit box's or a button's other notifications carry its id too.
        WM_COMMAND if (wparam >> 16) & 0xFFFF != 0 => 0,
        WM_COMMAND => {
            let id = wparam & 0xFFFF;
            let action = match id as i32 {
                IDOK => with(|state| state.view.primary).flatten(),
                IDCANCEL => with(|state| state.view.escape).flatten(),
                _ => with(|state| match state.controls.get(id.wrapping_sub(FIRST_ID)) {
                    Some(Control::Button { action, .. }) => Some(*action),
                    _ => None,
                })
                .flatten(),
            };
            if let Some(action) = action {
                act(hwnd, action);
            }
            0
        }
        WM_CLOSE => {
            if let Some(Some(escape)) = with(|state| state.view.escape) {
                act(hwnd, escape);
            }
            0
        }
        WM_CTLCOLORSTATIC => {
            let colors = with(|state| {
                let (ink, surface) = match state.control(lparam as HWND) {
                    Some(Control::Label { ink, surface, .. }) => (*ink, *surface),
                    _ => (Ink::Text, Surface::Window),
                };
                let background = state.surface(surface);
                (state.ink(ink), background, state.brush(background))
            });
            match colors {
                Some((text, background, brush)) => {
                    let dc = wparam as HDC;
                    // SAFETY: the DC Windows handed us to colour this control.
                    unsafe {
                        SetTextColor(dc, colorref(text));
                        SetBkColor(dc, colorref(background));
                    }
                    brush as LRESULT
                }
                None => unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
            }
        }
        WM_DRAWITEM => {
            // SAFETY: WM_DRAWITEM's lparam is a DRAWITEMSTRUCT for the message's duration.
            draw_button(unsafe { &*(lparam as *const DRAWITEMSTRUCT) });
            1
        }
        WM_PAINT => {
            paint(hwnd);
            0
        }
        // Every pixel is painted in WM_PAINT; erasing first would only flicker.
        WM_ERASEBKGND => 1,
        WM_TIMER if wparam == TIMER_TICK => {
            tick(hwnd);
            0
        }
        WM_DPICHANGED => {
            with(|state| {
                if !state.forced_dpi {
                    state.dpi = (wparam & 0xFFFF) as u32;
                    state.make_gdi();
                }
            });
            // SAFETY: lparam is the RECT Windows suggests for the new DPI.
            let suggested = unsafe { &*(lparam as *const RECT) };
            unsafe { SetWindowPos(hwnd, null_mut(), suggested.left, suggested.top, suggested.right - suggested.left, suggested.bottom - suggested.top, SWP_NOZORDER | SWP_NOACTIVATE) };
            set_window_icons(hwnd);
            rebuild_controls(hwnd);
            0
        }
        WM_SETTINGCHANGE | WM_SYSCOLORCHANGE if message == WM_SYSCOLORCHANGE || theme_changed(wparam, lparam) => {
            let theme = with(|state| {
                state.theme = system_theme(state.forced_dark);
                for (_, brush) in state.brushes.drain(..) {
                    // SAFETY: our own brush, selected nowhere.
                    unsafe { DeleteObject(brush as HGDIOBJ) };
                }
                state.theme.clone()
            });
            if let Some(theme) = theme {
                apply_title_bar(hwnd, &theme);
                rebuild_controls(hwnd);
            }
            unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
        }
        WM_DESTROY => {
            // SAFETY: our own timer; the loop ends with WM_QUIT.
            unsafe {
                KillTimer(hwnd, TIMER_TICK);
                PostQuitMessage(0);
            }
            with(State::drop_gdi);
            0
        }
        _ => unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    }
}

/*
    ──────────────────────────────
       For screenshots (shots.rs)
    ──────────────────────────────
*/

/**
 * @description Opens the window with no flow behind it, in a forced look, for shots.rs to show screens in
 *   with `apply`. Answers go nowhere.
 * @param dark - the dark look (else light); `dpi` - 96 for 100%, 144 for 150%
 */
#[cfg(feature = "screenshots")]
pub fn open_for_screenshots(dark: bool, dpi: u32) -> (HWND, Arc<Progress>) {
    let (replies, _) = channel();
    let progress = Arc::new(Progress::default());
    (open(replies, Inbox::default(), progress.clone(), Some((dark, dpi))), progress)
}

/** @description The screen on show (its kind, for a file name) and its primary button, if any. */
#[cfg(feature = "screenshots")]
pub fn showing() -> Option<(String, Option<HWND>)> {
    with(|state| {
        let screen = state.screen.as_ref()?;
        let kind = format!("{screen:?}").split([' ', '(', '{']).next().unwrap_or("screen").to_lowercase();
        let primary = if state.ask != 0 && !state.answered { state.view.primary.and_then(|action| state.button(action)) } else { None };
        Some((kind, primary))
    })
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::Offer;

    /// The controls rebuild_controls makes for `screen` in a window that is never shown (so it takes neither
    /// the screen nor the foreground), and which of them would get the focus.
    fn focus_on(screen: Screen) -> Option<Action> {
        let (replies, _) = channel();
        let hwnd = open(replies, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        let view = with(|state| screens::layout(&screen, state.scale(), &GdiMeasure { fonts: &state.fonts })).expect("the window's state");
        let (controls, focus) = create_controls(hwnd, &view);
        assert_eq!(unsafe { IsWindowVisible(hwnd) }, 0, "the test window stays hidden");
        let action = controls.iter().find_map(|control| match control {
            Control::Button { hwnd, action, .. } if *hwnd == focus => Some(*action),
            _ => None,
        });
        assert!(action.is_some() || focus == hwnd, "the focus goes to a button of this screen or to the window");
        // SAFETY: our own hidden window (its children go with it).
        unsafe { DestroyWindow(hwnd) };
        action
    }

    #[test]
    fn the_steps_and_the_link_check_give_the_focus_to_the_window_not_to_cancel() {
        let working = Screen::Working { vault: "V".into(), steps: [StepState::Done, StepState::Running, StepState::Waiting, StepState::Waiting], cancelling: false };
        assert_eq!(focus_on(working), None);
        assert_eq!(focus_on(Screen::Checking { server: "https://sync.example.com".into() }), None);
        let offer = Offer { server: "https://sync.example.com".into(), vault: "V".into(), who: "W".into(), folder: PathBuf::from(r"C:\\V"), plain: String::new() };
        assert_eq!(focus_on(Screen::Welcome(offer)), Some(Action::SetUp));
    }
}
