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
    CreateSolidBrush, DEFAULT_CHARSET, DIB_RGB_COLORS, DT_CALCRECT, DT_CENTER, DT_EDITCONTROL, DT_END_ELLIPSIS, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DT_WORDBREAK, DeleteDC,
    DeleteObject, DrawTextW, EndPaint, FF_SWISS, GetMonitorInfoW, GetSysColor, HBRUSH, HDC, HFONT, HGDIOBJ, InvalidateRect, MONITOR_DEFAULTTONEAREST, MONITORINFO,
    MonitorFromPoint, OUT_DEFAULT_PRECIS, PAINTSTRUCT, RDW_ALLCHILDREN, RDW_ERASE, RDW_INVALIDATE, RedrawWindow, SRCCOPY, SelectObject, SetBkColor, SetBkMode,
    SetDIBitsToDevice, SetTextColor, TRANSPARENT, VARIABLE_PITCH,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemServices::{SS_EDITCONTROL, SS_ENDELLIPSIS, SS_LEFT, SS_NOPREFIX, SS_PATHELLIPSIS};
use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows_sys::Win32::UI::Controls::{
    BST_CHECKED, CDDS_PREPAINT, CDIS_FOCUS, CDIS_HOT, CDIS_SELECTED, CDRF_DODEFAULT, CDRF_SKIPDEFAULT, DRAWITEMSTRUCT, EM_LIMITTEXT, EM_SETMARGINS, ICC_STANDARD_CLASSES,
    INITCOMMONCONTROLSEX, InitCommonControlsEx, LoadIconWithScaleDown, NM_CUSTOMDRAW, NMCUSTOMDRAW, NMHDR, ODS_DISABLED, ODS_FOCUS, ODS_NOFOCUSRECT, ODS_SELECTED,
    SetWindowTheme, WM_MOUSELEAVE,
};
use windows_sys::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow, GetSystemMetricsForDpi};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetFocus, IsWindowEnabled, SetFocus, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent, VK_ESCAPE, VK_RETURN};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BM_CLICK, BM_GETCHECK, BM_SETCHECK, BS_AUTOCHECKBOX, BS_MULTILINE, BS_OWNERDRAW, CB_ADDSTRING, CB_GETCURSEL, CB_GETDROPPEDSTATE, CB_SETCURSEL, CB_SETITEMHEIGHT,
    CB_GETLBTEXT, CB_GETLBTEXTLEN, CB_SHOWDROPDOWN, CBN_CLOSEUP, CBN_SELCHANGE, WM_KILLFOCUS, WM_SETFOCUS, CBS_DROPDOWNLIST, EN_KILLFOCUS, EN_SETFOCUS, ES_AUTOHSCROLL, GetWindowTextLengthW, GetWindowTextW, WM_CTLCOLOREDIT,
    WM_CTLCOLORLISTBOX, WM_NOTIFY, CW_USEDEFAULT, CreateWindowExW, DI_NORMAL, DefWindowProcW, DestroyIcon, DestroyWindow, DispatchMessageW, DrawIconEx, ES_AUTOVSCROLL,
    ES_MULTILINE, ES_READONLY, GetClientRect, GetCursorPos, GetMessageW, GetParent, GetWindowRect, HICON, IDCANCEL, IDOK, IsDialogMessageW,
    IsWindowVisible, KillTimer, MSG, PostMessageW, PostQuitMessage, RegisterClassExW, SM_CXICON, SM_CXSMICON, SPI_GETHIGHCONTRAST, SWP_NOACTIVATE,
    SWP_NOZORDER, SendMessageW, SetTimer, SetWindowPos, SetWindowTextW, ShowWindow, SystemParametersInfoW, TranslateMessage, WM_APP,
    WM_CLOSE, WM_COMMAND, WM_CTLCOLORSTATIC, WM_DESTROY, WM_DPICHANGED, WM_DRAWITEM, WM_ERASEBKGND, WM_KEYDOWN, WM_MOUSEMOVE, WM_NCDESTROY,
    WM_PAINT, WM_SETFONT, WM_SETICON, WM_SETTINGCHANGE, WM_SYSCOLORCHANGE, WM_TIMER, WNDCLASSEXW, WS_CAPTION, WS_CHILD, WS_CLIPCHILDREN, WS_MINIMIZEBOX,
    WS_OVERLAPPED, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE, WS_VSCROLL,
};

mod tree_control;

use crate::failure::{Failure, Result};
use crate::fault_report::drawing;
use crate::folder_tree::FolderTree;
use crate::paint::{Canvas, Palette, Rect, Rgb, blend};
use crate::join_choices::{Answers, QUIET_DAYS_DEFAULT, Questions};
use crate::screens::{self, Action, Decision, Field, Fit, FoldersForm, Font, Ink, Input, InputKind, Label, Measure, NamesForm, Piece, Screen, Shape, Stripe, Surface, Value, View};
use crate::ui::{Choice, CloseAnswer, Finished, Offer, Progress, Step, StepState, Ui};
use crate::win::wide;

const TITLE: &str = "Oxidian setup";
const CLASS: &str = "OxidianSetupWindow";
/** The resource id of Oxidian's icon (build.rs embeds it). */
const ICON: u16 = 1;
/** "The inbox has updates": a wake-up with no payload; the updates themselves wait in `Inbox`. */
const WM_UPDATE: u32 = WM_APP + 1;
/** "Lay the screen out again" (a choice changed what it shows), posted so no control is destroyed inside its own notification. */
const WM_RELAYOUT: u32 = WM_APP + 2;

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
    /** The steps this run shows, under the vault's name (`Ui::plan`). */
    Plan { vault: String, steps: Vec<Step> },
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
    /** The screen as answered: what its inputs held (the box's tick, the names, the folders' choices). */
    screen: Option<Screen>,
}

/*
    ──────────────────────────────
         The flow's side: Shell
    ──────────────────────────────
*/

/** How waiting for an answer ended. */
enum Waited {
    /** Boxed: a screen (the finish's counts among it) makes a reply far larger than the other variants. */
    Answer(Box<Reply>),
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
                Ok(reply) if reply.ask == ask => return Waited::Answer(Box::new(reply)),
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
            Waited::Answer(reply) => Some(*reply),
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
        let reply = self.ask(Screen::Welcome(offer.clone()));
        let trust = match reply.as_ref().and_then(|reply| reply.screen.as_ref()) {
            Some(Screen::Welcome(answered)) => answered.trust,
            _ => offer.trust,
        };
        match reply {
            Some(Reply { action: Action::SetUp, .. }) => Choice::SetUp { trust },
            Some(Reply { action: Action::Change, folder: Some(folder), .. }) => Choice::Elsewhere { folder, trust },
            _ => Choice::Cancel,
        }
    }

    fn questions(&self, questions: &Questions) -> Result<Option<Answers>> {
        let tree = FolderTree::with_files(&questions.folders, &questions.files);
        let more = !tree.is_empty();
        let names = NamesForm { vault: questions.vault.clone(), ask_person: questions.ask_person, person: String::new(), device: questions.device_name.clone(), missing: false, more };
        let Some(Reply { action: Action::Continue | Action::SetUp, screen: Some(Screen::Names(names)), .. }) = self.ask(Screen::Names(names)) else {
            return Err(Failure::Cancelled);
        };
        let mut answers = Answers { person_name: questions.ask_person.then(|| names.person.clone()), device_name: Some(names.device), folders: Vec::new(), quiet_days: QUIET_DAYS_DEFAULT };
        if more {
            let form = FoldersForm { vault: questions.vault.clone(), tree, quiet_days: QUIET_DAYS_DEFAULT };
            let Some(Reply { action: Action::SetUp, screen: Some(Screen::Folders(form)), .. }) = self.ask(Screen::Folders(form)) else {
                return Err(Failure::Cancelled);
            };
            answers.folders = form.tree.choices();
            answers.quiet_days = form.quiet_days;
        }
        Ok(Some(answers))
    }

    fn plan(&self, vault: &str, steps: &[Step]) {
        self.post(Update::Plan { vault: vault.to_string(), steps: steps.to_vec() });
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
            Waited::Answer(reply) if reply.action == Action::CloseObsidian => {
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
        // A panic has already been told (fault_report.rs), and ends a release build at once.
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
        handle(main, &message);
    }
}

/// One message of the loop: Enter and Esc go to the screen (`press_key`), unless an open list takes them (or,
/// for Enter, the folder tree, where it opens the mode menu); Tab and the other dialog keys to Windows' dialog
/// handling; the rest to its window.
fn handle(main: HWND, message: &MSG) {
    if message.message == WM_KEYDOWN && (message.hwnd == main || unsafe { GetParent(message.hwnd) } == main) && !list_is_open(message.hwnd) {
        let key = message.wParam as u16;
        let tree_enter = key == VK_RETURN && matches!(input_of(message.hwnd), Some((_, InputClass::Tree)));
        if (key == VK_RETURN || key == VK_ESCAPE) && !tree_enter {
            // Bit 30: the key was already down. A held key acts once, on its first press: a long Enter on
            // one screen must not also answer the next.
            if message.lParam & (1 << 30) == 0 {
                press_key(main, key == VK_RETURN);
            }
            return;
        }
    }
    // SAFETY: plain calls with the message just read.
    unsafe {
        if IsDialogMessageW(main, message) != 0 {
            return;
        }
        TranslateMessage(message);
        DispatchMessageW(message);
    }
}

/// Whether `hwnd` is one of our drop-down lists with its list open: Enter and Esc then close the list (as
/// Windows does), never answer the screen.
fn list_is_open(hwnd: HWND) -> bool {
    // SAFETY: our own combo box.
    matches!(input_of(hwnd), Some((_, InputClass::Choice))) && unsafe { SendMessageW(hwnd, CB_GETDROPPEDSTATE, 0, 0) } != 0
}

