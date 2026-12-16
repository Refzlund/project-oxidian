/*
    ──────────────────────────────
         Windows system calls
    ──────────────────────────────
    The few Win32 calls setup needs beyond std, each wrapped once so the rest of the program never
    touches a raw pointer: known folders, random bytes, the process list, the clipboard, the registry's
    uninstall entries and light/dark setting, a program's version, other programs' windows (to ask them to
    close), opening a URL through the shell, running a program as administrator, encrypting for this user
    (DPAPI) and a disk's free space. (The setup window's own calls live in window.rs.)

    → GOTCHA: opening a URL goes through ShellExecuteW, never `cmd /c start`: cmd re-parses its command line,
      so a URL carrying `&` or `^` could run something else.
*/

use std::ffi::{OsStr, OsString, c_void};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HWND, INVALID_HANDLE_VALUE, WAIT_OBJECT_0};
use windows_sys::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom, CERT_NAME_SIMPLE_DISPLAY_TYPE, CertGetNameStringW};
use windows_sys::Win32::Security::WinTrust::{
    WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO, WTD_CHOICE_FILE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY,
    WTD_UI_NONE, WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_NAME_NORMALIZED, GetFileVersionInfoSizeW, GetFileVersionInfoW, GetFinalPathNameByHandleW, VOLUME_NAME_DOS, VS_FIXEDFILEINFO, VerQueryValueW,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, GetExitCodeProcess, INFINITE, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    WaitForSingleObject,
};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY, RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegCloseKey,
    RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows_sys::Win32::UI::Shell::{FOLDERID_Documents, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, SHGetKnownFolderPath, ShellExecuteExW, ShellExecuteW};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GW_OWNER, GetWindow, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, SW_HIDE, SW_SHOWNORMAL, WM_CLOSE,
};
use windows_sys::Win32::Foundation::LPARAM;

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

/** A running process, as much of it as setup reads. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry {
    /** Its process id, for `process_path`. */
    pub pid: u32,
    /** The executable's file name, e.g. "Obsidian.exe". */
    pub exe_name: String,
    /** The Windows session it runs in; None when Windows won't say (another user's protected process). */
    pub session: Option<u32>,
}

/**
 * @description The full path of process `pid`'s executable.
 * @returns None when Windows won't say: the process ended, or it belongs to another user and this program
 *   isn't an administrator
 */
pub fn process_path(pid: u32) -> Option<PathBuf> {
    // SAFETY: a query-only handle, closed below.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut buffer = vec![0u16; 32_768];
    let mut len = buffer.len() as u32;
    // SAFETY: `buffer` holds `len` units; Windows writes the length it used back into `len`.
    let ok = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut len) } != 0;
    unsafe { CloseHandle(process) };
    ok.then(|| PathBuf::from(OsString::from_wide(&buffer[..len as usize])))
}

/** @description The Windows session this program runs in (each signed-in user has their own). */
pub fn current_session() -> Option<u32> {
    session_of(unsafe { GetCurrentProcessId() })
}

fn session_of(pid: u32) -> Option<u32> {
    let mut session = 0u32;
    // SAFETY: a plain query into a local.
    (unsafe { ProcessIdToSessionId(pid, &mut session) } != 0).then_some(session)
}

/** @description Every running process, for every user; None when Windows won't list them. */
pub fn processes() -> Option<Vec<ProcessEntry>> {
    // SAFETY: a process snapshot; the handle is closed below.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return None;
    }
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut list = Vec::new();
    // SAFETY: `entry` is a properly sized PROCESSENTRY32W for the snapshot's whole walk.
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while more {
        let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
        let exe_name = OsString::from_wide(&entry.szExeFile[..len]).to_string_lossy().into_owned();
        list.push(ProcessEntry { pid: entry.th32ProcessID, exe_name, session: session_of(entry.th32ProcessID) });
        more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    unsafe { CloseHandle(snapshot) };
    Some(list)
}

/**
 * @description The display name (the certificate's common name, e.g. "Dynalist Inc") of whoever signed
 *   `file`, when Windows trusts its Authenticode signature: an unbroken file, a chain to a trusted root, and
 *   a certificate that was valid when it signed (a timestamped signature outlives its certificate).
 * @param open - the file, already open: Windows then checks the bytes behind that handle, not whatever the
 *   path names by the time it looks (see `obsidian_release::Checked`)
 * @returns the signer's name, or the WinVerifyTrust error (e.g. TRUST_E_NOSIGNATURE, TRUST_E_BAD_DIGEST)
 *
 * → NOTE: revocation is not checked (WTD_REVOKE_NONE): a certificate authority that can't be reached would
 *   otherwise stop setup. The signer's name is what this program relies on.
 */
