/*
    ──────────────────────────────
       Which join link this is for
    ──────────────────────────────
    The program is one file for every invite; the link travels in its download name. In order:
    (a) its own file name, as the server named the download (`Oxidian setup ~https~host~vault~code.exe`);
    (b) the address the browser downloaded it from, kept in the file's `Zone.Identifier` stream;
    (c) the person's own copy of the link, read from the clipboard when they say it's there.

    → NOTE (c) reads the clipboard rather than showing a text box: Windows has no ready-made input dialog,
      and "copy the link you were sent, then click OK" is one step fewer than copy, paste, OK. The program
      only looks at the clipboard after that click. In unattended mode the link is `OXIDIAN_SETUP_LINK`.
*/

use std::path::Path;

use crate::failure::{Failure, Result};
use crate::join::{self, JoinTarget};
use crate::ui::Ui;

/** @description The join target for this run, from the file name, the download's origin, or the person. */
pub fn find_join_target(ui: &Ui, exe: &Path) -> Result<JoinTarget> {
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

fn ask_for_link(ui: &Ui) -> Result<JoinTarget> {
    if ui.unattended {
        let link = std::env::var("OXIDIAN_SETUP_LINK").unwrap_or_default();
        return join::find_join_link(&link).ok_or_else(|| crate::failure::fail("No join link: this file was renamed, and OXIDIAN_SETUP_LINK holds none."));
    }
    let mut prompt = "This setup program doesn't know which vault to join: its file was renamed.\n\n\
        Copy the join link you were sent (it looks like https://…/join/…), then click OK."
        .to_string();
    loop {
        if !ui.confirm(&prompt) {
            return Err(Failure::Cancelled);
        }
        if let Some(target) = crate::win::clipboard_text().as_deref().and_then(join::find_join_link) {
            return Ok(target);
        }
        prompt = "The clipboard doesn't hold a join link.\n\nCopy the whole link you were sent (it looks like https://…/join/…), then click OK.".into();
    }
}
