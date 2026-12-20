/*
    ──────────────────────────────
       What the person chose
    ──────────────────────────────
    The questions setup asks a newcomer before the long work starts (their name, this computer's name,
    what this device keeps of each folder, at any depth) and how the answers reach the vault: as optional
    fields of the ready vault's `.oxidian/join.json`, which the vault's own Oxidian reads on its first start
    and applies before anything syncs. The contract is `JOIN_FILE` in packages/protocol/src/join.ts
    (`JoinChoices`); the plugin's `joinFileChoices` checks each field on its own and ignores a bad one.

    → KEY: setup asks only when the server's `/folders` answered 200 (or 403 for a device code made for
      someone else's device: names only), because only then will the vault's Oxidian apply the answers
      (join_server.rs, `FolderOffer`). Otherwise join.json stays exactly as the server wrote it.
    → GOTCHA: names are trimmed and counted the way the server does (JavaScript's `trim()`, UTF-16 units,
      1 to `NAME_MAX`), so a name setup writes is never one the server refuses.
*/

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::failure::{Context, Result};

/** The longest person or device name, in UTF-16 code units after trimming (`LIMITS.nameMax`). */
pub const NAME_MAX: usize = 80;
/**
 * Most `folders` choices a join file carries (the plugin drops any past it), and most folders setup is offered
 * (`LIMITS.joinFoldersMax`).
 * → NOTE: the protocol's `joinChoicesMax` (5000) allows more choices in a join file, but a vault whose copy of
 *   Oxidian predates it reads only the first 500, so setup keeps to `joinFoldersMax` for the choices it writes too.
 */
pub const FOLDERS_MAX: usize = 500;
/** The quiet period when nobody chose one, in days (`LIMITS.demandDays`). */
pub const QUIET_DAYS_DEFAULT: u32 = 7;
/** The quiet periods offered, in days, 0 meaning never: the plugin's own settings offer these (`QUIET_DAY_CHOICES`). */
pub const QUIET_DAY_CHOICES: [u32; 7] = [0, 1, 3, 7, 14, 30, 90];
/** The longest quiet period a join file may carry (`LIMITS.demandDaysMax`); `choices` holds answers to it. */
pub const QUIET_DAYS_MAX: u32 = 90;

/** The join file, relative to the vault's folder (`JOIN_FILE`). */
const JOIN_FILE: &str = ".oxidian/join.json";

/** What this computer keeps of a folder (`DeviceMode`). */
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /** Every file, downloaded (the default). */
    Keep,
    /** Placeholders that download when opened ("On demand"). */
    Demand,
    /** Nothing ("Not on this device"). */
    Skip,
}

impl Mode {
    /** Every mode, in the order the choice lists them. */
    pub const ALL: [Mode; 3] = [Mode::Keep, Mode::Demand, Mode::Skip];

    /** @description The choice's words on screen: the plugin's own (`MODE_CHOICES` in its sharing/device-choice.ts). */
    pub fn title(self) -> &'static str {
        match self {
            Mode::Keep => "Keep on this device",
            Mode::Demand => "On demand on this device",
            Mode::Skip => "Don't keep on this device",
        }
    }

    /** @description The mode for a join file's `mode` word, or None. */
    pub fn from_word(word: &str) -> Option<Mode> {
        match word {
            "keep" => Some(Mode::Keep),
            "demand" => Some(Mode::Demand),
            "skip" => Some(Mode::Skip),
            _ => None,
        }
    }
}

/** @description A quiet period's words on screen (the plugin's `quietLabel`). */
pub fn quiet_label(days: u32) -> String {
    match days {
        0 => "Never".into(),
        1 => "After 1 day".into(),
        days => format!("After {days} days"),
    }
}

/** One folder of the vault, at any depth, as the server offered it (`JoinFolder`). */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    /** Its path inside the vault, '/'-separated, exactly as the server sent it: the `path` written back. */
    pub path: String,
    /** Files in it, at any depth, that this person would get. */
    pub files: u64,
    /** Their size in bytes, notes not counted (the server knows no size for them). */
    pub bytes: u64,
    /** Some of its subfolders were left out of the list (the server's 500-folder cap): they follow its choice. */
    pub more: bool,
}