pub fn authenticode_signer(file: &std::path::Path, open: Option<&std::fs::File>) -> std::result::Result<String, i32> {
    use std::os::windows::io::AsRawHandle;
    let path = wide(file);
    let mut file_info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: path.as_ptr(),
        hFile: open.map_or(null_mut(), |f| f.as_raw_handle()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        dwStateAction: WTD_STATEACTION_VERIFY,
        ..Default::default()
    };
    data.Anonymous.pFile = &mut file_info;
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;

    // SAFETY: `data`, `file_info` and `path` outlive both calls; the state WinVerifyTrust keeps is released
    // by the WTD_STATEACTION_CLOSE call below on every path.
    let status = unsafe { WinVerifyTrust(INVALID_HANDLE_VALUE as _, &mut action, &mut data as *mut WINTRUST_DATA as *mut c_void) };
    let signer = if status != 0 {
        Err(status)
    } else {
        // SAFETY: on success the state holds the provider data; signer 0's chain starts with its own certificate.
        unsafe {
            let provider = WTHelperProvDataFromStateData(data.hWVTStateData);
            let signer = if provider.is_null() { null_mut() } else { WTHelperGetProvSignerFromChain(provider, 0, 0, 0) };
            if signer.is_null() || (*signer).csCertChain == 0 || (*signer).pasCertChain.is_null() {
                Err(-1)
            } else {
                let cert = (*(*signer).pasCertChain).pCert;
                let mut name = [0u16; 512];
                let len = CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, null(), name.as_mut_ptr(), name.len() as u32);
                // `len` counts the terminating NUL; 1 means an empty name.
                if len <= 1 { Err(-1) } else { Ok(String::from_utf16_lossy(&name[..len as usize - 1])) }
            }
        }
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    unsafe { WinVerifyTrust(INVALID_HANDLE_VALUE as _, &mut action, &mut data as *mut WINTRUST_DATA as *mut c_void) };
    signer
}

/**
 * @description This computer's name as Node's `os.hostname()` gives it on Windows (its DNS host name), so the
 *   name setup offers is the one Oxidian would pick by itself; None when Windows won't say.
 */
pub fn computer_name() -> Option<String> {
    use windows_sys::Win32::System::SystemInformation::{ComputerNameDnsHostname, GetComputerNameExW};
    let mut buffer = [0u16; 256];
    let mut size = buffer.len() as u32;
    // SAFETY: `size` says how many units `buffer` holds; on success it is the name's length without its NUL.
    let ok = unsafe { GetComputerNameExW(ComputerNameDnsHostname, buffer.as_mut_ptr(), &mut size) } != 0;
    ok.then(|| String::from_utf16_lossy(&buffer[..size as usize])).filter(|name| !name.is_empty())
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

/**
 * @description The file version in `file`'s version resource (what Explorer's Details tab shows as "File
 *   version"), as its four numbers.
 * @returns None when the file has no version resource or can't be read
 */
pub fn file_version(file: &std::path::Path) -> Option<[u16; 4]> {
    let path = wide(file);
    let mut ignored = 0u32;
    // SAFETY: a NUL-terminated path; the size is all this call reports.
    let size = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut ignored) };
    if size == 0 {
        return None;
    }
    let mut block = vec![0u8; size as usize];
    // SAFETY: `block` holds the `size` bytes Windows asked for.
    if unsafe { GetFileVersionInfoW(path.as_ptr(), 0, size, block.as_mut_ptr() as *mut c_void) } == 0 {
        return None;
    }
    let mut fixed: *mut c_void = null_mut();
    let mut len = 0u32;
    // SAFETY: `\` (the root) names the fixed part, which VerQueryValueW points at inside `block` (alive until return).
    if unsafe { VerQueryValueW(block.as_ptr() as *const c_void, wide("\\").as_ptr(), &mut fixed, &mut len) } == 0
        || fixed.is_null()
        || (len as usize) < size_of::<VS_FIXEDFILEINFO>()
    {
        return None;
    }
    // SAFETY: checked above to be a whole VS_FIXEDFILEINFO; read unaligned, as `block` is a byte buffer.
    let info = unsafe { std::ptr::read_unaligned(fixed as *const VS_FIXEDFILEINFO) };
    // The structure's signature, so a corrupt resource isn't read as a version.
    if info.dwSignature != 0xFEEF04BD {
        return None;
    }
    let (high, low) = (info.dwFileVersionMS, info.dwFileVersionLS);
    Some([(high >> 16) as u16, high as u16, (low >> 16) as u16, low as u16])
}

