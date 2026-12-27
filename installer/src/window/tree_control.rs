/*
    ──────────────────────────────
         The folder tree control
    ──────────────────────────────
    The folder question's tree, as the plugin's Sharing view shows it: a child window of our own class that
    draws the rows of `FoldersForm::tree` (folder_tree.rs) itself, scrolls them, takes clicks and keys, and
    opens the mode menu ("Keep on this device" / "On demand on this device" / "Don't keep on this device").
    Windows has no themable tree that looks like Obsidian's, so it is drawn here, as the buttons are.

    → KEY: the model is the screen's own (`State::screen`), changed in place, so a rebuild for the quiet period,
      a new DPI or look keeps what is open, selected and chosen; nothing is read back from the control.
    → KEY (screen readers): the control's window text is always the selected row's description
      (`FolderTree::describe`, which puts the place, the mode and whether it is open in words), and Windows'
      default accessible object takes the window text as the client's name (tested). WM_SETTEXT only reports
      the window object's name change, so `refresh` reports the client's too, which is the focused one. That is
      all: the tree is a plain client to a screen reader, with no tree role, levels or states of its own. The
      menu is a real Windows menu, its owner-drawn items named through MSAAMENUINFO, the current one checked.
    → GOTCHA: TrackPopupMenuEx runs its own message loop until the menu closes, sending messages back here;
      no state borrow is held across it (the window's header GOTCHA).
*/

use std::cell::Cell;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute};
use windows_sys::Win32::Graphics::Gdi::{
    BeginPaint, ClientToScreen, CreateSolidBrush, DT_CALCRECT, DT_END_ELLIPSIS, DT_NOPREFIX, DT_RIGHT, DT_SINGLELINE, DT_VCENTER, DeleteObject, EndPaint,
    HBRUSH, HDC, HFONT, HGDIOBJ, InvalidateRect, PAINTSTRUCT, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
};
use windows_sys::Win32::UI::Accessibility::{MSAA_MENU_SIG, MSAAMENUINFO, NotifyWinEvent};
use windows_sys::Win32::UI::Controls::{DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_CHECKED, ODS_SELECTED, ODT_MENU, SetScrollInfo, SetWindowTheme, WM_MOUSELEAVE};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SetFocus, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent, VK_APPS, VK_DOWN, VK_END, VK_HOME, VK_LEFT, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SPACE, VK_UP,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CHILDID_SELF, CS_DBLCLKS, CreatePopupMenu, EVENT_OBJECT_NAMECHANGE, OBJID_CLIENT, PM_REMOVE, PeekMessageW, WM_CHAR, DLGC_WANTARROWS, DLGC_WANTCHARS, DLGC_WANTMESSAGE, DefWindowProcW, DestroyMenu, GetClientRect, GetParent, GetScrollInfo, GetWindowTextLengthW,
    GetWindowTextW, InsertMenuItemW, LoadCursorW, IDC_ARROW, MENUINFO, MENUITEMINFOW, MFS_CHECKED, MFT_OWNERDRAW, MIIM_DATA, MIIM_FTYPE, MIIM_ID, MIIM_STATE, MIM_BACKGROUND,
    MIM_STYLE, MNS_NOCHECK, MSG, MSGF_MENU, PostMessageW, RegisterClassExW, SB_BOTTOM, SB_LINEDOWN, SB_LINEUP, SB_PAGEDOWN, SB_PAGEUP, SB_THUMBPOSITION, SB_THUMBTRACK, SB_TOP,
    SB_VERT, SCROLLINFO, SIF_PAGE, SIF_POS, SIF_RANGE, SIF_TRACKPOS, SPI_GETWHEELSCROLLLINES, SetMenuInfo, SetWindowTextW, SystemParametersInfoW, TPM_LEFTALIGN,
    TPM_NONOTIFY, TPM_RETURNCMD, TPM_TOPALIGN, TPM_VERTICAL, TPMPARAMS, TrackPopupMenuEx, WM_CONTEXTMENU, WM_DRAWITEM, WM_ENTERIDLE, WM_ERASEBKGND, WM_GETDLGCODE,
    WM_KEYDOWN, WM_KILLFOCUS, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_MEASUREITEM, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_PAINT, WM_SETFOCUS,
    WM_SIZE, WM_VSCROLL, WNDCLASSEXW,
};

use super::{GdiMeasure, State, blit, colorref, draw_text, with};
use crate::folder_tree::{FolderTree, Key};
use crate::join_choices::Mode;
use crate::paint::{Canvas, Icon, Palette, Rect, Rgb};
use crate::screens::{self, Field, Font, Measure, Screen, TreePart};
use crate::win::wide;

/** The tree's window class. */
pub(super) const CLASS: &str = "OxidianFolderTree";