/** One file of the vault as the server offered it (`/folders?files=1`): a choice may name it as it names a folder. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultFile {
    /** Its path inside the vault, '/'-separated, exactly as the server sent it: the `path` written back. */
    pub path: String,
    /** Its size in bytes; 0 for a note (the server knows no size for one). */
    pub size: u64,
}

/** What the server's `/folders` answer offers to choose for: its folders, and its files when it listed them all. */
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Offered {
    pub folders: Vec<Folder>,
    /**
     * Every file the joiner would get; empty from a server that doesn't list files, or when it listed too many
     * (`filesTruncated`): then the choice is per folder only, as before.
     */
    pub files: Vec<VaultFile>,
}

/** What setup asks before the long work, built from the code's kind and the server's `/folders` answer. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Questions {
    /** The vault's name, made dialog-safe. */
    pub vault: String,
    /** A person code: their name is asked, and must be given to go on. */
    pub ask_person: bool,
    /** The device name offered at first: this computer's name. */
    pub device_name: String,
    /** The folders to choose for; empty: no folder question. */
    pub folders: Vec<Folder>,
    /** The files to choose for, shown under their folders (`Offered::files`). */
    pub files: Vec<VaultFile>,
}

/** The answers, as the person gave them (`choices` checks and shapes them). */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answers {
    pub person_name: Option<String>,
    pub device_name: Option<String>,
    /** The person's own choices only (an untouched folder is kept), parents before children (`FolderTree::choices`). */
    pub folders: Vec<FolderChoice>,
    pub quiet_days: u32,
}

/**
 * One `folders` entry of a join file. Despite the name, `path` may be a file's: the plugin's `settingFor` takes a
 * file's own entry before any folder's, and so does `presync::mode_for`.
 */
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FolderChoice {
    pub path: String,
    pub mode: Mode,
}

/** The optional join file fields setup writes (`JoinChoices`); a None or empty field isn't written. */
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Choices {
    pub person_name: Option<String>,
    pub device_name: Option<String>,
    pub folders: Vec<FolderChoice>,
    pub quiet_days: Option<u32>,
}

/**
 * @description A person's or device's name as the server takes it: trimmed as JavaScript trims, then 1 to
 *   `NAME_MAX` UTF-16 units; None when nothing is left or it is longer.
 */
pub fn clean_name(text: &str) -> Option<String> {
    let trimmed = crate::join::js_trim(text);
    let units = trimmed.encode_utf16().count();
    (1..=NAME_MAX).contains(&units).then(|| trimmed.to_string())
}

/**
 * @description The questions to ask, or None when setup asks nothing (the server didn't offer the step).
 * @param person - a person code (else a device code: no person name is asked)
 * @param offered - None: no step at all; Some with no folders and no files: names only
 * @param computer - this computer's name, offered as the device name when it is a usable name
 */
pub fn questions(vault: &str, person: bool, offered: Option<Offered>, computer: &str) -> Option<Questions> {
    let Offered { folders, files } = offered?;
    Some(Questions { vault: vault.to_string(), ask_person: person, device_name: clean_name(computer).unwrap_or_default(), folders, files })
}

/**
 * @description The join file fields for `answers`: a person name only for a person code, the choices the person
 *   made for folders and files they were asked about (each once, in their order), the quiet period only when
 *   something is on demand. A name that isn't usable is left out (the plugin then asks, or uses the computer's
 *   name).
 */
pub fn choices(questions: &Questions, answers: &Answers) -> Choices {
    let person_name = if questions.ask_person { answers.person_name.as_deref().and_then(clean_name) } else { None };
    let offered: std::collections::HashSet<&str> = questions.folders.iter().map(|f| f.path.as_str()).chain(questions.files.iter().map(|f| f.path.as_str())).collect();
    let mut seen = std::collections::HashSet::new();
    // → NOTE: at most `FOLDERS_MAX`, the most the plugin reads from a join file. Only exceptions are written
    //   (`FolderTree::choose` drops a choice its folder already makes), so a person meets the cap only by choosing
    //   500 rows one by one; past it, the rest follow their folders.
    let folders: Vec<FolderChoice> = answers
        .folders
        .iter()
        .filter(|choice| offered.contains(choice.path.as_str()) && seen.insert(choice.path.to_lowercase()))
        .take(FOLDERS_MAX)
        .cloned()
        .collect();
    let on_demand = folders.iter().any(|folder| folder.mode == Mode::Demand);
    Choices {
        person_name,
        device_name: answers.device_name.as_deref().and_then(clean_name),
        folders,
        quiet_days: on_demand.then_some(answers.quiet_days.min(QUIET_DAYS_MAX)),
    }
}

