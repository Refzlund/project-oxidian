/*
    ──────────────────────────────
       Downloading the vault's files
    ──────────────────────────────
    Setup's "Files" step (design setup-sync.md §7): once the vault took this device, the files this computer keeps
    come down before Obsidian opens, and `.oxidian/setup-seed.jsonl` tells the plugin which files setup wrote, so
    its first pass records them instead of copying, duplicating or resurrecting them (§3).

    → KEY: what comes down is what the plugin itself would keep: a Rust port of `classifyPath`/`syncs`/
      `deviceFilesOf` (packages/paths/src/index.ts) with the person's own `sync.exclusions`/`sync.deviceFiles`
      lines from Oxidian's data.json (fetched first), and the nearest-setting rule over the chosen folders
      (packages/sync-client/src/device-modes.ts): `keep` only. The tests carry the TS tests' vectors, copied.
      `demand` and `skip` stay absent; the plugin makes placeholders, or nothing.
    → KEY: a file is checked as Transfers.download checks it (transfers.ts): the chunk list adds up to the file's
      size and `contentHash`; each chunk's size and SHA-256 as it streams into `<path>.oxidian-part` (the plugin's
      own temp suffix, which it never lists). Then the write time is set, read back as Node's
      `Math.round(mtimeMs)`, the seed line appended, and only then the part renamed into place: a line whose
      rename never happened just doesn't prove (the plugin checks size and time, or a note's hash).
    → KEY: anything setup leaves is the plugin's to fetch: a name Windows can't hold, a second name differing only
      in case, a file given up after 5 tries, everything after Skip or 3 minutes with no progress, notes from a
      server without `notes/texts`, a note too large for one answer. Partial is fine.
    → KEY: Oxidian's own code (`.obsidian/plugins/project-oxidian/{main.js,manifest.json,styles.css}`) is never
      overwritten: the ready vault's copy gets a seed line when it matches the snapshot's chunks, and is left alone
      when it doesn't. `.obsidian/community-plugins.json` from the server replaces the ready vault's unless it
      turns on YAOS (then the plugin decides, as when it joins by itself).
    → KEY: resumable: a run finds the seed lines an earlier run wrote, keeps those the disk still proves, skips
      their files, and removes `*.oxidian-part` leftovers.
    → GOTCHA: `to_lowercase` and JS `toLowerCase` can differ for rare characters (mode and case rules); the plugin
      imports the seed before it applies the join choices, so a drift costs a download, never a wrong file.
*/

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::failure::{Context, Result, fail};
use crate::join_choices::{FolderChoice, Mode};
use crate::vault_api::{ApiError, ChunkRef, DeviceInfo, FileKind, FileMeta, NOTE_IDS_MAX, NoteTexts, Snapshot, VaultApi};

/** The vault's config folder, as Obsidian names it by default (and the ready vault has it). */
pub const CONFIG_DIR: &str = ".obsidian";

/** Where the seed goes, relative to the vault (device-local: `.oxidian/` never syncs). */
pub const SEED_FILE: &str = ".oxidian/setup-seed.jsonl";

/** The plugin's temp suffix (vault-fs.ts): files ending in it are never listed by the plugin. */
pub const PART: &str = ".oxidian-part";

/** Oxidian's plugin folder in the vault. */
const OWN_PLUGIN: &str = ".obsidian/plugins/project-oxidian";

/** Oxidian's code files: never overwritten by setup. */
const OWN_CODE: [&str; 3] = ["main.js", "manifest.json", "styles.css"];

/** Oxidian's settings, which hold the person's own exclusion and per-device lines. */
const OWN_DATA: &str = ".obsidian/plugins/project-oxidian/data.json";

/** The plugin list, replaced from the server unless it turns on YAOS. */
const PLUGIN_LIST: &str = ".obsidian/community-plugins.json";

/** Room kept free beyond what the download needs. */
const SPARE_BYTES: u64 = 256 << 20;

/*
    ──────────────────────────────
          Which files sync (ports)
    ──────────────────────────────
*/

/** A path's class (paths/index.ts `PathClass`). */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathClass {
    Note,
    Text,
    Binary,
    SharedPluginCode,
    SharedConfig,
    Personal,
    Device,
    DeviceLocal,
    Skipped,
}

/** What deciding a path's class needs (paths/index.ts `PathContext`). */
#[derive(Debug, Clone, Default)]
pub struct PathContext {
    /** Obsidian's config folder, `.obsidian`. */
    pub config_dir: String,
    /** The person's own exclusions: a path equal to one, or inside one, is skipped. */
    pub exclusions: Vec<String>,
    /** Folders holding a `.git` folder (none in a new vault; here for the TS vectors). */
    pub git_repos: Vec<String>,
    /** Files that stay on each device: `device_files_of`. */
    pub device_files: Vec<String>,
}

/** Text extensions (paths/index.ts `TEXT_EXTENSIONS`). */
const TEXT_EXTENSIONS: [&str; 26] = [
    "txt", "json", "canvas", "base", "css", "js", "mjs", "cjs", "ts", "yaml", "yml", "csv", "tsv", "xml", "html", "htm", "svg", "toml", "ini", "sh", "py", "tex", "bib", "org", "rst",
    "log",
];

/** Plugin files known to hold one device's state (paths/index.ts `DEVICE_PLUGIN_FILES`). */
const DEVICE_PLUGIN_FILES: [&str; 2] = ["plugins/remember-cursor-position/cursor-positions.json", "plugins/recent-files-obsidian/data.json"];

