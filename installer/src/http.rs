/*
    ──────────────────────────────
                HTTP
    ──────────────────────────────
    One blocking HTTPS client (ureq over Windows' own TLS and certificate store) and the two ways setup
    uses it: read a JSON answer, and stream a download to a sink with a size cap and progress.

    → NOTE: no Windows proxy settings (WinINet) are read; a proxy given in HTTPS_PROXY/ALL_PROXY is.
*/

use std::io::{Read, Write};
use std::time::Duration;

use serde::de::DeserializeOwned;
use ureq::Agent;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

use crate::failure::{Context, Failure, Result, fail};

/** A shared client: setup makes a handful of requests, one at a time. */
pub fn agent() -> Agent {
    configured(10)
}

/**
 * @description The client for a vault's API (src/vault_api.rs): the same TLS and timeouts as `agent`, but it never
 *   follows a redirect, so a request carrying a session token or a join code never reaches another address.
 *   A 3xx answer comes back as it is.
 */
// → NOTE: main.rs's flow doesn't call it yet (the wiring is its own piece, see main.rs's module list).
#[allow(dead_code)]
pub fn api_agent() -> Agent {
    configured(0)
}

/** @description A client with Windows' TLS and certificate store and setup's timeouts, following up to `redirects`. */
fn configured(redirects: u32) -> Agent {
    let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
    Agent::config_builder()
        .tls_config(tls)
        .max_redirects(redirects)
        .http_status_as_error(false)
        .user_agent(concat!("oxidian-setup/", env!("CARGO_PKG_VERSION")))
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .timeout_recv_body(None)
        .timeout_per_read(Some(Duration::from_secs(60)))
        .build()
        .into()
}

/** A JSON answer, or the status code when the server answered with something else. */
pub enum JsonReply<T> {
    Ok(T),
    Status(u16),
}

/**
 * @description GETs `url` and reads a JSON body (at most 1 MB) when the status is 2xx.
 * @param what - names the request in an error, e.g. "Obsidian's release list"
 */
pub fn get_json<T: DeserializeOwned>(agent: &Agent, url: &str, what: &str) -> Result<JsonReply<T>> {
    let mut response = agent.get(url).header("accept", "application/json").call().context(format!("Couldn't reach {what}. Check the internet connection."))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Ok(JsonReply::Status(status));
    }
    let value = response.body_mut().with_config().limit(1 << 20).read_json::<T>().context(format!("{what} sent an answer setup doesn't understand."))?;
    Ok(JsonReply::Ok(value))
}

/**
 * @description GETs `url` as JSON and returns its status and body (at most 1 MB) whatever the status: for a
 *   server whose refusals say why in their body (`{"error":"…"}`).
 * @param what - names the request in an error
 * @throws when the server can't be reached or its body can't be read
 */
pub fn get_text(agent: &Agent, url: &str, what: &str) -> Result<(u16, String)> {
    let mut response = agent.get(url).header("accept", "application/json").call().context(format!("Couldn't reach {what}. Check the internet connection."))?;
    let status = response.status().as_u16();
    let body = response.body_mut().with_config().limit(1 << 20).read_to_string().context(format!("Couldn't read {what}'s answer."))?;
    Ok((status, body))
}

/** How a download ended, when it didn't fail. */
pub enum Downloaded {
    /** Everything arrived: this many bytes. */
    Bytes(u64),
    /** The server answered this (non-2xx) status instead. */
    Status(u16),
}

/**
 * @description Streams `url` into `sink`, refusing more than `max_bytes`.
 * @param on_progress - called with (bytes so far, total when known); returning false stops the download
 *   (the result is then `Failure::Cancelled`)
 * @returns the number of bytes written, or the status code of an answer that wasn't 2xx (nothing is written)
 */
pub fn download(agent: &Agent, url: &str, what: &str, sink: &mut impl Write, max_bytes: u64, mut on_progress: impl FnMut(u64, Option<u64>) -> bool) -> Result<Downloaded> {
    let unreachable = format!("Couldn't download {what}. Check the internet connection.");
    let mut response = agent.get(url).call().context(unreachable.clone())?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Ok(Downloaded::Status(status));
    }
    let total = response.body().content_length();
    if total.is_some_and(|t| t > max_bytes) {
        return Err(fail(format!("{what} is larger than setup expects ({} MB).", total.unwrap_or(0) >> 20)));
    }

    let mut reader = response.body_mut().with_config().limit(max_bytes).reader();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut written = 0u64;
    loop {
        let read = reader.read(&mut buffer).context(unreachable.clone())?;
        if read == 0 {
            return Ok(Downloaded::Bytes(written));
        }
        sink.write_all(&buffer[..read]).context(format!("Couldn't save {what} on this computer."))?;
        written += read as u64;
        if !on_progress(written, total) {
            return Err(Failure::Cancelled);
        }
    }
}