/**
 * @description `join_json` (the server's join file) with `choices` added after its own fields, written as the
 *   server writes it (`JSON.stringify(…, null, '\t')`). The server's fields are kept as they are.
 * @throws when `join_json` isn't a JSON object
 */
pub fn with_choices(join_json: &str, choices: &Choices) -> Result<String> {
    let mut file: Map<String, Value> = serde_json::from_str(join_json).context("The vault's join file isn't one setup can read.")?;
    let mut put = |key: &str, value: Value| {
        file.insert(key.to_string(), value);
    };
    if let Some(name) = choices.person_name.as_deref().and_then(clean_name) {
        put("personName", Value::String(name));
    }
    if let Some(name) = choices.device_name.as_deref().and_then(clean_name) {
        put("deviceName", Value::String(name));
    }
    if !choices.folders.is_empty() {
        put("folders", serde_json::to_value(&choices.folders).expect("plain data"));
    }
    if let Some(days) = choices.quiet_days {
        put("quietDays", Value::from(days));
    }
    let mut text = Vec::new();
    let mut writer = serde_json::Serializer::with_formatter(&mut text, serde_json::ser::PrettyFormatter::with_indent(b"\t"));
    serde::Serialize::serialize(&file, &mut writer).expect("a map of JSON values");
    Ok(String::from_utf8(text).expect("serde_json writes UTF-8"))
}

/**
 * @description Adds `choices` to the join file of the vault unpacked in `vault`. The new file is written beside
 *   it and then moved over it, so a failure leaves the server's file whole (Oxidian then joins without the
 *   answers, and asks the name itself).
 * @throws when the vault has no join file, it can't be read, or the new one can't be written or moved in
 */
