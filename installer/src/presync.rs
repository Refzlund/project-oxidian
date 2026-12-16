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
    → KEY: resumable: a run finds the seed lines an earlier run wrote, keeps those the disk still proves and skips
      their files, removes its own untouched copies at paths the server moved or deleted since, and removes
      `*.oxidian-part` leftovers. A line stays until a newer copy of its file is renamed in, and is never dropped
      for a file still as setup wrote it (an excluded one, an attachment skipped for room, a stuck old copy): the
      plugin skips a line it won't sync, and moves or removes an old copy by its line.
    → KEY: setup puts a file only into an empty spot (a rename that refuses an existing file), over its own earlier
      copy that is still exactly as it wrote it, or over the ready vault's plugin list as the server made it.
      Anything else is left as it was, with no seed line, and the plugin makes a conflict copy if it differs.
      → GOTCHA: a check and the act after it are two steps: a change in the moment between them (before replacing
        its own copy, before removing an old one) is not seen. The plugin's own writes have the same window.
    → KEY: the seed holds at most one line per file id and per path (in any letter case).
    → GOTCHA: Windows compares names without case, the plugin's rules compare them exactly: `.OBSIDIAN/…`,
      `.Oxidian/…` and `…/Project-Oxidian/main.js` are the same files on this disk, so setup compares its own names
      (`.oxidian`, the config folder, Oxidian's code, data.json, the plugin list) without case, and leaves a path
      whose first folder differs only in case to the plugin. A name shaped like an 8.3 short name (`OBSIDI~1`) can
      name another file or folder on this disk, so it is left to the plugin too.
    → GOTCHA: `to_lowercase` and JS `toLowerCase` can differ for rare characters (mode and case rules); the plugin
      imports the seed before it applies the join choices, so a drift costs a download, never a wrong file.
      → NOTE: NTFS folds case by its own upcase table, not Unicode's: two names Rust lower-cases apart (σ and ς)
      are one file there. Setup doesn't model that; such a pair is rare, and the second rename then replaces the
      first, which the plugin's first pass corrects.
*/

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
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
 *   (Short names and case lookalikes are `plan`'s, counted apart.)
 */
pub fn windows_safe(path: &str) -> bool {
    !path.is_empty()
        && !path.ends_with(PART)
        && path.split('/').all(|part| crate::vault_files::safe_part(part) && !part.contains('\\') && !reserved(part) && part.encode_utf16().count() + PART.len() <= 255)
}

/**
 * @description A component shaped like an 8.3 short name Windows makes for a longer one (`OBSIDI~1` for
 *   `.obsidian`, `PROGR~12.TXT`): up to 8 characters ending in `~` and digits, no space, at most one dot and a 1-3
 *   character extension. Such a name can be another file's or folder's alias on this disk (any letter case).
 *   Windows builds an alias from the long name's first characters, spaces and dots removed (up to 6, fewer when
 *   the name has fewer), so a short one such as `Draft~2.md` can be one too (of a second `Dra ft.md`, say).
 * @example `Draft~2.md` and `obsidi~1` are; `2023~2024 Budget.xlsx` and `LONGNAME~1.md` aren't
 */
pub fn short_name(part: &str) -> bool {
    let (base, ext) = part.split_once('.').unwrap_or((part, ""));
    let Some((head, digits)) = base.rsplit_once('~') else { return false };
    let plain = |s: &str| s.chars().all(|c| c.is_ascii_graphic() && !matches!(c, '~' | '.'));
    base.len() <= 8
        && !head.is_empty()
        && plain(head)
        && !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
        && (ext.is_empty() || (ext.len() <= 3 && plain(ext)))
        && !part.ends_with('.')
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
    /**
     * Files whose path could name another place on this disk: a first folder that is `.oxidian` or the config
     * folder in another letter case, or an 8.3-shaped short name (`OBSIDI~1`). Left to the plugin.
     */
    pub lookalikes: usize,
}

impl Plan {
    /** @description Every file in the plan. */
    pub fn files(&self) -> u64 {
        (self.notes.len() + self.blobs.len() + self.own_code.len()) as u64
    }

    /** @description The blobs' bytes (notes count 0, as the plugin's progress does). */
    pub fn blob_bytes(&self) -> u64 {
        self.blobs.iter().chain(&self.own_code).fold(0u64, |sum, f| sum.saturating_add(f.size))
    }
}

/**
 * @description Whether a path could name another place on this disk: a first folder that is `.oxidian` or the
 *   config folder in another letter case (the same folder here, another to the plugin's rules), or a component
 *   shaped like a short name (`short_name`).
 */
fn lookalike(path: &str, config_dir: &str) -> bool {
    let first = path.split('/').next().unwrap_or_default();
    let case_twin = (first.eq_ignore_ascii_case(".oxidian") || first.eq_ignore_ascii_case(config_dir)) && first != config_dir;
    case_twin || path.split('/').any(short_name)
}

/** @description Whether a path is one of Oxidian's code files, in any letter case (this disk ignores case). */
fn is_own_code(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.strip_prefix(OWN_PLUGIN).and_then(|rest| rest.strip_prefix('/')).is_some_and(|name| OWN_CODE.contains(&name))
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
        if lookalike(&file.path, &ctx.config_dir) {
            plan.lookalikes += 1;
            continue;
        }
        if !names.admit(&file.path) {
            plan.case_clashes += 1;
            continue;
        }
        let own_code = is_own_code(&file.path);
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
 *   `content_hash` equal to its hash (Transfers.download's first check), and no chunk larger than a server stores
 *   (a sum that would overflow is refused too, never wrapped).
 */
pub fn chunks_match(meta: &FileMeta) -> bool {
    let total = meta.chunks.iter().try_fold(0u64, |sum, c| (c.size <= crate::vault_api::CHUNK_MAX).then(|| sum.checked_add(c.size)).flatten());
    total == Some(meta.size) && content_hash(&meta.chunks) == meta.hash
}

/**
 * @description A file's write time as the plugin reads it: Node's `Math.round(mtimeMs)`, computed as Node computes
 *   `mtimeMs`, in a double (`sec * 1e3 + nsec / 1e6`), so its rounding is Node's; 0 before 1970.
 */
pub fn mtime_ms(time: SystemTime) -> u64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| (since.as_secs() as f64 * 1e3 + f64::from(since.subsec_nanos()) / 1e6).round() as u64)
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

/** What kind of file a seed line is for: the words the plugin's importer reads. */
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SeedKind {
    Blob,
    Note,
}

/** One file setup wrote (design §3). */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedLine {
    pub file_id: String,
    pub path: String,
    pub kind: SeedKind,
    pub version: u64,
    /** A blob: its `contentHash`. A note: SHA-256 hex of the bytes written. */
    pub hash: String,
    pub size: u64,
    /** The write time read back from the disk, as `Math.round(mtimeMs)`. */
    pub mtime: u64,
}

/**
 * The seed file and every line in it, appended to by every worker.
 * → KEY: at most one line per file id and per path (in any letter case): `append` refuses a second.
 */
struct Seed {
    /** The seed file. */
    path: PathBuf,
    header: SeedHeader,
    /** Every line now in the file. */
    lines: Vec<SeedLine>,
    /** `id:<file id>` and `path:<lower-cased path>` of every line. */
    taken: HashSet<String>,
    /** Open for appending; None only while the file is rewritten (closed first: FAT and exFAT refuse a rename over an
     *  open file). */
    file: Option<File>,
}

impl Seed {
    /**
     * @description Writes the header and `lines` as the whole seed (beside it, then renamed over it), and opens it
     *   for appending. A line for a file id or path already written is dropped.
     */
    fn write(path: PathBuf, header: SeedHeader, lines: Vec<SeedLine>) -> std::io::Result<Seed> {
        fs::create_dir_all(path.parent().expect("in .oxidian"))?;
        let mut text = serde_json::to_string(&header).expect("serializes");
        text.push('\n');
        let mut taken = HashSet::new();
        let mut kept = Vec::new();
        for line in lines {
            let (id, lower) = (format!("id:{}", line.file_id), format!("path:{}", line.path.to_lowercase()));
            if taken.contains(&id) || taken.contains(&lower) {
                continue;
            }
            text.push_str(&serde_json::to_string(&line).expect("serializes"));
            text.push('\n');
            taken.extend([id, lower]);
            kept.push(line);
        }
        let staged = path.with_extension("jsonl-new");
        fs::write(&staged, text)?;
        fs::rename(&staged, &path)?;
        let file = File::options().append(true).open(&path)?;
        Ok(Seed { path, header, lines: kept, taken, file: Some(file) })
    }

    /**
     * @description Puts `line` in the seed: appended when nothing has its file id or path; otherwise it takes the
     *   place of the line(s) that do, and the file is rewritten whole.
     * @returns the lines it took the place of (for `take_back`)
     */
    fn put(&mut self, line: &SeedLine) -> std::io::Result<Vec<SeedLine>> {
        let lower = line.path.to_lowercase();
        let clashes = |l: &SeedLine| l.file_id == line.file_id || l.path.to_lowercase() == lower;
        if !self.lines.iter().any(clashes) {
            self.append(line)?;
            return Ok(Vec::new());
        }
        let (replaced, mut lines): (Vec<SeedLine>, Vec<SeedLine>) = std::mem::take(&mut self.lines).into_iter().partition(|l| clashes(l));
        lines.push(line.clone());
        self.rewrite(lines)?;
        Ok(replaced)
    }

    /** @description Undoes `put`: removes `line` and puts back what it replaced. */
    fn take_back(&mut self, line: &SeedLine, replaced: Vec<SeedLine>) -> std::io::Result<()> {
        let mut lines: Vec<SeedLine> = std::mem::take(&mut self.lines).into_iter().filter(|l| l.file_id != line.file_id).collect();
        lines.extend(replaced);
        self.rewrite(lines)
    }

    /** @description Rewrites the whole file with `lines` (beside, then renamed over) and reopens it. */
    fn rewrite(&mut self, lines: Vec<SeedLine>) -> std::io::Result<()> {
        // Closed before the rename over it; a failed rewrite leaves it closed, and the next append says so.
        self.file = None;
        let fresh = Seed::write(self.path.clone(), self.header.clone(), lines)?;
        *self = fresh;
        Ok(())
    }

    /**
     * @description Appends one line (one write: a crash leaves whole lines and at most one cut-off last line).
     * @throws when the file id or path already has a line (never written twice), or the write fails
     */
    fn append(&mut self, line: &SeedLine) -> std::io::Result<()> {
        let (id, lower) = (format!("id:{}", line.file_id), format!("path:{}", line.path.to_lowercase()));
        if self.taken.contains(&id) || self.taken.contains(&lower) {
            return Err(std::io::Error::other("a second seed line for one file or path"));
        }
        let mut text = serde_json::to_string(line).expect("serializes");
        text.push('\n');
        let file = self.file.as_mut().ok_or_else(|| std::io::Error::other("the seed couldn't be reopened after a rewrite"))?;
        file.write_all(text.as_bytes())?;
        self.taken.extend([id, lower]);
        self.lines.push(line.clone());
        Ok(())
    }
}

/** What an earlier run's seed left, read at the start of this one. */
struct Started {
    seed: Seed,
    /** Files already here as setup wrote them, for the snapshot's same file at the same path: not fetched again. */
    already: HashSet<String>,
    /** Setup's own earlier lines whose file is still as setup wrote it, by lower-cased path: those may be replaced. */
    earlier: HashMap<String, SeedLine>,
    /** Files setup wrote at a path the snapshot no longer lists for them (moved or gone on the server), removed. */
    removed: u64,
    /** Such copies that couldn't be removed (held open): left with their line, and logged. */
    stuck: u64,
}

/**
 * @description Starts the seed for this run from an earlier run's, for this same pairing:
 *   - a line whose file is still as setup wrote it (`matches_line`), for the snapshot's same file at the same
 *     path, is kept and that file isn't fetched again (a blob also needs the snapshot's same hash);
 *   - a file still as setup wrote it whose file moved or went on the server is removed, so the plugin never
 *     uploads it again as a new file;
 *   - a file the person changed since is left as it is, with no line: never replaced (`Shared::may_replace`; the
 *     plugin then makes a conflict copy, nothing lost).
 *
 *   The seed is rewritten whole (beside, then renamed over), so the plugin never meets a stale or doubled line.
 */
fn start_seed(vault: &Path, header: SeedHeader, by_id: &HashMap<&str, &FileMeta>) -> Result<Started> {
    let path = vault.join(SEED_FILE);
    let mut header = header;
    let (mut already, mut earlier, mut kept) = (HashSet::new(), HashMap::new(), Vec::new());
    let (mut removed, mut stuck) = (0, 0);
    if let Ok(text) = fs::read_to_string(&path) {
        let mut lines = text.lines();
        let first = lines.next().and_then(|first| serde_json::from_str::<SeedHeader>(first).ok());
        if let Some(first) = first.filter(|e| e.v == 1 && e.server == header.server && e.vault == header.vault && e.device_id == header.device_id) {
            header.made = first.made;
            for line in lines.filter_map(|l| serde_json::from_str::<SeedLine>(l).ok()).filter(|l| windows_safe(&l.path) && !lookalike(&l.path, CONFIG_DIR)) {
                let disk = on_disk(vault, &line.path);
                if !matches_line(&disk, &line) {
                    continue;
                }
                match by_id.get(line.file_id.as_str()) {
                    Some(meta) if meta.path.to_lowercase() == line.path.to_lowercase() => {
                        // The same file: here as the server has it now (not fetched again), or an older copy, which a
                        // newer one may replace. Either way its line stays until a newer copy is renamed in.
                        let same = meta.path == line.path && (line.kind == SeedKind::Note || line.hash == meta.hash);
                        if same {
                            already.insert(line.file_id.clone());
                        }
                        kept.push(line.clone());
                        earlier.insert(line.path.to_lowercase(), line);
                    }
                    // Moved or gone on the server: setup's own copy at the old path goes.
                    moved => match fs::remove_file(&disk) {
                        Ok(()) => removed += 1,
                        Err(e) => {
                            // RECOVER: it keeps its line, so the plugin's first pass moves it (a moved file, which then
                            // isn't fetched again here) or removes it (a deleted one), never uploads it as new.
                            eprintln!("[oxidian-setup] couldn't remove the old copy {}: {e}", disk.display());
                            stuck += 1;
                            if moved.is_some() {
                                already.insert(line.file_id.clone());
                            }
                            kept.push(line);
                        }
                    },
                }
            }
        }
    }
    let seed = Seed::write(path, header, kept).context("Couldn't write the list of files setup downloaded.")?;
    Ok(Started { seed, already, earlier, removed, stuck })
}

/**
 * @description Whether the file at `disk` is still exactly what a seed line says setup wrote: the same size and
 *   write time, and for a note the same bytes' hash. False when it is absent.
 */
fn matches_line(disk: &Path, line: &SeedLine) -> bool {
    let Ok(stat) = fs::metadata(disk) else { return false };
    if !stat.is_file() || stat.len() != line.size || stat.modified().map(mtime_ms).ok() != Some(line.mtime) {
        return false;
    }
    line.kind == SeedKind::Blob || fs::read(disk).is_ok_and(|bytes| sha256_hex(&bytes) == line.hash)
}

/** @description A vault path on this computer (only ever for `windows_safe` paths: the plan's and proven lines'). */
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
    /** Tests only: runs between deciding where a file may go and renaming it there. None in setup. */
    pub before_rename: Option<fn(&Path)>,
}

impl Default for Tuning {
    fn default() -> Tuning {
        Tuning { retry_base: Duration::from_secs(1), tries: 5, stall: Duration::from_secs(180), workers: 3, before_rename: None }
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
    /** The server refused this device (401 or 403: signed out, or removed): see `Report::refusal`. */
    Refused,
}

/** The server's refusal that ended a download. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub status: u16,
    /** Its error word: `revoked` when this computer was removed from the vault meanwhile. */
    pub code: Option<String>,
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
    /**
     * Files setup found in the vault and left as they were, unlined: not written by setup for this pairing, or
     * changed since it wrote them. The plugin syncs them (a conflict copy where they differ from the server's).
     */
    pub left_in_place: u64,
    /** Files an earlier run wrote that moved or went on the server since: removed. */
    pub removed: u64,
    /**
     * Such old copies that couldn't be removed (held open): left with their seed line, so the plugin's first pass
     * moves a moved one to its new path (not fetched here) and removes a deleted one.
     */
    pub old_copies_left: u64,
    /** Files left to the plugin because their path could name another place on this disk (`Plan::lookalikes`). */
    pub lookalikes: usize,
    /** Notes too large for setup's notes route (over 2 MiB of text): the plugin syncs them. */
    pub large_notes: u64,
    /** The disk had no room for the attachments: notes only. */
    pub notes_only: bool,
    /** The server has no `notes/texts` (older than 0.1.33): attachments only. */
    pub notes_route_missing: bool,
    pub ended: Ended,
    /** Why the server stopped the download, when it did (`Ended::Refused`). */
    pub refusal: Option<Refusal>,
}

/** What a worker tells the coordinator. */
enum Event {
    /** Bytes of an attachment arrived. */
    Bytes(u64),
    /** Bytes counted before were thrown away (a chunk tried again). */
    Unbytes(u64),
    /** A file is done: here with its seed line, or the ready vault's own plugin list kept (no line). */
    File,
    /** A file was given up. */
    GaveUp,
    /** A file found in the vault was left as it was (`Report::left_in_place`). */
    Left,
    /** A note too large for the notes route: the plugin's. */
    Large,
    /** The server has no notes route. */
    NoNotesRoute,
    /** The server refused this device: everything stops. */
    Refused(Refusal),
    /** Writing the seed failed: nothing more may be written. */
    SeedFailed(String),
}

/** How one file went. */
enum Outcome {
    /** It is here, with its seed line. */
    Here,
    /** The ready vault's own plugin list stays (the server's turns on YAOS): done, with no line. */
    ReadyVaults,
    /** The download stopped first: nothing to count. */
    Stopped,
    /** A file found at the target stays as it was (`Report::left_in_place`). */
    Left,
    /** Left to the plugin, and why. */
    GaveUp(String),
    /** The server refused this device. */
    Refused(Refusal),
    /** The seed couldn't be written. */
    SeedFailed(String),
}

/** Where a downloaded file may go. */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Spot {
    /** Nothing is there. */
    Empty,
    /** Setup's own copy is there (or the ready vault's plugin list), which it may replace. */
    Ours,
}

/** The ready vault's plugin list, as the server writes it (server/src/http/join.ts `readyVault`). */
const READY_PLUGIN_LIST: [&str; 1] = ["project-oxidian"];

/** @description Whether the plugin list at `path` is still exactly the ready vault's: Oxidian alone. */
fn is_ready_plugin_list(path: &Path) -> bool {
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok()).is_some_and(|ids| ids == READY_PLUGIN_LIST)
}

/** @description The refusal a 401 or 403 is (the device is signed out or removed); None for any other error. */
fn refusal_of(error: &ApiError) -> Option<Refusal> {
    match error {
        ApiError::Status { status: status @ (401 | 403), code, .. } => Some(Refusal { status: *status, code: code.clone() }),
        _ => None,
    }
}

/** What every worker shares. */
struct Shared<'a> {
    source: &'a dyn Source,
    vault: &'a Path,
    now_ms: u64,
    tuning: &'a Tuning,
    /** The seed. */
    seed: Mutex<Option<Seed>>,
    /** Setup's own earlier lines still matching their file, by lower-cased path (see `start_seed`). */
    earlier: HashMap<String, SeedLine>,
    stop: AtomicBool,
}