thread_local! {
    /** The row (its node) and part under the mouse, drawn lighter. */
    static HOVER: Cell<Option<(usize, TreePart)>> = const { Cell::new(None) };
    /** Wheel movement not yet a whole row (a precise touchpad sends small steps). */
    static WHEEL: Cell<i32> = const { Cell::new(0) };
    /**
     * The open menu: its mode (checked), whether the keyboard opened it (then the menu starts on it), and whether
     * it has been on screen yet (its first idle moment readies it).
     */
    static MENU: Cell<Option<(Mode, bool, bool)>> = const { Cell::new(None) };
}

#[cfg(feature = "screenshots")]
thread_local! {
    /** A screenshot to take of the next menu once it has settled (shots.rs), given the menu's window. */
    pub(super) static MENU_SHOT: std::cell::RefCell<Option<MenuShot>> = std::cell::RefCell::new(None);
    static MENU_POPUP: Cell<isize> = const { Cell::new(0) };
}

/** What shots.rs does with an open menu's window. */
#[cfg(feature = "screenshots")]
pub(super) type MenuShot = Box<dyn FnOnce(HWND)>;

/** The screenshot timer's id on the tree (window.rs uses 1, shots.rs 77). */
#[cfg(feature = "screenshots")]
const TIMER_MENU_SHOT: usize = 78;

/// Takes the pending menu screenshot, then closes the menu.
#[cfg(feature = "screenshots")]
unsafe extern "system" fn menu_shot(hwnd: HWND, _message: u32, _id: usize, _time: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{EndMenu, KillTimer};
    // SAFETY: our own timer, and the menu this thread has open.
    unsafe { KillTimer(hwnd, TIMER_MENU_SHOT) };
    if let Some(shot) = MENU_SHOT.with(|shot| shot.borrow_mut().take()) {
        shot(MENU_POPUP.with(Cell::get) as HWND);
    }
    unsafe { EndMenu() };
}

/// Tests only: a menu still open after 5 s is closed, so a test whose keys went astray fails instead of hanging.
#[cfg(test)]
unsafe extern "system" fn close_stuck_menu(hwnd: HWND, _message: u32, id: usize, _time: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{EndMenu, KillTimer};
    // SAFETY: our own timer, and the menu this thread has open.
    unsafe {
        KillTimer(hwnd, id);
        EndMenu();
    }
}

/** The stuck-menu timer's id on the tree (tests only). */
#[cfg(test)]
const STUCK_MENU_TIMER: usize = 79;

#[cfg(test)]
thread_local! {
    /** Where the last menu was asked to open, in screen pixels. */
    pub(super) static MENU_AT: Cell<(i32, i32)> = const { Cell::new((0, 0)) };
    /** Keys a test presses in the next menu once it is open (after the window's own). */
    pub(super) static MENU_KEYS: std::cell::RefCell<Vec<u16>> = const { std::cell::RefCell::new(Vec::new()) };
    /** Every node whose row was drawn to the end since the test began. */
    pub(super) static DRAWN: std::cell::RefCell<std::collections::BTreeSet<usize>> = const { std::cell::RefCell::new(std::collections::BTreeSet::new()) };
}

/** @description Registers the tree's window class (once per run; again is harmless). */
pub(super) fn register() {
    let class = wide(CLASS);
    // SAFETY: registering our own class; the strings outlive the call.
    unsafe {
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_DBLCLKS,
            lpfnWndProc: Some(tree_proc),
            hInstance: windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(null()),
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            lpszClassName: class.as_ptr(),
            ..std::mem::zeroed()
        };
        // RECOVER: fails only when it is registered already (a second window in the same run, as in tests).
        RegisterClassExW(&wc);
    }
}

/** @description Readies a new tree control: dark scroll bar in the dark look, its scroll range and its name. */
pub(super) fn created(hwnd: HWND) {
    if with(|state| state.theme.dark).unwrap_or(false) {
        let theme = wide("DarkMode_Explorer");
        // RECOVER: looks only; an older Windows keeps a light scroll bar.
        unsafe { SetWindowTheme(hwnd, theme.as_ptr(), null()) };
    }
    refresh(hwnd, true);
}

/// Runs `f` on the folder tree on show; None when the folder question isn't on show (or the state is busy).
fn with_tree<R>(f: impl FnOnce(&mut FolderTree, &State) -> R) -> Option<R> {
    with(|state| {
        let mut screen = state.screen.take();
        let result = match &mut screen {
            Some(Screen::Folders(form)) => Some(f(&mut form.tree, state)),
            _ => None,
        };
        state.screen = screen;
        result
    })
    .flatten()
}

/// The rows that fit in the control at once.
fn page(hwnd: HWND) -> usize {
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: reads our own control's size.
    unsafe { GetClientRect(hwnd, &mut client) };
    let row = with(|state| state.px(screens::TREE_ROW)).unwrap_or(30).max(1);
    (client.bottom / row).max(1) as usize
}