/**
 * @description Where the file behind `open` is now, as Windows resolves it from the handle: every junction
 *   and link in the path it was opened by already followed, so it names that file and no other, whatever
 *   those links point at since. `\\?\C:\…` comes back as `C:\…` (and `\\?\UNC\…` as `\\…`).
 */
pub fn final_path(open: &std::fs::File) -> std::io::Result<PathBuf> {
    use std::os::windows::io::AsRawHandle;
    let mut buffer = vec![0u16; 32_768];
    // SAFETY: `buffer` holds the length passed; the handle is alive for the call.
    let len = unsafe { GetFinalPathNameByHandleW(open.as_raw_handle(), buffer.as_mut_ptr(), buffer.len() as u32, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) };
    if len == 0 || len as usize >= buffer.len() {
        return Err(std::io::Error::last_os_error());
    }
    let path = String::from_utf16_lossy(&buffer[..len as usize]);
    let plain = match (path.strip_prefix(r"\\?\UNC\"), path.strip_prefix(r"\\?\")) {
        (Some(share), _) => format!(r"\\{share}"),
        (None, Some(local)) => local.to_string(),
        (None, None) => path,
    };
    Ok(PathBuf::from(plain))
}

/**
 * @description Runs `file` as administrator (Windows asks the person, or an administrator, first: the UAC
 *   question) and waits for it to end. For installing into Program Files, which only an administrator may
 *   change.
 * @param owner - the window Windows' question belongs to (0: none), so it comes up in front of it
 * @param parameters - the program's whole command line after its name: a constant, never built from input
 * @returns the program's exit code; an error when it couldn't start, `ERROR_CANCELLED` (1223) among them
 *   when the person said No to Windows' question
 */
pub fn run_elevated(owner: isize, file: &std::path::Path, parameters: &'static str) -> std::io::Result<u32> {
    // Started in its own folder, so the folder this program was started from plays no part.
    let folder = file.parent().map(wide).unwrap_or_else(|| wide(""));
    let (verb, file, parameters) = (wide("runas"), wide(file), wide(parameters));
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        // NOCLOSEPROCESS: hand back the process to wait for; NOASYNC: this thread has no message loop to finish on.
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        hwnd: owner as HWND,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: parameters.as_ptr(),
        lpDirectory: folder.as_ptr(),
        nShow: SW_HIDE,
        ..Default::default()
    };
    // SAFETY: every string is NUL-terminated and outlives the call; `info` is sized as Windows expects.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    if info.hProcess.is_null() {
        return Err(std::io::Error::other("Windows started the program but gave no handle to wait for"));
    }
    let mut code = 0u32;
    // SAFETY: the process handle ShellExecuteExW handed over, waited on, read and closed once.
    let (waited, read) = unsafe {
        let waited = WaitForSingleObject(info.hProcess, INFINITE);
        let read = if waited == WAIT_OBJECT_0 { GetExitCodeProcess(info.hProcess, &mut code) } else { 0 };
        let error = std::io::Error::last_os_error();
        CloseHandle(info.hProcess);
        (waited, (read != 0).then_some(()).ok_or(error))
    };
    if waited != WAIT_OBJECT_0 {
        return Err(std::io::Error::other(format!("Windows couldn't wait for the program (wait result {waited:#x})")));
    }
    read.map(|()| code)
}

/** A top-level window on the desktop, as much of it as setup reads. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TopWindow {
    /** Its handle (an HWND). */
    pub hwnd: isize,
    /** The process it belongs to. */
    pub pid: u32,
    /** Shown on screen (a program's hidden helper windows aren't). */
    pub visible: bool,
    /** Owned by another window (a dialog or a tool window, which closes with its owner). */
    pub owned: bool,
}