impl Shared<'_> {
    /** @description Whether the download is stopping (Skip, a stall, a refusal, a seed that can't be written). */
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
     * @description Where setup may put a file: `Empty` when nothing is at `target`; `Ours` when what is there is
     *   still exactly what setup wrote at that path in an earlier run, or the ready vault's plugin list exactly as
     *   the server made it (`["project-oxidian"]`); None for anything else, which is never replaced.
     */
    fn spot(&self, target: &Path, path: &str) -> Option<Spot> {
        match fs::symlink_metadata(target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Spot::Empty),
            Err(_) => None,
            Ok(stat) if !stat.is_file() => None,
            Ok(_) => {
                let ours = self.earlier.get(&path.to_lowercase()).is_some_and(|line| matches_line(target, line));
                let ready_list = path.eq_ignore_ascii_case(PLUGIN_LIST) && is_ready_plugin_list(target);
                (ours || ready_list).then_some(Spot::Ours)
            }
        }
    }

    /**
     * @description Sets the write time, reads it back, checks the size, appends the seed line, then renames the part
     *   into place, unless the target became the person's own meanwhile.
     * @param line - the seed line, its `size` and `mtime` still to be read from the part
     * @param size - the size the part must have
     * @param mtime - the snapshot's write time for the file
     */
    fn finish(&self, part: &Path, target: &Path, mut line: SeedLine, size: u64, mtime: f64) -> Outcome {
        let set = File::options().write(true).open(part).and_then(|file| match wanted_mtime(mtime, self.now_ms) {
            Some(time) => file.set_modified(time),
            None => Ok(()),
        });
        let stat = match set.and_then(|()| fs::metadata(part)) {
            Ok(stat) => stat,
            Err(e) => return Outcome::GaveUp(e.to_string()),
        };
        // → NOTE: unreachable while `stream`'s cut-back holds (every chunk is checked, and they add up to `size`); it
        //   guards that cut-back, so mutating it alone survives the tests.
        if stat.len() != size {
            return Outcome::GaveUp(format!("{} bytes written where {size} were listed", stat.len()));
        }
        (line.size, line.mtime) = (stat.len(), stat.modified().map(mtime_ms).unwrap_or(0));
        // Under the seed's lock, so the line and its rename go together.
        let mut seed = self.seed.lock().expect("never poisoned: nothing panics holding it");
        let seed = seed.as_mut().expect("open while downloading");
        let Some(spot) = self.spot(target, &line.path) else { return Outcome::Left };
        if let Some(hook) = self.tuning.before_rename {
            hook(target);
        }
        let replaced = match seed.put(&line) {
            Ok(replaced) => replaced,
            Err(e) => return Outcome::SeedFailed(e.to_string()),
        };
        let renamed = match spot {
            // Nothing was there: a rename that refuses whatever appeared since.
            Spot::Empty => crate::win::rename_new(part, target),
            Spot::Ours => fs::rename(part, target),
        };
        let failed = match renamed {
            Ok(()) => return Outcome::Here,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Outcome::Left,
            Err(e) => Outcome::GaveUp(e.to_string()),
        };
        match seed.take_back(&line, replaced) {
            Ok(()) => failed,
            Err(e) => Outcome::SeedFailed(e.to_string()),
        }
    }

    /** @description Tells the coordinator how a file went, removing a part left behind. */
    fn report(&self, what: &str, part: Option<&Path>, outcome: Outcome, events: &mpsc::Sender<Event>) {
        if !matches!(outcome, Outcome::Here)
            && let Some(part) = part
        {
            // RECOVER: nothing half-written stays beside the file (a later run would remove it anyway).
            let _ = fs::remove_file(part);
        }
        let event = match outcome {
            Outcome::Here | Outcome::ReadyVaults => Event::File,
            Outcome::Stopped => return,
            Outcome::Left => Event::Left,
            Outcome::GaveUp(why) => {
                // REPORT: the plugin fetches this file itself; the count reaches the finish screen.
                eprintln!("[oxidian-setup] left {what} to Oxidian: {why}");
                Event::GaveUp
            }
            Outcome::Refused(refusal) => {
                self.stop.store(true, Ordering::SeqCst);
                Event::Refused(refusal)
            }
            Outcome::SeedFailed(why) => {
                self.stop.store(true, Ordering::SeqCst);
                Event::SeedFailed(why)
            }
        };
        let _ = events.send(event);
    }

    /** @description Downloads one blob, trying a failed chunk up to `Tuning::tries` times. */
    fn blob(&self, meta: &FileMeta, events: &mpsc::Sender<Event>) {
        let target = on_disk(self.vault, &meta.path);
        let part = part_of(&target);
        let outcome = self.try_blob(meta, &target, &part, events);
        self.report(&meta.file_id, Some(&part), outcome, events);
    }

    /** @description `blob`'s work: checks, streams, vetoes a YAOS plugin list, finishes. */
    fn try_blob(&self, meta: &FileMeta, target: &Path, part: &Path, events: &mpsc::Sender<Event>) -> Outcome {
        if !chunks_match(meta) {
            return Outcome::GaveUp("its chunk list doesn't add up to its size and hash".into());
        }
        // Looked at before downloading too, so a file that stays costs no download.
        if self.spot(target, &meta.path).is_none() {
            return Outcome::Left;
        }
        match self.stream(meta, part, events) {
            Outcome::Here => {}
            other => return other,
        }
        // The server's plugin list turning on YAOS is never written: the ready vault's stays, and the plugin asks.
        if meta.path.eq_ignore_ascii_case(PLUGIN_LIST) && turns_on_yaos(part) {
            return Outcome::ReadyVaults;
        }
        self.finish(part, target, seed_line(meta, SeedKind::Blob, meta.version, meta.hash.clone()), meta.size, meta.mtime)
    }

    /** @description Streams every chunk into `part`, checking each; a failed chunk is cut off and tried again. */
    fn stream(&self, meta: &FileMeta, part: &Path, events: &mpsc::Sender<Event>) -> Outcome {
        let opened = part.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| File::create(part));
        let mut file = match opened {
            Ok(file) => file,
            Err(e) => return Outcome::GaveUp(e.to_string()),
        };
        let mut failures = 0;
        for chunk in &meta.chunks {
            let start = match file.metadata() {
                Ok(stat) => stat.len(),
                Err(e) => return Outcome::GaveUp(e.to_string()),
            };
            loop {
                if self.stopping() {
                    return Outcome::Stopped;
                }
                let mut sink = Hashing { file: &mut file, hasher: Sha256::new(), written: 0, shared: self, events };
                let fetched = self.source.chunk(&chunk.hash, chunk.size, &mut sink);
                let (written, digest) = (sink.written, hex(&sink.hasher.finalize()));
                let error = match fetched {
                    Ok(_) if written == chunk.size && digest == chunk.hash => break,
                    Ok(_) => ApiError::Malformed("a chunk whose size or hash isn't the listed one"),
                    Err(_) if self.stopping() => return Outcome::Stopped,
                    Err(ApiError::Sink(e)) => return Outcome::GaveUp(format!("couldn't write it: {e}")),
                    Err(e) => e,
                };
                let _ = events.send(Event::Unbytes(written));
                if let Some(refusal) = refusal_of(&error) {
                    return Outcome::Refused(refusal);
                }
                failures += 1;
                if failures >= self.tuning.tries || !(error.is_retryable() || matches!(error, ApiError::Malformed(_))) {
                    return Outcome::GaveUp(error.to_string());
                }
                // Back to where this chunk began: what came before it was checked.
                if let Err(e) = file.set_len(start).and_then(|()| std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(start))) {
                    return Outcome::GaveUp(e.to_string());
                }
                self.wait(failures - 1, &error);
            }
        }
        match file.sync_all() {
            Ok(()) => Outcome::Here,
            Err(e) => Outcome::GaveUp(e.to_string()),
        }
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
                Err(e) if refusal_of(&e).is_some() => {
                    self.report("the notes", None, Outcome::Refused(refusal_of(&e).expect("checked")), events);
                    return;
                }
                Err(e) if e.status() == Some(404) => {
                    // An older server: the plugin writes every note.
                    let _ = events.send(Event::NoNotesRoute);
                    return;
                }
                Err(ApiError::TooLarge) if ids.len() > 1 => {
                    // An answer larger than setup reads (a server keeps each under 4 MiB of text): ask one at a time.
                    ids.into_iter().rev().for_each(|id| queue.push_front(id));
                    alone = true;
                    continue;
                }
                Err(ApiError::TooLarge) => {
                    self.report(&ids[0], None, Outcome::GaveUp("too large for one answer".into()), events);
                    alone = false;
                    continue;
                }
                Err(e) => {
                    failures += 1;
                    if failures >= self.tuning.tries || !e.is_retryable() {
                        for id in &ids {
                            self.report(id, None, Outcome::GaveUp(e.to_string()), events);
                        }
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
            // Over the route's per-note cap (LIMITS.noteTextsNoteMax): never sent here; the plugin syncs them.
            for _ in &answer.large {
                let _ = events.send(Event::Large);
            }
            for note in answer.notes {
                let Some(meta) = by_id.get(note.file_id.as_str()) else { continue };
                let target = on_disk(self.vault, &meta.path);
                let part = part_of(&target);
                let outcome = self.write_note(meta, note.version, &note.bytes, &target, &part);
                self.report(&meta.file_id, Some(&part), outcome, events);
                if self.stopping() {
                    return;
                }
            }
            // `missing` (gone, hidden, deleted, or not a note now): the plugin's replay handles each.
        }
    }

    /** @description Writes one note's bytes through a part file, with its seed line. */
    fn write_note(&self, meta: &FileMeta, version: u64, bytes: &[u8], target: &Path, part: &Path) -> Outcome {
        // `finish` decides where it may go: the text is here already, so looking first would save nothing.
        let written = part.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| File::create(part)).and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()));
        if let Err(e) = written {
            return Outcome::GaveUp(e.to_string());
        }
        self.finish(part, target, seed_line(meta, SeedKind::Note, version, sha256_hex(bytes)), bytes.len() as u64, meta.mtime)
    }
}