/** @description `path === dir || path.startsWith(dir ends with '/' ? dir : dir + '/')`, case-sensitive (paths' `within`). */
fn within_exact(path: &str, dir: &str) -> bool {
    path == dir || if dir.ends_with('/') { path.starts_with(dir) } else { path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/')) }
}

/** @description A plugin code file or the plugin list (paths' `isPluginCode`). */
fn is_plugin_code(path: &str, config_dir: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    parts[0] == config_dir && ((parts.len() == 4 && parts[1] == "plugins" && OWN_CODE.contains(&parts[3])) || (parts.len() == 2 && parts[1] == "community-plugins.json"))
}

/** @description A path's extension, lower case, '' for none or a leading-dot name (paths' `extensionOf`). */
fn extension_of(path: &str) -> String {
    let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
    match name.rfind('.') {
        Some(dot) if dot > 0 => name[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/** @description One answer for every question about a path (paths/index.ts `classifyPath`, ported line by line). */
pub fn classify_path(path: &str, ctx: &PathContext) -> PathClass {
    let parts: Vec<&str> = path.split('/').collect();
    if parts[0] == ".oxidian" {
        return PathClass::DeviceLocal;
    }
    if parts.iter().any(|p| *p == ".git" || *p == "node_modules") {
        return PathClass::Skipped;
    }
    if ctx.git_repos.iter().any(|dir| within_exact(path, dir)) || ctx.exclusions.iter().any(|dir| within_exact(path, dir)) {
        return PathClass::Skipped;
    }
    if ctx.device_files.iter().any(|dir| within_exact(path, dir)) && !is_plugin_code(path, &ctx.config_dir) {
        return PathClass::Device;
    }
    if parts[0] == ctx.config_dir {
        let rest = &parts[1..];
        return match rest {
            [name] if ["workspace.json", "workspace-mobile.json", "workspaces.json"].contains(name) => PathClass::Device,
            ["community-plugins.json"] => PathClass::SharedPluginCode,
            ["types.json"] => PathClass::SharedConfig,
            ["plugins", _, file] if OWN_CODE.contains(file) => PathClass::SharedPluginCode,
            ["themes", ..] => PathClass::SharedConfig,
            ["snippets", _, ..] => PathClass::SharedConfig,
            _ => PathClass::Personal,
        };
    }
    if parts[0] == ".trash" || (parts[0].starts_with('.') && parts.len() > 1) {
        return PathClass::Personal;
    }
    let ext = extension_of(path);
    if ext == "md" {
        PathClass::Note
    } else if TEXT_EXTENSIONS.contains(&ext.as_str()) {
        PathClass::Text
    } else {
        PathClass::Binary
    }
}

/** @description Whether a path of this class goes to the server at all (paths' `syncs`). */
pub fn syncs(class: PathClass) -> bool {
    !matches!(class, PathClass::Skipped | PathClass::DeviceLocal | PathClass::Device)
}

/**
 * @description The files that stay on this device: the built-in plugin files, then the person's own lines,
 *   trimmed of spaces and of slashes at either end, blank ones dropped (paths' `deviceFilesOf`).
 */
pub fn device_files_of(config_dir: &str, own: &[String]) -> Vec<String> {
    let builtin = DEVICE_PLUGIN_FILES.iter().map(|f| format!("{config_dir}/{f}"));
    let own = own.iter().map(|p| crate::join::js_trim(p).trim_matches('/').to_string()).filter(|p| !p.is_empty());
    builtin.chain(own).collect()
}

/** @description A settings text's lines, trimmed, blank ones dropped (device-store.ts `engineOptions`'s `lines`). */
pub fn setting_lines(text: &str) -> Vec<String> {
    text.split('\n').map(|line| crate::join::js_trim(line).to_string()).filter(|line| !line.is_empty()).collect()
}

/** @description Whether `path` is `folder` or inside it, in any letter case (device-modes.ts `within`). */
pub fn within(path: &str, folder: &str) -> bool {
    let (p, f) = (path.to_lowercase(), folder.to_lowercase());
    p == f || p.strip_prefix(&f).is_some_and(|rest| rest.starts_with('/'))
}

/**
 * @description The mode for a path: its own setting, else its nearest folder's (the longest path, in UTF-16 units,
 *   the first of equals), else `keep` (device-modes.ts `modeFor`).
 */
pub fn mode_for(path: &str, settings: &[FolderChoice]) -> Mode {
    let mut best: Option<&FolderChoice> = None;
    for setting in settings.iter().filter(|s| within(path, &s.path)) {
        if best.is_none_or(|b| setting.path.encode_utf16().count() > b.path.encode_utf16().count()) {
            best = Some(setting);
        }
    }
    best.map_or(Mode::Keep, |s| s.mode)
}

/**
 * @description Whether every component of a vault path is a name Windows holds as it is: `vault_files::safe_part`,
 *   no `\`, not a reserved device name (CON, PRN, AUX, NUL, COM0-9, LPT0-9, also with ¹²³ and with any extension,
 *   CONIN$, CONOUT$), at most 255 UTF-16 units with setup's `.oxidian-part` added; and not itself a part file.
 */
pub fn windows_safe(path: &str) -> bool {
    !path.is_empty()
        && !path.ends_with(PART)
        && path.split('/').all(|part| crate::vault_files::safe_part(part) && !part.contains('\\') && !reserved(part) && part.encode_utf16().count() + PART.len() <= 255)
}

/** @description A name Windows keeps for a device, whatever its extension. */
fn reserved(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or(part).trim_end_matches(' ').to_ascii_lowercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|rest| {
            let mut chars = rest.chars();
            chars.next().is_some_and(|c| c.is_ascii_digit() || matches!(c, '¹' | '²' | '³')) && chars.next().is_none()
        })
    };
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul" | "conin$" | "conout$") || numbered("com") || numbered("lpt")
}

/** Names already taken, in any letter case: files and the folders above them. The first wins. */
#[derive(Default)]
struct Names {
    files: HashSet<String>,
    /** Lower-cased folder → its spelling as first seen. */
    folders: HashMap<String, String>,
}

impl Names {
    /** @description Takes `path` if neither it nor a folder above it clashes, in letter case, with one taken. */
    fn admit(&mut self, path: &str) -> bool {
        let lower = path.to_lowercase();
        if self.files.contains(&lower) || self.folders.contains_key(&lower) {
            return false;
        }
        let prefixes: Vec<&str> = path.match_indices('/').map(|(at, _)| &path[..at]).collect();
        for prefix in &prefixes {
            let key = prefix.to_lowercase();
            if self.files.contains(&key) || self.folders.get(&key).is_some_and(|seen| seen != prefix) {
                return false;
            }
        }
        for prefix in prefixes {
            self.folders.entry(prefix.to_lowercase()).or_insert_with(|| prefix.to_string());
        }
        self.files.insert(lower);
        true
    }
}

/*
    ──────────────────────────────
               The plan
    ──────────────────────────────
*/

/** What to download, and what is left to the plugin and why. */
#[derive(Debug, Default)]
pub struct Plan {
    /** Notes to fetch as text, in snapshot order. */
    pub notes: Vec<FileMeta>,
    /** Blobs to fetch, smallest first. */
    pub blobs: Vec<FileMeta>,
    /** Oxidian's own code files: checked against the ready vault's copy, fetched only when absent. */
    pub own_code: Vec<FileMeta>,
    /** Files this computer keeps whose names Windows can't hold. */
    pub invalid_names: usize,
    /** Files whose name differs only in letter case from one already planned. */
    pub case_clashes: usize,
}

impl Plan {
    /** @description Every file in the plan. */
    pub fn files(&self) -> u64 {
        (self.notes.len() + self.blobs.len() + self.own_code.len()) as u64
    }

    /** @description The blobs' bytes (notes count 0, as the plugin's progress does). */
    pub fn blob_bytes(&self) -> u64 {
        self.blobs.iter().chain(&self.own_code).map(|f| f.size).sum()
    }
}

/**
 * @description Decides what comes down: per file in snapshot order, skipped when deleted or of an unknown kind,
 *   when it doesn't sync, when its mode isn't `keep`, when Windows can't hold its name, or when it clashes in
 *   letter case with an earlier one.
 * @param settings - the folder modes chosen (`JoinChoices.folders`)
 */
pub fn plan(files: &[FileMeta], ctx: &PathContext, settings: &[FolderChoice]) -> Plan {
    let mut plan = Plan::default();
    let mut names = Names::default();
    for file in files {
        if file.deleted || file.kind == FileKind::Other || !syncs(classify_path(&file.path, ctx)) || mode_for(&file.path, settings) != Mode::Keep {
            continue;
        }
        if !windows_safe(&file.path) {
            plan.invalid_names += 1;
            continue;
        }
        if !names.admit(&file.path) {
            plan.case_clashes += 1;
            continue;
        }
        let own_code = file.path.strip_prefix(OWN_PLUGIN).and_then(|rest| rest.strip_prefix('/')).is_some_and(|name| OWN_CODE.contains(&name));
        match file.kind {
            _ if own_code => plan.own_code.push(file.clone()),
            FileKind::Note => plan.notes.push(file.clone()),
            _ => plan.blobs.push(file.clone()),
        }
    }
    plan.blobs.sort_by_key(|f| f.size);
    plan
}

/*
    ──────────────────────────────
         Hashes and write times
    ──────────────────────────────
*/

/** @description SHA-256 as lower-case hex. */
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/** @description Bytes as lower-case hex. */
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/** @description A file's hash from its chunk list: SHA-256 of the chunk hashes joined by `\n` (content/hash.ts). */
pub fn content_hash(chunks: &[ChunkRef]) -> String {
    sha256_hex(chunks.iter().map(|c| c.hash.as_str()).collect::<Vec<_>>().join("\n").as_bytes())
}

/**
 * @description Whether a blob's chunk list is the file the snapshot says: sizes adding up to its size and
 *   `content_hash` equal to its hash (Transfers.download's first check).
 */
pub fn chunks_match(meta: &FileMeta) -> bool {
    meta.chunks.iter().map(|c| c.size).sum::<u64>() == meta.size && content_hash(&meta.chunks) == meta.hash
}

/**
 * @description A file's write time as the plugin reads it: Node's `Math.round(mtimeMs)` (half a millisecond rounds
 *   up); 0 before 1970.
 */
pub fn mtime_ms(time: SystemTime) -> u64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| ((since.as_nanos() + 500_000) / 1_000_000) as u64)
}

/** @description The write time to set from the snapshot's: only when 0 < mtime ≤ now + 1 day (else the OS's own). */
fn wanted_mtime(mtime: f64, now_ms: u64) -> Option<SystemTime> {
    let ms = mtime.round();
    (ms.is_finite() && ms > 0.0 && ms <= (now_ms + 86_400_000) as f64).then(|| SystemTime::UNIX_EPOCH + Duration::from_millis(ms as u64))
}

/*
    ──────────────────────────────
              The seed
    ──────────────────────────────
*/

/** The seed's first line: whose files these are (the plugin imports only its own). */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedHeader {
    pub v: u32,
    pub server: String,
    pub vault: String,
    pub device_id: String,
    /** When the seed was started, milliseconds since 1970. */
    pub made: u64,
}

/** One file setup wrote (design §3). */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedLine {
    pub file_id: String,
    pub path: String,
    /** `blob` or `note`. */
    pub kind: String,
    pub version: u64,
    /** A blob: its `contentHash`. A note: SHA-256 hex of the bytes written. */
    pub hash: String,
    pub size: u64,
    /** The write time read back from the disk, as `Math.round(mtimeMs)`. */
    pub mtime: u64,
}

/** The seed file, appended to by every worker. */
struct Seed {
    file: File,
}

impl Seed {
    /** @description Appends one line (one write: a crash leaves whole lines and at most one cut-off last line). */
    fn append(&mut self, line: &SeedLine) -> std::io::Result<()> {
        let mut text = serde_json::to_string(line).expect("serializes");
        text.push('\n');
        self.file.write_all(text.as_bytes())
    }
}

/**
 * @description Starts the seed for this run: keeps the lines an earlier run wrote for this device that the disk
 *   still proves for the snapshot's same file (a blob's hash, size and time; a note's bytes' hash, size and time),
 *   rewritten whole (beside, then renamed over), so the plugin never meets a stale or doubled line.
 * @returns the open seed and the files already here, by file id
 */