/// After the tree changed: keeps the selection on show (when `follow`), sets the scroll bar and the control's
/// name, and repaints.
fn refresh(hwnd: HWND, follow: bool) {
    let page = page(hwnd);
    let Some((rows, scroll, name)) = with_tree(|tree, _| {
        if tree.is_empty() {
            return (0, 0, String::new());
        }
        if follow {
            tree.scroll_to_selected(page);
        } else {
            tree.scroll_by(0, page);
        }
        (tree.rows().len(), tree.scroll, tree.describe(tree.selected))
    }) else {
        return;
    };
    let info = SCROLLINFO {
        cbSize: size_of::<SCROLLINFO>() as u32,
        fMask: SIF_RANGE | SIF_PAGE | SIF_POS,
        nMin: 0,
        nMax: rows.saturating_sub(1) as i32,
        nPage: page as u32,
        nPos: scroll as i32,
        nTrackPos: 0,
    };
    // SAFETY: our own control; the name is NUL-terminated and copied by Windows.
    unsafe {
        SetScrollInfo(hwnd, SB_VERT, &info, 1);
        if window_text(hwnd) != name {
            SetWindowTextW(hwnd, wide(&name).as_ptr());
            // The focused client object's name changed too (WM_SETTEXT only says so for the window object).
            NotifyWinEvent(EVENT_OBJECT_NAMECHANGE, hwnd, OBJID_CLIENT, CHILDID_SELF as i32);
        }
        InvalidateRect(hwnd, null(), 0);
    }
}

/// The control's window text (its accessible name).
fn window_text(hwnd: HWND) -> String {
    // SAFETY: a read of our own control's text into a buffer sized by it.
    unsafe {
        let mut buffer = vec![0u16; GetWindowTextLengthW(hwnd).max(0) as usize + 1];
        let read = GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32).max(0) as usize;
        String::from_utf16_lossy(&buffer[..read])
    }
}

/// Chooses `mode` for `node`; when that shows or hides the quiet period, lays the screen out again.
fn choose(hwnd: HWND, node: usize, mode: Mode) {
    let toggled = with(|state| match &mut state.screen {
        Some(Screen::Folders(form)) => {
            let before = form.asks_quiet_days();
            form.tree.choose(node, mode);
            form.tree.selected = node;
            form.asks_quiet_days() != before
        }
        _ => false,
    });
    refresh(hwnd, true);
    if toggled == Some(true) && with(|state| state.relayout.replace(Field::Folders).is_none()) == Some(true) {
        // SAFETY: a payload-free message to our own window; posted, so this control isn't destroyed under itself.
        unsafe { PostMessageW(GetParent(hwnd), super::WM_RELAYOUT, 0, 0) };
    }
}

/// The node and part at (x, y) in the control, if a row is there.
fn hit(hwnd: HWND, x: i32, y: i32) -> Option<(usize, TreePart)> {
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: reads our own control's size.
    unsafe { GetClientRect(hwnd, &mut client) };
    with_tree(|tree, state| {
        let slot = (y / state.px(screens::TREE_ROW).max(1)) as usize;
        let node = *tree.rows().get(tree.scroll + slot)?;
        let row = screens::tree_row(state.scale(), client.right, slot, tree.node(node).depth);
        Some((node, row.part(x)))
    })
    .flatten()
}

/// A click: the chevron opens or closes, the mode icon opens the menu, anywhere else selects.
fn click(hwnd: HWND, x: i32, y: i32, double: bool) {
    // SAFETY: our own control takes the focus, as any clicked control does.
    unsafe { SetFocus(hwnd) };
    let Some((node, part)) = hit(hwnd, x, y) else { return };
    // A folder without subfolders has no chevron: a click where it would be selects the row.
    let expandable = with_tree(|tree, _| tree.node(node).has_children(node)) == Some(true);
    let part = if part == TreePart::Chevron && !expandable { TreePart::Row } else { part };
    match part {
        TreePart::Mode if !double => {
            with_tree(|tree, _| tree.selected = node);
            refresh(hwnd, true);
            let mut at = POINT { x, y };
            // SAFETY: our own control's point, to the screen's.
            unsafe { ClientToScreen(hwnd, &mut at) };
            menu(hwnd, node, Some(at));
        }
        TreePart::Mode => {}
        // A double click on a row opens or closes it, as in the plugin; on the chevron it is a second click.
        TreePart::Chevron | TreePart::Row if part == TreePart::Chevron || double => {
            with_tree(|tree, _| {
                let open = tree.is_open(node);
                tree.set_open(node, !open);
                if part == TreePart::Row {
                    tree.selected = node;
                }
            });
            refresh(hwnd, part == TreePart::Row);
        }
        _ => {
            with_tree(|tree, _| tree.selected = node);
            refresh(hwnd, true);
        }
    }
}