/// The field and class of our input `hwnd`, or None when it is no input of ours.
fn input_of(hwnd: HWND) -> Option<(Field, InputClass)> {
    with(|state| match state.control(hwnd) {
        Some(Control::Input { field, class, .. }) => Some((*field, *class)),
        _ => None,
    })
    .flatten()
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
    /** An input; `label` is a checkbox's words (drawn by `draw_check`). */
    Input { hwnd: HWND, field: Field, class: InputClass, surface: Surface, label: String },
}

/** Which Windows control an input is. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InputClass {
    /** An edit box. */
    Text,
    /** A drop-down list combo box. */
    Choice,
    /** A checkbox (a real one, so screen readers hear one; painted through custom draw). */
    Check,
    /** The folder tree (tree_control.rs), which changes the screen itself and so is never read back. */
    Tree,
}

impl Control {
    fn hwnd(&self) -> HWND {
        match self {
            Control::Label { hwnd, .. } | Control::Button { hwnd, .. } | Control::Input { hwnd, .. } => *hwnd,
        }
    }
}

/** Which control gets the keyboard focus after the controls are made again. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Focus {
    /** The screen's own start (`View::first_field`, else its primary button, else none). */
    Initial,
    Field(Field),
    /** Whichever input had it before (a rebuild for a new DPI or look); else as `Initial`. */
    Keep,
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
    /** The vault's name (from the first question, or the flow's plan), for the steps' heading. */
    vault: String,
    /** The steps this run shows, in order, and where each is (`Ui::plan`; `Step::PLAIN` until then). */
    steps: Vec<(Step, StepState)>,
    view: View,
    controls: Vec<Control>,
    /** The progress text shown now (its version), and whether Cancel is shown enabled. */
    shown_text: u32,
    shown_cancellable: Option<bool>,
    /** The folder picker is open: the window waits for it. */
    picking: bool,
    /** A relayout is posted (`WM_RELAYOUT`): the input to keep the focus on. */
    relayout: Option<Field>,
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
            draw_text(dc, &text, &mut rect, flags);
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
        tree_control::register();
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
        steps: Step::PLAIN.iter().map(|&step| (step, if step == Step::Link { StepState::Done } else { StepState::Waiting })).collect(),
        view: View { labels: Vec::new(), buttons: Vec::new(), inputs: Vec::new(), first_field: None, shapes: Vec::new(), primary: None, escape: None, height: 0 },
        controls: Vec::new(),
        shown_text: u32::MAX,
        shown_cancellable: None,
        picking: false,
        relayout: None,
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

/** What applying an update leaves to do. */
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    /** Lay the screen out again. */
    Rebuild,
    /** Nothing shows differently yet (a plan made before the steps are on screen). */
    Nothing,
    /** The flow ended: close the window. */
    Close,
}

/** @description Applies an update from the flow (or, for screenshots, from shots.rs). */
pub fn apply(update: Update) {
    let Some(hwnd) = with(|state| state.hwnd) else { return };
    let after = with(|state| match update {
        Update::Show { ask, screen } => {
            if let Screen::Welcome(offer) = &screen {
                state.vault = offer.vault.clone();
            }
            (state.ask, state.answered) = (ask, false);
            state.screen = Some(screen);
            After::Rebuild
        }
        Update::Plan { vault, steps } => {
            let was = std::mem::take(&mut state.steps);
            let state_of = |step: Step| was.iter().find(|(s, _)| *s == step).map_or(StepState::Waiting, |(_, state)| *state);
            state.steps = steps.into_iter().map(|step| (step, state_of(step))).collect();
            state.vault = vault;
            // Shown at once only when the steps are already on screen; otherwise the next step shows them.
            match &mut state.screen {
                Some(Screen::Working { vault, steps, .. }) => {
                    (*vault, *steps) = (state.vault.clone(), state.steps.clone());
                    After::Rebuild
                }
                _ => After::Nothing,
            }
        }
        Update::Step(step, step_state) => {
            // A step outside the plan isn't shown (the flow's tests check it never reports one).
            if let Some(entry) = state.steps.iter_mut().find(|(s, _)| *s == step) {
                entry.1 = step_state;
            }
            let cancelling = matches!(state.screen, Some(Screen::Working { cancelling: true, .. }));
            state.screen = Some(Screen::Working { vault: state.vault.clone(), steps: state.steps.clone(), cancelling });
            state.ask = 0;
            After::Rebuild
        }
        Update::Closing(closing) => {
            state.answered = false;
            let updating = matches!(state.screen, Some(Screen::CloseObsidian { updating: true, .. }));
            state.screen = Some(Screen::CloseObsidian { closing, updating });
            After::Rebuild
        }
        Update::Finished(code) => {
            state.exit = Some(code);
            After::Close
        }
    });
    match after {
        Some(After::Rebuild) => rebuild_controls(hwnd, Focus::Initial),
        // SAFETY: our own window; WM_DESTROY ends the message loop.
        Some(After::Close) => unsafe {
            DestroyWindow(hwnd);
        },
        Some(After::Nothing) | None => {}
    }
}

/// Replaces the controls with the current screen's, resizes and shows the window, and puts the focus where
/// `focus` says.
fn rebuild_controls(hwnd: HWND, focus: Focus) {
    let focus = if focus == Focus::Keep { focused_field().map_or(Focus::Initial, Focus::Field) } else { focus };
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
    let (controls, focus) = create_controls(hwnd, &view, focus);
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

/** The input that has the keyboard focus now, if one has. */
fn focused_field() -> Option<Field> {
    // SAFETY: a plain read of this thread's focus.
    let focus = unsafe { GetFocus() };
    with(|state| match state.control(focus) {
        Some(Control::Input { field, .. }) => Some(*field),
        _ => None,
    })
    .flatten()
}

/**
 * @description Creates `view`'s labels, buttons and inputs in `parent`, top to bottom (`screens::creation_order`:
 *   the Tab order), with their fonts.
 * @param focus - where the focus goes; `Focus::Initial`: the screen's first input, else its primary button
 * @returns the controls, and what takes the keyboard focus: that, or `parent` itself on a screen with neither
 *   (see `screens::initial_focus`), so Enter there can never reach Cancel
 */
fn create_controls(parent: HWND, view: &View, focus: Focus) -> (Vec<Control>, HWND) {
    let Some((fonts, scale)) = with(|state| (state.fonts.clone(), state.scale())) else { return (Vec::new(), parent) };
    let font_of = |font: Font| fonts.iter().find(|(f, _)| *f == font).map_or(null_mut(), |(_, handle)| *handle);
    let mut controls = Vec::new();
    for piece in screens::creation_order(view) {
        let id = FIRST_ID + controls.len();
        let (control, font) = match piece {
            Piece::Label(index) => {
                let label = &view.labels[index];
                (Control::Label { hwnd: create_label(parent, label, id), ink: label.ink, surface: label.surface, live: label.live }, label.font)
            }
            Piece::Button(index) => {
                let button = &view.buttons[index];
                let child = create_child(parent, "BUTTON", &button.label, WS_TABSTOP | BS_OWNERDRAW as u32, button.rect, id);
                // SAFETY: a subclass of our own button, removed when it is destroyed.
                unsafe { SetWindowSubclass(child, Some(button_proc), 1, 0) };
                (Control::Button { hwnd: child, action: button.action, label: button.label.clone(), primary: button.primary, surface: button.surface }, Font::Button)
            }
            Piece::Input(index) => (create_input(parent, &view.inputs[index], id), Font::Body),
        };
        // SAFETY: our own controls and fonts (the fonts outlive them: replaced only after a rebuild).
        unsafe { SendMessageW(control.hwnd(), WM_SETFONT, font_of(font) as WPARAM, 0) };
        if let (Control::Input { hwnd, class: InputClass::Choice, .. }, Piece::Input(index)) = (&control, piece) {
            // The closed list's height follows its item height: make it the height the layout gave it.
            let height = view.inputs[index].rect.height() - (6.0 * scale).round() as i32;
            // SAFETY: our own combo box; -1 is its selection field.
            unsafe { SendMessageW(*hwnd, CB_SETITEMHEIGHT, usize::MAX, height as LPARAM) };
        }
        controls.push(control);
    }

    let field = match focus {
        Focus::Field(field) => Some(field),
        Focus::Initial | Focus::Keep => view.first_field,
    };
    let input = field.and_then(|field| {
        controls.iter().find_map(|control| match control {
            Control::Input { hwnd, field: f, .. } if *f == field => Some(*hwnd),
            _ => None,
        })
    });
    let button = || {
        screens::initial_focus(view).and_then(|action| {
            controls.iter().find_map(|control| match control {
                Control::Button { hwnd, action: a, .. } if *a == action => Some(*hwnd),
                _ => None,
            })
        })
    };
    let focus = input.or_else(button).unwrap_or(parent);
    (controls, focus)
}

/// An edit box, a drop-down list or a checkbox for `input`.
fn create_input(parent: HWND, input: &Input, id: usize) -> Control {
    let (child, class, label) = match &input.kind {
        InputKind::Text { text, limit } => {
            let child = create_child(parent, "EDIT", text, WS_TABSTOP | ES_AUTOHSCROLL as u32, input.rect, id);
            // SAFETY: our own edit box.
            unsafe {
                SendMessageW(child, EM_LIMITTEXT, *limit, 0);
                SendMessageW(child, EM_SETMARGINS, 3, 0);
            }
            (child, InputClass::Text, String::new())
        }
        InputKind::Choice { options, chosen } => {
            // A combo box's own height includes its list when it drops down.
            let list = Rect { bottom: input.rect.bottom + (options.len() as i32 + 1) * input.rect.height(), ..input.rect };
            let child = create_child(parent, "COMBOBOX", "", WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST as u32, list, id);
            for option in options {
                let option = wide(option);
                // SAFETY: our own combo box copies the NUL-terminated string.
                unsafe { SendMessageW(child, CB_ADDSTRING, 0, option.as_ptr() as LPARAM) };
            }
            // SAFETY: our own combo box; the subclass paints its closed field (`paint_list`) and is removed
            // when it is destroyed.
            unsafe {
                SendMessageW(child, CB_SETCURSEL, *chosen, 0);
                SetWindowSubclass(child, Some(list_proc), 2, 0);
            }
            (child, InputClass::Choice, String::new())
        }
        InputKind::Check { label, checked } => {
            let child = create_child(parent, "BUTTON", label, WS_TABSTOP | (BS_AUTOCHECKBOX | BS_MULTILINE) as u32, input.rect, id);
            // SAFETY: our own checkbox.
            unsafe { SendMessageW(child, BM_SETCHECK, if *checked { BST_CHECKED as usize } else { 0 }, 0) };
            (child, InputClass::Check, label.clone())
        }
        InputKind::Tree { .. } => {
            let child = create_child(parent, tree_control::CLASS, "", WS_TABSTOP | WS_VSCROLL, input.rect, id);
            tree_control::created(child);
            (child, InputClass::Tree, String::new())
        }
    };
    Control::Input { hwnd: child, field: input.field, class, surface: input.surface, label }
}

/// What an input holds now; None for the folder tree, which changes the screen itself.
fn read_input(hwnd: HWND, class: InputClass) -> Option<Value> {
    // SAFETY: plain reads of our own controls; the buffer is as long as the text plus its NUL.
    unsafe {
        Some(match class {
            InputClass::Text => {
                let mut buffer = vec![0u16; GetWindowTextLengthW(hwnd).max(0) as usize + 1];
                let read = GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32).max(0) as usize;
                Value::Text(String::from_utf16_lossy(&buffer[..read]))
            }
            InputClass::Choice => Value::Chosen(SendMessageW(hwnd, CB_GETCURSEL, 0, 0).max(0) as usize),
            InputClass::Check => Value::Checked(SendMessageW(hwnd, BM_GETCHECK, 0, 0) as u32 == BST_CHECKED),
            InputClass::Tree => return None,
        })
    }
}

