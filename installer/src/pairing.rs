/*
    ──────────────────────────────
         The plugin's pairing
    ──────────────────────────────
    What setup stores so the vault's Oxidian starts already paired: the localStorage item the plugin reads with
    `app.loadLocalStorage('oxidian-sync-device')` (plugin/src/features/sync/device-store.ts), as Chromium keeps it.
    plugin_trust.rs writes it, in the same batch as the trust answer.

    → KEY: Obsidian's `loadLocalStorage(t)` reads `localStorage.getItem(appId + "-" + t)` and `JSON.parse`s it
      (app.js, 1.15.1), so the item is `<appId>-oxidian-sync-device` and its value `JSON.stringify(DeviceState)`.
    → KEY: Blink stores a localStorage value with a format byte (cached_storage_area.cc `StorageFormat`): 0x01 and
      Latin-1 bytes when every UTF-16 unit is at most U+00FF, otherwise 0x00 and UTF-16LE. A device name such as
      "Łukasz-PC" makes the whole pairing UTF-16 (`blink_value`).
    → KEY: tests/fixtures/pairing.json (scripts/pairing-fixture.ts) is the plugin's own `JSON.stringify` of a
      `newPairing(...)` state and Blink's bytes for it; `pairing_json` must equal it byte for byte.
    → GOTCHA: the pairing holds the private key: the strings and bytes this file makes of it are wiped when
      dropped (`Zeroizing`). Copies made inside serde_json's escaping are not.
*/

use serde::Serialize;
use zeroize::Zeroizing;

use crate::device_keys::DeviceKeys;
use crate::join_choices::FolderChoice;
use crate::vault_api::DeviceInfo;

/** The plugin's localStorage name for its pairing (device-store.ts `KEY`; a test reads it). */
pub const DEVICE_KEY: &str = "oxidian-sync-device";

/** What this device keeps, as the pairing carries it (`Ports['joinChoices']`, join-file.ts `joinChoicesFor`). */
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JoinChoices {
    /** The folder modes the person chose, in the order chosen. */
    pub folders: Vec<FolderChoice>,
    /** The quiet period chosen, in days; None when nobody chose one. */
    pub quiet_days: Option<u32>,
}

/** `joinChoices` as JSON: `folders` always, `quietDays` when chosen (as `joinChoicesFor` returns it). */
#[derive(Serialize)]
struct ChoicesJson<'a> {
    folders: &'a [FolderChoice],
    #[serde(rename = "quietDays", skip_serializing_if = "Option::is_none")]
    quiet_days: Option<u32>,
}

/**
 * @description The localStorage item's name for a vault: `<appId>-oxidian-sync-device`.
 * @param app_id - the vault's id in obsidian.json (16 hex digits)
 */
pub fn item_name(app_id: &str) -> String {
    format!("{app_id}-{DEVICE_KEY}")
}

/**
 * @description The pairing as the plugin stores it: `JSON.stringify` of `newPairing({ device, keys, deviceName,
 *   joined: true, joinChoices? })` (device-store.ts), with the fields in that order and `store` last.
 * @param device_name - this computer's name as it was claimed
 * @param choices - left out when it holds no folder and no quiet period (as `joinChoicesFor` returns null then)
 */