/// A key: arrows, Home, End and the page keys move and open; Enter, Space and the menu key open the menu, once
/// per press (`repeat`: Windows' auto-repeat of a held key, which an Enter held from the screen before would
/// otherwise turn into menu after menu).
fn key(hwnd: HWND, code: u16, repeat: bool) -> bool {
    let key = match code {
        VK_UP => Key::Up,
        VK_DOWN => Key::Down,
        VK_RIGHT => Key::Right,
        VK_LEFT => Key::Left,
        VK_HOME => Key::Home,
        VK_END => Key::End,
        VK_PRIOR => Key::PageUp,
        VK_NEXT => Key::PageDown,
        VK_RETURN | VK_SPACE | VK_APPS => {
            if repeat {
                return true;
            }
            if let Some(node) = with_tree(|tree, _| (!tree.is_empty()).then_some(tree.selected)).flatten() {
                menu(hwnd, node, None);
            }
            return true;
        }
        _ => return false,
    };
    let page = page(hwnd);
    if with_tree(|tree, _| !tree.is_empty() && tree.key(key, page)) == Some(true) {
        refresh(hwnd, true);
    }
    true
}

/// The mouse wheel: `delta` in Windows' units (120 a notch), so many rows a notch as the person set.
fn wheel(hwnd: HWND, delta: i32) {
    let mut lines: u32 = 3;
    // SAFETY: reads a setting into a u32, as Windows expects.
    unsafe { SystemParametersInfoW(SPI_GETWHEELSCROLLLINES, 0, &mut lines as *mut u32 as *mut _, 0) };
    let page = page(hwnd);
    // u32::MAX: a page a notch.
    let per_notch = if lines == u32::MAX { page as i32 } else { lines.max(1) as i32 };
    let total = WHEEL.with(Cell::get) + delta;
    let rows = total * per_notch / 120;
    WHEEL.with(|wheel| wheel.set(total - rows * 120 / per_notch));
    if rows != 0 {
        with_tree(|tree, _| tree.scroll_by(-rows as isize, page));
        refresh(hwnd, false);
    }
}

/// The scroll bar: a line, a page, the ends, or where its thumb was dragged.
fn scroll_bar(hwnd: HWND, code: u32) {
    let page = page(hwnd);
    let mut info = SCROLLINFO { cbSize: size_of::<SCROLLINFO>() as u32, fMask: SIF_TRACKPOS, nMin: 0, nMax: 0, nPage: 0, nPos: 0, nTrackPos: 0 };
    // SAFETY: reads our own scroll bar into a sized struct.
    unsafe { GetScrollInfo(hwnd, SB_VERT, &mut info) };
    with_tree(|tree, _| match code as i32 {
        SB_LINEUP => tree.scroll_by(-1, page),
        SB_LINEDOWN => tree.scroll_by(1, page),
        SB_PAGEUP => tree.scroll_by(-(page as isize), page),
        SB_PAGEDOWN => tree.scroll_by(page as isize, page),
        SB_TOP => tree.scroll = 0,
        SB_BOTTOM => tree.scroll_by(isize::MAX / 2, page),
        SB_THUMBTRACK | SB_THUMBPOSITION => {
            tree.scroll = info.nTrackPos.max(0) as usize;
            tree.scroll_by(0, page);
        }
        _ => {}
    });
    refresh(hwnd, false);
}

/// Hover follows the mouse; the row under it is drawn lighter.
fn hover(hwnd: HWND, at: Option<(i32, i32)>) {
    let now = at.and_then(|(x, y)| hit(hwnd, x, y));
    if HOVER.with(|hover| hover.replace(now)) != now {
        // SAFETY: our own control.
        unsafe { InvalidateRect(hwnd, null(), 0) };
    }
    if at.is_some() {
        let mut track = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
        // SAFETY: our own control.
        unsafe { TrackMouseEvent(&mut track) };
    }
}

/*
    ──────────────────────────────
             The mode menu
    ──────────────────────────────
*/

/**
 * @description Shows the mode menu for `node` and chooses what is picked. From the keyboard it opens under the
 *   row's mode icon with the current mode highlighted; from the mouse, at the click.
 * @param at - the click, in screen pixels; None from the keyboard
 */
