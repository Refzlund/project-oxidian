/*
    ──────────────────────────────
         The vault's own server
    ──────────────────────────────
    The two requests setup makes to the server a join link points at (server/src/http/router.ts →
    joinRoute): what the code is for, and the ready vault.

    → KEY: neither uses the code up. Only the plugin's POST to `claim`, on Obsidian's first start, does.
*/

use serde::Deserialize;
use ureq::Agent;

use crate::failure::{Result, fail};
use crate::http::{self, Downloaded, JsonReply};
use crate::join::JoinTarget;

/** What a join code is for (`JoinInfo` in packages/protocol/src/types.ts). */
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinInfo {
    /** "person" (a new person joins) or "device" (a new device of an existing person). */
    pub kind: String,
    /** The person a device joins as; absent for a new person. */
    pub person_name: Option<String>,
    /** Who made the link. */
    pub by: String,
    /** The vault's name on the inviting device: the new vault folder's suggested name. */
    pub vault_name: String,
}

/** What the server said about a code. */
pub enum CodeState {
    Usable(JoinInfo),
    /** Used, expired, cancelled, or never existed (the server answers all of them alike, 409). */
    Unusable,
}

/** The ready vault is a few MB of plugin code; anything far larger is not what setup asked for. */
const MAX_VAULT_ZIP: u64 = 64 << 20;

/** @description `GET <server>/join/<vault>/<code>/info`. */
pub fn code_state(agent: &Agent, target: &JoinTarget) -> Result<CodeState> {
    let what = format!("the vault's server ({})", target.server);
    match http::get_json::<JoinInfo>(agent, &format!("{}/info", target.page_url()), &what)? {
        JsonReply::Ok(info) => Ok(CodeState::Usable(info)),
        JsonReply::Status(409 | 404) => Ok(CodeState::Unusable),
        JsonReply::Status(status) => Err(fail(format!("The vault's server ({}) answered {status}. Try again in a little while.", target.server))),
    }
}

/**
 * @description `GET <server>/join/<vault>/<code>/vault.zip`: the ready vault's bytes.
 * @param by - who made the link, named in the "no plugin files yet" message
 */
pub fn ready_vault(agent: &Agent, target: &JoinTarget, by: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    match http::download(agent, &format!("{}/vault.zip", target.page_url()), "the vault", &mut bytes, MAX_VAULT_ZIP, |_, _| true)? {
        Downloaded::Bytes(_) => Ok(bytes),
        // The server answers 404 both for a code used up since `info` and for a vault without Oxidian's files.
        Downloaded::Status(404) => Err(fail(format!(
            "The vault isn't ready to hand out: either this link was used in the meantime, or the vault doesn't have Oxidian's own files yet.\n\nAsk {by} to open the vault in Obsidian once, with Oxidian's sync on, and to send a new link if this one no longer works."
        ))),
        Downloaded::Status(status) => Err(fail(format!("Couldn't download the vault: its server answered {status}. Try again in a little while."))),
    }
}