pub fn write_choices(vault: &Path, choices: &Choices) -> Result<()> {
    let file = vault.join(JOIN_FILE);
    let text = std::fs::read_to_string(&file).context(format!("Couldn't read {}.", file.display()))?;
    let updated = with_choices(&text, choices)?;
    let next = file.with_extension("json.new");
    std::fs::write(&next, updated).and_then(|()| std::fs::rename(&next, &file)).inspect_err(|_| {
        // RECOVER: the half-written copy only; the error below says what failed.
        let _ = std::fs::remove_file(&next);
    }).context(format!("Couldn't write {}.", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVER_FILE: &str = "{\n\t\"server\": \"https://sync.example.com\",\n\t\"vault\": \"family\",\n\t\"code\": \"AbCd1234efGH\",\n\t\"vaultName\": \"Family\"\n}";

    fn folder(path: &str) -> Folder {
        Folder { path: path.into(), files: 2, bytes: 0, more: false }
    }

    fn chose(path: &str, mode: Mode) -> FolderChoice {
        FolderChoice { path: path.into(), mode }
    }

    #[test]
    fn every_choice_is_added_after_the_servers_fields_as_the_server_writes_json() {
        let choices = Choices {
            person_name: Some("  Basia ".into()),
            device_name: Some("BASIA-LAPTOP".into()),
            folders: vec![FolderChoice { path: "Archive".into(), mode: Mode::Skip }, FolderChoice { path: "Library".into(), mode: Mode::Demand }, FolderChoice { path: "Notes".into(), mode: Mode::Keep }],
            quiet_days: Some(7),
        };
        assert_eq!(
            with_choices(SERVER_FILE, &choices).unwrap(),
            "{\n\t\"server\": \"https://sync.example.com\",\n\t\"vault\": \"family\",\n\t\"code\": \"AbCd1234efGH\",\n\t\"vaultName\": \"Family\",\n\t\"personName\": \"Basia\",\n\t\"deviceName\": \"BASIA-LAPTOP\",\n\t\"folders\": [\n\t\t{\n\t\t\t\"path\": \"Archive\",\n\t\t\t\"mode\": \"skip\"\n\t\t},\n\t\t{\n\t\t\t\"path\": \"Library\",\n\t\t\t\"mode\": \"demand\"\n\t\t},\n\t\t{\n\t\t\t\"path\": \"Notes\",\n\t\t\t\"mode\": \"keep\"\n\t\t}\n\t],\n\t\"quietDays\": 7\n}"
        );
    }

    #[test]
    fn no_choices_leave_the_file_as_the_server_wrote_it() {
        assert_eq!(with_choices(SERVER_FILE, &Choices::default()).unwrap(), SERVER_FILE);
        assert!(with_choices("[1]", &Choices::default()).is_err(), "not an object");
    }

    #[test]
    fn a_name_is_trimmed_and_counted_as_the_server_does() {
        assert_eq!(clean_name(" \u{3000}Basia\u{FEFF} "), Some("Basia".into()), "JavaScript's trim() whitespace, not only ASCII");
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name(&"a".repeat(80)), Some("a".repeat(80)));
        assert_eq!(clean_name(&"a".repeat(81)), None);
        // 40 emoji are 80 UTF-16 units; 41 are 82.
        assert!(clean_name(&"😀".repeat(40)).is_some());
        assert_eq!(clean_name(&"😀".repeat(41)), None, "counted in UTF-16 units, as the server counts");
    }

    #[test]
    fn choices_carry_only_what_was_asked() {
        let asked = Questions { vault: "Family".into(), ask_person: true, device_name: "PC".into(), folders: vec![folder("Archive"), folder("Archive/2024"), folder("Library")], files: vec![] };
        let answers = Answers { person_name: Some(" Basia ".into()), device_name: Some("".into()), folders: vec![chose("Archive", Mode::Skip), chose("Archive/2024", Mode::Keep)], quiet_days: 3 };
        let chosen = choices(&asked, &answers);
        assert_eq!(chosen.person_name.as_deref(), Some("Basia"));
        assert_eq!(chosen.device_name, None, "an emptied device name: the plugin uses the computer's name");
        assert_eq!(chosen.folders, answers.folders, "the person's own choices, a subfolder's under its parent's kept; Library untouched");
        assert_eq!(chosen.quiet_days, None, "nothing on demand: no quiet period");

        let odd = Answers { folders: vec![chose("Elsewhere", Mode::Skip), chose("Library", Mode::Skip), chose("Library", Mode::Keep)], ..answers.clone() };
        assert_eq!(choices(&asked, &odd).folders, [chose("Library", Mode::Skip)], "only folders that were offered, each once (the first)");

        let on_demand = choices(&asked, &Answers { folders: vec![chose("Library", Mode::Demand)], quiet_days: 0, ..answers.clone() });
        assert_eq!(on_demand.quiet_days, Some(0), "0 (never) is a choice");
        let too_long = choices(&asked, &Answers { folders: vec![chose("Archive/2024", Mode::Demand)], quiet_days: 400, ..answers.clone() });
        assert_eq!(too_long.quiet_days, Some(QUIET_DAYS_MAX), "held to what the plugin takes");

        let device = Questions { ask_person: false, ..asked.clone() };
        assert_eq!(choices(&device, &answers).person_name, None, "a device code joins as its person: no name is written");
    }

    #[test]
    fn a_file_the_server_listed_is_a_choice_like_a_folder() {
        // Kills: `choices` checking choices against the folders alone (a file's choice silently dropped).
        let file = |path: &str| VaultFile { path: path.into(), size: 10 };
        let asked = Questions { vault: "Family".into(), ask_person: false, device_name: "PC".into(), folders: vec![folder("Videos")], files: vec![file("Videos/big.mp4"), file("top.md")] };
        let answers = Answers {
            person_name: None,
            device_name: None,
            folders: vec![chose("Videos", Mode::Skip), chose("Videos/big.mp4", Mode::Demand), chose("top.md", Mode::Skip), chose("Videos/other.mp4", Mode::Keep)],
            quiet_days: 3,
        };
        let chosen = choices(&asked, &answers);
        assert_eq!(chosen.folders, answers.folders[..3], "the folder, then the files it was asked about; a file never offered is dropped");
        assert_eq!(chosen.quiet_days, Some(3), "a file on demand asks for the quiet period too");
        let file_json = with_choices(SERVER_FILE, &chosen).unwrap();
        assert!(file_json.contains("\"path\": \"Videos/big.mp4\",\n\t\t\t\"mode\": \"demand\""), "written as a folder's entry is: {file_json}");
    }

    #[test]
    fn the_step_is_asked_only_when_the_server_offered_it() {
        assert_eq!(questions("Family", true, None, "PC"), None);
        let names_only = questions("Family", false, Some(Offered::default()), "BASIA-PC").unwrap();
        assert!(names_only.folders.is_empty() && !names_only.ask_person);
        assert_eq!(names_only.device_name, "BASIA-PC");
        assert_eq!(questions("Family", true, Some(Offered::default()), " ").unwrap().device_name, "", "no usable computer name: an empty field");
    }

    #[test]
    fn a_vault_without_a_join_file_is_an_error_and_one_with_it_gets_the_choices() {
        let dir = std::env::temp_dir().join(format!("oxidian-setup-choices-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".oxidian")).unwrap();
        let choices = Choices { person_name: Some("Basia".into()), ..Choices::default() };
        assert!(write_choices(&dir.join("none"), &choices).is_err());
        std::fs::write(dir.join(".oxidian").join("join.json"), SERVER_FILE).unwrap();
        write_choices(&dir, &choices).unwrap();
        assert!(!dir.join(".oxidian").join("join.json.new").exists(), "the new file was moved in");
        let written: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(".oxidian").join("join.json")).unwrap()).unwrap();
        assert_eq!(written["personName"], "Basia");
        assert_eq!(written["code"], "AbCd1234efGH");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_words_match_the_plugins() {
        assert_eq!(QUIET_DAY_CHOICES.map(quiet_label)[..4], ["Never", "After 1 day", "After 3 days", "After 7 days"]);
        assert!(QUIET_DAY_CHOICES.contains(&QUIET_DAYS_DEFAULT));
        assert_eq!(Mode::ALL.map(|m| serde_json::to_value(m).unwrap()), ["keep", "demand", "skip"].map(Value::from));
        assert_eq!(Mode::from_word("demand"), Some(Mode::Demand));
        assert_eq!(Mode::from_word("Keep"), None);

        // The plugin's own words for the modes, read from its source so a change there fails here.
        let plugin = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../plugin/src/features/sync/sharing/device-choice.ts")).unwrap();
        for mode in Mode::ALL {
            let word = serde_json::to_value(mode).unwrap();
            let line = format!("{{ mode: {}, title: {}", serde_json::to_string(&word).unwrap().replace('"', "'"), serde_json::to_string(mode.title()).unwrap());
            let line = if mode == Mode::Skip { line } else { line.replace('"', "'") };
            assert!(plugin.contains(&line), "{line} isn't in the plugin's MODE_CHOICES");
        }
    }

    /**
     * @description The limits here are copies of the protocol's (`packages/protocol/src/limits.ts`), which the plugin
     *   reads join.json with; a copy that drifts writes answers the plugin then ignores. Read from the source so a
     *   change there fails here until this side follows.
     */
    #[test]
    fn the_limits_are_the_protocols() {
        let limits = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/limits.ts")).unwrap();
        let value = |key: &str| -> u64 {
            let line = limits.lines().find(|l| l.trim_start().starts_with(&format!("{key}:"))).unwrap_or_else(|| panic!("{key} is gone from limits.ts"));
            line.split(':').nth(1).unwrap().trim().trim_end_matches(',').replace('_', "").parse().unwrap()
        };
        assert_eq!(NAME_MAX as u64, value("nameMax"));
        assert_eq!(FOLDERS_MAX as u64, value("joinFoldersMax"));
        assert_eq!(QUIET_DAYS_DEFAULT as u64, value("demandDays"));
        assert_eq!(QUIET_DAYS_MAX as u64, value("demandDaysMax"));
        assert!(QUIET_DAY_CHOICES.iter().all(|&days| days as u64 <= value("demandDaysMax")));

        let types = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/types.ts")).unwrap();
        let modes = types.lines().find(|l| l.contains("DEVICE_MODES =")).expect("DEVICE_MODES is gone from types.ts");
        for mode in Mode::ALL {
            let word = serde_json::to_value(mode).unwrap();
            assert!(modes.contains(&format!("'{}'", word.as_str().unwrap())), "{word} isn't one of the protocol's modes");
        }
    }
}