fn menu(hwnd: HWND, node: usize, at: Option<POINT>) {
    // The row must be on show to open under it (from the keyboard, it may have been scrolled away).
    let page = page(hwnd);
    with_tree(|tree, _| {
        if tree.selected == node {
            tree.scroll_to_selected(page);
        }
    });
    refresh(hwnd, false);
    if at.is_none() {
        // The Enter or Space that opened it is also queued as a character, which the menu would take as an
        // unknown shortcut and beep at.
        let mut pending: MSG = unsafe { std::mem::zeroed() };
        // SAFETY: removes our own control's queued characters into a zeroed MSG.
        while unsafe { PeekMessageW(&mut pending, hwnd, WM_CHAR, WM_CHAR, PM_REMOVE) } != 0 {}
    }
    let Some(Some((current, slot, depth, palette, scale))) = with_tree(|tree, state| {
        let row = tree.rows().iter().position(|&r| r == node)?.checked_sub(tree.scroll)?;
        Some((tree.mode(node), row, tree.node(node).depth, state.theme.palette.clone(), state.scale()))
    }) else {
        return;
    };
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: reads our own control's size.
    unsafe { GetClientRect(hwnd, &mut client) };
    let row = screens::tree_row(scale, client.right, slot, depth);
    let mut corner = POINT { x: row.mode.left, y: row.rect.top };
    let mut far = POINT { x: row.rect.right, y: row.rect.bottom };
    // SAFETY: our own control's points, to the screen's.
    unsafe {
        ClientToScreen(hwnd, &mut corner);
        ClientToScreen(hwnd, &mut far);
    }
    // Kept alive until the menu closes: Windows reads each item's name for screen readers from here.
    let titles: Vec<Vec<u16>> = Mode::ALL.iter().map(|mode| mode.title().encode_utf16().chain([0]).collect()).collect();
    let mut names: Vec<MSAAMENUINFO> =
        titles.iter().map(|title| MSAAMENUINFO { dwMSAASignature: MSAA_MENU_SIG as u32, cchWText: (title.len() - 1) as u32, pszWText: title.as_ptr() as *mut u16 }).collect();

    MENU.with(|menu| menu.set(Some((current, at.is_none(), false))));
    // SAFETY: a menu and brush of our own, destroyed below; `names` and `titles` outlive the (modal) menu.
    let picked = unsafe {
        let popup = CreatePopupMenu();
        let brush: HBRUSH = CreateSolidBrush(colorref(palette.card));
        let info = MENUINFO { cbSize: size_of::<MENUINFO>() as u32, fMask: MIM_BACKGROUND | MIM_STYLE, dwStyle: MNS_NOCHECK, hbrBack: brush, ..std::mem::zeroed() };
        SetMenuInfo(popup, &info);
        for (index, mode) in Mode::ALL.iter().enumerate() {
            let item = MENUITEMINFOW {
                cbSize: size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_FTYPE | MIIM_ID | MIIM_STATE | MIIM_DATA,
                fType: MFT_OWNERDRAW,
                fState: if *mode == current { MFS_CHECKED } else { 0 },
                wID: index as u32 + 1,
                dwItemData: &mut names[index] as *mut MSAAMENUINFO as usize,
                ..std::mem::zeroed()
            };
            InsertMenuItemW(popup, index as u32, 1, &item);
        }
        let (x, y) = at.map_or((corner.x, far.y), |at| (at.x, at.y));
        #[cfg(test)]
        MENU_AT.with(|place| place.set((x, y)));
        let exclude = TPMPARAMS { cbSize: size_of::<TPMPARAMS>() as u32, rcExclude: RECT { left: corner.x, top: corner.y, right: far.x, bottom: far.y } };
        let flags = TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN | TPM_TOPALIGN | TPM_VERTICAL;
        let picked = TrackPopupMenuEx(popup, flags, x, y, hwnd, if at.is_none() { &exclude } else { null() });
        #[cfg(test)]
        windows_sys::Win32::UI::WindowsAndMessaging::KillTimer(hwnd, STUCK_MENU_TIMER);
        DestroyMenu(popup);
        DeleteObject(brush as HGDIOBJ);
        picked
    };
    MENU.with(|menu| menu.set(None));
    if let Some(mode) = (picked as usize).checked_sub(1).and_then(|index| Mode::ALL.get(index)) {
        choose(hwnd, node, *mode);
    }
}

/** The icon for a mode, as the plugin's `modeIcon`. */
fn mode_icon(mode: Mode) -> Icon {
    match mode {
        Mode::Keep => Icon::HardDrive,
        Mode::Demand => Icon::Cloud,
        Mode::Skip => Icon::CloudOff,
    }
}

/// A menu item's size: room for its icon, its words and the check mark.
fn measure_item(item: &mut MEASUREITEMSTRUCT) {
    let Some(Some((width, height))) = with(|state| {
        let mode = Mode::ALL.get((item.itemID as usize).checked_sub(1)?)?;
        let text = GdiMeasure { fonts: &state.fonts }.size(mode.title(), Font::Body, None).0;
        Some((state.px(12.0 + 16.0 + 10.0 + 28.0 + 16.0 + 12.0) + text, state.px(32.0)))
    }) else {
        return;
    };
    (item.itemWidth, item.itemHeight) = (width as u32, height as u32);
}