/// Reads every input back into the screen on show (`screens::set_value`), so an answer, a new page or a
/// rebuild carries what the person typed and chose.
fn sync_inputs() {
    let Some(inputs) = with(|state| {
        state
            .controls
            .iter()
            .filter_map(|control| match control {
                Control::Input { hwnd, field, class, .. } => Some((*hwnd, *field, *class)),
                _ => None,
            })
            .collect::<Vec<_>>()
    }) else {
        return;
    };
    // Read with no borrow held (see the header's GOTCHA), then put in.
    let values: Vec<(Field, Value)> = inputs.into_iter().filter_map(|(hwnd, field, class)| Some((field, read_input(hwnd, class)?))).collect();
    with(|state| {
        if let Some(screen) = &mut state.screen {
            for (field, value) in values {
                screens::set_value(screen, field, value);
            }
        }
    });
}

/// An input told the window something: a choice changed (which may show or hide the quiet period), a box was
/// ticked, or a text box gained or lost the focus (its frame shows it).
fn input_changed(hwnd: HWND, control: HWND, field: Field, class: InputClass, code: u32) {
    match (class, code) {
        (InputClass::Choice, CBN_SELCHANGE | CBN_CLOSEUP) => {
            // SAFETY: our own combo box: its field shows the new state.
            unsafe { InvalidateRect(control, null(), 0) };
            // While the list is open, its selection moves with the arrow keys: wait until it closes.
            // SAFETY: our own combo box.
            if unsafe { SendMessageW(control, CB_GETDROPPEDSTATE, 0, 0) } != 0 {
                return;
            }
            let asks = || with(|state| matches!(&state.screen, Some(Screen::Folders(form)) if form.asks_quiet_days()));
            let before = asks();
            sync_inputs();
            if asks() != before && with(|state| state.relayout.replace(field).is_none()) == Some(true) {
                // SAFETY: a payload-free message to our own window.
                unsafe { PostMessageW(hwnd, WM_RELAYOUT, 0, 0) };
            }
        }
        (InputClass::Check, 0) => sync_inputs(),
        (InputClass::Text, EN_SETFOCUS | EN_KILLFOCUS) => invalidate_frame(hwnd, field),
        _ => {}
    }
}

/// Repaints the frame `field` sits in (its edge shows whether it has the focus).
fn invalidate_frame(hwnd: HWND, field: Field) {
    let frame = with(|state| {
        state.view.shapes.iter().find_map(|shape| match shape {
            Shape::Field { rect, field: f } if *f == field => Some(*rect),
            _ => None,
        })
    })
    .flatten();
    if let Some(rect) = frame {
        let rect = RECT { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        // SAFETY: our own window.
        unsafe { InvalidateRect(hwnd, &rect, 0) };
    }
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
    // A Cancel the flow took back (the download's Skip): the button is Cancel (or Skip) again.
    let taken_back = with(|state| match &mut state.screen {
        Some(Screen::Working { cancelling, .. }) if *cancelling && !state.progress.cancelled() => {
            *cancelling = false;
            true
        }
        _ => false,
    });
    if taken_back == Some(true) {
        rebuild_controls(hwnd, Focus::Initial);
    }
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
    /** Boxed: a reply carries its screen, far larger than the other outcomes. */
    Reply(Box<Reply>),
    Pick { ask: u32, start: PathBuf, vault: String },
    Rebuild(Focus),
    Close,
}

/// Carries out `action` on the current screen.
fn act(hwnd: HWND, action: Action) {
    sync_inputs();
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
                    Outcome::Rebuild(Focus::Initial)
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
            Decision::Remind => match screen {
                Screen::Names(form) => {
                    form.missing = true;
                    Outcome::Rebuild(Focus::Field(Field::PersonName))
                }
                _ => Outcome::Nothing,
            },
            Decision::Answer => {
                state.answered = true;
                Outcome::Reply(Box::new(Reply { ask: state.ask, action, folder: None, screen: Some(screen.clone()) }))
            }
        }
    })
    .unwrap_or(Outcome::Nothing);

    match outcome {
        Outcome::Nothing => {}
        Outcome::Reply(reply) => send(*reply),
        Outcome::Rebuild(focus) => rebuild_controls(hwnd, focus),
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
                current.then(|| state.screen.clone())
            });
            if let (Some(Some(screen)), Some(folder)) = (answer, picked) {
                send(Reply { ask, action: Action::Change, folder: Some(folder), screen });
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
        // SAFETY: a plain read of this thread's focus.
        let focus = unsafe { GetFocus() };
        let focused = match state.control(focus) {
            Some(Control::Input { field, .. }) => Some(*field),
            _ => None,
        };
        let look = Look { palette: &state.theme.palette, scale: state.scale(), seconds: state.started.elapsed().as_secs_f32(), fraction, focused };
        for shape in &state.view.shapes {
            draw_shape(&mut canvas, shape, area, &look);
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
    drawing(|| unsafe {
        SetDIBitsToDevice(dc, x, y, canvas.width as u32, canvas.height as u32, 0, 0, 0, canvas.height as u32, canvas.pixels.as_ptr() as *const _, &info, DIB_RGB_COLORS);
    });
}

/**
 * @description `DrawTextW` for our words: draws `text` in `rect`, or with DT_CALCRECT sets `rect` to its size. Every
 *   text we draw ourselves goes through here (Windows draws the labels' and the edit boxes').
 *
 *   → GOTCHA: an empty text never reaches Windows, which may read the first letter before it looks at the length (Wine
 *     does). An empty `Vec` has no memory behind it, so that read ends the program (an access violation, which no panic
 *     hook sees). A note in the folder tree has such a text: the server knows no size to show for it.
 *
 * # Safety
 * `dc` is a device context that may be drawn into, with the font to use selected.
 */
pub(crate) unsafe fn draw_text(dc: HDC, text: &[u16], rect: &mut RECT, flags: u32) {
    if text.is_empty() {
        if flags & DT_CALCRECT != 0 {
            (rect.right, rect.bottom) = (rect.left, rect.top);
        }
        return;
    }
    // SAFETY: the text has at least one letter and is as long as said; without DT_MODIFYSTRING it is only read.
    drawing(|| unsafe { DrawTextW(dc, text.as_ptr(), text.len() as i32, rect, flags) });
}

/** What the shapes are drawn with: the colours and scale, the animations' clock, and the moment's state. */
struct Look<'a> {
    palette: &'a Palette,
    scale: f32,
    /** Seconds since the window opened (the spinner and the busy bar move by it). */
    seconds: f32,
    /** The running step's measure, or None for a busy bar. */
    fraction: Option<f64>,
    /** The input with the keyboard focus (its text box's frame shows it). */
    focused: Option<Field>,
}

/// Draws one shape, shifted so `area`'s corner is the canvas's (0, 0).
fn draw_shape(canvas: &mut Canvas, shape: &Shape, area: Rect, look: &Look) {
    let (palette, scale, seconds, fraction) = (look.palette, look.scale, look.seconds, look.fraction);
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
        Shape::Field { rect, field } => {
            let rect = shift(*rect);
            let radius = 6.0 * scale;
            canvas.round_rect(rect, radius, palette.card);
            if look.focused == Some(*field) {
                canvas.round_rect_edge(rect, radius, (2.0 * scale).round(), palette.accent);
            } else {
                canvas.round_rect_edge(rect, radius, scale.max(1.0).round(), palette.button_edge);
            }
        }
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
        draw_text(item.hDC, &label, &mut text_rect, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
        SelectObject(item.hDC, old);
    }
}