/** @description A seed line for `meta`, its size and time not yet read from the disk. */
fn seed_line(meta: &FileMeta, kind: SeedKind, version: u64, hash: String) -> SeedLine {
    SeedLine { file_id: meta.file_id.clone(), path: meta.path.clone(), kind, version, hash, size: 0, mtime: 0 }
}

/**
 * A sink that hashes and counts what it passes to the file, reports the bytes as they come (so the stall check
 * sees progress inside a 16 MiB chunk), and refuses to go on once the download is stopping (so Skip acts at once).
 */
struct Hashing<'a, 'b> {
    file: &'a mut File,
    hasher: Sha256,
    written: u64,
    shared: &'a Shared<'b>,
    events: &'a mpsc::Sender<Event>,
}

impl Write for Hashing<'_, '_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.shared.stopping() {
            return Err(std::io::Error::other("the download is stopping"));
        }
        let n = self.file.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.written += n as u64;
        let _ = self.events.send(Event::Bytes(n as u64));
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
        // chunks_match refused any chunk past CHUNK_MAX: at most 16 MiB here.
        buffer.resize(chunk.size as usize, 0);
        file.read_exact(&mut buffer).is_ok() && sha256_hex(&buffer) == chunk.hash
    })
}

/** One piece of work `drive` runs on a thread of its own. */
type Job<'a> = &'a (dyn Fn(&mpsc::Sender<Event>) + Sync);