fn start_seed(vault: &Path, header: SeedHeader, by_id: &HashMap<&str, &FileMeta>) -> Result<(Seed, HashSet<String>)> {
    let path = vault.join(SEED_FILE);
    let mut header = header;
    let mut proven = Vec::new();
    if let Ok(text) = fs::read_to_string(&path) {
        let mut lines = text.lines();
        let earlier = lines.next().and_then(|first| serde_json::from_str::<SeedHeader>(first).ok());
        if let Some(earlier) = earlier.filter(|e| e.v == 1 && e.server == header.server && e.vault == header.vault && e.device_id == header.device_id) {
            header.made = earlier.made;
            for line in lines.filter_map(|l| serde_json::from_str::<SeedLine>(l).ok()) {
                if by_id.get(line.file_id.as_str()).is_some_and(|meta| meta.path == line.path) && proves(vault, &line, by_id[line.file_id.as_str()]) {
                    proven.push(line);
                }
            }
        }
    }
    let failed = "Couldn't write the list of files setup downloaded.";
    fs::create_dir_all(path.parent().expect("in .oxidian")).context(failed)?;
    let staged = path.with_extension("jsonl-new");
    let mut text = serde_json::to_string(&header).expect("serializes");
    text.push('\n');
    for line in &proven {
        text.push_str(&serde_json::to_string(line).expect("serializes"));
        text.push('\n');
    }
    fs::write(&staged, text).context(failed)?;
    fs::rename(&staged, &path).context(failed)?;
    let file = File::options().append(true).open(&path).context(failed)?;
    Ok((Seed { file }, proven.into_iter().map(|line| line.file_id).collect()))
}

/** @description Whether the disk still holds what a seed line says was written, for the snapshot's file now. */
fn proves(vault: &Path, line: &SeedLine, meta: &FileMeta) -> bool {
    let path = on_disk(vault, &line.path);
    let Ok(stat) = fs::metadata(&path) else { return false };
    if !stat.is_file() || stat.len() != line.size || stat.modified().map(mtime_ms).ok() != Some(line.mtime) {
        return false;
    }
    match meta.kind {
        FileKind::Blob => line.kind == "blob" && line.hash == meta.hash,
        // A note's version doesn't move with its text: the bytes are what is checked.
        FileKind::Note => line.kind == "note" && fs::read(&path).is_ok_and(|bytes| sha256_hex(&bytes) == line.hash),
        FileKind::Other => false,
    }
}

/** @description A vault path on this computer. */
fn on_disk(vault: &Path, path: &str) -> PathBuf {
    path.split('/').fold(vault.to_path_buf(), |dir, part| dir.join(part))
}

/** @description The part file a download streams into. */
fn part_of(target: &Path) -> PathBuf {
    let mut name = target.file_name().expect("a file name").to_os_string();
    name.push(PART);
    target.with_file_name(name)
}

/** @description Removes `*.oxidian-part` files an earlier run left anywhere in the vault. */
fn remove_parts(dir: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            remove_parts(&entry.path())?;
        } else if entry.file_name().to_string_lossy().ends_with(PART) {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/*
    ──────────────────────────────
             Downloading
    ──────────────────────────────
*/

/** Where files come from: the vault's API, or a stand-in in tests. */
pub trait Source: Sync {
    /** @description Streams chunk `hash` into `sink`, refusing past `expected` bytes; how many were written. */
    fn chunk(&self, hash: &str, expected: u64, sink: &mut dyn Write) -> std::result::Result<u64, ApiError>;
    /** @description Up to `NOTE_IDS_MAX` notes' texts. */
    fn note_texts(&self, ids: &[String]) -> std::result::Result<NoteTexts, ApiError>;
}

impl Source for VaultApi {
    fn chunk(&self, hash: &str, expected: u64, sink: &mut dyn Write) -> std::result::Result<u64, ApiError> {
        VaultApi::chunk(self, hash, expected, sink)
    }

    fn note_texts(&self, ids: &[String]) -> std::result::Result<NoteTexts, ApiError> {
        VaultApi::note_texts(self, ids)
    }
}

/** How hard to try; `Tuning::default()` is setup's. */
#[derive(Debug, Clone)]
pub struct Tuning {
    /** The first wait after a failure (it doubles to 30 times this). */
    pub retry_base: Duration,
    /** Tries per file (per note batch) before it is left to the plugin. */
    pub tries: u32,
    /** The whole download stops after this long with no progress. */
    pub stall: Duration,
    /** Blob workers. */
    pub workers: usize,
}

impl Default for Tuning {
    fn default() -> Tuning {
        Tuning { retry_base: Duration::from_secs(1), tries: 5, stall: Duration::from_secs(180), workers: 3 }
    }
}

/** What the download is for. */
pub struct Options<'a> {
    /** The vault's folder (it exists: the ready vault is in it). */
    pub vault: &'a Path,
    /** The pairing: the seed's header names it. */
    pub device: &'a DeviceInfo,
    /** The folder modes the person chose. */
    pub settings: &'a [FolderChoice],
    /** Now, milliseconds since 1970 (the seed's `made`, and the write-time sanity bound). */
    pub now_ms: u64,
    /** Free bytes on the vault's disk; None: ask Windows. */
    pub free_bytes: Option<u64>,
    pub tuning: Tuning,
}

/** How the download ended. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /** Everything planned was tried. */
    Finished,
    /** The person pressed Skip. */
    Skipped,
    /** No progress for `Tuning::stall`. */
    Stalled,
}

/** What the download did, for the finish screen. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub files_total: u64,
    pub files_done: u64,
    /** Attachments' bytes only (notes count 0). */
    pub bytes_total: u64,
    pub bytes_done: u64,
    /** Files this computer keeps whose names Windows can't hold ("12 files have names Windows can't use"). */
    pub invalid_names: usize,
    /** Files left because another differs from it only in letter case. */
    pub case_clashes: usize,
    /** Files tried `Tuning::tries` times without success, or refused as damaged. */
    pub given_up: u64,
    /** The disk had no room for the attachments: notes only. */
    pub notes_only: bool,
    /** The server has no `notes/texts` (older than 0.1.33): attachments only. */
    pub notes_route_missing: bool,
    pub ended: Ended,
}

/** What a worker tells the coordinator. */
enum Event {
    /** Bytes of an attachment arrived. */
    Bytes(u64),
    /** A file is done (here, with or without a seed line). */
    File,
    /** A file was given up. */
    GaveUp,
    /** The server has no notes route. */
    NoNotesRoute,
    /** Writing the seed failed: nothing more may be written. */
    SeedFailed(String),
}

/** What every worker shares. */
struct Shared<'a> {
    source: &'a dyn Source,
    vault: &'a Path,
    now_ms: u64,
    tuning: &'a Tuning,
    seed: Mutex<Seed>,
    stop: AtomicBool,
}

