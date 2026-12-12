/*
    ──────────────────────────────
         Windows system calls
    ──────────────────────────────
    The few Win32 calls setup needs beyond std, each wrapped once so the rest of the program never
    touches a raw pointer: known folders, random bytes, the process list, the clipboard, the registry's
    uninstall entries, and opening a URL through the shell.

    → GOTCHA: opening a URL goes through ShellExecuteW, never `cmd /c start`: cmd re-parses its command line,
      so a URL carrying `&` or `^` could run something else.
*/

use std::ffi::{OsStr, OsString, c_void};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey,
    RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows_sys::Win32::UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath, ShellExecuteW};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

/** @description `s` as a NUL-terminated UTF-16 string for a W API. */
pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
}

/// A NUL-terminated UTF-16 string at `p` (null gives an empty string).
///
/// # Safety
/// `p` is null or points at a NUL-terminated UTF-16 string that stays valid for the call.
unsafe fn from_wide_ptr(p: *const u16) -> OsString {
    if p.is_null() {
        return OsString::new();
    }
    let mut len = 0;
    // SAFETY: the caller promises a NUL terminator, so every read up to it is in bounds.
    while unsafe { *p.add(len) } != 0 {
        len += 1;
    }
    // SAFETY: `len` units were just read.
    OsString::from_wide(unsafe { std::slice::from_raw_parts(p, len) })
}

/** @description The user's Documents folder as Windows knows it (OneDrive-redirected included), or None. */
pub fn documents_folder() -> Option<PathBuf> {
    let mut path: *mut u16 = null_mut();
    // SAFETY: FOLDERID_Documents is a static GUID; on success Windows hands over a string we must free.
    let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, 0, null_mut(), &mut path) };
    let result = (hr >= 0).then(|| PathBuf::from(unsafe { from_wide_ptr(path) }));
    // SAFETY: CoTaskMemFree accepts the pointer SHGetKnownFolderPath set, null included.
    unsafe { CoTaskMemFree(path as *const c_void) };
    result.filter(|p| !p.as_os_str().is_empty())
}

/** @description `N` bytes from the system's cryptographic random number generator. */
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    // SAFETY: the buffer is N bytes long; the system RNG needs no algorithm handle.
    let status = unsafe { BCryptGenRandom(null_mut(), bytes.as_mut_ptr(), N as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    // An invariant, not an expected failure: the system RNG doesn't fail on a working Windows.
    assert!(status >= 0, "BCryptGenRandom failed: {status:#x}");
    bytes
}

/** @description Whether a process with this executable name (e.g. "Obsidian.exe") is running, for any user. */
pub fn process_running(exe_name: &str) -> bool {
    // SAFETY: a process snapshot; the handle is closed below.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        // Can't tell: answer "running", so setup asks rather than risk Obsidian overwriting its vault list.
        return true;
    }
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut found = false;
    // SAFETY: `entry` is a properly sized PROCESSENTRY32W for the snapshot's whole walk.
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while more && !found {
        let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
        found = OsString::from_wide(&entry.szExeFile[..len]).to_string_lossy().eq_ignore_ascii_case(exe_name);
        more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    unsafe { CloseHandle(snapshot) };
    found
}

/** @description The clipboard's text, or None when it holds no text or another program has it open. */
pub fn clipboard_text() -> Option<String> {
    const CF_UNICODETEXT: u32 = 13;
    // SAFETY: the clipboard is opened, read under GlobalLock, unlocked and closed on every path.
    unsafe {
        if OpenClipboard(null_mut()) == 0 {
            return None;
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        let text = if handle.is_null() {
            None
        } else {
            let p = GlobalLock(handle) as *const u16;
            let text = (!p.is_null()).then(|| from_wide_ptr(p).to_string_lossy().into_owned());
            GlobalUnlock(handle);
            text
        };
        CloseClipboard();
        text
    }
}

/** @description Opens `url` with its registered handler through ShellExecuteW (never through cmd). */
pub fn shell_open(url: &str) -> std::io::Result<()> {
    let (verb, file) = (wide("open"), wide(url));
    // SAFETY: both strings are NUL-terminated and outlive the call.
    let result = unsafe { ShellExecuteW(null_mut(), verb.as_ptr(), file.as_ptr(), null(), null(), SW_SHOWNORMAL) };
    // ShellExecuteW reports success as a value above 32 (a historical HINSTANCE).
    if result as isize > 32 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

/** One program's entry under `…\CurrentVersion\Uninstall`, as much of it as setup reads. */
#[derive(Debug, Clone)]
pub struct UninstallEntry {
    /** The program's icon, usually `C:\…\Obsidian.exe,0`: the surest pointer to its executable. */
    pub display_icon: Option<String>,
    /** The install folder, when the installer recorded one. */
    pub install_location: Option<String>,
}

/**
 * @description Every program in the uninstall lists (the user's, the machine's 64-bit and 32-bit views) whose
 *   DisplayName (the name "Apps & features" shows) satisfies `wanted`. Read-only; a list that can't be opened is skipped (there is nothing to read).
 */
pub fn uninstall_entries(wanted: impl Fn(&str) -> bool) -> Vec<UninstallEntry> {
    const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    let views = [(HKEY_CURRENT_USER, 0), (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY), (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY)];
    let mut entries = Vec::new();
    for (root, view) in views {
        let mut list: HKEY = null_mut();
        // SAFETY: a read-only open of a constant path; closed below.
        if unsafe { RegOpenKeyExW(root, wide(UNINSTALL).as_ptr(), 0, KEY_READ | view, &mut list) } != ERROR_SUCCESS {
            continue;
        }
        for index in 0.. {
            let mut name = [0u16; 256];
            let mut len = name.len() as u32;
            // SAFETY: `name` holds `len` units; the other out-parameters are optional and null.
            let status = unsafe { RegEnumKeyExW(list, index, name.as_mut_ptr(), &mut len, null(), null_mut(), null_mut(), null_mut()) };
            if status != ERROR_SUCCESS {
                // ERROR_NO_MORE_ITEMS, or a name too long to be one we want: the walk ends either way.
                break;
            }
            let sub = &name[..len as usize];
            let Some(display_name) = registry_string(list, sub, "DisplayName") else { continue };
            if wanted(&display_name) {
                entries.push(UninstallEntry {
                    display_icon: registry_string(list, sub, "DisplayIcon"),
                    install_location: registry_string(list, sub, "InstallLocation"),
                });
            }
        }
        unsafe { RegCloseKey(list) };
    }
    entries
}

/// A string value (REG_SZ, or REG_EXPAND_SZ expanded) of `parent\sub`, or None.
fn registry_string(parent: HKEY, sub: &[u16], value: &str) -> Option<String> {
    let sub: Vec<u16> = sub.iter().copied().chain(std::iter::once(0)).collect();
    let value = wide(value);
    let mut buffer = vec![0u16; 1024];
    let mut bytes = (buffer.len() * 2) as u32;
    // SAFETY: `buffer` holds `bytes` bytes; RegGetValueW NUL-terminates what it returns.
    let status = unsafe {
        RegGetValueW(parent, sub.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, null_mut(), buffer.as_mut_ptr() as *mut c_void, &mut bytes)
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..len])).filter(|s| !s.is_empty())
}