/**
 * @description Runs each job on a thread and folds their events into `report` until all are done, calling
 *   `progress` at most every 200 ms and stopping everything on Skip, on `Tuning::stall` with no event, on a
 *   refusal or on a seed that can't be written.
 * @returns the seed's write error, if there was one
 */
fn drive(shared: &Shared, report: &mut Report, jobs: &[Job], progress: &mut dyn FnMut(u64, u64, u64, u64), skip: &dyn Fn() -> bool) -> Option<String> {
    let (sender, receiver) = mpsc::channel();
    let mut seed_error = None;
    std::thread::scope(|scope| {
        for job in jobs {
            let sender = sender.clone();
            scope.spawn(move || job(&sender));
        }
        drop(sender);
        let mut last_progress = Instant::now();
        let mut last_report = Instant::now() - Duration::from_secs(1);
        loop {
            match receiver.recv_timeout(Duration::from_millis(50)) {
                Ok(event) => {
                    last_progress = Instant::now();
                    match event {
                        Event::Bytes(bytes) => report.bytes_done = report.bytes_done.saturating_add(bytes),
                        Event::Unbytes(bytes) => report.bytes_done = report.bytes_done.saturating_sub(bytes),
                        Event::File => report.files_done += 1,
                        Event::GaveUp => report.given_up += 1,
                        Event::Left => report.left_in_place += 1,
                        Event::Large => report.large_notes += 1,
                        Event::NoNotesRoute => report.notes_route_missing = true,
                        Event::Refused(refusal) => {
                            report.ended = Ended::Refused;
                            report.refusal.get_or_insert(refusal);
                        }
                        Event::SeedFailed(e) => {
                            seed_error.get_or_insert(e);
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
            if !shared.stopping() && last_progress.elapsed() >= shared.tuning.stall {
                report.ended = Ended::Stalled;
                shared.stop.store(true, Ordering::SeqCst);
            }
        }
    });
    seed_error
}

/**
 * @description The "Files" step: plans, then downloads what this computer keeps, writing the seed as it goes.
 *   Oxidian's data.json comes first (its lines decide what syncs). Notes on one worker, attachments on
 *   `Tuning::workers`, smallest first. Resumes an earlier run's seed, never replacing a file the person changed.
 * @param progress - (files done, files total, attachment bytes done, attachment bytes total), at most every 200 ms
 *   and at the end
 * @param skip - asked as often: true stops the download (the person pressed Skip); what is left is the plugin's
 * @returns what was done and left; a 401 or 403 ends it as `Ended::Refused` (`revoked`: this computer was removed)
 * @throws only when the seed can't be written (the vault's folder isn't writable); a file that can't be read,
 *   written or removed is counted and left to the plugin
 */
pub fn download(snapshot: &Snapshot, source: &dyn Source, options: &Options, progress: &mut dyn FnMut(u64, u64, u64, u64), skip: &dyn Fn() -> bool) -> Result<Report> {
    let by_id: HashMap<&str, &FileMeta> = snapshot.files.iter().filter(|f| !f.deleted).map(|f| (f.file_id.as_str(), f)).collect();
    let header = SeedHeader { v: 1, server: options.device.server.clone(), vault: options.device.vault.clone(), device_id: options.device.device_id.clone(), made: options.now_ms };
    let Started { seed, already, earlier, removed, stuck } = start_seed(options.vault, header, &by_id)?;
    // RECOVER: a leftover that can't be removed now is never listed by the plugin, and the next run tries again.
    if let Err(e) = remove_parts(options.vault) {
        eprintln!("[oxidian-setup] couldn't tidy earlier part files: {e}");
    }
    let shared = Shared { source, vault: options.vault, now_ms: options.now_ms, tuning: &options.tuning, seed: Mutex::new(Some(seed)), earlier, stop: AtomicBool::new(false) };
    let seed_failed = |e: String| fail(format!("Couldn't write the list of files setup downloaded: {e}"));
    let mut report = Report {
        files_total: 0,
        files_done: 0,
        bytes_total: 0,
        bytes_done: 0,
        invalid_names: 0,
        case_clashes: 0,
        given_up: 0,
        left_in_place: 0,
        removed,
        old_copies_left: stuck,
        lookalikes: 0,
        large_notes: 0,
        notes_only: false,
        notes_route_missing: false,
        ended: Ended::Finished,
        refusal: None,
    };

    // Oxidian's data.json first, Skip and the stall check watching: the person's own exclusions and per-device lines.
    let base = PathContext { config_dir: CONFIG_DIR.into(), device_files: device_files_of(CONFIG_DIR, &[]), ..PathContext::default() };
    let data = plan(&snapshot.files, &base, options.settings).blobs.into_iter().find(|f| f.path.eq_ignore_ascii_case(OWN_DATA));
    if let Some(data) = data.as_ref().filter(|d| !already.contains(&d.file_id)) {
        (report.files_total, report.bytes_total) = (1, data.size);
        let job = |events: &mpsc::Sender<Event>| shared.blob(data, events);
        if let Some(e) = drive(&shared, &mut report, &[&job], progress, skip) {
            return Err(seed_failed(e));
        }
    }
    let mut ctx = base;
    if let Some(data) = &data
        && let Some(settings) = fs::read(on_disk(options.vault, &data.path)).ok().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    {
        let lines = |key: &str| settings["sync"][key].as_str().map(setting_lines).unwrap_or_default();
        ctx.exclusions = lines("exclusions");
        ctx.device_files = device_files_of(CONFIG_DIR, &lines("deviceFiles"));
    }
    let mut plan = plan(&snapshot.files, &ctx, options.settings);
    (report.invalid_names, report.case_clashes, report.lookalikes) = (plan.invalid_names, plan.case_clashes, plan.lookalikes);

    // Room for what is still to come, or notes only. What is here already (an earlier run's, the ready vault's own
    // code, data.json fetched above) needs none, and keeps its line either way.
    let fetched_data = data.as_ref().filter(|d| !already.contains(&d.file_id));
    let data_planned = fetched_data.is_some_and(|d| plan.blobs.iter().any(|f| f.file_id == d.file_id));
    let to_come = |file: &&FileMeta| !already.contains(&file.file_id) && fetched_data.is_none_or(|d| d.file_id != file.file_id) && !(is_own_code(&file.path) && on_disk(options.vault, &file.path).exists());
    let blob_bytes = plan.blobs.iter().chain(&plan.own_code).filter(to_come).fold(0u64, |sum, f| sum.saturating_add(f.size));
    let notes_bytes = plan.notes.iter().filter(|n| !already.contains(&n.file_id)).fold(0u64, |sum, n| sum.saturating_add(n.size));
    let free = options.free_bytes.map_or_else(|| crate::win::free_space(options.vault).ok(), Some);
    report.notes_only = free.is_some_and(|free| blob_bytes.saturating_add(notes_bytes).saturating_add(SPARE_BYTES) > free);
    if report.notes_only {
        let here = |file: &FileMeta| !to_come(&file);
        plan.blobs.retain(here);
        plan.own_code.retain(here);
    }

    // The totals: the plan, and data.json when it was fetched above though the plan now leaves it out. data.json's
    // own outcome is counted already.
    report.files_total = plan.files() + u64::from(fetched_data.is_some() && !data_planned);
    report.bytes_total = plan.blob_bytes().saturating_add(if fetched_data.is_some() && !data_planned { fetched_data.map_or(0, |d| d.size) } else { 0 });
    let mut blobs = Vec::new();
    for file in plan.blobs.iter().chain(&plan.own_code) {
        if already.contains(&file.file_id) {
            report.files_done += 1;
            report.bytes_done = report.bytes_done.saturating_add(file.size);
        } else if fetched_data.is_none_or(|d| d.file_id != file.file_id) {
            blobs.push(file.clone());
        }
    }
    let notes: Vec<FileMeta> = plan.notes.iter().filter(|n| !already.contains(&n.file_id)).cloned().collect();
    report.files_done += (plan.notes.len() - notes.len()) as u64;

    // Oxidian's own code: the ready vault's copy, when it is the listed one, gets a line and isn't fetched; when it
    // differs it is left as it is; only a missing one comes down.
    let mut own_failed = None;
    blobs.retain(|file| {
        let is_own = plan.own_code.iter().any(|o| o.file_id == file.file_id);
        let target = on_disk(options.vault, &file.path);
        if !is_own || !target.exists() {
            return true;
        }
        if same_as_listed(&target, file)
            && let Ok(stat) = fs::metadata(&target)
        {
            let line = SeedLine { size: stat.len(), mtime: stat.modified().map(mtime_ms).unwrap_or(0), ..seed_line(file, SeedKind::Blob, file.version, file.hash.clone()) };
            if let Err(e) = shared.seed.lock().expect("never poisoned").as_mut().expect("open").put(&line) {
                own_failed.get_or_insert(e.to_string());
            }
        }
        report.files_done += 1;
        report.bytes_done = report.bytes_done.saturating_add(file.size);
        false
    });
    if let Some(e) = own_failed {
        return Err(seed_failed(e));
    }
    if report.ended != Ended::Finished {
        // Skip, a stall or a refusal while data.json came: nothing more.
        progress(report.files_done, report.files_total, report.bytes_done, report.bytes_total);
        return Ok(report);
    }

    blobs.sort_by_key(|f| f.size);
    let queue = Mutex::new(VecDeque::from(blobs));
    let notes_job = |events: &mpsc::Sender<Event>| shared.notes(&notes, events);
    let blob_job = |events: &mpsc::Sender<Event>| {
        while !shared.stopping() {
            let Some(file) = queue.lock().expect("never poisoned").pop_front() else { return };
            shared.blob(&file, events);
        }
    };
    let mut jobs: Vec<Job> = vec![&notes_job];
    jobs.extend(std::iter::repeat_n(&blob_job as Job, options.tuning.workers.max(1)));
    let seed_error = drive(&shared, &mut report, &jobs, progress, skip);
    progress(report.files_done, report.files_total, report.bytes_done, report.bytes_total);
    match seed_error {
        Some(e) => Err(seed_failed(e)),
        None => Ok(report),
    }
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

        // An exclusion written with a trailing slash (`within`'s other branch): what is inside it, not itself.
        let slash = PathContext { config_dir: ".obsidian".into(), exclusions: vec!["Big/".into()], ..PathContext::default() };
        assert_eq!(classify_path("Big/a.png", &slash), Skipped);
        assert_eq!(classify_path("Big", &slash), Binary);
        assert_eq!(classify_path("Bigger/a.png", &slash), Binary);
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
        for good in ["a.md", "a~b.md", "Notes/Plan (draft).md", "über/ß.md", "Comet.md", "COM10.md", "console.md", "lpt.md", ".obsidian/app.json", &"x".repeat(242)] {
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
    fn short_names_are_only_the_83_shaped_ones() {
        for alias in ["OBSIDI~1", "obsidi~1", "PROGR~12.TXT", "Draft~2.md", "A~1", "ABCDEF~9.x"] {
            assert!(short_name(alias), "{alias:?}");
        }
        for ordinary in ["2023~2024 Budget.xlsx", "a~b.md", "~1", "Notes~", "LONGNAME~1.md", "ABCDEF~1.html", "PROGRA~12.TXT", "a~1.b.c", "x~1y.md", "two words~1.md", "a~.md"] {
            assert!(!short_name(ordinary), "{ordinary:?}");
        }
    }

    #[test]
    fn names_this_disk_reads_without_case_follow_setups_own_rules() {
        let files = [
            meta("1", ".Oxidian/setup-seed.jsonl", FileKind::Blob, b"x"),
            meta("2", ".OBSIDIAN/community-plugins.json", FileKind::Blob, b"[]"),
            meta("3", ".obsidian/plugins/Project-Oxidian/main.js", FileKind::Blob, b"code"),
            meta("4", "OBSIDI~1/community-plugins.json", FileKind::Blob, b"[]"),
        ];
        let ctx = PathContext { config_dir: ".obsidian".into(), ..PathContext::default() };
        let plan = plan(&files, &ctx, &[]);
        assert_eq!((plan.lookalikes, plan.invalid_names), (3, 0), "the lookalikes and the short name, counted apart");
        assert_eq!(plan.own_code.iter().map(|f| f.file_id.as_str()).collect::<Vec<_>>(), ["3"], "Oxidian's code in another case is still never overwritten");
        assert!(plan.blobs.is_empty());
    }

    #[test]
    fn sizes_that_would_overflow_are_refused_not_wrapped() {
        let chunk = |size: u64| ChunkRef { hash: "0".repeat(64), size };
        let wrapping = vec![chunk(u64::MAX), chunk(5)];
        let meta = FileMeta { file_id: "f".into(), path: "a.bin".into(), kind: FileKind::Blob, version: 1, hash: content_hash(&wrapping), size: 4, mtime: 0.0, deleted: false, chunks: wrapping };
        assert!(!chunks_match(&meta), "u64::MAX + 5 wraps to 4");
        let big = vec![chunk(crate::vault_api::CHUNK_MAX + 1)];
        let meta = FileMeta { hash: content_hash(&big), size: crate::vault_api::CHUNK_MAX + 1, chunks: big, ..meta };
        assert!(!chunks_match(&meta), "a chunk larger than a server stores");
        let plan = Plan { blobs: vec![FileMeta { size: u64::MAX, ..meta.clone() }, FileMeta { size: 7, ..meta }], ..Plan::default() };
        assert_eq!(plan.blob_bytes(), u64::MAX, "saturates");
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
        // Node's own answers (`Math.round(sec * 1e3 + nsec / 1e6)`): a double can't hold .4999 at this size.
        assert_eq!(mtime_ms(at(1_700_000_000_123_499_900)), 1_700_000_000_124);
        assert_eq!(mtime_ms(at(1_700_000_000_123_499_000)), 1_700_000_000_123);
        assert_eq!(mtime_ms(at(1_000_499_900)), 1000, "small times keep the fraction");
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
     * The seed's exact lines (tests/fixtures/setup-seed.jsonl): the plugin's parser (`parseSetupSeed`,
     * packages/protocol/src/join.ts) reads this same file in join.test.ts. Kills: a field renamed, reordered or dropped, and `SeedKind`'s words
     * changed (the lines below are built with the same type the download writes).
     */
    #[test]
    fn the_seed_lines_are_the_golden() {
        let header = SeedHeader { v: 1, server: "https://sync.example.com".into(), vault: "family".into(), device_id: "d_9x".into(), made: 1_765_584_000_000 };
        let blob = SeedLine { file_id: "f1".into(), path: "Pics/Łódź café.png".into(), kind: SeedKind::Blob, version: 3, hash: content_hash(&[]), size: 0, mtime: 1_700_000_000_123 };
        let note = SeedLine { file_id: "f2".into(), path: "Notes/\"quoted\".md".into(), kind: SeedKind::Note, version: 9, hash: sha256_hex("\u{feff}a\r\n".as_bytes()), size: 6, mtime: 1_700_000_000_124 };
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
        /** Write half of this many chunks, then fail as a dropped connection. */
        half: AtomicU32,
        /** Every chunk request is refused: this device was removed (403 revoked). */
        revoked: bool,
        /** Note ids the route lists as `large` (over its per-note cap). */
        large: Vec<String>,
        /** Runs once, inside the first chunk or notes request: the person changing the vault mid-download. */
        on_fetch: Mutex<Option<Box<dyn FnOnce() + Send>>>,
        /** Every notes request is refused with this status. */
        refuse_notes: Option<u16>,
        /** Every chunk request is refused as signed out (401). */
        signed_out: bool,
    }

    impl Fake {
        /** @description Runs `on_fetch`, once. */
        fn fetching(&self) {
            if let Some(hook) = self.on_fetch.lock().unwrap().take() {
                hook();
            }
        }
    }

    impl Source for Fake {
        fn chunk(&self, hash: &str, expected: u64, sink: &mut dyn Write) -> std::result::Result<u64, ApiError> {
            self.chunk_calls.fetch_add(1, Ordering::SeqCst);
            self.fetching();
            std::thread::sleep(self.slow);
            if self.signed_out {
                return Err(ApiError::Status { status: 401, code: Some("unauthorized".into()), retry_after: None });
            }
            if self.revoked {
                return Err(ApiError::Status { status: 403, code: Some("revoked".into()), retry_after: None });
            }
            if self.down || self.flaky.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
                return Err(ApiError::Status { status: 503, code: None, retry_after: None });
            }
            let bytes = &self.chunks[hash];
            if bytes.len() as u64 > expected {
                return Err(ApiError::Malformed("long"));
            }
            if self.half.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok() {
                sink.write_all(&bytes[..bytes.len() / 2]).map_err(ApiError::Sink)?;
                return Err(ApiError::Network("the connection dropped".into()));
            }
            sink.write_all(bytes).map_err(ApiError::Sink)?;
            Ok(bytes.len() as u64)
        }

        fn note_texts(&self, ids: &[String]) -> std::result::Result<NoteTexts, ApiError> {
            self.note_calls.lock().unwrap().push(ids.to_vec());
            self.fetching();
            if let Some(status) = self.refuse_notes {
                return Err(ApiError::Status { status, code: None, retry_after: None });
            }
            if self.old_server {
                return Err(ApiError::Status { status: 404, code: Some("not-found".into()), retry_after: None });
            }
            if self.too_large.contains(&ids[0]) {
                return Err(ApiError::TooLarge);
            }
            // Two notes per answer at most, the rest `later`, as the server's budget does.
            let mut answer = NoteTexts::default();
            for id in ids {
                if self.large.contains(id) {
                    answer.large.push(id.clone());
                    continue;
                }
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
            tuning: Tuning { retry_base: Duration::from_millis(1), tries: 5, stall: Duration::from_secs(20), workers: 3, before_rename: None },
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
        let expected = Report {
            files_total: 5,
            files_done: 5,
            bytes_total: 30,
            bytes_done: 30,
            invalid_names: 0,
            case_clashes: 0,
            given_up: 0,
            left_in_place: 0,
            removed: 0,
            old_copies_left: 0,
            lookalikes: 0,
            large_notes: 0,
            notes_only: false,
            notes_route_missing: false,
            ended: Ended::Finished,
            refusal: None,
        };
        assert_eq!(report, expected);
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
        assert_eq!((a.kind, a.version, a.hash.as_str()), (SeedKind::Note, 7, sha256_hex(note.as_bytes()).as_str()), "the answer's version; the bytes' hash");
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

        // The person edits a file and a note setup wrote, then runs setup again: both edits stay, with no line
        // (the plugin makes a conflict copy); nothing else changes.
        fs::write(on_disk(&vault.0, "f/0.bin"), b"edited!!").unwrap();
        fs::write(on_disk(&vault.0, "n.md"), b"my own words").unwrap();
        let (third, _) = run(&snapshot, &fake, &options);
        assert_eq!((third.files_done, third.left_in_place), (11, 2));
        assert_eq!(vault.read("f/0.bin").unwrap(), b"edited!!", "the person's edit is kept");
        assert_eq!(vault.read("n.md").unwrap(), b"my own words");
        let lined: HashSet<String> = vault.seed().into_iter().map(|l| l.path).collect();
        assert!(!lined.contains("f/0.bin") && !lined.contains("n.md") && lined.len() == 11);
    }

    #[test]
    fn the_seed_never_holds_two_lines_for_one_file_or_path() {
        // Kills: append or write letting a second line through for the same file id, or the same path in another case.
        let vault = Vault::new("oneline");
        let header = SeedHeader { v: 1, server: "s".into(), vault: "v".into(), device_id: "d".into(), made: 1 };
        let line = |id: &str, path: &str| SeedLine { file_id: id.into(), path: path.into(), kind: SeedKind::Blob, version: 1, hash: String::new(), size: 0, mtime: 0 };
        let mut seed = Seed::write(vault.0.join(SEED_FILE), header.clone(), vec![line("a", "A.md"), line("a", "b.md"), line("c", "a.MD")]).unwrap();
        assert_eq!(seed.lines.len(), 1, "written whole: the doubles dropped");
        assert!(seed.append(&line("a", "z.md")).is_err(), "the same file id");
        assert!(seed.append(&line("z", "a.md")).is_err(), "the same path in another case");
        seed.append(&line("z", "z.md")).unwrap();
        assert_eq!(vault.seed().iter().map(|l| l.file_id.as_str()).collect::<Vec<_>>(), ["a", "z"]);
    }

    /** @description The blob `data` as the snapshot lists it (chunks of 4), its chunks added to `fake`. */
    fn listed(fake: &mut Fake, id: &str, path: &str, data: &[u8]) -> FileMeta {
        for chunk in data.chunks(4) {
            fake.chunks.insert(sha256_hex(chunk), chunk.to_vec());
        }
        meta(id, path, FileKind::Blob, data)
    }

    #[test]
    fn a_blob_changed_on_the_server_replaces_setups_own_older_copy() {
        // Kills: the earlier line not remembered (Y): setup's own copy would read as the person's and stay old.
        let vault = Vault::new("newer");
        let (mut snapshot, mut fake) = world(&[("x", "x.bin", b"version1")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        snapshot.files[0] = FileMeta { version: 2, ..listed(&mut fake, "x", "x.bin", b"version2!") };
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place), (1, 0));
        assert_eq!(vault.read("x.bin").unwrap(), b"version2!");
        let seed = vault.seed();
        assert_eq!((seed.len(), seed[0].version, seed[0].size), (1, 2, 9), "the new line took the old one's place");
    }

    #[test]
    fn a_stale_line_stays_until_its_newer_copy_is_in() {
        // Kills: dropping a changed blob's line at the start of a run (a run that then doesn't fetch it forgets setup
        // wrote the file, and the next run calls it the person's).
        let vault = Vault::new("staleline");
        let (mut snapshot, mut fake) = world(&[("x", "x.bin", b"version1")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        snapshot.files[0] = FileMeta { version: 2, ..listed(&mut fake, "x", "x.bin", b"version2!") };
        fake.down = true;
        let (second, _) = run(&snapshot, &fake, &options);
        assert_eq!(second.given_up, 1);
        assert_eq!(vault.seed()[0].version, 1, "the old line still vouches for the old copy");
        fake.down = false;
        let (third, _) = run(&snapshot, &fake, &options);
        assert_eq!((third.files_done, third.left_in_place), (1, 0));
        assert_eq!(vault.read("x.bin").unwrap(), b"version2!");
    }

    #[test]
    fn an_edit_during_the_download_over_setups_own_copy_is_kept() {
        // Kills: the check before the rename disabled (A), and an earlier line taken without comparing the file (D).
        let vault = Vault::new("midedit");
        let (mut snapshot, mut fake) = world(&[("x", "x.bin", b"version1")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        snapshot.files[0] = FileMeta { version: 2, ..listed(&mut fake, "x", "x.bin", b"version2!") };
        let target = on_disk(&vault.0, "x.bin");
        *fake.on_fetch.lock().unwrap() = Some(Box::new(move || fs::write(&target, b"the person's").unwrap()));
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place), (0, 1));
        assert_eq!(vault.read("x.bin").unwrap(), b"the person's");
    }

    #[test]
    fn a_note_made_in_an_empty_spot_during_the_download_is_kept() {
        // Kills: the check before the rename disabled (A) for a note, whose text is fetched before anything looks.
        let vault = Vault::new("midnote");
        let (snapshot, fake) = world(&[], &[("n", "n.md", "server")]);
        let target = on_disk(&vault.0, "n.md");
        *fake.on_fetch.lock().unwrap() = Some(Box::new(move || fs::write(&target, b"typed meanwhile").unwrap()));
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.left_in_place), (0, 1));
        assert_eq!(vault.read("n.md").unwrap(), b"typed meanwhile");
        assert!(vault.seed().is_empty());
        assert!(vault.read("n.md.oxidian-part").is_none());
    }

    #[test]
    fn a_file_made_in_an_empty_spot_just_before_the_rename_is_kept() {
        // Kills: an ordinary (replacing) rename into a spot that was empty when checked.
        let vault = Vault::new("lastmoment");
        let (snapshot, fake) = world(&[("b", "b.bin", b"server!!")], &[]);
        let device = device();
        let mut options = options(&vault.0, &device, &[]);
        options.tuning.before_rename = Some(|target| fs::write(target, b"just now").unwrap());
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place), (0, 1));
        assert_eq!(vault.read("b.bin").unwrap(), b"just now");
        assert!(vault.seed().is_empty(), "the line went with the rename that didn't happen");
    }

    #[test]
    fn a_note_edited_at_the_same_size_and_time_is_still_the_persons() {
        // Kills: a note's line proven by size and time alone (E).
        let vault = Vault::new("sametime");
        let (snapshot, fake) = world(&[], &[("n", "n.md", "abc")]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        let target = on_disk(&vault.0, "n.md");
        let before = fs::metadata(&target).unwrap().modified().unwrap();
        fs::write(&target, b"xyz").unwrap();
        File::options().write(true).open(&target).unwrap().set_modified(before).unwrap();
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place), (0, 1));
        assert_eq!(vault.read("n.md").unwrap(), b"xyz");
        assert!(vault.seed().is_empty());
    }

    #[test]
    fn the_persons_own_plugin_list_is_never_replaced() {
        let vault = Vault::new("mylist");
        let (snapshot, fake) = world(&[("list", ".obsidian/community-plugins.json", b"[\"project-oxidian\",\"dataview\"]")], &[]);
        fs::create_dir_all(vault.0.join(".obsidian")).unwrap();
        fs::write(vault.0.join(".obsidian/community-plugins.json"), b"[\"project-oxidian\",\"my-own\"]").unwrap();
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report.left_in_place, 1);
        assert_eq!(vault.read(".obsidian/community-plugins.json").unwrap(), b"[\"project-oxidian\",\"my-own\"]");
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), 0, "looked at before downloading");
    }

    #[test]
    fn refused_notes_and_a_signed_out_device_stop_the_download() {
        for status in [401, 403] {
            let vault = Vault::new(&format!("notes{status}"));
            let (snapshot, mut fake) = world(&[], &[("n", "n.md", "x")]);
            fake.refuse_notes = Some(status);
            let device = device();
            let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
            assert_eq!((report.ended, report.refusal.map(|r| r.status)), (Ended::Refused, Some(status)));
            assert_eq!(fake.note_calls.lock().unwrap().len(), 1, "{status}: asked once");
        }
        let vault = Vault::new("chunk401");
        let blobs: Vec<(String, String, Vec<u8>)> = (0..20).map(|i| (format!("b{i}"), format!("{i}.bin"), vec![1; 8])).collect();
        let refs: Vec<(&str, &str, &[u8])> = blobs.iter().map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_slice())).collect();
        let (snapshot, mut fake) = world(&refs, &[]);
        fake.signed_out = true;
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report.refusal.map(|r| r.status), Some(401));
        assert!(fake.chunk_calls.load(Ordering::SeqCst) <= 3);
    }

    #[test]
    fn a_seed_line_naming_a_path_outside_the_vault_touches_nothing() {
        // Kills: seed lines joined onto the disk without `windows_safe` (a `..` line would remove a file outside).
        let vault = Vault::new("outside");
        let outside = vault.0.with_file_name(format!("{}-outside.bin", vault.0.file_name().unwrap().to_string_lossy()));
        fs::write(&outside, b"not setup's").unwrap();
        let stat = fs::metadata(&outside).unwrap();
        let header = SeedHeader { v: 1, server: "https://s.example".into(), vault: "family".into(), device_id: "d".into(), made: 1 };
        let path = format!("../{}", outside.file_name().unwrap().to_string_lossy());
        let line = SeedLine { file_id: "gone".into(), path, kind: SeedKind::Blob, version: 1, hash: String::new(), size: stat.len(), mtime: mtime_ms(stat.modified().unwrap()) };
        fs::create_dir_all(vault.0.join(".oxidian")).unwrap();
        fs::write(vault.0.join(SEED_FILE), format!("{}\n{}\n", serde_json::to_string(&header).unwrap(), serde_json::to_string(&line).unwrap())).unwrap();
        let (snapshot, fake) = world(&[], &[]);
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        let survived = fs::read(&outside);
        fs::remove_file(&outside).unwrap();
        assert_eq!(survived.unwrap(), b"not setup's");
        assert_eq!(report.removed, 0);
    }

    #[test]
    fn an_old_copy_that_cant_be_removed_keeps_its_line_and_the_download_goes_on() {
        // Kills: a stuck old copy aborting the run, or losing its line (the plugin would upload it as a new file),
        // or a moved one fetched again at its new path beside it.
        let vault = Vault::new("readonly");
        let (mut snapshot, fake) = world(&[("c", "c.bin", b"cccc"), ("m", "m.bin", b"mmmm"), ("d", "d.bin", b"dddd")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        // Held open sharing nothing (an antivirus scanning them, say), so they can't be removed now.
        use std::os::windows::fs::OpenOptionsExt;
        let held: Vec<File> = ["c.bin", "m.bin"].iter().map(|p| File::options().read(true).share_mode(0).open(on_disk(&vault.0, p)).unwrap()).collect();
        snapshot.files[0].deleted = true;
        snapshot.files[1].path = "New/m.bin".into();
        let calls = fake.chunk_calls.load(Ordering::SeqCst);
        let report = download(&snapshot, &fake, &options, &mut |_, _, _, _| {}, &|| false);
        drop(held);
        let report = report.unwrap();
        assert_eq!((report.old_copies_left, report.removed, report.files_done), (2, 0, 2));
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), calls, "the moved one isn't fetched again: the plugin moves it");
        assert!(vault.read("New/m.bin").is_none());
        let lined: HashSet<String> = vault.seed().into_iter().map(|l| l.path).collect();
        assert_eq!(lined, HashSet::from(["c.bin".to_string(), "m.bin".to_string(), "d.bin".to_string()]));
    }

    /** A file the test holds open with no delete sharing, until it lets go (the rename over it fails meanwhile). */
    static HELD: Mutex<Option<File>> = Mutex::new(None);

    #[test]
    fn a_replacement_whose_rename_fails_puts_the_old_line_back() {
        // Kills: take_back not restoring the line it replaced (setup would forget it wrote the old copy).
        let vault = Vault::new("takeback");
        let (mut snapshot, mut fake) = world(&[("x", "x.bin", b"version1")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        snapshot.files[0] = FileMeta { version: 2, ..listed(&mut fake, "x", "x.bin", b"version2!") };
        let target = on_disk(&vault.0, "x.bin");
        *fake.on_fetch.lock().unwrap() = Some(Box::new(move || {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_SHARE_READ only: reading it (the check) works, replacing it fails (os error 5).
            *HELD.lock().unwrap() = Some(File::options().read(true).share_mode(1).open(&target).unwrap());
        }));
        let (report, _) = run(&snapshot, &fake, &options);
        HELD.lock().unwrap().take();
        assert_eq!((report.given_up, report.files_done), (1, 0));
        let seed = vault.seed();
        assert_eq!((seed.len(), seed[0].version), (1, 1), "the old line is back");
        assert_eq!(vault.read("x.bin").unwrap(), b"version1");
    }

    #[test]
    fn room_is_counted_from_what_is_still_to_come_and_lines_survive_notes_only() {
        // Kills: files already here counted as room needed (a resumed run would go notes-only for nothing), and
        // notes-only dropping the lines of attachments setup wrote.
        let vault = Vault::new("room");
        let (mut snapshot, mut fake) = world(&[("a", "a.bin", &[1; 8]), ("b", "b.bin", &[2; 8])], &[("n", "n.md", "note")]);
        let device = device();
        let mut options = options(&vault.0, &device, &[]);
        options.free_bytes = Some(SPARE_BYTES + 16);
        let (first, _) = run(&snapshot, &fake, &options);
        assert_eq!((first.notes_only, first.files_done), (false, 3));

        options.free_bytes = Some(SPARE_BYTES);
        let (second, _) = run(&snapshot, &fake, &options);
        assert!(!second.notes_only, "nothing left to fetch needs room");
        assert_eq!(second.files_done, 3);

        // A new attachment that doesn't fit: notes only, and the two already here keep their lines.
        snapshot.files.push(listed(&mut fake, "c", "c.bin", &[3; 8]));
        let (third, _) = run(&snapshot, &fake, &options);
        assert!(third.notes_only);
        assert_eq!((third.files_done, third.files_total), (3, 3));
        assert!(vault.read("c.bin").is_none());
        let lined: HashSet<String> = vault.seed().into_iter().map(|l| l.path).collect();
        assert_eq!(lined, HashSet::from(["a.bin".to_string(), "b.bin".to_string(), "n.md".to_string()]));
    }

    #[test]
    fn an_attachment_edited_to_another_size_at_the_same_time_is_the_persons() {
        // Kills: a blob's line proven without its size.
        let vault = Vault::new("blobsize");
        let (mut snapshot, mut fake) = world(&[("x", "x.bin", b"version1")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        let target = on_disk(&vault.0, "x.bin");
        let before = fs::metadata(&target).unwrap().modified().unwrap();
        fs::write(&target, b"longer edit").unwrap();
        File::options().write(true).open(&target).unwrap().set_modified(before).unwrap();
        snapshot.files[0] = FileMeta { version: 2, ..listed(&mut fake, "x", "x.bin", b"version2!") };
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place), (0, 1));
        assert_eq!(vault.read("x.bin").unwrap(), b"longer edit");
    }

    #[test]
    fn a_rename_that_only_changes_letter_case_replaces_setups_copy_in_place() {
        let vault = Vault::new("caserename");
        let (mut snapshot, fake) = world(&[("x", "notes/x.bin", b"xxxx")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        snapshot.files[0].path = "notes/X.bin".into();
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!((report.files_done, report.left_in_place, report.removed), (1, 0, 0));
        assert_eq!(vault.read("notes/X.bin").unwrap(), b"xxxx");
        let seed = vault.seed();
        assert_eq!(seed.iter().map(|l| l.path.as_str()).collect::<Vec<_>>(), ["notes/X.bin"], "one line, under the new name");
    }

    #[test]
    fn a_seed_line_with_a_lookalike_path_touches_nothing() {
        // Kills: seed lines filtered by Windows' names alone (a short name or a case twin of .oxidian could name
        // another file here, which the "gone on the server" branch would remove).
        let vault = Vault::new("lookalikeline");
        let header = SeedHeader { v: 1, server: "https://s.example".into(), vault: "family".into(), device_id: "d".into(), made: 1 };
        fs::create_dir_all(vault.0.join(".oxidian")).unwrap();
        let mut text = serde_json::to_string(&header).unwrap() + "\n";
        for path in ["ABCDE~1.bin", ".Oxidian/keep.bin"] {
            let disk = on_disk(&vault.0, path);
            fs::create_dir_all(disk.parent().unwrap()).unwrap();
            fs::write(&disk, b"keep me").unwrap();
            let stat = fs::metadata(&disk).unwrap();
            let line = SeedLine { file_id: path.into(), path: path.into(), kind: SeedKind::Blob, version: 1, hash: String::new(), size: stat.len(), mtime: mtime_ms(stat.modified().unwrap()) };
            text += &(serde_json::to_string(&line).unwrap() + "\n");
        }
        fs::write(vault.0.join(SEED_FILE), text).unwrap();
        let (snapshot, fake) = world(&[], &[]);
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report.removed, 0);
        assert_eq!(vault.read("ABCDE~1.bin").unwrap(), b"keep me");
        assert_eq!(vault.read(".Oxidian/keep.bin").unwrap(), b"keep me");
    }

    #[test]
    fn a_file_the_person_made_is_never_replaced() {
        // Kills: a download renamed over a file setup didn't write (the target is checked, not only the seed).
        let vault = Vault::new("theirs");
        let (snapshot, fake) = world(&[("b", "Pics/b.bin", b"server!!")], &[("n", "n.md", "server")]);
        fs::create_dir_all(vault.0.join("Pics")).unwrap();
        fs::write(vault.0.join("Pics").join("b.bin"), b"mine").unwrap();
        fs::write(vault.0.join("n.md"), b"mine too").unwrap();
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.left_in_place), (0, 2));
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), 0, "a blob that stays costs no download");
        assert_eq!(vault.read("Pics/b.bin").unwrap(), b"mine");
        assert_eq!(vault.read("n.md").unwrap(), b"mine too");
        assert!(vault.seed().is_empty());
        assert!(fs::read_dir(vault.0.join("Pics")).unwrap().count() == 1, "no part left beside it");
    }

    #[test]
    fn a_file_moved_on_the_server_leaves_no_copy_at_its_old_path() {
        let vault = Vault::new("moved");
        let (mut snapshot, fake) = world(&[("a", "Old/a.bin", b"aaaa"), ("b", "Old/b.bin", b"bbbb"), ("c", "c.bin", b"cccc")], &[]);
        let device = device();
        let options = options(&vault.0, &device, &[]);
        run(&snapshot, &fake, &options);
        // Between runs: a and b move on the server, c is deleted; the person edited b at its old path.
        fs::write(on_disk(&vault.0, "Old/b.bin"), b"BBBB").unwrap();
        snapshot.files[0].path = "New/a.bin".into();
        snapshot.files[1].path = "New/b.bin".into();
        snapshot.files[2].deleted = true;
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!(report.removed, 2, "a's old copy and the deleted c, both as setup wrote them");
        assert!(vault.read("Old/a.bin").is_none() && vault.read("c.bin").is_none());
        assert_eq!(vault.read("Old/b.bin").unwrap(), b"BBBB", "edited: left, with no line");
        assert_eq!(vault.read("New/a.bin").unwrap(), b"aaaa");
        assert_eq!(vault.read("New/b.bin").unwrap(), b"bbbb");
        let seed = vault.seed();
        assert_eq!(seed.iter().map(|l| l.path.as_str()).collect::<HashSet<_>>(), HashSet::from(["New/a.bin", "New/b.bin"]), "one line per file and per path");
    }

    #[test]
    fn a_chunk_cut_off_midway_is_cut_back_and_tried_again() {
        // Kills: the cut-back before a retry removed (half a chunk would stay in the file before the retried one).
        let vault = Vault::new("half");
        let data = b"0123456789abcdefghij";
        let (snapshot, fake) = world(&[("b", "b.bin", data)], &[]);
        fake.half.store(3, Ordering::SeqCst);
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.given_up, report.bytes_done), (1, 0, 20), "bytes thrown away aren't counted");
        assert_eq!(vault.read("b.bin").unwrap(), data);
        assert_eq!(vault.seed()[0].size, 20);
    }

    #[test]
    fn a_removed_device_stops_the_whole_download_at_once() {
        let vault = Vault::new("revoked");
        let blobs: Vec<(String, String, Vec<u8>)> = (0..30).map(|i| (format!("b{i}"), format!("{i}.bin"), vec![1; 8])).collect();
        let refs: Vec<(&str, &str, &[u8])> = blobs.iter().map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_slice())).collect();
        let (snapshot, mut fake) = world(&refs, &[]);
        fake.revoked = true;
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!(report.ended, Ended::Refused);
        assert_eq!(report.refusal, Some(Refusal { status: 403, code: Some("revoked".into()) }));
        assert!(fake.chunk_calls.load(Ordering::SeqCst) <= 3, "one request per worker, not five per file");
    }

    #[test]
    fn no_progress_for_the_stall_time_stops_it() {
        // Kills: the stall check removed (a chunk that never comes would hold setup forever).
        let vault = Vault::new("stall");
        let (snapshot, mut fake) = world(&[("b", "b.bin", b"abcd")], &[]);
        fake.slow = Duration::from_millis(1500);
        let device = device();
        let mut options = options(&vault.0, &device, &[]);
        options.tuning.stall = Duration::from_millis(200);
        let (report, _) = run(&snapshot, &fake, &options);
        assert_eq!(report.ended, Ended::Stalled);
        assert!(vault.read("b.bin").is_none(), "the chunk that came after the stall is thrown away");
    }

    #[test]
    fn skip_works_while_oxidians_settings_are_being_retried() {
        let vault = Vault::new("skipdata");
        let (snapshot, mut fake) = world(&[(OWN_DATA, OWN_DATA, b"{}"), ("b", "b.bin", b"abcd")], &[]);
        fake.down = true;
        let device = device();
        let mut options = options(&vault.0, &device, &[]);
        options.tuning.retry_base = Duration::from_secs(5);
        let started = Instant::now();
        let report = download(&snapshot, &fake, &options, &mut |_, _, _, _| {}, &|| started.elapsed() > Duration::from_millis(100)).unwrap();
        assert_eq!(report.ended, Ended::Skipped);
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), 1, "nothing else was asked for");
    }

    #[test]
    fn large_notes_are_left_to_the_plugin() {
        let vault = Vault::new("large");
        let (snapshot, mut fake) = world(&[], &[("n1", "a.md", "a"), ("n2", "big.md", "big")]);
        fake.large = vec!["n2".into()];
        let device = device();
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.large_notes, report.given_up), (1, 1, 0));
        assert!(vault.read("big.md").is_none());
        assert_eq!(vault.seed().len(), 1);
    }

    #[test]
    fn oxidians_settings_counted_once_even_when_they_exclude_themselves() {
        // Kills: data.json counted as done but not in the total (done would pass the total).
        let vault = Vault::new("selfexcluded");
        let data = br#"{"sync":{"exclusions":".obsidian/plugins/project-oxidian/data.json"}}"#;
        let (snapshot, fake) = world(&[(OWN_DATA, OWN_DATA, data), ("k", "k.bin", b"kkkk")], &[]);
        let device = device();
        let (report, calls) = run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        assert_eq!((report.files_done, report.files_total), (2, 2));
        assert!(calls.iter().all(|(done, total, bytes, bytes_total)| done <= total && bytes <= bytes_total), "{calls:?}");
    }

    #[test]
    fn a_seed_for_another_device_is_dropped() {
        let vault = Vault::new("otherseed");
        let (snapshot, fake) = world(&[("b", "b.bin", b"abcd")], &[]);
        let device = device();
        run(&snapshot, &fake, &options(&vault.0, &device, &[]));
        let other = DeviceInfo { device_id: "other".into(), ..device.clone() };
        let calls = fake.chunk_calls.load(Ordering::SeqCst);
        let (report, _) = run(&snapshot, &fake, &options(&vault.0, &other, &[]));
        // Another pairing's lines prove nothing for this one: the file there is not setup's (for this pairing) to replace.
        assert_eq!((report.left_in_place, report.files_done), (1, 0));
        assert_eq!(fake.chunk_calls.load(Ordering::SeqCst), calls);
        assert!(vault.seed().is_empty(), "no line from the other pairing survives");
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