/// A menu item: its icon, its words, a check on the current one, and a lighter fill under the mouse or keys.
fn draw_item(item: &DRAWITEMSTRUCT) {
    let Some(Some((mode, palette, scale, font))) = with(|state| {
        let mode = *Mode::ALL.get((item.itemID as usize).checked_sub(1)?)?;
        Some((mode, state.theme.palette.clone(), state.scale(), state.font(Font::Body)))
    }) else {
        return;
    };
    let rect = Rect { left: 0, top: 0, right: item.rcItem.right - item.rcItem.left, bottom: item.rcItem.bottom - item.rcItem.top };
    let (highlighted, checked) = (item.itemState & ODS_SELECTED != 0, item.itemState & ODS_CHECKED != 0);
    let px = |dip: f32| (dip * scale).round() as i32;
    let mut canvas = Canvas::new(rect.width(), rect.height(), palette.card);
    let (fill, ink, muted) = if highlighted && palette.high_contrast {
        (palette.row_selected, palette.row_selected_text, palette.row_selected_text)
    } else if highlighted {
        (palette.row_hover, palette.text, palette.muted)
    } else {
        (palette.card, palette.text, palette.muted)
    };
    canvas.round_rect(Rect { left: px(4.0), right: rect.right - px(4.0), ..rect }, 4.0 * scale, fill);
    let icon = 16.0 * scale;
    let middle = rect.height() as f32 / 2.0;
    canvas.icon(mode_icon(mode), px(12.0) as f32, middle - icon / 2.0, icon, muted);
    if checked {
        canvas.icon(Icon::Check, (rect.right - px(12.0)) as f32 - icon, middle - icon / 2.0, icon, ink);
    }
    let text: Vec<u16> = mode.title().encode_utf16().collect();
    let mut text_rect = RECT { left: item.rcItem.left + px(12.0 + 16.0 + 10.0), top: item.rcItem.top, right: item.rcItem.right - px(12.0 + 16.0 + 8.0), bottom: item.rcItem.bottom };
    // SAFETY: drawing into the DC Windows handed us for this item, with our own font.
    unsafe {
        blit(item.hDC, &canvas, item.rcItem.left, item.rcItem.top);
        let old = SelectObject(item.hDC, font as HGDIOBJ);
        SetBkMode(item.hDC, TRANSPARENT as i32);
        SetTextColor(item.hDC, colorref(ink));
        draw_text(item.hDC, &text, &mut text_rect, DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_END_ELLIPSIS);
        SelectObject(item.hDC, old);
    }
}

/// The menu is on screen: from the keyboard, its current mode is highlighted (by moving down to it, as the keys
/// would: Windows has no call for it).
fn highlight_current(hwnd: HWND, current: Mode, keyboard: bool) {
    let mut keys: Vec<u16> = Vec::new();
    if keyboard {
        let at = Mode::ALL.iter().position(|mode| *mode == current).unwrap_or(0);
        keys.extend(std::iter::repeat_n(VK_DOWN, at + 1));
    }
    #[cfg(test)]
    keys.extend(MENU_KEYS.with(|script| std::mem::take(&mut *script.borrow_mut())));
    for key in keys {
        // SAFETY: a key for the menu's own loop, which reads this thread's keyboard messages while it is open.
        unsafe { PostMessageW(hwnd, WM_KEYDOWN, key as WPARAM, 0) };
    }
}

/// The menu is idle, on screen (`popup`, its window): the first time, its frame takes the window's colours
/// (Windows 11 only; Windows 10 keeps its own thin frame) and the current mode is highlighted.
///
/// → GOTCHA: not on WM_INITMENUPOPUP: TPM_NONOTIFY (which keeps the choice out of WM_COMMAND) also keeps that
///   message from coming at all, while WM_ENTERIDLE still does.
fn menu_shown(hwnd: HWND, popup: HWND) {
    let Some((current, keyboard, false)) = MENU.with(Cell::get) else { return };
    MENU.with(|menu| menu.set(Some((current, keyboard, true))));
    highlight_current(hwnd, current, keyboard);
    // SAFETY: a timer on our own control, run by the menu's loop.
    #[cfg(test)]
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::SetTimer(hwnd, STUCK_MENU_TIMER, 5000, Some(close_stuck_menu))
    };
    #[cfg(feature = "screenshots")]
    if MENU_SHOT.with(|shot| shot.borrow().is_some()) {
        MENU_POPUP.with(|at| at.set(popup as isize));
        // SAFETY: a timer on our own control; the menu's loop runs it once the highlight has been drawn.
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::SetTimer(hwnd, TIMER_MENU_SHOT, 500, Some(menu_shot)) };
    }
    let Some((dark, edge)) = with(|state| (state.theme.dark, colorref(state.theme.palette.card_edge))) else { return };
    let dark: i32 = dark.into();
    // SAFETY: plain attribute writes on the menu's window with correctly sized values.
    unsafe {
        // RECOVER: looks only.
        DwmSetWindowAttribute(popup, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &dark as *const i32 as *const _, 4);
        DwmSetWindowAttribute(popup, DWMWA_BORDER_COLOR as u32, &edge as *const u32 as *const _, 4);
    }
}

/*
    ──────────────────────────────
              Painting
    ──────────────────────────────
*/