/** @description Every top-level window on this desktop. */
pub fn top_level_windows() -> Vec<TopWindow> {
    unsafe extern "system" fn each(hwnd: HWND, list: LPARAM) -> windows_sys::core::BOOL {
        // SAFETY: `list` is the Vec passed below, alive for the whole EnumWindows call; `hwnd` is a live window.
        unsafe {
            let list = &mut *(list as *mut Vec<TopWindow>);
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            list.push(TopWindow { hwnd: hwnd as isize, pid, visible: IsWindowVisible(hwnd) != 0, owned: !GetWindow(hwnd, GW_OWNER).is_null() });
        }
        1
    }
    let mut list: Vec<TopWindow> = Vec::new();
    // SAFETY: the callback only pushes into `list`, which outlives the call.
    unsafe { EnumWindows(Some(each), &mut list as *mut Vec<TopWindow> as LPARAM) };
    list
}

/**
 * @description Asks window `hwnd` to close, exactly as its close box does (WM_CLOSE, posted: this program
 *   doesn't wait for it). The program decides what that means; nothing is forced.
 */
pub fn ask_to_close(hwnd: isize) {
    // RECOVER: fails for a window that is gone already (what was wanted), and for one of a program running
    // as administrator, which Windows won't let this one message; that Obsidian stays open, and the close
    // question says so once its grace time is over.
    // SAFETY: a payload-free message; a stale handle is refused by Windows, not misused.
    unsafe { PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0) };
}

/** One program's entry under `…\CurrentVersion\Uninstall`, as much of it as setup reads. */
#[derive(Debug, Clone)]
pub struct UninstallEntry {
    /** Listed in the machine's list (HKLM): installed for everyone. Else in the user's own (HKCU). */
    pub machine: bool,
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
                    machine: root == HKEY_LOCAL_MACHINE,
                    display_icon: registry_string(list, sub, "DisplayIcon"),
                    install_location: registry_string(list, sub, "InstallLocation"),
                });
            }
        }
        unsafe { RegCloseKey(list) };
    }
    entries
}

/**
 * @description Whether the person chose the dark look for apps (Settings → Personalization → Colors).
 *   False when Windows doesn't say (before Windows 10 1809 there is no such setting).
 */
pub fn apps_use_dark_theme() -> bool {
    let (key, value) = (wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"), wide("AppsUseLightTheme"));
    let mut light = 1u32;
    let mut bytes = size_of::<u32>() as u32;
    // SAFETY: `light` is a 4-byte buffer and `bytes` says so; both strings are NUL-terminated.
    let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut light as *mut u32 as *mut c_void, &mut bytes) };
    status == ERROR_SUCCESS && light == 0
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

/**
 * @description Encrypts `data` for this Windows user (DPAPI `CryptProtectData`, user scope, never showing a
 *   prompt): only this user, signed in on this computer, can decrypt it, and only with the same `entropy`.
 * @param entropy - a constant naming what the data is, so another program's DPAPI blob can't be swapped in
 */
pub fn protect(data: &[u8], entropy: &[u8]) -> std::io::Result<Vec<u8>> {
    dpapi(data, entropy, true).map(|out| out.to_vec())
}

/**
 * @description Decrypts what `protect` made with the same `entropy`.
 * @throws when it wasn't made by this user, or with other entropy, or is damaged
 */
pub fn unprotect(data: &[u8], entropy: &[u8]) -> std::io::Result<zeroize::Zeroizing<Vec<u8>>> {
    dpapi(data, entropy, false)
}

