/*
    ──────────────────────────────
       Which join link this is for
    ──────────────────────────────
    The program is one file for every invite; the link travels in its download name. In order:
    (a) its own file name, as the server named the download (`Oxidian setup ~https~host~vault~code.exe`);
    (b) the address the browser downloaded it from, kept in the file's `Zone.Identifier` stream;
    (c) the person's own copy of the link, read from the clipboard when they say it's there.

    → NOTE (c) reads the clipboard rather than showing a text box: "copy the link you were sent, then click
      Continue" is one step fewer than copy, paste, Continue. The program only looks at the clipboard after
      that click (window.rs). In unattended mode the link is `OXIDIAN_SETUP_LINK`.
*/

use std::path::Path;

use crate::failure::Result;
use crate::join::{self, JoinTarget};
use crate::ui::Ui;

/** @description The join target for this run, from the file name, the download's origin, or the person. */
pub fn find_join_target(ui: &dyn Ui, exe: &Path) -> Result<JoinTarget> {
    if let Some(target) = exe.file_name().and_then(|n| join::parse_installer_file_name(&n.to_string_lossy())) {
        return Ok(target);
    }
    if let Some(target) = zone_identifier(exe).as_deref().and_then(join::parse_zone_identifier) {
        return Ok(target);
    }
    ask_for_link(ui)
}

/// The `<exe>:Zone.Identifier` stream's text, if the file has one (downloaded files on NTFS do).
fn zone_identifier(exe: &Path) -> Option<String> {
    let mut stream = exe.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let bytes = std::fs::read(stream).ok()?;
    // Browsers write it as ASCII/UTF-8; tolerate a UTF-16 one (with its byte-order mark) all the same.
    if let [0xFF, 0xFE, rest @ ..] = bytes.as_slice() {
        let units: Vec<u16> = rest.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        return Some(String::from_utf16_lossy(&units));
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Asks until the person gives a link (or cancels); unattended, the link comes from `OXIDIAN_SETUP_LINK`.
fn ask_for_link(ui: &dyn Ui) -> Result<JoinTarget> {
    let mut again = false;
    loop {
        if let Some(target) = join::find_join_link(&ui.link_text(again)?) {
            return Ok(target);
        }
        again = true;
    }
}