/** One row as it is drawn. */
struct Drawn {
    #[cfg(test)]
    node: usize,
    slot: usize,
    depth: usize,
    /** Has subfolders or files, and whether they are shown. */
    children: bool,
    /** A file's row (its own icon, never a chevron). */
    file: bool,
    open: bool,
    mode: Mode,
    selected: bool,
    hovered: Option<TreePart>,
    name: Vec<u16>,
    facts: Vec<u16>,
}

/// Paints the rows on show into one buffer, then their words over it.
fn paint(hwnd: HWND) {
    let mut ps: PAINTSTRUCT = unsafe { std::mem::zeroed() };
    let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: BeginPaint/EndPaint pair on our own control.
    let dc = unsafe {
        GetClientRect(hwnd, &mut client);
        BeginPaint(hwnd, &mut ps)
    };
    let hovered = HOVER.with(Cell::get);
    let look = with_tree(|tree, state| {
        let page = (client.bottom / state.px(screens::TREE_ROW).max(1)) as usize + 1;
        let drawn: Vec<Drawn> = tree
            .rows()
            .into_iter()
            .skip(tree.scroll)
            .take(page)
            .enumerate()
            .map(|(slot, node)| {
                let (name, facts) = screens::tree_row_words(tree.node(node));
                Drawn {
                    #[cfg(test)]
                    node,
                    slot,
                    depth: tree.node(node).depth,
                    children: tree.node(node).has_children(node),
                    file: tree.node(node).file,
                    open: tree.is_open(node),
                    mode: tree.mode(node),
                    selected: node == tree.selected,
                    hovered: hovered.filter(|(n, _)| *n == node).map(|(_, part)| part),
                    name: name.encode_utf16().collect(),
                    facts: facts.encode_utf16().collect(),
                }
            })
            .collect();
        (drawn, state.theme.palette.clone(), state.scale(), state.font(Font::Body), state.font(Font::Small))
    });
    if let Some((rows, palette, scale, body, small)) = look {
        draw_rows(dc, client, &rows, &palette, scale, (body, small));
        #[cfg(test)]
        DRAWN.with(|drawn| drawn.borrow_mut().extend(rows.iter().map(|row| row.node)));
    }
    // SAFETY: the pair to BeginPaint above.
    unsafe { EndPaint(hwnd, &ps) };
}

/// Draws `rows` into `dc`, which is `client` big.
fn draw_rows(dc: HDC, client: RECT, rows: &[Drawn], palette: &Palette, scale: f32, (body, small): (HFONT, HFONT)) {
    let mut canvas = Canvas::new(client.right.max(1), client.bottom.max(1), palette.card);
    let icon = 14.0 * scale;
    // (row, colours) for the words drawn after the shapes.
    let mut words: Vec<(&Drawn, screens::TreeRow, Rgb, Rgb)> = Vec::new();
    for row in rows {
        let parts = screens::tree_row(scale, client.right, row.slot, row.depth);
        let fill = if row.selected {
            palette.row_selected
        } else if row.hovered.is_some() && !palette.high_contrast {
            palette.row_hover
        } else {
            palette.card
        };
        canvas.round_rect(parts.rect, 4.0 * scale, fill);
        if row.hovered.is_some() && !row.selected && palette.high_contrast {
            canvas.round_rect_edge(parts.rect, 4.0 * scale, scale.max(1.0).round(), palette.text);
        }
        // On the high-contrast selection every mark takes the selection's text colour.
        let on_selection = row.selected && palette.high_contrast;
        let (text, muted, faint) = if on_selection { (palette.row_selected_text, palette.row_selected_text, palette.row_selected_text) } else { (palette.text, palette.muted, palette.faint) };
        let centre = |rect: Rect| (rect.left as f32 + (rect.width() as f32 - icon) / 2.0, rect.top as f32 + (rect.height() as f32 - icon) / 2.0);
        // A clickable icon under the mouse gets a soft square, as Obsidian's do.
        let hover_box = |canvas: &mut Canvas, rect: Rect| canvas.round_rect(rect, 4.0 * scale, crate::paint::blend(fill, palette.text, 0.08));
        if row.children {
            if row.hovered == Some(TreePart::Chevron) && !palette.high_contrast {
                hover_box(&mut canvas, parts.chevron);
            }
            let (x, y) = centre(parts.chevron);
            canvas.icon(if row.open { Icon::ChevronDown } else { Icon::ChevronRight }, x, y, icon, muted);
        }
        let (x, y) = centre(parts.icon);
        let kind = match (row.file, row.open) {
            (true, _) => Icon::File,
            (false, true) => Icon::FolderOpen,
            (false, false) => Icon::Folder,
        };
        canvas.icon(kind, x, y, icon, muted);
        if row.hovered == Some(TreePart::Mode) && !palette.high_contrast {
            hover_box(&mut canvas, parts.mode);
        }
        let (x, y) = centre(parts.mode);
        // As in the plugin: the mode icon faint, a folder not kept here a little stronger and its name faint.
        let skipped = row.mode == Mode::Skip;
        canvas.icon(mode_icon(row.mode), x, y, icon, if skipped { muted } else { faint });
        words.push((row, parts, if skipped { faint } else { text }, muted));
    }

    // SAFETY: drawing into the control's own paint DC with our own fonts, restored after.
    unsafe {
        blit(dc, &canvas, 0, 0);
        SetBkMode(dc, TRANSPARENT as i32);
        let old = SelectObject(dc, small as HGDIOBJ);
        for (row, parts, name_ink, facts_ink) in words {
            let gap = (8.0 * scale).round() as i32;
            let mut measured = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            SelectObject(dc, small as HGDIOBJ);
            draw_text(dc, &row.facts, &mut measured, DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX);
            // The facts give way to the name when the row is too narrow for both.
            let facts_fit = parts.text.width() - measured.right - gap >= (60.0 * scale) as i32;
            let mut name_rect = RECT { left: parts.text.left, top: parts.text.top, right: parts.text.right, bottom: parts.text.bottom };
            if facts_fit {
                let mut facts_rect = RECT { left: parts.text.right - measured.right, ..name_rect };
                SetTextColor(dc, colorref(facts_ink));
                draw_text(dc, &row.facts, &mut facts_rect, DT_RIGHT | DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX);
                name_rect.right -= measured.right + gap;
            }
            SelectObject(dc, body as HGDIOBJ);
            SetTextColor(dc, colorref(name_ink));
            draw_text(dc, &row.name, &mut name_rect, DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_END_ELLIPSIS);
        }
        SelectObject(dc, old);
    }
}