impl Shared<'_> {
    /** @description Whether the download is stopping (Skip, a stall, a seed that can't be written). */
    fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /** @description Waits before try `attempt` + 1, waking early when the download stops. */
    fn wait(&self, attempt: u32, error: &ApiError) {
        let retry_after = match error {
            ApiError::Status { retry_after, .. } => *retry_after,
            _ => None,
        };
        let seconds = crate::vault_api::backoff(attempt, retry_after).as_secs_f64();
        let until = Instant::now() + self.tuning.retry_base.mul_f64(seconds);
        while Instant::now() < until && !self.stopping() {
            std::thread::sleep(Duration::from_millis(20).min(until.saturating_duration_since(Instant::now())));
        }
    }

    /**
     * @description Sets the write time, reads it back, appends the seed line, then renames the part into place.
     * @returns false when the seed couldn't be written (the download must stop)
     */
    /// @param line - the seed line, its `size` and `mtime` still to be read from the part
    /// @param mtime - the snapshot's write time for the file
    fn finish(&self, part: &Path, target: &Path, mut line: SeedLine, mtime: f64, events: &mpsc::Sender<Event>) -> std::io::Result<bool> {
        let file = File::options().write(true).open(part)?;
        if let Some(time) = wanted_mtime(mtime, self.now_ms) {
            file.set_modified(time)?;
        }
        drop(file);
        let stat = fs::metadata(part)?;
        (line.size, line.mtime) = (stat.len(), mtime_ms(stat.modified()?));
        if let Err(e) = self.seed.lock().expect("never poisoned: nothing panics holding it").append(&line) {
            let _ = events.send(Event::SeedFailed(e.to_string()));
            return Ok(false);
        }
        fs::rename(part, target)?;
        Ok(true)
    }

    /** @description Downloads one blob, trying up to `Tuning::tries` times; tells `events` how it went. */
    fn blob(&self, meta: &FileMeta, events: &mpsc::Sender<Event>) {
        let outcome = self.try_blob(meta, events);
        let event = match outcome {
            Ok(true) => Event::File,
            Ok(false) => return,
            Err(e) => {
                // REPORT: the plugin fetches this file itself; the count reaches the finish screen.
                eprintln!("[oxidian-setup] left {} to Oxidian: {e}", meta.file_id);
                Event::GaveUp
            }
        };
        let _ = events.send(event);
    }

    /**
     * @returns Ok(true) when the file is here; Ok(false) when the download stopped first (nothing to count);
     *   Err when it was given up
     */
    fn try_blob(&self, meta: &FileMeta, events: &mpsc::Sender<Event>) -> std::result::Result<bool, String> {
        if !chunks_match(meta) {
            return Err("its chunk list doesn't add up to its size and hash".into());
        }
        let target = on_disk(self.vault, &meta.path);
        let part = part_of(&target);
        let written = self.stream(meta, &part, events);
        let done = match written {
            Ok(true) => true,
            other => {
                // RECOVER: nothing half-written is left beside the file (a later run would remove it anyway).
                let _ = fs::remove_file(&part);
                return other;
            }
        };
        // The server's plugin list turning on YAOS is never written: the ready vault's stays, and the plugin asks.
        if meta.path == PLUGIN_LIST && turns_on_yaos(&part) {
            fs::remove_file(&part).map_err(|e| e.to_string())?;
            return Ok(done);
        }
        match self.finish(&part, &target, seed_line(meta, "blob", meta.version, meta.hash.clone()), meta.mtime, events) {
            Ok(true) => Ok(true),
            Ok(false) => Ok(false),
            Err(e) => {
                let _ = fs::remove_file(&part);
                Err(e.to_string())
            }
        }
    }

    /** @description Streams every chunk into `part`, checking each; retries a failed chunk from where it began. */
    fn stream(&self, meta: &FileMeta, part: &Path, events: &mpsc::Sender<Event>) -> std::result::Result<bool, String> {
        if let Some(folder) = part.parent() {
            fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        }
        let mut file = File::create(part).map_err(|e| e.to_string())?;
        let mut failures = 0;
        for chunk in &meta.chunks {
            let start = file.metadata().map_err(|e| e.to_string())?.len();
            loop {
                if self.stopping() {
                    return Ok(false);
                }
                let mut sink = Hashing { file: &mut file, hasher: Sha256::new(), written: 0 };
                let fetched = self.source.chunk(&chunk.hash, chunk.size, &mut sink);
                let (written, digest) = (sink.written, hex(&sink.hasher.finalize()));
                let error = match fetched {
                    Ok(_) if written == chunk.size && digest == chunk.hash => break,
                    Ok(_) => ApiError::Malformed("a chunk whose size or hash isn't the listed one"),
                    Err(ApiError::Sink(e)) => return Err(format!("couldn't write it: {e}")),
                    Err(e) => e,
                };
                failures += 1;
                if failures >= self.tuning.tries || !(error.is_retryable() || matches!(error, ApiError::Malformed(_))) {
                    return Err(error.to_string());
                }
                file.set_len(start).map_err(|e| e.to_string())?;
                std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(start)).map_err(|e| e.to_string())?;
                self.wait(failures - 1, &error);
            }
            let _ = events.send(Event::Bytes(chunk.size));
        }
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(true)
    }

    /** @description The notes worker: batches of up to 100 ids, one request at a time. */
    fn notes(&self, notes: &[FileMeta], events: &mpsc::Sender<Event>) {
        let by_id: HashMap<&str, &FileMeta> = notes.iter().map(|n| (n.file_id.as_str(), n)).collect();
        let mut queue: VecDeque<String> = notes.iter().map(|n| n.file_id.clone()).collect();
        let mut failures = 0;
        let mut alone = false;
        while !queue.is_empty() && !self.stopping() {
            let take = if alone { 1 } else { NOTE_IDS_MAX.min(queue.len()) };
            let ids: Vec<String> = queue.drain(..take).collect();
            let answer = match self.source.note_texts(&ids) {
                Ok(answer) => answer,
                Err(e) if e.status() == Some(404) => {
                    // An older server: the plugin writes every note.
                    let _ = events.send(Event::NoNotesRoute);
                    return;
                }
                Err(ApiError::TooLarge) if ids.len() > 1 => {
                    // The first note (always sent) is larger than an answer setup reads: ask for it alone.
                    ids.into_iter().rev().for_each(|id| queue.push_front(id));
                    alone = true;
                    continue;
                }
                Err(ApiError::TooLarge) => {
                    // REPORT: a note too large for one answer; the plugin syncs it.
                    eprintln!("[oxidian-setup] left note {} to Oxidian: too large for setup", ids[0]);
                    let _ = events.send(Event::GaveUp);
                    alone = false;
                    continue;
                }
                Err(e) => {
                    failures += 1;
                    if failures >= self.tuning.tries || !e.is_retryable() {
                        eprintln!("[oxidian-setup] left {} notes to Oxidian: {e}", ids.len());
                        ids.iter().for_each(|_| {
                            let _ = events.send(Event::GaveUp);
                        });
                        failures = 0;
                        continue;
                    }
                    ids.into_iter().rev().for_each(|id| queue.push_front(id));
                    self.wait(failures - 1, &e);
                    continue;
                }
            };
            failures = 0;
            alone = false;
            for id in answer.later.into_iter().rev() {
                queue.push_front(id);
            }
            for note in answer.notes {
                let Some(meta) = by_id.get(note.file_id.as_str()) else { continue };
                match self.write_note(meta, note.version, &note.bytes, events) {
                    Ok(true) => {
                        let _ = events.send(Event::File);
                    }
                    Ok(false) => return,
                    Err(e) => {
                        eprintln!("[oxidian-setup] left note {} to Oxidian: {e}", meta.file_id);
                        let _ = events.send(Event::GaveUp);
                    }
                }
            }
            // `missing` (gone, hidden, deleted, or not a note now): the plugin's replay handles each.
        }
    }

    /** @description Writes one note's bytes through a part file, with its seed line. */
    fn write_note(&self, meta: &FileMeta, version: u64, bytes: &[u8], events: &mpsc::Sender<Event>) -> std::io::Result<bool> {
        let target = on_disk(self.vault, &meta.path);
        let part = part_of(&target);
        if let Some(folder) = part.parent() {
            fs::create_dir_all(folder)?;
        }
        let written = File::create(&part).and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()));
        let finished = written.and_then(|()| self.finish(&part, &target, seed_line(meta, "note", version, sha256_hex(bytes)), meta.mtime, events));
        if !matches!(finished, Ok(true)) {
            // RECOVER: nothing half-written stays beside the note.
            let _ = fs::remove_file(&part);
        }
        finished
    }
}

/** @description A seed line for `meta`, its size and time not yet read from the disk. */
fn seed_line(meta: &FileMeta, kind: &str, version: u64, hash: String) -> SeedLine {
    SeedLine { file_id: meta.file_id.clone(), path: meta.path.clone(), kind: kind.into(), version, hash, size: 0, mtime: 0 }
}

/** A sink that hashes and counts what it passes to the file. */
struct Hashing<'a> {
    file: &'a mut File,
    hasher: Sha256,
    written: u64,
}

impl Write for Hashing<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.file.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.written += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

/** @description Whether a plugin list (a JSON array of ids) turns on YAOS, or can't be read (then it isn't written). */
fn turns_on_yaos(list: &Path) -> bool {
    let read = fs::read(list).ok().and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok());
    read.is_none_or(|ids| ids.iter().any(|id| id == "yaos"))
}

/**
 * @description Whether the ready vault's copy of a file is the snapshot's: the same size, and its bytes cut at the
 *   listed chunk sizes hash to the listed chunks.
 */
fn same_as_listed(path: &Path, meta: &FileMeta) -> bool {
    let Ok(mut file) = File::open(path) else { return false };
    if file.metadata().map(|m| m.len()).ok() != Some(meta.size) || !chunks_match(meta) {
        return false;
    }
    let mut buffer = Vec::new();
    meta.chunks.iter().all(|chunk| {
        buffer.resize(chunk.size as usize, 0);
        file.read_exact(&mut buffer).is_ok() && sha256_hex(&buffer) == chunk.hash
    })
}

/**
 * @description The "Files" step: plans, then downloads what this computer keeps, writing the seed as it goes.
 *   Oxidian's data.json comes first (its lines decide what syncs). Notes on one worker, attachments on
 *   `Tuning::workers`, smallest first. Resumes an earlier run's seed.
 * @param progress - (files done, files total, attachment bytes done, attachment bytes total), at most every 200 ms
 *   and at the end
 * @param skip - asked as often: true stops the download (the person pressed Skip); what is left is the plugin's
 * @returns what was done and left
 * @throws only when the seed can't be written at all (the vault's folder isn't writable)
 */