/** @description `CryptProtectData` (`seal`) or `CryptUnprotectData`, its output copied out, wiped and freed. */
fn dpapi(data: &[u8], entropy: &[u8], seal: bool) -> std::io::Result<zeroize::Zeroizing<Vec<u8>>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let extra = CRYPT_INTEGER_BLOB { cbData: entropy.len() as u32, pbData: entropy.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: both inputs point at live slices of the lengths given (DPAPI only reads them); on success Windows
    // hands over `output`, which is copied, wiped and freed with LocalFree below.
    let ok = unsafe {
        if seal {
            CryptProtectData(&input, null(), &extra, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), &extra, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    } != 0;
    if !ok {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: on success `output` is `cbData` bytes Windows allocated; read once, then wiped and freed.
    unsafe {
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let copy = zeroize::Zeroizing::new(bytes.to_vec());
        zeroize::Zeroize::zeroize(bytes);
        LocalFree(output.pbData as _);
        Ok(copy)
    }
}

/**
 * @description Renames `from` to `to` only if nothing is at `to` (MoveFileExW without MOVEFILE_REPLACE_EXISTING):
 *   checking first and then renaming would replace a file made in between.
 * @throws `ErrorKind::AlreadyExists` when something is at `to`
 */
pub fn rename_new(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both paths are NUL-terminated and outlive the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/**
 * @description The bytes free for this user on the disk holding `folder` (which must exist): what
 *   `GetDiskFreeSpaceExW` says is available to the caller (quotas counted).
 */
pub fn free_space(folder: &std::path::Path) -> std::io::Result<u64> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path = wide(folder);
    let mut available = 0u64;
    // SAFETY: a NUL-terminated path; the two totals not wanted are null.
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut available, null_mut(), null_mut()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(available)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_test_runs_in_a_session_and_is_listed_in_it() {
        let session = current_session().expect("a process knows its own session");
        let me = std::env::current_exe().unwrap().file_name().unwrap().to_string_lossy().into_owned();
        let list = processes().expect("Windows lists processes");
        let mine = list.iter().find(|p| p.exe_name.eq_ignore_ascii_case(&me) && p.session == Some(session)).expect("listed");
        assert!(process_path(mine.pid).is_some_and(|path| path.file_name() == Some(std::ffi::OsStr::new(&me))), "{:?}", process_path(mine.pid));
    }

    #[test]
    fn an_unsigned_file_has_no_signer() {
        // This test binary is not signed.
        assert!(authenticode_signer(&std::env::current_exe().unwrap(), None).is_err());
        let text = std::env::temp_dir().join(format!("oxidian-setup-unsigned-{}.exe", std::process::id()));
        std::fs::write(&text, b"MZ not really a program").unwrap();
        assert!(authenticode_signer(&text, None).is_err());
        std::fs::remove_file(&text).unwrap();
    }

    /// Reads signatures only; nothing is run. Each file is skipped where it isn't installed.
    #[test]
    fn a_signed_file_names_its_signer() {
        let git = std::path::Path::new(r"C:\Program Files\Git\bin\git.exe");
        if git.is_file() {
            assert_eq!(authenticode_signer(git, None).as_deref(), Ok("Johannes Schindelin"));
            // Through an open handle, the same answer.
            assert_eq!(authenticode_signer(git, Some(&std::fs::File::open(git).unwrap())).as_deref(), Ok("Johannes Schindelin"));
        }
        let obsidian = std::path::Path::new(r"C:\Program Files\Obsidian\Obsidian.exe");
        if obsidian.is_file() {
            assert_eq!(authenticode_signer(obsidian, None).as_deref(), Ok("Dynalist Inc"));
        }
    }

    #[test]
    fn dpapi_round_trips_and_refuses_other_entropy() {
        let secret = b"a journal holding a seed";
        let sealed = protect(secret, b"oxidian-setup/journal/v1").unwrap();
        assert!(!sealed.windows(secret.len()).any(|w| w == secret), "not in the clear");
        assert_eq!(unprotect(&sealed, b"oxidian-setup/journal/v1").unwrap().as_slice(), secret);
        assert!(unprotect(&sealed, b"oxidian-setup/journal/v2").is_err(), "other entropy");
        let mut damaged = sealed.clone();
        let last = damaged.len() - 1;
        damaged[last] ^= 1;
        assert!(unprotect(&damaged, b"oxidian-setup/journal/v1").is_err(), "damaged");
    }

    #[test]
    fn a_new_name_is_never_a_replacement() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-rename-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a"), dir.join("b"));
        std::fs::write(&a, b"new").unwrap();
        std::fs::write(&b, b"theirs").unwrap();
        assert_eq!(rename_new(&a, &b).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&b).unwrap(), b"theirs");
        std::fs::remove_file(&b).unwrap();
        rename_new(&a, &b).unwrap();
        assert_eq!(std::fs::read(&b).unwrap(), b"new");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_temp_folders_disk_has_some_space() {
        let free = free_space(&std::env::temp_dir()).unwrap();
        assert!(free > 0);
        assert!(free_space(std::path::Path::new(r"Q:\no\such\folder")).is_err());
    }
}