/// The frame around the tree shows the focus: repaint it in the window.
fn focus_changed(hwnd: HWND) {
    // SAFETY: our own control and window.
    unsafe {
        InvalidateRect(hwnd, null(), 0);
        super::invalidate_frame(GetParent(hwnd), Field::Folders);
    }
}

unsafe extern "system" fn tree_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let (x, y) = ((lparam & 0xFFFF) as i16 as i32, ((lparam >> 16) & 0xFFFF) as i16 as i32);
    match message {
        WM_PAINT => paint(hwnd),
        // Every pixel is painted in WM_PAINT.
        WM_ERASEBKGND => return 1,
        WM_SIZE => refresh(hwnd, false),
        WM_SETFOCUS | WM_KILLFOCUS => focus_changed(hwnd),
        WM_GETDLGCODE => {
            // Arrows and Space are the tree's; Enter too (it opens the menu), so the dialog keys don't press Set up.
            // SAFETY: WM_GETDLGCODE's lparam is the message being asked about, or null.
            let enter = lparam != 0 && unsafe { (*(lparam as *const MSG)).message == WM_KEYDOWN && (*(lparam as *const MSG)).wParam == VK_RETURN as WPARAM };
            return (DLGC_WANTARROWS | DLGC_WANTCHARS | if enter { DLGC_WANTMESSAGE } else { 0 }) as LRESULT;
        }
        // Bit 30: the key was down already (auto-repeat).
        WM_KEYDOWN if key(hwnd, wparam as u16, lparam & (1 << 30) != 0) => {}
        // Shift+F10 (the menu key is taken as a key first): the selected row's menu.
        WM_CONTEXTMENU => {
            if let Some(node) = with_tree(|tree, _| (!tree.is_empty()).then_some(tree.selected)).flatten() {
                menu(hwnd, node, None);
            }
        }
        WM_LBUTTONDOWN => click(hwnd, x, y, false),
        WM_LBUTTONDBLCLK => click(hwnd, x, y, true),
        WM_MOUSEMOVE => hover(hwnd, Some((x, y))),
        WM_MOUSELEAVE => hover(hwnd, None),
        WM_MOUSEWHEEL => wheel(hwnd, ((wparam >> 16) & 0xFFFF) as i16 as i32),
        WM_VSCROLL => scroll_bar(hwnd, (wparam & 0xFFFF) as u32),
        WM_MEASUREITEM if unsafe { (*(lparam as *const MEASUREITEMSTRUCT)).CtlType } == ODT_MENU => {
            // SAFETY: WM_MEASUREITEM's lparam is a MEASUREITEMSTRUCT for the message's duration.
            measure_item(unsafe { &mut *(lparam as *mut MEASUREITEMSTRUCT) });
            return 1;
        }
        WM_DRAWITEM if unsafe { (*(lparam as *const DRAWITEMSTRUCT)).CtlType } == ODT_MENU => {
            // SAFETY: WM_DRAWITEM's lparam is a DRAWITEMSTRUCT for the message's duration.
            draw_item(unsafe { &*(lparam as *const DRAWITEMSTRUCT) });
            return 1;
        }
        WM_ENTERIDLE if wparam as u32 == MSGF_MENU => menu_shown(hwnd, lparam as HWND),
        _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    }
    0
}