pub fn download(snapshot: &Snapshot, source: &dyn Source, options: &Options, progress: &mut dyn FnMut(u64, u64, u64, u64), skip: &dyn Fn() -> bool) -> Result<Report> {
    let by_id: HashMap<&str, &FileMeta> = snapshot.files.iter().filter(|f| !f.deleted).map(|f| (f.file_id.as_str(), f)).collect();
    let header = SeedHeader { v: 1, server: options.device.server.clone(), vault: options.device.vault.clone(), device_id: options.device.device_id.clone(), made: options.now_ms };
    let (seed, already) = start_seed(options.vault, header, &by_id)?;
    // RECOVER: a leftover that can't be removed now is never listed by the plugin, and the next run tries again.
    if let Err(e) = remove_parts(options.vault) {
        eprintln!("[oxidian-setup] couldn't tidy earlier part files: {e}");
    }
    let shared = Shared { source, vault: options.vault, now_ms: options.now_ms, tuning: &options.tuning, seed: Mutex::new(seed), stop: AtomicBool::new(false) };

    // Oxidian's data.json first, on this thread: the person's own exclusions and per-device lines.
    let (sender, receiver) = mpsc::channel();
    let base = PathContext { config_dir: CONFIG_DIR.into(), device_files: device_files_of(CONFIG_DIR, &[]), ..PathContext::default() };
    let data = plan(&snapshot.files, &base, options.settings).blobs.into_iter().find(|f| f.path == OWN_DATA);
    let mut ctx = base;
    if let Some(data) = &data {
        if !already.contains(&data.file_id) {
            shared.blob(data, &sender);
        }
        if let Some(settings) = fs::read(on_disk(options.vault, OWN_DATA)).ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok()) {
            let lines = |key: &str| settings["sync"][key].as_str().map(setting_lines).unwrap_or_default();
            ctx.exclusions = lines("exclusions");
            ctx.device_files = device_files_of(CONFIG_DIR, &lines("deviceFiles"));
        }
    }
    let mut plan = plan(&snapshot.files, &ctx, options.settings);
    let invalid_names = plan.invalid_names;
    let case_clashes = plan.case_clashes;

    // Room for everything, or notes only.
    let free = options.free_bytes.map_or_else(|| crate::win::free_space(options.vault).ok(), Some);
    let notes_bytes: u64 = plan.notes.iter().map(|n| n.size).sum();
    let notes_only = free.is_some_and(|free| plan.blob_bytes() + notes_bytes + SPARE_BYTES > free);
    if notes_only {
        plan.blobs.clear();
        plan.own_code.retain(|f| on_disk(options.vault, &f.path).exists());
    }

    let files_total = plan.files();
    let bytes_total = plan.blob_bytes();
    let mut report = Report {
        files_total,
        files_done: 0,
        bytes_total,
        bytes_done: 0,
        invalid_names,
        case_clashes,
        given_up: 0,
        notes_only,
        notes_route_missing: false,
        ended: Ended::Finished,
    };

    // What is already here: an earlier run's (proven by its seed), data.json fetched above, and Oxidian's own code.
    let data_id = data.as_ref().map(|d| d.file_id.clone());
    let mut blobs: VecDeque<FileMeta> = VecDeque::new();
    for file in plan.blobs.iter().chain(&plan.own_code) {
        if already.contains(&file.file_id) {
            report.files_done += 1;
            report.bytes_done += file.size;
        } else if data_id.as_ref() != Some(&file.file_id) {
            blobs.push_back(file.clone());
        }
        // data.json, fetched above: its outcome is in the channel already.
    }
    // data.json's own outcome is in the channel already.
    let notes: Vec<FileMeta> = plan.notes.iter().filter(|n| !already.contains(&n.file_id)).cloned().collect();
    report.files_done += (plan.notes.len() - notes.len()) as u64;

    // Oxidian's own code: the ready vault's copy, when it is the listed one, gets a line and isn't fetched;
    // when it differs it is left as it is; only a missing one comes down.
    let mut own_failed: Option<String> = None;
    blobs.retain(|file| {
        let is_own = plan.own_code.iter().any(|o| o.file_id == file.file_id);
        let target = on_disk(options.vault, &file.path);
        if !is_own || !target.exists() {
            return true;
        }
        if same_as_listed(&target, file) {
            let stat = fs::metadata(&target);
            let line = stat.as_ref().ok().and_then(|stat| Some(SeedLine { file_id: file.file_id.clone(), path: file.path.clone(), kind: "blob".into(), version: file.version, hash: file.hash.clone(), size: stat.len(), mtime: mtime_ms(stat.modified().ok()?) }));
            if let Some(line) = line
                && let Err(e) = shared.seed.lock().expect("never poisoned").append(&line)
            {
                own_failed = Some(e.to_string());
            }
        }
        report.files_done += 1;
        report.bytes_done += file.size;
        false
    });
    if let Some(e) = own_failed {
        return Err(fail(format!("Couldn't write the list of files setup downloaded: {e}")));
    }

    let mut blobs: Vec<FileMeta> = blobs.into();
    blobs.sort_by_key(|f| f.size);
    let queue = Arc::new(Mutex::new(VecDeque::from(blobs)));
    let mut seed_error = None;
    std::thread::scope(|scope| {
        let shared = &shared;
        {
            let sender = sender.clone();
            let notes = &notes;
            scope.spawn(move || shared.notes(notes, &sender));
        }
        for _ in 0..options.tuning.workers.max(1) {
            let (sender, queue) = (sender.clone(), queue.clone());
            scope.spawn(move || {
                loop {
                    if shared.stopping() {
                        return;
                    }
                    let Some(file) = queue.lock().expect("never poisoned").pop_front() else { return };
                    shared.blob(&file, &sender);
                }
            });
        }
        drop(sender);

        let mut last_progress = Instant::now();
        let mut last_report = Instant::now() - Duration::from_secs(1);
        loop {
            match receiver.recv_timeout(Duration::from_millis(50)) {
                Ok(event) => {
                    last_progress = Instant::now();
                    match event {
                        Event::Bytes(bytes) => report.bytes_done += bytes,
                        Event::File => report.files_done += 1,
                        Event::GaveUp => report.given_up += 1,
                        Event::NoNotesRoute => report.notes_route_missing = true,
                        Event::SeedFailed(e) => {
                            seed_error = Some(e);
                            shared.stop.store(true, Ordering::SeqCst);
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if last_report.elapsed() >= Duration::from_millis(200) {
                progress(report.files_done, report.files_total, report.bytes_done, report.bytes_total);
                last_report = Instant::now();
            }
            if !shared.stopping() && skip() {
                report.ended = Ended::Skipped;
                shared.stop.store(true, Ordering::SeqCst);
            }
            if !shared.stopping() && last_progress.elapsed() >= options.tuning.stall {
                report.ended = Ended::Stalled;
                shared.stop.store(true, Ordering::SeqCst);
            }
        }
    });
    progress(report.files_done, report.files_total, report.bytes_done, report.bytes_total);
    if let Some(e) = seed_error {
        return Err(fail(format!("Couldn't write the list of files setup downloaded: {e}")));
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_api::NoteText;
    use std::sync::atomic::AtomicU32;

    /** @description A context like the TS tests' (`ctx` in paths/index.test.ts). */
    fn ts_ctx() -> PathContext {
        PathContext { config_dir: ".obsidian".into(), exclusions: vec!["Private stuff".into()], git_repos: vec!["Code/repo".into()], device_files: vec![] }
    }

    /** The table in packages/paths/src/index.test.ts (`classifyPath`), verbatim. */
    #[test]
    fn classify_vectors_from_the_ts_tests() {
        use PathClass::*;
        let table = [
            ("Notes/Plan.md", Note),
            ("Notes/data.JSON", Text),
            ("Board.canvas", Text),
            ("Pics/cat.png", Binary),
            ("Video", Binary),
            (".oxidian/unsaved/x.md", DeviceLocal),
            ("Code/repo/src/a.ts", Skipped),
            ("Code/repo", Skipped),
            ("Code/other/node_modules/x/index.js", Skipped),
            ("a/.git/HEAD", Skipped),
            ("Private stuff/a.md", Skipped),
            ("Private stuffing.md", Note),
            (".obsidian/workspace.json", Device),
            (".obsidian/community-plugins.json", SharedPluginCode),
            (".obsidian/plugins/dataview/main.js", SharedPluginCode),
            (".obsidian/plugins/dataview/data.json", Personal),
            (".obsidian/plugins/dataview/cache/x.bin", Personal),
            (".obsidian/types.json", SharedConfig),
            (".obsidian/themes/Minimal/theme.css", SharedConfig),
            (".obsidian/snippets/wide.css", SharedConfig),
            (".obsidian/appearance.json", Personal),
            (".obsidian/hotkeys.json", Personal),
            (".trash/old.md", Personal),
            (".hidden/notes.md", Personal),
            (".smart-connections/embeddings.json", Personal),
            (".hidden", Binary),
        ];
        assert_eq!(table.len(), 26, "the row count in index.test.ts");
        for (path, class) in table {
            assert_eq!(classify_path(path, &ts_ctx()), class, "{path}");
        }
        assert!(!syncs(DeviceLocal) && !syncs(Skipped) && !syncs(Device) && syncs(Note) && syncs(Personal));
    }

    /** "files that stay on each device" in paths/index.test.ts, verbatim. */
    #[test]
    fn device_file_vectors_from_the_ts_tests() {
        let own = [" Scratch/ ", "", "/x.md"].map(String::from);
        assert_eq!(
            device_files_of(".config", &own),
            [".config/plugins/remember-cursor-position/cursor-positions.json", ".config/plugins/recent-files-obsidian/data.json", "Scratch", "x.md"]
        );
        let c = PathContext { config_dir: ".obsidian".into(), device_files: device_files_of(".obsidian", &[".obsidian/plugins/p".into(), "Scratch".into()]), ..PathContext::default() };
        assert_eq!(classify_path(".obsidian/plugins/remember-cursor-position/cursor-positions.json", &c), PathClass::Device);
        assert_eq!(classify_path(".obsidian/plugins/remember-cursor-position/data.json", &c), PathClass::Personal);
        assert_eq!(classify_path(".obsidian/plugins/p/data.json", &c), PathClass::Device);
        assert_eq!(classify_path(".obsidian/plugins/p/main.js", &c), PathClass::SharedPluginCode);
        assert_eq!(classify_path("Scratch/a.md", &c), PathClass::Device);
        assert_eq!(classify_path("Scratchpad.md", &c), PathClass::Note);
        assert!(!syncs(classify_path("Scratch/a.md", &c)));
        let server = PathContext { config_dir: ".obsidian".into(), ..PathContext::default() };
        assert_eq!(classify_path(".obsidian/plugins/remember-cursor-position/cursor-positions.json", &server), PathClass::Personal);
        assert_eq!(setting_lines(" Private \r\n\n  Videos/big.mp4\n"), ["Private", "Videos/big.mp4"], "device-store.ts's `lines`");
    }

    /** packages/sync-client/src/device-modes.test.ts (`modeFor`, `within`), verbatim. */
    #[test]
    fn mode_vectors_from_the_ts_tests() {
        let settings = [
            FolderChoice { path: "Archive".into(), mode: Mode::Skip },
            FolderChoice { path: "Archive/Keep me".into(), mode: Mode::Keep },
            FolderChoice { path: "Videos/big.mp4".into(), mode: Mode::Skip },
        ];
        let cases = [
            ("Archive/old.md", Mode::Skip),
            ("Archive/Keep me/new.md", Mode::Keep),
            ("Archive/Keep me/Deeper/x.png", Mode::Keep),
            ("Notes/a.md", Mode::Keep),
            ("Videos/big.mp4", Mode::Skip),
            ("Videos/small.mp4", Mode::Keep),
            ("archive/old.md", Mode::Skip),
            ("Archived/old.md", Mode::Keep),
        ];
        for (path, mode) in cases {
            assert_eq!(mode_for(path, &settings), mode, "{path}");
        }
        assert!(within("Archive", "archive"));
        assert!(!within("Archive2/x", "Archive"));
        // Beyond the TS cases: of two settings of equal length, the first wins (a strict `>`).
        let tie = [FolderChoice { path: "a".into(), mode: Mode::Demand }, FolderChoice { path: "A".into(), mode: Mode::Skip }];
        assert_eq!(mode_for("a/x.md", &tie), Mode::Demand);
    }

    #[test]
    fn windows_names() {
        for good in ["a.md", "Notes/Plan (draft).md", "über/ß.md", "Comet.md", "COM10.md", "console.md", "lpt.md", ".obsidian/app.json", &"x".repeat(242)] {
            assert!(windows_safe(good), "{good:?}");
        }
        for bad in [
            "", "a/", "/a", "a//b", "a/./b", "a/../b", "a:b.md", "a\\b.md", "a<b", "a>b", "a\"b", "a|b", "a?b", "a*b", "tab\there", "dot.", "space ", "Notes./a.md", "CON", "con.md", "Nul.tar.gz",
            "x/AUX", "COM1.txt", "lpt9", "COM0", "com¹.md", "LPT³", "CONIN$", "conout$.log", "CON .txt", "x.oxidian-part", &"x".repeat(243),
        ] {
            assert!(!windows_safe(bad), "{bad:?}");
        }
    }

    /** @description A snapshot file for tests. */
    fn meta(id: &str, path: &str, kind: FileKind, data: &[u8]) -> FileMeta {
        let chunks: Vec<ChunkRef> = if kind == FileKind::Blob { data.chunks(4).map(|c| ChunkRef { hash: sha256_hex(c), size: c.len() as u64 }).collect() } else { vec![] };
        let hash = if kind == FileKind::Blob { content_hash(&chunks) } else { String::new() };
        FileMeta { file_id: id.into(), path: path.into(), kind, version: 1, hash, size: if kind == FileKind::Blob { data.len() as u64 } else { 0 }, mtime: 1_700_000_000_123.0, deleted: false, chunks }
    }

    #[test]
    fn the_plan_keeps_what_this_computer_keeps_and_counts_what_it_leaves() {
        let files = [
            meta("1", "Notes/a.md", FileKind::Note, b""),
            meta("2", "Pics/big.png", FileKind::Blob, &[1; 40]),
            meta("3", "Pics/small.png", FileKind::Blob, &[1; 4]),
            meta("4", "Archive/old.md", FileKind::Note, b""),
            meta("5", "Videos/v.mp4", FileKind::Blob, &[1; 8]),
            meta("6", ".obsidian/workspace.json", FileKind::Blob, b"{}"),
            meta("7", "a:b.md", FileKind::Note, b""),
            meta("8", "notes/A.md", FileKind::Note, b""),
            meta("9", "NOTES/b.md", FileKind::Note, b""),
            meta("10", ".obsidian/plugins/project-oxidian/main.js", FileKind::Blob, b"code"),
            meta("11", "x", FileKind::Other, b""),
            FileMeta { deleted: true, ..meta("12", "gone.md", FileKind::Note, b"") },
        ];
        let settings = [FolderChoice { path: "Archive".into(), mode: Mode::Skip }, FolderChoice { path: "videos".into(), mode: Mode::Demand }];
        let ctx = PathContext { config_dir: ".obsidian".into(), device_files: device_files_of(".obsidian", &[]), ..PathContext::default() };
        let plan = plan(&files, &ctx, &settings);
        let ids = |list: &[FileMeta]| list.iter().map(|f| f.file_id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&plan.notes), ["1"], "Archive skipped, a:b.md invalid, notes/ and NOTES/ clash with Notes/");
        assert_eq!(ids(&plan.blobs), ["3", "2"], "smallest first; demand and per-device left");
        assert_eq!(ids(&plan.own_code), ["10"]);
        assert_eq!((plan.invalid_names, plan.case_clashes), (1, 2));
        assert_eq!((plan.files(), plan.blob_bytes()), (4, 48));
    }

    #[test]
    fn case_clashes_the_first_wins() {
        let mut names = Names::default();
        assert!(names.admit("Notes/a.md"));
        assert!(!names.admit("notes/b.md"), "a folder spelt otherwise");
        assert!(!names.admit("Notes/A.md"), "the same file in another case");
        assert!(names.admit("Notes/b.md"));
        assert!(!names.admit("notes"), "a file named as a folder");
        assert!(names.admit("x"));
        assert!(!names.admit("X/y.md"), "a folder named as a file");
        assert!(names.admit("Über/a.md"));
        assert!(!names.admit("über/b.md"), "beyond ASCII too");
    }

    #[test]
    fn content_hash_vectors_from_the_ts_code() {
        // content.test.ts's sha256("abc"); the rest computed by packages/content's own contentHash/sha256.
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(content_hash(&[]), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "the empty list");
        let refs = [
            ChunkRef { hash: "5e3235a8346e5a4585f8c58562f5052b8fe26a3bb122e1e96c76784964dfc461".into(), size: 6 },
            ChunkRef { hash: "486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7".into(), size: 5 },
        ];
        assert_eq!(sha256_hex(b"hello "), refs[0].hash);
        assert_eq!(content_hash(&refs), "d93312160a12cb0c75316487d495710241e23bbfbff9d71037d8fb3976b75aed");
        let good = FileMeta { file_id: "f".into(), path: "a.bin".into(), kind: FileKind::Blob, version: 1, hash: content_hash(&refs), size: 11, mtime: 0.0, deleted: false, chunks: refs.to_vec() };
        assert!(chunks_match(&good));
        assert!(!chunks_match(&FileMeta { size: 12, ..good.clone() }), "a total that isn't the sum");
        assert!(!chunks_match(&FileMeta { hash: "0".repeat(64), ..good.clone() }), "a hash that isn't the list's");
    }

    #[test]
    fn mtime_reads_as_nodes_math_round() {
        let at = |ns: u64| SystemTime::UNIX_EPOCH + Duration::from_nanos(ns);
        assert_eq!(mtime_ms(at(1_700_000_000_123_000_000)), 1_700_000_000_123);
        assert_eq!(mtime_ms(at(1_700_000_000_123_499_900)), 1_700_000_000_123);
        assert_eq!(mtime_ms(at(1_700_000_000_123_500_000)), 1_700_000_000_124, "half rounds up, as Math.round");
        assert_eq!(mtime_ms(SystemTime::UNIX_EPOCH - Duration::from_secs(1)), 0);
        let now = 1_800_000_000_000;
        assert_eq!(wanted_mtime(1_700_000_000_123.4, now), Some(at(1_700_000_000_123_000_000)));
        assert_eq!(wanted_mtime(0.0, now), None);
        assert_eq!(wanted_mtime(-5.0, now), None);
        assert_eq!(wanted_mtime((now + 2 * 86_400_000) as f64, now), None, "more than a day ahead");
        assert!(wanted_mtime((now + 86_400_000) as f64, now).is_some());
        assert_eq!(wanted_mtime(f64::NAN, now), None);
    }

    /**
     * The seed's exact lines (tests/fixtures/setup-seed.jsonl): the plugin's importer (sync-client setup-seed.ts)
     * parses this same file in its own test. Kills: a field renamed, reordered or dropped, a kind word changed.
     */
    #[test]
    fn the_seed_lines_are_the_golden() {
        let header = SeedHeader { v: 1, server: "https://sync.example.com".into(), vault: "family".into(), device_id: "d_9x".into(), made: 1_765_584_000_000 };
        let blob = SeedLine { file_id: "f1".into(), path: "Pics/Łódź café.png".into(), kind: "blob".into(), version: 3, hash: content_hash(&[]), size: 0, mtime: 1_700_000_000_123 };
        let note = SeedLine { file_id: "f2".into(), path: "Notes/\"quoted\".md".into(), kind: "note".into(), version: 9, hash: sha256_hex("\u{feff}a\r\n".as_bytes()), size: 6, mtime: 1_700_000_000_124 };
        let text = [serde_json::to_string(&header).unwrap(), serde_json::to_string(&blob).unwrap(), serde_json::to_string(&note).unwrap()].join("\n") + "\n";
        assert_eq!(text, include_str!("../tests/fixtures/setup-seed.jsonl").replace("\r\n", "\n"));
    }

    /*
        ──────────────────────────────
              The download, end to end
        ──────────────────────────────
    */

    /** A vault folder for one test, removed when it ends. */
    struct Vault(PathBuf);

    impl Vault {
        fn new(name: &str) -> Vault {
            let dir = std::env::temp_dir().join(format!("oxidian-setup-presync-{name}-{}", std::process::id()));
            if dir.exists() {
                fs::remove_dir_all(&dir).unwrap();
            }
            fs::create_dir_all(&dir).unwrap();
            Vault(dir)
        }

        fn read(&self, path: &str) -> Option<Vec<u8>> {
            fs::read(on_disk(&self.0, path)).ok()
        }

        fn seed(&self) -> Vec<SeedLine> {
            fs::read_to_string(self.0.join(SEED_FILE)).unwrap().lines().skip(1).map(|l| serde_json::from_str(l).unwrap()).collect()
        }
    }

    impl Drop for Vault {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    /** An in-memory server: chunks by hash, notes by id, with failures on demand. */
    #[derive(Default)]
    struct Fake {
        chunks: HashMap<String, Vec<u8>>,
        notes: HashMap<String, (u64, Vec<u8>)>,
        /** Fail this many chunk requests (503) before answering. */
        flaky: AtomicU32,
        /** Every chunk request fails (503). */
        down: bool,
        /** No notes route (404). */
        old_server: bool,
        /** Note ids answered as too large when asked with others, or alone. */
        too_large: Vec<String>,
        chunk_calls: AtomicU32,
        note_calls: Mutex<Vec<Vec<String>>>,
        /** Each chunk takes this long. */
        slow: Duration,
    }

    impl Source for Fake {
        fn chunk(&self, hash: &str, expected: u64, sink: &mut dyn Write) -> std::result::Result<u64, ApiError> {
            self.chunk_calls.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(self.slow);
            if self.down || self.flaky.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
                return Err(ApiError::Status { status: 503, code: None, retry_after: None });
            }
            let bytes = &self.chunks[hash];
            if bytes.len() as u64 > expected {
                return Err(ApiError::Malformed("long"));
            }
            sink.write_all(bytes).map_err(ApiError::Sink)?;
            Ok(bytes.len() as u64)
        }

        fn note_texts(&self, ids: &[String]) -> std::result::Result<NoteTexts, ApiError> {
            self.note_calls.lock().unwrap().push(ids.to_vec());
            if self.old_server {
                return Err(ApiError::Status { status: 404, code: Some("not-found".into()), retry_after: None });
            }
            if self.too_large.contains(&ids[0]) {
                return Err(ApiError::TooLarge);
            }
            // Two notes per answer at most, the rest `later`, as the server's budget does.
            let mut answer = NoteTexts::default();
            for id in ids {
                match self.notes.get(id) {
                    Some(_) if answer.notes.len() == 2 => answer.later.push(id.clone()),
                    Some((version, bytes)) => answer.notes.push(NoteText { file_id: id.clone(), version: *version, bytes: bytes.clone() }),
                    None => answer.missing.push(id.clone()),
                }
            }
            Ok(answer)
        }
    }

    /** @description A snapshot and its server: blobs as data in chunks of 4 bytes, notes as text. */
    fn world(blobs: &[(&str, &str, &[u8])], notes: &[(&str, &str, &str)]) -> (Snapshot, Fake) {
        let mut fake = Fake::default();
        let mut files = Vec::new();
        for (id, path, data) in blobs {
            for chunk in data.chunks(4) {
                fake.chunks.insert(sha256_hex(chunk), chunk.to_vec());
            }
            files.push(meta(id, path, FileKind::Blob, data));
        }
        for (id, path, text) in notes {
            fake.notes.insert(id.to_string(), (7, text.as_bytes().to_vec()));
            files.push(meta(id, path, FileKind::Note, b""));
        }
        (Snapshot { files, head: 1 }, fake)
    }

    /** @description Options for a test: fast retries, plenty of room. */
    fn options<'a>(vault: &'a Path, device: &'a DeviceInfo, settings: &'a [FolderChoice]) -> Options<'a> {
        Options {
            vault,
            device,
            settings,
            now_ms: 1_765_584_000_000,
            free_bytes: Some(u64::MAX),
            tuning: Tuning { retry_base: Duration::from_millis(1), tries: 5, stall: Duration::from_secs(20), workers: 3 },
        }
    }

    /** @description The test pairing. */
    fn device() -> DeviceInfo {
        DeviceInfo { server: "https://s.example".into(), vault: "family".into(), person_id: "p".into(), device_id: "d".into() }
    }

    /** @description Runs the download, never skipping, and collects the progress calls. */
    fn run(snapshot: &Snapshot, source: &dyn Source, options: &Options) -> (Report, Vec<(u64, u64, u64, u64)>) {
        let mut calls = Vec::new();
        let report = download(snapshot, source, options, &mut |a, b, c, d| calls.push((a, b, c, d)), &|| false).unwrap();
        (report, calls)
    }

    #[test]
    fn everything_comes_down_byte_for_byte_with_its_seed_line_and_time() {
        let vault = Vault::new("all");
        let note = "\u{feff}---\ntags: [a]\n---\r\nline\rlast";
        let (snapshot, fake) = world(&[("b1", "Pics/cat.png", &[7u8; 10]), ("b2", "Deep/er/x.bin", b"0123456789abcdefghij")], &[("n1", "Notes/a.md", note), ("n2", "b.md", ""), ("n3", "c.md", "c")]);
        let device = device();
        let (report, calls) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report, Report { files_total: 5, files_done: 5, bytes_total: 30, bytes_done: 30, invalid_names: 0, case_clashes: 0, given_up: 0, notes_only: false, notes_route_missing: false, ended: Ended::Finished });
        assert_eq!(calls.last(), Some(&(5, 5, 30, 30)));
        assert_eq!(vault.read("Notes/a.md").unwrap(), note.as_bytes(), "the note's bytes exactly: BOM, CR, CRLF, no final newline");
        assert_eq!(vault.read("b.md").unwrap(), b"");
        assert_eq!(vault.read("Deep/er/x.bin").unwrap(), b"0123456789abcdefghij");

        let seed = vault.seed();
        assert_eq!(seed.len(), 5);
        for line in &seed {
            let stat = fs::metadata(on_disk(&vault.0, &line.path)).unwrap();
            assert_eq!((stat.len(), mtime_ms(stat.modified().unwrap())), (line.size, line.mtime), "{}", line.path);
            assert_eq!(line.mtime, 1_700_000_000_123, "the snapshot's time, set and read back");
        }
        let a = seed.iter().find(|l| l.file_id == "n1").unwrap();
        assert_eq!((a.kind.as_str(), a.version, a.hash.as_str()), ("note", 7, sha256_hex(note.as_bytes()).as_str()), "the answer's version; the bytes' hash");
        let header: SeedHeader = serde_json::from_str(fs::read_to_string(vault.0.join(SEED_FILE)).unwrap().lines().next().unwrap()).unwrap();
        assert_eq!((header.server.as_str(), header.vault.as_str(), header.device_id.as_str()), ("https://s.example", "family", "d"));
        assert!(fake.note_calls.lock().unwrap().iter().all(|ids| ids.len() <= NOTE_IDS_MAX));
    }

    #[test]
    fn a_wrong_chunk_or_list_is_never_written_and_flaky_chunks_are_retried() {
        let vault = Vault::new("checks");
        let (mut snapshot, mut fake) = world(&[("ok", "ok.bin", b"abcdefgh"), ("bad", "bad.bin", b"12345678"), ("list", "list.bin", b"zzzz")], &[]);
        // bad.bin's second chunk comes back with other bytes; list.bin's chunk list doesn't add up to its size.
        let second = snapshot.files[1].chunks[1].hash.clone();
        fake.chunks.insert(second, b"5679".to_vec());
        snapshot.files[2].size = 5;
        fake.flaky = AtomicU32::new(2);
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.given_up), (1, 2));
        assert_eq!(vault.read("ok.bin").unwrap(), b"abcdefgh", "two 503s, then it came");
        assert!(vault.read("bad.bin").is_none() && vault.read("bad.bin.oxidian-part").is_none(), "a wrong chunk: nothing written");
        assert!(vault.read("list.bin").is_none());
        assert_eq!(vault.seed().iter().map(|l| l.file_id.as_str()).collect::<Vec<_>>(), ["ok"]);
    }

    #[test]
    fn a_file_is_given_up_after_five_tries_and_the_plugin_gets_it() {
        let vault = Vault::new("down");
        let (snapshot, mut fake) = world(&[("b", "b.bin", b"abcd")], &[("n", "n.md", "x")]);
        fake.down = true;
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.given_up, report.ended), (1, 1, Ended::Finished));
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), 5);
        assert!(vault.read("b.bin").is_none() && vault.read("b.bin.oxidian-part").is_none());
    }

    #[test]
    fn notes_come_in_batches_with_later_and_missing_and_a_huge_one_alone() {
        let vault = Vault::new("notes");
        let notes: Vec<(String, String, String)> = (0..230).map(|i| (format!("n{i}"), format!("N/{i}.md"), format!("text {i}"))).collect();
        let refs: Vec<(&str, &str, &str)> = notes.iter().map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str())).collect();
        let (mut snapshot, mut fake) = world(&[], &refs);
        fake.notes.remove("n5");
        fake.too_large = vec!["n0".into()];
        snapshot.files.push(meta("x", "x.md", FileKind::Note, b""));
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report.files_total, 231);
        assert_eq!(report.files_done, 228, "n0 too large, n5 and x missing: the plugin's");
        assert_eq!(report.given_up, 1);
        let calls = fake.note_calls.lock().unwrap();
        assert_eq!(calls[0].len(), 100);
        assert_eq!(calls[1], ["n0"], "the too-large first note asked alone");
        assert!(calls.iter().all(|ids| !ids.is_empty() && ids.len() <= 100));
        assert_eq!(vault.read("N/229.md").unwrap(), b"text 229");
    }

    #[test]
    fn an_old_server_gets_attachments_only() {
        let vault = Vault::new("oldserver");
        let (snapshot, mut fake) = world(&[("b", "b.bin", b"abcd")], &[("n", "n.md", "x")]);
        fake.old_server = true;
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert!(report.notes_route_missing);
        assert_eq!(report.files_done, 1);
        assert!(vault.read("n.md").is_none());
        assert_eq!(fake.note_calls.lock().unwrap().len(), 1, "asked once, never again");
    }

    #[test]
    fn no_room_means_notes_only() {
        let vault = Vault::new("space");
        let (snapshot, fake) = world(&[("b", "b.bin", b"abcd")], &[("n", "n.md", "x")]);
        let device = device();
        let mut options = options(&vault.0, &device, &[]);
        options.free_bytes = Some(SPARE_BYTES);
        let (report, _) = run(&snapshot, &fake, &options);
        assert!(report.notes_only);
        assert_eq!((report.files_total, report.files_done), (1, 1));
        assert!(vault.read("b.bin").is_none());
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn skip_stops_and_a_rerun_resumes_without_fetching_twice() {
        let vault = Vault::new("resume");
        let blobs: Vec<(String, String, Vec<u8>)> = (0..12).map(|i| (format!("b{i}"), format!("f/{i}.bin"), vec![i as u8; 8 + i])).collect();
        let refs: Vec<(&str, &str, &[u8])> = blobs.iter().map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_slice())).collect();
        let (snapshot, mut fake) = world(&refs, &[("n", "n.md", "note")]);
        fake.slow = Duration::from_millis(40);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        let started = Instant::now();
        let first = download(&snapshot, &fake, &options, &mut |_, _, _, _| {}, &|| started.elapsed() > Duration::from_millis(150)).unwrap();
        assert_eq!(first.ended, Ended::Skipped);
        assert!(first.files_done < first.files_total, "{first:?}");
        // A part file a killed run left behind.
        fs::create_dir_all(vault.0.join("f")).unwrap();
        fs::write(vault.0.join("f").join("left.bin.oxidian-part"), b"half").unwrap();
        let done_first: HashSet<String> = vault.seed().into_iter().map(|l| l.file_id).collect();
        assert_eq!(done_first.len() as u64, first.files_done);

        fake.slow = Duration::ZERO;
        let calls_before = fake.chunk_calls.load(Ordering::SeqCst);
        let (second, _) = run(&snapshot, &fake, &options);
        assert_eq!((second.files_done, second.files_total, second.ended), (13, 13, Ended::Finished));
        assert!(!vault.0.join("f").join("left.bin.oxidian-part").exists(), "leftover parts removed");
        let chunks_now = (fake.chunk_calls.load(Ordering::SeqCst) - calls_before) as usize;
        let chunks_left: usize = blobs.iter().filter(|(id, ..)| !done_first.contains(id)).map(|(_, _, data)| data.len().div_ceil(4)).sum();
        assert_eq!(chunks_now, chunks_left, "nothing the first run finished came down again");
        let seed = vault.seed();
        assert_eq!(seed.len(), 13, "one line per file: proven lines kept, none doubled");
        assert_eq!(seed.iter().map(|l| &l.file_id).collect::<HashSet<_>>().len(), 13);

        // A file changed on disk since no longer proves: it comes down again.
        fs::write(on_disk(&vault.0, "f/0.bin"), b"edited!!").unwrap();
        let (third, _) = run(&snapshot, &fake, &options);
        assert_eq!(third.files_done, 13);
        assert_eq!(vault.read("f/0.bin").unwrap(), vec![0u8; 8]);
    }

    #[test]
    fn a_seed_for_another_device_is_dropped() {
        let vault = Vault::new("otherseed");
        let (snapshot, fake) = world(&[("b", "b.bin", b"abcd")], &[]);
        let device = device();
        run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        let other = DeviceInfo { device_id: "other".into(), ..device.clone() };
        let calls = fake.chunk_calls.load(Ordering::SeqCst);
        run(&snapshot, &fake, &options(&vault.0, &other, &[]));
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), calls + 1, "fetched again: the earlier lines were another pairing's");
        assert!(fs::read_to_string(vault.0.join(SEED_FILE)).unwrap().starts_with(r#"{"v":1,"server":"https://s.example","vault":"family","deviceId":"other""#));
    }

    #[test]
    fn oxidians_own_code_is_never_overwritten_and_the_yaos_list_is_kept() {
        let vault = Vault::new("own");
        let main = b"the plugin's code";
        let (snapshot, fake) = world(
            &[
                ("main", ".obsidian/plugins/project-oxidian/main.js", main),
                ("manifest", ".obsidian/plugins/project-oxidian/manifest.json", b"{\"version\":\"0.2.1\"}"),
                ("styles", ".obsidian/plugins/project-oxidian/styles.css", b"a{}"),
                ("list", ".obsidian/community-plugins.json", b"[\"project-oxidian\",\"yaos\"]"),
            ],
            &[],
        );
        // The ready vault: main.js as listed, manifest.json different (another release), styles.css absent.
        fs::create_dir_all(vault.0.join(".obsidian/plugins/project-oxidian")).unwrap();
        fs::write(vault.0.join(".obsidian/plugins/project-oxidian/main.js"), main).unwrap();
        fs::write(vault.0.join(".obsidian/plugins/project-oxidian/manifest.json"), b"{\"version\":\"0.2.0\"}").unwrap();
        fs::write(vault.0.join(".obsidian/community-plugins.json"), b"[\"project-oxidian\"]").unwrap();
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.files_total), (4, 4));
        assert_eq!(vault.read(".obsidian/plugins/project-oxidian/manifest.json").unwrap(), b"{\"version\":\"0.2.0\"}", "never overwritten");
        assert_eq!(vault.read(".obsidian/plugins/project-oxidian/styles.css").unwrap(), b"a{}", "absent: downloaded");
        assert_eq!(vault.read(".obsidian/community-plugins.json").unwrap(), b"[\"project-oxidian\"]", "the server's list turns on YAOS: the ready vault's stays");
        let lines: HashSet<String> = vault.seed().into_iter().map(|l| l.path).collect();
        assert!(lines.contains(".obsidian/plugins/project-oxidian/main.js"), "matching: a line, no download");
        assert!(!lines.contains(".obsidian/plugins/project-oxidian/manifest.json"), "different: no line");
        assert!(!lines.contains(".obsidian/community-plugins.json"));
        let fetched = fake.chunk_calls.load(Ordering::SeqCst) as usize;
        assert_eq!(fetched, 1 + 7, "styles.css (1 chunk) and the plugin list (7): main.js never fetched");

        // Without YAOS the server's list replaces the ready vault's.
        let vault = Vault::new("ownlist");
        let (snapshot, fake) = world(&[("list", ".obsidian/community-plugins.json", b"[\"project-oxidian\",\"dataview\"]")], &[]);
        fs::create_dir_all(vault.0.join(".obsidian")).unwrap();
        fs::write(vault.0.join(".obsidian/community-plugins.json"), b"[\"project-oxidian\"]").unwrap();
        run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(vault.read(".obsidian/community-plugins.json").unwrap(), b"[\"project-oxidian\",\"dataview\"]");
    }

    #[test]
    fn the_persons_own_exclusions_come_first_from_oxidians_settings() {
        let vault = Vault::new("data");
        let data = br#"{"sync":{"exclusions":" Private \n","deviceFiles":"Scratch\n"}}"#;
        let (snapshot, fake) = world(&[(OWN_DATA, OWN_DATA, data), ("p", "Private/x.bin", b"pppp"), ("s", "Scratch/y.bin", b"ssss"), ("k", "Keep/z.bin", b"kkkk")], &[]);
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.files_total), (2, 2), "data.json and Keep/z.bin");
        assert!(vault.read("Private/x.bin").is_none() && vault.read("Scratch/y.bin").is_none());
        assert_eq!(vault.read(OWN_DATA).unwrap(), data);
    }
}