pub fn pairing_json(device: &DeviceInfo, keys: &DeviceKeys, device_name: &str, choices: &JoinChoices) -> Zeroizing<String> {
    let text = |s: &str| serde_json::to_string(s).expect("a string always serializes");
    let mut json = Zeroizing::new(String::with_capacity(1024));
    json.push_str(r#"{"device":"#);
    json.push_str(&serde_json::to_string(device).expect("serializes"));
    json.push_str(r#","keys":{"publicKey":"#);
    json.push_str(&text(&keys.public_key()));
    json.push_str(r#","privateKey":"#);
    json.push_str(&keys.jwk_json());
    json.push_str(r#"},"deviceName":"#);
    json.push_str(&text(device_name));
    json.push_str(r#","joined":true"#);
    if !choices.folders.is_empty() || choices.quiet_days.is_some() {
        json.push_str(r#","joinChoices":"#);
        json.push_str(&serde_json::to_string(&ChoicesJson { folders: &choices.folders, quiet_days: choices.quiet_days }).expect("serializes"));
    }
    json.push_str(r#","store":"#);
    // ports.ts `localStoreName`: one store per pairing.
    json.push_str(&text(&format!("oxidian-sync/{}/{}/{}", device.vault, device.person_id, device.device_id)));
    json.push('}');
    json
}

/**
 * @description A localStorage value as Blink stores it: 0x01 and Latin-1 when every UTF-16 unit is ≤ U+00FF,
 *   otherwise 0x00 and UTF-16LE (an astral character is its surrogate pair).
 */
pub fn blink_value(text: &str) -> Zeroizing<Vec<u8>> {
    let mut value = Zeroizing::new(Vec::with_capacity(text.len() * 2 + 1));
    if text.chars().all(|c| (c as u32) <= 0xFF) {
        value.push(1);
        value.extend(text.chars().map(|c| c as u8));
    } else {
        value.push(0);
        value.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    }
    value
}

/**
 * @description The text of a value Blink stored (`blink_value`'s inverse).
 * @returns None for a value with no format byte, an unknown one, an odd UTF-16 length or a lone surrogate
 */
#[cfg(test)]
pub fn decode_blink_value(value: &[u8]) -> Option<String> {
    match value.split_first()? {
        (1, latin1) => Some(latin1.iter().map(|&b| b as char).collect()),
        (0, utf16) if utf16.len() % 2 == 0 => String::from_utf16(&utf16.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<_>>()).ok(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::join_choices::Mode;

    /** @description Decodes hex, for fixtures. */
    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    /** @description The fixture's keys (tests/fixtures/device-keys.json). */
    fn fixture_keys() -> DeviceKeys {
        let keys: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/device-keys.json")).unwrap();
        DeviceKeys::from_seed(&hex(keys["seedHex"].as_str().unwrap()).try_into().unwrap())
    }

    /**
     * The plugin's own pairing for two joins (tests/fixtures/pairing.json, written by scripts/pairing-fixture.ts
     * with device-store.ts's `newPairing` and `JSON.stringify`, and Blink's rule for the bytes): one with choices
     * and a name that needs UTF-16, one without. Kills: a field out of order, `joinChoices` written when empty or
     * without `folders`, `quietDays` written when unchosen, a wrong `store`, Latin-1 chosen for a "Ł".
     */
    #[test]
    fn the_pairing_is_the_plugins_byte_for_byte() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/pairing.json")).unwrap();
        let keys = fixture_keys();
        for case in fixture["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let device: DeviceInfo = serde_json::from_value(case["device"].clone()).unwrap();
            let folders = case["folders"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| FolderChoice { path: f["path"].as_str().unwrap().into(), mode: Mode::from_word(f["mode"].as_str().unwrap()).unwrap() })
                .collect();
            let choices = JoinChoices { folders, quiet_days: case["quietDays"].as_u64().map(|d| d as u32) };
            let json = pairing_json(&device, &keys, case["deviceName"].as_str().unwrap(), &choices);
            assert_eq!(json.as_str(), case["json"].as_str().unwrap(), "{name}");
            assert_eq!(blink_value(&json).as_slice(), hex(case["valueHex"].as_str().unwrap()), "{name}");
            assert_eq!(item_name(case["appId"].as_str().unwrap()), case["item"].as_str().unwrap(), "{name}");
        }
    }

    #[test]
    fn blinks_two_formats() {
        assert_eq!(blink_value("true").as_slice(), b"\x01true");
        assert_eq!(blink_value("café ÿ").as_slice(), b"\x01caf\xe9 \xff", "Latin-1 up to U+00FF");
        assert_eq!(blink_value("Ł").as_slice(), [0, 0x41, 0x01]);
        assert_eq!(blink_value("a😀").as_slice(), [0, b'a', 0, 0x3d, 0xd8, 0x00, 0xde], "an emoji as its surrogate pair");
        assert_eq!(blink_value("").as_slice(), [1]);
        for text in ["true", "café ÿ", "Łukasz-PC", "a😀b", ""] {
            assert_eq!(decode_blink_value(&blink_value(text)).as_deref(), Some(text));
        }
        assert_eq!(decode_blink_value(&[]), None);
        assert_eq!(decode_blink_value(&[2, 1]), None);
        assert_eq!(decode_blink_value(&[0, 1]), None, "odd UTF-16");
        assert_eq!(decode_blink_value(&[0, 0x3d, 0xd8]), None, "a lone surrogate");
    }

    #[test]
    fn a_value_chromium_stored_as_utf16_decodes() {
        // The chromium-150 fixture's marker: Obsidian stored "✓ …" itself, so Chromium chose UTF-16 (format byte 0).
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/local-storage-chromium-150/");
        let current = std::fs::read(format!("{dir}CURRENT")).unwrap();
        let manifest = crate::leveldb::read_manifest(&std::fs::read(format!("{dir}{}", crate::leveldb::manifest_name(crate::leveldb::current_manifest(&current).unwrap()))).unwrap()).unwrap();
        let log = std::fs::read(format!("{dir}000003.log")).unwrap();
        let value = crate::leveldb::logged_value(&manifest, &[(3, log.as_slice())], b"_app://obsidian.md\x00\x01oxidian-sandbox-marker").unwrap().unwrap();
        assert_eq!(value[0], 0);
        let text = decode_blink_value(&value).unwrap();
        assert!(text.contains('✓'), "{text:?}");
        assert_eq!(blink_value(&text).as_slice(), value.as_slice(), "Blink's own bytes are what setup would write");
    }

    /** The plugin reads its pairing under this name (device-store.ts); read from the source so a rename fails here. */
    #[test]
    fn the_name_is_the_plugins() {
        let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../plugin/src/features/sync/device-store.ts")).unwrap();
        assert!(source.contains(&format!("const KEY = '{DEVICE_KEY}'")));
    }
}