/// Draws a checkbox (custom draw over a real one): its box, ticked or not, its focus ring, and its words.
fn draw_check(draw: &NMCUSTOMDRAW) {
    let Some(Some((label, surface, palette, scale, font))) = with(|state| {
        let Some(Control::Input { label, surface, .. }) = state.control(draw.hdr.hwndFrom) else { return None };
        Some((label.clone(), state.surface(*surface), state.theme.palette.clone(), state.scale(), state.font(Font::Body)))
    }) else {
        return;
    };
    // SAFETY: our own checkbox.
    let checked = unsafe { SendMessageW(draw.hdr.hwndFrom, BM_GETCHECK, 0, 0) } as u32 == BST_CHECKED;
    let (hot, focused, pressed) = (draw.uItemState & CDIS_HOT != 0, draw.uItemState & CDIS_FOCUS != 0, draw.uItemState & CDIS_SELECTED != 0);
    let (width, height) = (draw.rc.right - draw.rc.left, draw.rc.bottom - draw.rc.top);
    let mut canvas = Canvas::new(width, height, surface);

    let size = (screens::CHECK_BOX * scale).round() as i32;
    let line = GdiMeasure { fonts: &[(Font::Body, font)] }.size("C:", Font::Body, None).1;
    let ring = (3.0 * scale).round() as i32;
    let tick_box = Rect::at(ring, ((line - size) / 2).max(ring), size, size);
    let radius = 4.0 * scale;
    if checked {
        canvas.round_rect(tick_box, radius, if pressed { palette.accent_pressed } else if hot { palette.accent_hover } else { palette.accent });
        let (x0, y0, d) = (tick_box.left as f32, tick_box.top as f32, size as f32);
        let points = [(0.24, 0.52), (0.42, 0.70), (0.76, 0.32)].map(|(x, y)| (x0 + x * d, y0 + y * d));
        canvas.line(points[0], points[1], 2.0 * scale, palette.on_accent);
        canvas.line(points[1], points[2], 2.0 * scale, palette.on_accent);
    } else {
        canvas.round_rect(tick_box, radius, if pressed { palette.button_pressed } else { palette.card });
        canvas.round_rect_edge(tick_box, radius, scale.max(1.0).round(), if hot { palette.accent } else { palette.button_edge });
    }
    if focused {
        canvas.round_rect_edge(tick_box.inset(-ring), radius + ring as f32, (2.0 * scale).round(), palette.focus);
    }

    let text: Vec<u16> = label.encode_utf16().collect();
    let left = ((screens::CHECK_BOX + screens::CHECK_GAP) * scale).round() as i32;
    let mut text_rect = RECT { left: draw.rc.left + left, top: draw.rc.top, right: draw.rc.right, bottom: draw.rc.bottom };
    // SAFETY: drawing into the DC Windows handed us for this checkbox, with our own font.
    unsafe {
        blit(draw.hdc, &canvas, draw.rc.left, draw.rc.top);
        let old = SelectObject(draw.hdc, font as HGDIOBJ);
        SetBkMode(draw.hdc, TRANSPARENT as i32);
        SetTextColor(draw.hdc, colorref(palette.text));
        draw_text(draw.hdc, &text, &mut text_rect, DT_WORDBREAK | DT_EDITCONTROL | DT_NOPREFIX);
        SelectObject(draw.hdc, old);
    }
}

/*
    ──────────────────────────────
            Window procedures
    ──────────────────────────────
*/

/// A drop-down list's closed field, painted as the text boxes are (Windows' own combo box stays light in the
/// dark look): its choice, a chevron, and an accent edge while it has the focus or is open. Its open list is
/// Windows' own, coloured through WM_CTLCOLORLISTBOX.
fn paint_list(hwnd: HWND) {
    let mut ps: PAINTSTRUCT = unsafe { std::mem::zeroed() };
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: BeginPaint/EndPaint pair on our own combo box; reads of its own text into a buffer sized by it.
    let (dc, text, focused, open) = unsafe {
        let dc = BeginPaint(hwnd, &mut ps);
        GetClientRect(hwnd, &mut client);
        let chosen = SendMessageW(hwnd, CB_GETCURSEL, 0, 0);
        let mut text = vec![0u16; SendMessageW(hwnd, CB_GETLBTEXTLEN, chosen as usize, 0).max(0) as usize + 1];
        let read = if chosen < 0 { 0 } else { SendMessageW(hwnd, CB_GETLBTEXT, chosen as usize, text.as_mut_ptr() as LPARAM).max(0) as usize };
        text.truncate(read);
        (dc, text, GetFocus() == hwnd, SendMessageW(hwnd, CB_GETDROPPEDSTATE, 0, 0) != 0)
    };
    let hovered = HOVER.with(Cell::get) == hwnd as isize;
    let look = with(|state| match state.control(hwnd) {
        Some(Control::Input { surface, .. }) => Some((state.surface(*surface), state.theme.palette.clone(), state.scale(), state.font(Font::Body))),
        _ => None,
    })
    .flatten();
    if let Some((surface, palette, scale, font)) = look {
        let rect = Rect { left: 0, top: 0, right: client.right, bottom: client.bottom };
        let mut canvas = Canvas::new(rect.width().max(1), rect.height().max(1), surface);
        let radius = 6.0 * scale;
        canvas.round_rect(rect, radius, if hovered && !open { palette.button_hover } else { palette.card });
        if focused || open {
            canvas.round_rect_edge(rect, radius, (2.0 * scale).round(), palette.accent);
        } else {
            canvas.round_rect_edge(rect, radius, scale.max(1.0).round(), palette.button_edge);
        }
        // A chevron, 10 × 5 DIP, centred in the right 32 DIP.
        let (cx, cy) = (rect.right as f32 - 16.0 * scale, rect.height() as f32 / 2.0);
        let (half, drop) = (5.0 * scale, 2.5 * scale);
        canvas.line((cx - half, cy - drop), (cx, cy + drop), 1.5 * scale, palette.muted);
        canvas.line((cx, cy + drop), (cx + half, cy - drop), 1.5 * scale, palette.muted);
        let mut text_rect = RECT { left: (10.0 * scale).round() as i32, top: 0, right: rect.right - (32.0 * scale).round() as i32, bottom: rect.bottom };
        // SAFETY: drawing into the DC BeginPaint handed us, with our own font.
        unsafe {
            blit(dc, &canvas, 0, 0);
            let old = SelectObject(dc, font as HGDIOBJ);
            SetBkMode(dc, TRANSPARENT as i32);
            SetTextColor(dc, colorref(palette.text));
            draw_text(dc, &text, &mut text_rect, DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS);
            SelectObject(dc, old);
        }
    }
    // SAFETY: the pair to BeginPaint above.
    unsafe { EndPaint(hwnd, &ps) };
}

/// A drop-down list's subclass: paints its closed field (`paint_list`), and repaints it when the focus, the
/// mouse or its open state changes.
unsafe extern "system" fn list_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
    match message {
        WM_PAINT => {
            paint_list(hwnd);
            return 0;
        }
        WM_ERASEBKGND => return 1,
        WM_SETFOCUS | WM_KILLFOCUS | CB_SHOWDROPDOWN => {
            let result = unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
            unsafe { InvalidateRect(hwnd, null(), 0) };
            return result;
        }
        WM_MOUSEMOVE if HOVER.with(Cell::get) != hwnd as isize => {
            HOVER.with(|hover| hover.set(hwnd as isize));
            let mut track = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
            // SAFETY: our own combo box.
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
            unsafe { RemoveWindowSubclass(hwnd, Some(list_proc), id) };
        }
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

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
        WM_RELAYOUT => {
            if let Some(Some(field)) = with(|state| state.relayout.take()) {
                rebuild_controls(hwnd, Focus::Field(field));
            }
            0
        }
        // An input's notification: a choice made, a box ticked, a text box focused.
        WM_COMMAND if input_of(lparam as HWND).is_some() => {
            if let Some((field, class)) = input_of(lparam as HWND) {
                input_changed(hwnd, lparam as HWND, field, class, ((wparam >> 16) & 0xFFFF) as u32);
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
        // Labels (and the read-only error box), text boxes, and a drop-down list's open list.
        WM_CTLCOLORSTATIC | WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX => {
            let colors = with(|state| {
                let (ink, surface) = match state.control(lparam as HWND) {
                    Some(Control::Label { ink, surface, .. }) => (*ink, *surface),
                    Some(Control::Input { surface, class: InputClass::Text, .. }) => (Ink::Text, *surface),
                    _ if message == WM_CTLCOLORLISTBOX => (Ink::Text, Surface::Card),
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
        WM_NOTIFY => {
            // SAFETY: WM_NOTIFY's lparam is an NMHDR (here an NMCUSTOMDRAW, by its code) for the message's duration.
            let header = unsafe { &*(lparam as *const NMHDR) };
            let check = matches!(input_of(header.hwndFrom), Some((_, InputClass::Check)));
            if header.code != NM_CUSTOMDRAW || !check {
                return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
            }
            let draw = unsafe { &*(lparam as *const NMCUSTOMDRAW) };
            if draw.dwDrawStage != CDDS_PREPAINT {
                return CDRF_DODEFAULT as LRESULT;
            }
            draw_check(draw);
            CDRF_SKIPDEFAULT as LRESULT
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
            sync_inputs();
            rebuild_controls(hwnd, Focus::Keep);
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
                sync_inputs();
                rebuild_controls(hwnd, Focus::Keep);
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

/**
 * @description Opens the folder tree's mode menu for its selected folder, as Enter would, and calls `shot` with the
 *   menu's window once it has settled; the menu then closes. Returns when it has.
 */
#[cfg(feature = "screenshots")]
pub fn with_menu_open(shot: impl FnOnce(HWND) + 'static) {
    let tree = with(|state| {
        state.controls.iter().find_map(|control| match control {
            Control::Input { hwnd, class: InputClass::Tree, .. } => Some(*hwnd),
            _ => None,
        })
    })
    .flatten();
    let Some(tree) = tree else { return };
    tree_control::MENU_SHOT.with(|pending| *pending.borrow_mut() = Some(Box::new(shot)));
    // SAFETY: our own control, sent Enter as the keyboard would; it returns once the menu has closed.
    unsafe { SendMessageW(tree, WM_KEYDOWN, VK_RETURN as WPARAM, 0) };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::join_choices::{Folder, FolderChoice, Mode};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_DOWN, VK_END, VK_RIGHT, VK_SPACE, VK_UP};

    /// The folder question for `paths`, on demand where `demand` says.
    fn folders_form(paths: &[&str], demand: &[&str]) -> FoldersForm {
        let folders: Vec<Folder> = paths.iter().map(|path| Folder { path: path.to_string(), files: 1, bytes: 0, more: false }).collect();
        let mut tree = FolderTree::new(&folders);
        for index in 0..tree.len() {
            if demand.contains(&tree.node(index).path.as_str()) {
                tree.choose(index, Mode::Demand);
            }
        }
        FoldersForm { vault: "V".into(), tree, quiet_days: 7 }
    }

    /// The controls rebuild_controls makes for `screen` in a window that is never shown (so it takes neither
    /// the screen nor the foreground), and which of them would get the focus.
    fn focus_on(screen: Screen) -> Option<String> {
        let (replies, _) = channel();
        let hwnd = open(replies, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        let view = with(|state| screens::layout(&screen, state.scale(), &GdiMeasure { fonts: &state.fonts })).expect("the window's state");
        let (controls, focus) = create_controls(hwnd, &view, Focus::Initial);
        assert_eq!(unsafe { IsWindowVisible(hwnd) }, 0, "the test window stays hidden");
        let target = controls.iter().find_map(|control| match control {
            Control::Button { hwnd, action, .. } if *hwnd == focus => Some(format!("{action:?}")),
            Control::Input { hwnd, field, .. } if *hwnd == focus => Some(format!("{field:?}")),
            _ => None,
        });
        assert!(target.is_some() || focus == hwnd, "the focus goes to a control of this screen or to the window");
        // SAFETY: our own hidden window (its children go with it).
        unsafe { DestroyWindow(hwnd) };
        target
    }

    #[test]
    fn the_steps_and_the_link_check_give_the_focus_to_the_window_not_to_cancel() {
        let working = Screen::Working { vault: "V".into(), steps: Step::PLAIN.into_iter().zip([StepState::Done, StepState::Running, StepState::Waiting, StepState::Waiting]).collect(), cancelling: false };
        assert_eq!(focus_on(working), None);
        assert_eq!(focus_on(Screen::Checking { server: "https://sync.example.com".into() }), None);
        let offer = Offer { server: "https://sync.example.com".into(), vault: "V".into(), who: "W".into(), outdated: false, folder: PathBuf::from(r"C:\\V"), plain: String::new(), trust: false, more: false };
        assert_eq!(focus_on(Screen::Welcome(offer)).as_deref(), Some("SetUp"));
    }

    /// The flow plans its steps while a question is still on screen (main.rs does, before its first step): the
    /// window stays, with the question; the next step shows the planned steps, each as far as it got; a Skip the
    /// flow took back reads Skip again; a later plan drops what the run no longer does.
    #[test]
    fn a_plan_keeps_the_window_and_shapes_the_steps() {
        on_hidden_desktop();
        let (replies, _) = channel();
        let progress = Arc::new(Progress::default());
        let hwnd = open(replies, Inbox::default(), progress.clone(), Some((false, 96)));
        let offer = Offer { server: "https://sync.example.com".into(), vault: "V".into(), who: "W".into(), outdated: false, folder: PathBuf::from(r"C:\\V"), plain: String::new(), trust: false, more: false };
        apply(Update::Show { ask: 1, screen: Screen::Welcome(offer) });
        apply(Update::Plan { vault: "Family".into(), steps: Step::ALL.to_vec() });
        assert_ne!(unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindow(hwnd) }, 0, "a plan never closes the window");
        assert!(matches!(with(|state| state.screen.clone()).flatten(), Some(Screen::Welcome(_))), "the question stays");

        apply(Update::Step(Step::Files, StepState::Running));
        let working = || match with(|state| state.screen.clone()).flatten() {
            Some(Screen::Working { vault, steps, cancelling }) => (vault, steps, cancelling),
            other => panic!("the steps, not {other:?}"),
        };
        let cancel_label = || with(|state| state.view.buttons.iter().find(|b| b.action == Action::Cancel).map(|b| b.label.clone())).flatten();
        let (vault, steps, _) = working();
        assert_eq!(vault, "Family");
        let expected: Vec<(Step, StepState)> = Step::ALL.iter().map(|&s| (s, match s { Step::Link => StepState::Done, Step::Files => StepState::Running, _ => StepState::Waiting })).collect();
        assert_eq!(steps, expected);
        assert_eq!(cancel_label().as_deref(), Some("Skip"));

        // The person presses Skip; the flow takes it back and the download stops; the button reads Skip again.
        progress.open_cancel();
        act(hwnd, Action::Cancel);
        assert!(working().2 && cancel_label().as_deref() == Some("Skipping\u{2026}"));
        assert!(progress.take_cancel());
        tick(hwnd);
        assert!(!working().2, "taken back");
        assert_eq!(cancel_label().as_deref(), Some("Skip"));

        apply(Update::Plan { vault: "Family".into(), steps: Step::PLAIN.to_vec() });
        let (_, steps, _) = working();
        assert_eq!(steps.iter().map(|(s, _)| *s).collect::<Vec<_>>(), Step::PLAIN, "Join and Files dropped at once");
        assert_eq!(steps[0], (Step::Link, StepState::Done), "states kept");
        unsafe { DestroyWindow(hwnd) };
    }

    /// The name question starts in the name, so the person can type at once; the folder question in its first list.
    #[test]
    fn a_question_with_inputs_starts_in_its_first_one() {
        let names = NamesForm { vault: "V".into(), ask_person: true, person: String::new(), device: "PC".into(), missing: false, more: true };
        assert_eq!(focus_on(Screen::Names(names.clone())).as_deref(), Some("PersonName"));
        assert_eq!(focus_on(Screen::Names(NamesForm { ask_person: false, ..names })).as_deref(), Some("DeviceName"));
        assert_eq!(focus_on(Screen::Folders(folders_form(&["Notes"], &[]))).as_deref(), Some("Folders"), "the folder question in its tree");
    }

    /// What the window reads back from its controls is what the screen was laid out with: a tick, a name and a
    /// choice survive (an answer, a new page and a rebuild carry them by this).
    #[test]
    fn the_inputs_read_back_what_they_were_given() {
        let (replies, _) = channel();
        let hwnd = open(replies, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        let folders = FoldersForm { quiet_days: 30, ..folders_form(&["Notes", "Library"], &["Library"]) };
        let names = NamesForm { vault: "V".into(), ask_person: true, person: "Basia \u{1F600}".into(), device: "PC".into(), missing: false, more: true };
        let offer = Offer { server: "https://sync.example.com".into(), vault: "V".into(), who: "W".into(), outdated: false, folder: PathBuf::from(r"C:\\V"), plain: String::new(), trust: true, more: true };
        for screen in [Screen::Names(names), Screen::Folders(folders), Screen::Welcome(offer)] {
            let view = with(|state| screens::layout(&screen, state.scale(), &GdiMeasure { fonts: &state.fonts })).expect("the window's state");
            let (controls, _) = create_controls(hwnd, &view, Focus::Initial);
            // A screen emptied of every answer, then filled from the controls alone.
            let mut read = screen.clone();
            match &mut read {
                Screen::Names(form) => (form.person, form.device) = (String::new(), String::new()),
                // The tree isn't read back: it changes the screen itself (tree_control.rs).
                Screen::Folders(form) => form.quiet_days = 7,
                Screen::Welcome(offer) => offer.trust = false,
                _ => {}
            }
            for control in &controls {
                if let Control::Input { hwnd, field, class, .. } = control
                    && let Some(value) = read_input(*hwnd, *class)
                {
                    screens::set_value(&mut read, *field, value);
                }
            }
            assert_eq!(read, screen);
            for control in controls {
                unsafe { DestroyWindow(control.hwnd()) };
            }
        }
        unsafe { DestroyWindow(hwnd) };
    }

    /// Puts this test's thread on a desktop of its own: its windows (shown, focused, a list dropped open) never
    /// appear on the screen of whoever runs the tests. Call first, before the thread makes any window.
    fn on_hidden_desktop() {
        use windows_sys::Win32::System::StationsAndDesktops::{CreateDesktopW, SetThreadDesktop};
        const GENERIC_ALL: u32 = 0x1000_0000;
        // One desktop for the whole run, made once: tests run side by side.
        static DESKTOP: std::sync::OnceLock<isize> = std::sync::OnceLock::new();
        let desktop = *DESKTOP.get_or_init(|| {
            let name = wide(format!("oxidian-setup-tests-{}", std::process::id()));
            // SAFETY: a desktop of our own; it goes when the test run ends.
            let desktop = unsafe { CreateDesktopW(name.as_ptr(), null(), null(), 0, GENERIC_ALL, null()) };
            assert!(!desktop.is_null(), "Windows made no desktop for the tests");
            desktop as isize
        });
        // SAFETY: set on a thread that has no window yet.
        assert_ne!(unsafe { SetThreadDesktop(desktop as _) }, 0, "the test thread can't move to its desktop");
    }

    /// Handles this thread's messages until `done` says so (at most 10 s).
    fn pump_until(main: HWND, done: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(10);
        let mut message: MSG = unsafe { std::mem::zeroed() };
        while !done() {
            assert!(Instant::now() < until, "the window never got there");
            // SAFETY: a standard non-blocking message loop.
            while unsafe { windows_sys::Win32::UI::WindowsAndMessaging::PeekMessageW(&mut message, null_mut(), 0, 0, 1) } != 0 {
                handle(main, &message);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// The control for `field` (an input) on the screen on show.
    fn input(field: Field) -> HWND {
        with(|state| state.controls.iter().find_map(|c| match c {
            Control::Input { hwnd, field: f, .. } if *f == field => Some(*hwnd),
            _ => None,
        }))
        .flatten()
        .unwrap_or_else(|| panic!("no {field:?} on screen"))
    }

    /// Clicks the screen's `action` button, as the person would.
    fn click(action: Action) {
        let button = with(|state| state.button(action)).flatten().unwrap_or_else(|| panic!("no {action:?} button"));
        unsafe { SendMessageW(button, BM_CLICK, 0, 0) };
    }

    fn showing(kind: &'static str) -> impl Fn() -> bool {
        move || with(|state| state.ask != 0 && !state.answered && format!("{:?}", state.screen).starts_with(&format!("Some({kind}"))) == Some(true)
    }

    /// The window's whole answer path: what the person ticks, types and chooses in the real controls reaches
    /// the flow (Shell's `welcome` and `questions`), including a choice made with no notification (the window
    /// reads every input back as it answers).
    #[test]
    fn what_the_person_ticks_types_and_chooses_reaches_the_flow() {
        let _menus = MENUS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        on_hidden_desktop();
        let (replies_tx, replies_rx) = channel();
        let (inbox, progress) = (Inbox::default(), Arc::new(Progress::default()));
        let hwnd = open(replies_tx, inbox.clone(), progress.clone(), Some((false, 96)));
        let shell = Shell { hwnd: hwnd as isize, inbox, replies: Mutex::new(replies_rx), progress, asked: AtomicU32::new(0), close_ask: AtomicU32::new(0), closing: AtomicBool::new(false) };
        let offer = Offer { server: "https://sync.example.com".into(), vault: "V".into(), who: "W".into(), outdated: false, folder: PathBuf::from(r"C:\\V"), plain: String::new(), trust: false, more: true };
        let folder = |path: &str| Folder { path: path.into(), files: 1, bytes: 0, more: false };
        let asked = Questions { vault: "V".into(), ask_person: true, device_name: "PC".into(), folders: ["Archive", "Library", "Notes", "Notes/2024"].map(folder).to_vec(), files: vec![] };

        let (choice, answers) = std::thread::scope(|scope| {
            let flow = scope.spawn(|| {
                on_hidden_desktop();
                (shell.welcome(&offer), shell.questions(&asked))
            });
            let person = std::panic::catch_unwind(|| {
                pump_until(hwnd, showing("Welcome"));
                unsafe { SendMessageW(input(Field::Trust), BM_SETCHECK, BST_CHECKED as usize, 0) };
                click(Action::SetUp);

                pump_until(hwnd, showing("Names"));
                click(Action::Continue);
                pump_until(hwnd, || with(|state| matches!(&state.screen, Some(Screen::Names(form)) if form.missing)) == Some(true));
                unsafe {
                    SetWindowTextW(input(Field::PersonName), wide("Basia").as_ptr());
                    SetWindowTextW(input(Field::DeviceName), wide("Desk").as_ptr());
                }
                click(Action::Continue);

                pump_until(hwnd, showing("Folders"));
                // The keyboard: to Notes, open it, into 2024, and its menu: from Keep (highlighted) down twice to
                // "Don't keep on this device".
                let tree = input(Field::Folders);
                for key in [VK_END, VK_RIGHT, VK_RIGHT] {
                    press(hwnd, tree, key);
                }
                menu_keys(&[VK_DOWN, VK_DOWN, VK_RETURN]);
                press(hwnd, tree, VK_RETURN);
                assert_eq!(window_text(tree), "2024 in Notes: Don't keep on this device.", "a screen reader hears the choice");

                // The mouse: Library's mode icon, then "On demand on this device" (the second item).
                menu_keys(&[VK_DOWN, VK_DOWN, VK_RETURN]);
                click_mode(tree, 1);
                // On demand shows the quiet period: the screen is laid out again, the tree made anew with the focus.
                pump_until(hwnd, || with(|state| state.controls.iter().any(|c| matches!(c, Control::Input { field: Field::QuietDays, .. })))== Some(true));
                let tree = input(Field::Folders);
                assert_eq!(unsafe { GetFocus() }, tree, "the focus stays in the tree");
                assert_eq!(window_text(tree), "Library: On demand on this device.");
                click(Action::SetUp);
            });
            if let Err(failed) = person {
                // The window goes, and its answers with it, so the flow's thread stops waiting and the test fails
                // rather than hangs.
                STATE.with(|cell| cell.borrow_mut().take());
                let _ = flow.join();
                std::panic::resume_unwind(failed);
            }
            flow.join().expect("the flow's thread")
        });
        unsafe { DestroyWindow(hwnd) };

        assert_eq!(choice, Choice::SetUp { trust: true });
        let answers = answers.expect("answered").expect("asked");
        let folders = vec![FolderChoice { path: "Library".into(), mode: Mode::Demand }, FolderChoice { path: "Notes/2024".into(), mode: Mode::Skip }];
        assert_eq!(answers, Answers { person_name: Some("Basia".into()), device_name: Some("Desk".into()), folders, quiet_days: QUIET_DAYS_DEFAULT }, "only what was chosen, parents first");
    }

    /// Presses `key` on `control`, as the message loop would get it.
    fn press(main: HWND, control: HWND, key: u16) {
        unsafe { SetFocus(control) };
        handle(main, &MSG { hwnd: control, message: WM_KEYDOWN, wParam: key as usize, lParam: 1, time: 0, pt: POINT { x: 0, y: 0 } });
    }

    /// Held by every test that opens a mode menu: Windows tracks one menu at a time, so a second one opened on
    /// another test's thread closes the first and leaves its keys unread.
    static MENUS: Mutex<()> = Mutex::new(());

    /// The keys the next mode menu gets once it is open.
    fn menu_keys(keys: &[u16]) {
        tree_control::MENU_KEYS.with(|script| *script.borrow_mut() = keys.to_vec());
    }

    /// Clicks the mode icon of the row in `slot` (0: the top one on show).
    fn click_mode(tree: HWND, slot: usize) {
        let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe { GetClientRect(tree, &mut client) };
        let icon = screens::tree_row(1.0, client.right, slot, 0).mode;
        let at = ((icon.top + icon.height() / 2) << 16) | (icon.left + icon.width() / 2);
        unsafe { SendMessageW(tree, windows_sys::Win32::UI::WindowsAndMessaging::WM_LBUTTONDOWN, 0, at as LPARAM) };
    }

    fn window_text(hwnd: HWND) -> String {
        let mut buffer = [0u16; 256];
        let read = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) }.max(0) as usize;
        String::from_utf16_lossy(&buffer[..read])
    }

    /// The folder tree as it is now on screen.
    fn tree_now() -> FolderTree {
        match with(|state| state.screen.clone()).flatten() {
            Some(Screen::Folders(form)) => form.tree,
            other => panic!("not the folder question: {other:?}"),
        }
    }

    /// The paths the person chose for, with their modes.
    fn chosen() -> Vec<(String, Mode)> {
        tree_now().choices().into_iter().map(|choice| (choice.path, choice.mode)).collect()
    }

    /// The tree's scroll bar: (position, last row, rows on show).
    fn scroll_bar(tree: HWND) -> (i32, i32, u32) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetScrollInfo, SB_VERT, SCROLLINFO, SIF_ALL};
        let mut info = SCROLLINFO { cbSize: size_of::<SCROLLINFO>() as u32, fMask: SIF_ALL, nMin: 0, nMax: 0, nPage: 0, nPos: 0, nTrackPos: 0 };
        unsafe { GetScrollInfo(tree, SB_VERT, &mut info) };
        (info.nPos, info.nMax, info.nPage)
    }

    /// Lets a posted relayout happen, and gives back the (perhaps new) tree control.
    fn settle(hwnd: HWND) -> HWND {
        let until = Instant::now() + Duration::from_millis(100);
        pump_until(hwnd, || Instant::now() > until);
        input(Field::Folders)
    }

    /// Scrolled by the wheel and the scroll bar, a click on a row's mode icon chooses for the folder on show there;
    /// from the keyboard the menu opens on a row scrolled away (scrolling it back), starts on the current mode
    /// (Enter alone keeps it, from Demand and from Skip), and a held Enter or Space opens it only once.
    #[test]
    fn scrolled_rows_choose_their_own_folder_and_the_keyboard_menu_follows_the_selection() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SB_LINEDOWN, SB_LINEUP, SB_PAGEDOWN, SB_TOP, SPI_GETWHEELSCROLLLINES, SystemParametersInfoW, WM_MOUSEWHEEL, WM_VSCROLL};
        let _menus = MENUS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        on_hidden_desktop();
        let (replies_tx, _replies_rx) = channel();
        let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        let names: Vec<String> = (0..20).map(|i| format!("F{i:02}")).collect();
        apply(Update::Show { ask: 1, screen: Screen::Folders(folders_form(&names.iter().map(String::as_str).collect::<Vec<_>>(), &[])) });
        let mut tree = input(Field::Folders);
        let page = screens::TREE_ROWS_MAX as i32;
        assert_eq!(scroll_bar(tree), (0, 19, page as u32), "20 rows, 8 on show");

        // The wheel: down a notch scrolls by the person's setting, up a notch back.
        let mut lines: u32 = 3;
        unsafe { SystemParametersInfoW(SPI_GETWHEELSCROLLLINES, 0, &mut lines as *mut u32 as *mut _, 0) };
        let notch = if lines == u32::MAX { page } else { (lines as i32).min(20 - page) };
        let wheel = |delta: i16| unsafe { SendMessageW(tree, WM_MOUSEWHEEL, (delta as u16 as usize) << 16, 0) };
        wheel(-120);
        assert_eq!((tree_now().scroll as i32, scroll_bar(tree).0), (notch, notch), "down a notch");
        wheel(120);
        assert_eq!(tree_now().scroll, 0, "and up again");

        // The scroll bar: lines and pages, never past the last page.
        let bar = |code: i32| unsafe { SendMessageW(tree, WM_VSCROLL, code as usize, 0) };
        bar(SB_LINEDOWN);
        bar(SB_LINEDOWN);
        assert_eq!(tree_now().scroll, 2);
        bar(SB_PAGEDOWN);
        assert_eq!(tree_now().scroll, 10);
        bar(SB_PAGEDOWN);
        assert_eq!((tree_now().scroll, scroll_bar(tree).0), (12, 12), "the last page");
        bar(SB_LINEUP);
        assert_eq!(tree_now().scroll, 11);

        // A click on the third row's mode icon is F13's (11 + 2), not F02's: from no highlight, three down is "Don't keep".
        menu_keys(&[VK_DOWN, VK_DOWN, VK_DOWN, VK_RETURN]);
        click_mode(tree, 2);
        assert_eq!(chosen(), [("F13".to_string(), Mode::Skip)]);
        let clicked = tree_control::MENU_AT.with(Cell::get);

        // Scrolled away, Enter still opens F13's menu, under its row once scrolled back.
        bar(SB_TOP);
        assert_eq!(tree_now().scroll, 0, "premise: F13 is out of view");
        menu_keys(&[VK_UP, VK_RETURN]);
        press(hwnd, tree, VK_RETURN);
        assert_eq!(chosen(), [("F13".to_string(), Mode::Demand)], "from Don't keep, one up is On demand");
        assert_eq!(tree_now().scroll, 13 + 1 - page as usize, "F13 is the last row on show");
        let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe { GetClientRect(tree, &mut client) };
        let row = screens::tree_row(1.0, client.right, page as usize - 1, 0);
        let mut under = POINT { x: row.mode.left, y: row.rect.bottom };
        unsafe { windows_sys::Win32::Graphics::Gdi::ClientToScreen(tree, &mut under) };
        assert_eq!(tree_control::MENU_AT.with(Cell::get), (under.x, under.y), "under the row's mode icon");
        assert_ne!(clicked, (under.x, under.y), "premise: the click's menu opened elsewhere, at the click");
        tree = settle(hwnd);

        // Enter alone keeps the current mode: the menu starts on it, from On demand and from Don't keep.
        menu_keys(&[VK_RETURN]);
        press(hwnd, tree, VK_RETURN);
        assert_eq!(chosen(), [("F13".to_string(), Mode::Demand)]);
        menu_keys(&[VK_DOWN, VK_RETURN]);
        press(hwnd, tree, VK_SPACE);
        assert_eq!(chosen(), [("F13".to_string(), Mode::Skip)], "Space opens it too");
        tree = settle(hwnd);
        menu_keys(&[VK_RETURN]);
        press(hwnd, tree, VK_RETURN);
        assert_eq!(chosen(), [("F13".to_string(), Mode::Skip)]);

        // A held Enter or Space (Windows' repeat) opens no menu; the menu key and Shift+F10 do.
        for key in [VK_RETURN, VK_SPACE] {
            menu_keys(&[VK_UP, VK_RETURN]);
            unsafe { SetFocus(tree) };
            handle(hwnd, &MSG { hwnd: tree, message: WM_KEYDOWN, wParam: key as usize, lParam: 1 | (1 << 30), time: 0, pt: POINT { x: 0, y: 0 } });
            assert!(tree_control::MENU_KEYS.with(|keys| !keys.borrow().is_empty()), "key {key:#x} held: no menu");
            assert_eq!(chosen(), [("F13".to_string(), Mode::Skip)]);
        }
        menu_keys(&[VK_ESCAPE]);
        press(hwnd, tree, windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_APPS);
        assert!(tree_control::MENU_KEYS.with(|keys| keys.borrow().is_empty()), "the menu key opens it");
        menu_keys(&[VK_ESCAPE]);
        unsafe { SendMessageW(tree, windows_sys::Win32::UI::WindowsAndMessaging::WM_CONTEXTMENU, tree as WPARAM, -1isize as LPARAM) };
        assert!(tree_control::MENU_KEYS.with(|keys| keys.borrow().is_empty()), "Shift+F10 opens it");
        assert_eq!(chosen(), [("F13".to_string(), Mode::Skip)], "Esc chose nothing");
        unsafe { DestroyWindow(hwnd) };
    }

    /// A vault as people have them: folders in folders, long names, names in other alphabets, notes (which have no size
    /// to show) between attachments, and notes of the top level after every folder. `per_folder` files in each folder.
    fn grown_vault(folders: usize, per_folder: usize) -> FolderTree {
        let names = ["Zażółć gęślą jaźń", "日本語のとても長いフォルダー名です", "Семейный архив", "👩‍👩‍👧‍👦 família", "العائلة", "e\u{301}te\u{301} with a name that is far too long for any row of this list to show", "2024"];
        let mut paths: Vec<String> = Vec::new();
        for index in 0..folders {
            // Chains twelve deep: each folder in the one before it, every twelfth at the top level.
            let own = format!("{index:03} {}", names[index % names.len()]);
            let path = if index % 12 == 0 { own } else { format!("{}/{own}", paths[index - 1]) };
            paths.push(path);
        }
        let file = |path: String, index: usize| crate::join_choices::VaultFile { path, size: if index.is_multiple_of(3) { 1_000 * index as u64 } else { 0 } };
        let mut files: Vec<_> = paths.iter().flat_map(|path| (0..per_folder).map(move |index| (path, index))).map(|(path, index)| file(format!("{path}/{} {index}.md", names[index % names.len()]), index)).collect();
        files.extend((0..12).map(|index| file(format!("{} at the top {index}.md", names[index % names.len()]), index)));
        let folders: Vec<Folder> = paths.iter().map(|path| Folder { path: path.clone(), files: 3, bytes: 0, more: false }).collect();
        let mut tree = FolderTree::with_files(&folders, &files);
        for index in 0..tree.len() {
            tree.set_open(index, true);
        }
        tree
    }

    /// This process's (GDI, USER) objects: Windows ends at about 10,000 of each.
    fn drawing_objects() -> (u32, u32) {
        use windows_sys::Win32::System::Threading::{GR_GDIOBJECTS, GR_USEROBJECTS, GetCurrentProcess, GetGuiResources};
        unsafe { (GetGuiResources(GetCurrentProcess(), GR_GDIOBJECTS), GetGuiResources(GetCurrentProcess(), GR_USEROBJECTS)) }
    }

    /// The whole list can be scrolled through, wheel notch by wheel notch, with the mouse over it and a choice changed
    /// on the way: every row is drawn, a note's without a size too, at 100% and at 150%.
    #[test]
    fn a_grown_vaults_list_is_scrolled_to_its_end_and_every_row_drawn() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SB_PAGEUP, WM_MOUSEWHEEL, WM_VSCROLL};
        let _menus = MENUS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        on_hidden_desktop();
        for dpi in [96, 144] {
            let (replies_tx, _replies_rx) = channel();
            let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, dpi)));
            let form = FoldersForm { vault: "V".into(), tree: grown_vault(14, 4), quiet_days: 7 };
            let rows = form.tree.len();
            assert!((0..rows).any(|node| screens::tree_row_words(form.tree.node(node)).1.is_empty()), "premise: some rows have no size to show");
            apply(Update::Show { ask: 1, screen: Screen::Folders(form) });
            let mut tree = input(Field::Folders);
            tree_control::DRAWN.with(|drawn| drawn.borrow_mut().clear());
            let last = rows - screens::TREE_ROWS_MAX;
            let mut chosen_on_the_way = false;
            // Drawn by the message itself: on a desktop nobody sees, Windows needn't ask for it.
            let draw = |tree: HWND| unsafe { SendMessageW(tree, WM_PAINT, 0, 0) };
            draw(tree);
            let before = drawing_objects();
            while tree_now().scroll < last {
                let scrolled = tree_now().scroll;
                unsafe {
                    SendMessageW(tree, WM_MOUSEWHEEL, (-120i16 as u16 as usize) << 16, 0);
                    SendMessageW(tree, WM_MOUSEMOVE, 0, (100 << 16) | 100);
                }
                draw(tree);
                assert!(tree_now().scroll > scrolled, "a notch scrolls on");
                if !chosen_on_the_way && tree_now().scroll > last / 2 {
                    menu_keys(&[VK_DOWN, VK_DOWN, VK_RETURN]);
                    click_mode(tree, 3);
                    chosen_on_the_way = true;
                    // Something is on demand now: the quiet period is asked too, and the list is made again.
                    let kept = tree_now().scroll;
                    tree = settle(hwnd);
                    assert_eq!(tree_now().scroll, kept, "the list stays where it was");
                }
            }
            assert_eq!(chosen().len(), 1, "premise: a choice was made on the way");
            let drawn = tree_control::DRAWN.with(|drawn| drawn.borrow().len());
            assert_eq!(drawn, rows, "every row was drawn");
            unsafe { SendMessageW(tree, WM_VSCROLL, SB_PAGEUP as usize, 0) };
            draw(tree);
            let after = drawing_objects();
            // Other tests' windows come and go meanwhile; a leak would be one or more a row.
            assert!(after.0 < before.0 + rows as u32 / 2 && after.1 < before.1 + rows as u32 / 2, "drawing uses nothing up: {before:?}, then {after:?}");
            unsafe { DestroyWindow(hwnd) };
        }
    }

    /// The chevron opens and closes a folder without selecting it; a double click on a row does both; where a
    /// folder without subfolders would have its chevron, a click selects it.
    #[test]
    fn the_chevron_and_a_double_click_open_and_close_and_a_leafs_chevron_place_selects() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{WM_LBUTTONDBLCLK, WM_LBUTTONDOWN};
        on_hidden_desktop();
        let (replies_tx, _replies_rx) = channel();
        let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        apply(Update::Show { ask: 1, screen: Screen::Folders(folders_form(&["Archive", "Notes", "Notes/2024", "Work"], &[])) });
        let tree = input(Field::Folders);
        let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe { GetClientRect(tree, &mut client) };
        let at = |rect: Rect| ((rect.top + rect.height() / 2) << 16 | (rect.left + rect.width() / 2)) as LPARAM;
        let row = |slot: usize| screens::tree_row(1.0, client.right, slot, 0);

        unsafe { SendMessageW(tree, WM_LBUTTONDOWN, 0, at(row(1).chevron)) };
        assert!(tree_now().is_open(1) && tree_now().selected == 0, "Notes opens; the selection stays on Archive");
        unsafe { SendMessageW(tree, WM_LBUTTONDOWN, 0, at(row(1).chevron)) };
        assert!(!tree_now().is_open(1), "and closes");
        unsafe { SendMessageW(tree, WM_LBUTTONDBLCLK, 0, at(row(1).text)) };
        assert!(tree_now().is_open(1) && tree_now().selected == 1, "a double click opens it and selects it");
        unsafe { SendMessageW(tree, WM_LBUTTONDOWN, 0, at(row(0).chevron)) };
        assert_eq!(tree_now().selected, 0, "Archive has no subfolders: its chevron's place selects it");
        unsafe { DestroyWindow(hwnd) };
    }

    /** The name a screen reader reads for `hwnd`: its client object's `accName`, through Windows' own (oleacc). */
    fn accessible_name(hwnd: HWND) -> String {
        use windows_sys::Win32::Foundation::SysFreeString;
        use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
        use windows_sys::Win32::UI::Accessibility::AccessibleObjectFromWindow;
        use windows_sys::Win32::UI::WindowsAndMessaging::OBJID_CLIENT;
        /** A VARIANT holding VT_I4 0: CHILDID_SELF. */
        #[repr(C)]
        struct Variant {
            vt: u16,
            reserved: [u16; 3],
            value: [u64; 2],
        }
        /** IAccessible's vtable as far as get_accName: IUnknown (3), IDispatch (4), get_accParent, get_accChildCount,
            get_accChild, then get_accName. */
        #[repr(C)]
        struct Vtable {
            unknown: [usize; 2],
            release: unsafe extern "system" fn(*mut core::ffi::c_void) -> u32,
            dispatch: [usize; 4],
            parent_count_child: [usize; 3],
            get_acc_name: unsafe extern "system" fn(*mut core::ffi::c_void, Variant, *mut *mut u16) -> i32,
        }
        const IID_IACCESSIBLE: windows_sys::core::GUID = windows_sys::core::GUID::from_u128(0x618736e0_3c3d_11cf_810c_00aa00389b71);
        // SAFETY: Windows' own accessible object for our window, used through IAccessible's documented vtable
        // layout and released after; the BSTR it hands back is freed.
        unsafe {
            CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
            let mut object: *mut core::ffi::c_void = null_mut();
            assert_eq!(AccessibleObjectFromWindow(hwnd, OBJID_CLIENT as u32, &IID_IACCESSIBLE, &mut object), 0, "no accessible object");
            let vtable = &**(object as *const *const Vtable);
            let mut name: *mut u16 = null_mut();
            let hr = (vtable.get_acc_name)(object, Variant { vt: 3, reserved: [0; 3], value: [0; 2] }, &mut name);
            assert!(hr >= 0, "get_accName failed: {hr:#x}");
            let text = if name.is_null() { String::new() } else { String::from_utf16_lossy(std::slice::from_raw_parts(name, (0..).take_while(|&i| *name.add(i) != 0).count())) };
            SysFreeString(name);
            (vtable.release)(object);
            text
        }
    }

    thread_local! {
        /** The name changes Windows reported for this thread's windows: (window, object id, child id). */
        static NAME_CHANGES: std::cell::RefCell<Vec<(isize, i32, i32)>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    unsafe extern "system" fn name_changed(_hook: windows_sys::Win32::UI::Accessibility::HWINEVENTHOOK, _event: u32, hwnd: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
        NAME_CHANGES.with(|changes| changes.borrow_mut().push((hwnd as isize, object, child)));
    }

    /// A screen reader hears the selected folder: the tree's accessible name is its description, and moving the
    /// selection says the name changed, for the tree's client object (the one that has the focus).
    #[test]
    fn a_screen_reader_hears_the_selected_folder_and_when_it_changes() {
        use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent};
        use windows_sys::Win32::UI::WindowsAndMessaging::{EVENT_OBJECT_NAMECHANGE, OBJID_CLIENT, WINEVENT_OUTOFCONTEXT};
        on_hidden_desktop();
        let (replies_tx, _replies_rx) = channel();
        let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        apply(Update::Show { ask: 1, screen: Screen::Folders(folders_form(&["Notes", "Notes/2024", "Work"], &[])) });
        let tree = input(Field::Folders);
        assert_eq!(accessible_name(tree), "Notes: Keep on this device. Has subfolders, closed.");

        let thread = unsafe { windows_sys::Win32::System::Threading::GetCurrentThreadId() };
        // SAFETY: an out-of-context hook on this thread's own events, removed below.
        let hook = unsafe { SetWinEventHook(EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE, null_mut(), Some(name_changed), std::process::id(), thread, WINEVENT_OUTOFCONTEXT) };
        assert!(!hook.is_null(), "premise: the hook is set");
        press(hwnd, tree, VK_DOWN);
        pump_until(hwnd, || NAME_CHANGES.with(|changes| !changes.borrow().is_empty()));
        // A moment more, for any further event.
        let until = Instant::now() + Duration::from_millis(200);
        pump_until(hwnd, || Instant::now() > until);
        unsafe { UnhookWinEvent(hook) };
        let changes = NAME_CHANGES.with(|changes| changes.take());
        assert!(changes.contains(&(tree as isize, OBJID_CLIENT, 0)), "the focused client object says its name changed: {changes:?}");
        assert_eq!(accessible_name(tree), "Work: Keep on this device.");
        unsafe { DestroyWindow(hwnd) };
    }

    /// Enter on the tree opens its menu and never presses Set up; Esc in the menu only closes the menu.
    #[test]
    fn enter_on_the_tree_opens_its_menu_and_esc_there_only_closes_it() {
        let _menus = MENUS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        on_hidden_desktop();
        let (replies_tx, replies_rx) = channel();
        let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        apply(Update::Show { ask: 1, screen: Screen::Folders(folders_form(&["Notes", "Notes/2024"], &[])) });
        let tree = input(Field::Folders);
        for key in [VK_RETURN, VK_SPACE] {
            menu_keys(&[VK_ESCAPE]);
            press(hwnd, tree, key);
            assert!(tree_control::MENU_KEYS.with(|script| script.borrow().is_empty()), "key {key:#x}: the menu opened (and took its keys)");
            assert!(replies_rx.try_recv().is_err(), "key {key:#x}: the screen was answered");
            assert!(with(|state| state.screen.is_some() && state.exit.is_none()) == Some(true), "setup goes on");
        }
        let Some(Screen::Folders(form)) = with(|state| state.screen.clone()).flatten() else { panic!("the folder question") };
        assert!(form.tree.choices().is_empty(), "Esc chose nothing");
        // Elsewhere Enter still answers: from the Set up button.
        let set_up = with(|state| state.button(Action::SetUp)).flatten().expect("Set up");
        press(hwnd, set_up, VK_RETURN);
        assert_eq!(replies_rx.try_recv().map(|reply| reply.action).ok(), Some(Action::SetUp));
        unsafe { DestroyWindow(hwnd) };
    }

    /// Enter and Esc in a list that is open choose in the list and close it, as in any Windows dialog; they never
    /// answer the screen (Esc there would cancel setup).
    #[test]
    fn enter_and_esc_in_an_open_list_close_the_list_and_never_answer() {
        use windows_sys::Win32::UI::WindowsAndMessaging::CB_SHOWDROPDOWN;
        on_hidden_desktop();
        let (replies_tx, replies_rx) = channel();
        let hwnd = open(replies_tx, Inbox::default(), Arc::new(Progress::default()), Some((false, 96)));
        apply(Update::Show { ask: 1, screen: Screen::Folders(folders_form(&["Notes"], &["Notes"])) });
        let list = input(Field::QuietDays);
        for key in [VK_RETURN, VK_ESCAPE] {
            unsafe {
                SetFocus(list);
                SendMessageW(list, CB_SHOWDROPDOWN, 1, 0);
            }
            assert!(list_is_open(list), "premise: the list is open");
            let press = MSG { hwnd: list, message: WM_KEYDOWN, wParam: key as usize, lParam: 1, time: 0, pt: POINT { x: 0, y: 0 } };
            handle(hwnd, &press);
            assert!(replies_rx.try_recv().is_err(), "key {key:#x}: the screen was answered");
            assert!(!list_is_open(list), "key {key:#x}: the list took it and closed");
        }
        // The list closed: now Enter answers the screen (its primary button, Set up).
        let press = MSG { hwnd: list, message: WM_KEYDOWN, wParam: VK_RETURN as usize, lParam: 1, time: 0, pt: POINT { x: 0, y: 0 } };
        handle(hwnd, &press);
        assert_eq!(replies_rx.try_recv().map(|reply| reply.action).ok(), Some(Action::SetUp), "premise: Enter does answer once the list is closed");
        unsafe { DestroyWindow(hwnd) };
    }
}
