/*
    ──────────────────────────────
             The vault's API
    ──────────────────────────────
    The server calls setup makes to join a vault and download its files before Obsidian opens: the server's
    version, claiming the invite, signing in, the snapshot, chunks and note texts. The same routes and bodies as
    the plugin's client (packages/sync-client/src/api.ts) and the server's router (server/src/http/router.ts).

    → KEY: every call goes through `http::api_agent()`, built here and never passed in, which never follows a
      redirect: a session token or a join code never reaches another address. Each carries `x-oxidian-protocol`.
    → KEY: secrets (the join code, the private key, signatures, the session token) never reach an error, a log line
      or `Debug`: an `ApiError` names a status code and the server's error word, nothing it was sent. Setup's own
      copies of them are wiped when dropped; copies made inside serde, ureq and Windows' TLS are not.
    → KEY: signing in signs `oxidian/session/v1/<vault>/<device>/<at>`, and the server refuses an `at` more than 5
      minutes from its own clock (LIMITS.clockSkewMs). On a 401 setup takes the time from the answer's `Date`
      header and signs once more; the skew it measured is kept for the finish screen (sync needs the clock right).
    → NOTE: `POST notes/texts` is new in server 0.1.33 (design setup-sync.md §10); an older server answers 404.
    → NOTE: `POST chunks/bundle` (round 2) sends up to 32 chunks in one answer, framed (`read_frames`); an older
      server answers 404 (no such route) or 400, and the download falls back to one `GET chunks/<hash>` each.
*/

use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use ureq::Agent;
use zeroize::Zeroizing;

use crate::device_keys::DeviceKeys;

/** The protocol this client speaks (packages/protocol/src/index.ts `PROTOCOL_VERSION`; a test reads it). */
pub const PROTOCOL_VERSION: u32 = 1;

/** The largest chunk a server stores (`LIMITS.chunkMax`; a test reads it). */
pub const CHUNK_MAX: u64 = 16 * 1024 * 1024;

/** How far the server lets a signed time be from its clock (`LIMITS.clockSkewMs`; a test reads it). */
#[cfg(test)]
pub const CLOCK_SKEW_MAX_MS: i64 = 5 * 60_000;

/** A clock further off than this is worth telling the person about: near enough the server's limit to fail soon. */
pub const CLOCK_SKEW_WARN_MS: i64 = 4 * 60_000;

/** Most ids one `notes/texts` request carries (`LIMITS.noteTextsBatch` from round 2 on; a test reads it). */
pub const NOTE_IDS_MAX: usize = 500;

/**
 * Most ids a server before round 2 takes in one `notes/texts` request: it refuses a larger batch as a bad
 * request (400), and setup then asks this many at a time.
 */
pub const NOTE_IDS_OLD: usize = 100;

/** Most chunks one `chunks/bundle` request asks for. */
pub const BUNDLE_HASHES_MAX: usize = 32;

/** Most chunk bytes one `chunks/bundle` answer carries; a chunk past it is answered absent, and asked again. */
pub const BUNDLE_BYTES_MAX: u64 = 16 << 20;

/** A bundle frame's head: the chunk's hash (32 bytes), present or not (1), its length (8, big-endian). */
const FRAME_HEAD: usize = 32 + 1 + 8;

/** The largest snapshot answer setup reads (streamed: never held as text). */
const SNAPSHOT_MAX: u64 = 256 << 20;

/**
 * The largest `notes/texts` answer setup reads. The server sends at most 4 MiB of text per answer
 * (`LIMITS.noteTextsBytes`; base64 makes that about 5.4 MiB) and never a note over 2 MiB (`noteTextsNoteMax`: those
 * are listed in `large`). Past this the answer is `TooLarge`: a server that broke its own budget.
 */
const NOTE_TEXTS_MAX: u64 = 16 << 20;

/** The largest small JSON answer (health, claim, session). */
const SMALL_MAX: u64 = 1 << 20;

/** A session is renewed this long before it expires (as api.ts does). */
const RENEW_BEFORE: Duration = Duration::from_secs(30);

/*
    ──────────────────────────────
              Errors
    ──────────────────────────────
*/

/** Why a call didn't give an answer setup can use. Carries no secret: never what was sent. */
#[derive(Debug)]
pub enum ApiError {
    /** No answer came back (no network, refused, timed out, cut off). The text is the transport's, which names no secret. */
    Network(String),
    /** The server answered `status` (not 2xx). */
    Status {
        /** The HTTP status. */
        status: u16,
        /** The error word its JSON body named (`{"error":"invite-used"}`), when it named one. */
        code: Option<String>,
        /** How long a 429 or 503 asked to wait (`Retry-After`), when it said. */
        retry_after: Option<Duration>,
    },
    /** A 2xx answer setup can't read; the words say which. */
    Malformed(&'static str),
    /** Writing a download where the caller asked failed (the disk, not the server). */
    Sink(std::io::Error),
    /** A 2xx answer longer than setup reads: asking again gets the same. */
    TooLarge,
}

impl ApiError {
    /**
     * @description Whether trying again later may work: no answer, 429 (Cloudflare's limiter: the server has none of
     *   its own) or a 5xx.
     */
    pub fn is_retryable(&self) -> bool {
        match self {
            ApiError::Network(_) => true,
            ApiError::Status { status, .. } => *status == 429 || *status >= 500,
            ApiError::Malformed(_) | ApiError::Sink(_) | ApiError::TooLarge => false,
        }
    }

    /** @description Whether the server answered with this error word (`revoked`, `invite-used`, …). */
    pub fn is_code(&self, word: &str) -> bool {
        matches!(self, ApiError::Status { code: Some(code), .. } if code == word)
    }

    /** @description The status the server answered, if it answered with one. */
    pub fn status(&self) -> Option<u16> {
        match self {
            ApiError::Status { status, .. } => Some(*status),
            _ => None,
        }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::Network(why) => write!(f, "no answer from the server ({why})"),
            ApiError::Status { status, code: Some(code), .. } => write!(f, "the server answered {status} ({code})"),
            ApiError::Status { status, code: None, .. } => write!(f, "the server answered {status}"),
            ApiError::Malformed(what) => write!(f, "the server's answer isn't one setup understands: {what}"),
            ApiError::Sink(e) => write!(f, "couldn't save a download: {e}"),
            ApiError::TooLarge => write!(f, "the server's answer is larger than setup reads"),
        }
    }
}

impl std::error::Error for ApiError {}

/**
 * @description How long to wait before try `attempt` + 1 (0-based): 1 s doubling to 30 s, or longer when the server
 *   asked (`Retry-After`, honoured up to 5 minutes).
 * @example backoff(0, None) = 1 s; backoff(4, None) = 16 s; backoff(9, None) = 30 s
 */
pub fn backoff(attempt: u32, retry_after: Option<Duration>) -> Duration {
    let doubled = Duration::from_secs(1u64 << attempt.min(5)).min(Duration::from_secs(30));
    retry_after.map_or(doubled, |asked| doubled.max(asked.min(Duration::from_secs(300))))
}

/*
    ──────────────────────────────
           Answers' shapes
    ──────────────────────────────
*/

/** Which vault, person and device a pairing is (packages/sync-client/src/ports.ts `DeviceInfo`), in that order. */
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceInfo {
    /** The server's origin, no trailing slash (what `claimInvite` records). */
    pub server: String,
    /** The vault's id on that server. */
    pub vault: String,
    /** The person this device belongs to. */
    #[serde(rename = "personId")]
    pub person_id: String,
    /** This device. */
    #[serde(rename = "deviceId")]
    pub device_id: String,
}

/** What `GET /api/health` says (router.ts). */
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Health {
    /** The server's release, `major.minor.patch` (`SERVER_VERSION`). */
    pub version: String,
    /** The protocol it speaks (`PROTOCOL_VERSION`). */
    pub protocol: u32,
}

/** A file's kind on the server: a note (Yjs text) or a blob (chunks). */
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Note,
    Blob,
    /** A kind this setup doesn't know: left to the plugin. */
    #[serde(other)]
    Other,
}

/** One chunk of a blob (`ChunkRef`). */
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ChunkRef {
    /** SHA-256 of its bytes, lower-case hex. */
    pub hash: String,
    /** Its length in bytes. */
    pub size: u64,
}

/** A file as the snapshot lists it (`FileMeta`; fields setup doesn't read are ignored). */
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub file_id: String,
    /** Its path in the vault, `/`-separated. */
    pub path: String,
    pub kind: FileKind,
    /** Its version; a seed line records it. */
    pub version: u64,
    /** Blob: `contentHash` of its chunks. Note: empty. */
    #[serde(default)]
    pub hash: String,
    /** Blob: its length in bytes. A note's isn't known to the server. */
    #[serde(default)]
    pub size: u64,
    /** Its last change, milliseconds since 1970, as the device that made it saw it. */
    #[serde(default)]
    pub mtime: f64,
    #[serde(default)]
    pub deleted: bool,
    /** Blob: its chunks, in order. */
    #[serde(default)]
    pub chunks: Vec<ChunkRef>,
}

/** Every file the device may see (`GET snapshot`), and the log position it was taken at. */
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Snapshot {
    pub files: Vec<FileMeta>,
    pub head: u64,
}

/** One note's text as `POST notes/texts` sends it. */
#[derive(Clone, PartialEq, Eq)]
pub struct NoteText {
    pub file_id: String,
    /** The note's version when its text was read (in the same call, so they match). */
    pub version: u64,
    /** The text exactly as the plugin writes it to disk: UTF-8, nothing added or changed. */
    pub bytes: Vec<u8>,
}

impl std::fmt::Debug for NoteText {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // A note's text is the person's own; a log line never needs it.
        write!(f, "NoteText({} v{}, {} bytes)", self.file_id, self.version, self.bytes.len())
    }
}

/** A `notes/texts` answer. */
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NoteTexts {
    pub notes: Vec<NoteText>,
    /** Ids the server won't give as notes: gone, deleted, hidden, or not a note. */
    pub missing: Vec<String>,
    /** Ids past the answer's size budget: ask again. */
    pub later: Vec<String>,
    /** Notes over the route's per-note cap (2 MiB of text): never sent here; the plugin syncs them. */
    pub large: Vec<String>,
}

/*
    ──────────────────────────────
         Before signing in
    ──────────────────────────────
*/

/** @description `<server>/api/vaults/<vault>/<rest>` (api.ts `vaultUrl`). */
fn vault_url(server: &str, vault: &str, rest: &str) -> String {
    format!("{}/api/vaults/{vault}/{rest}", server.trim_end_matches('/'))
}

/** @description What a non-2xx answer says: its status, its error word and any `Retry-After`. */
fn refusal(mut response: ureq::http::Response<ureq::Body>) -> ApiError {
    let status = response.status().as_u16();
    let retry_after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| retry_after(v, SystemTime::now()));
    let code = response
        .body_mut()
        .with_config()
        .limit(SMALL_MAX)
        .read_json::<serde_json::Value>()
        .ok()
        .and_then(|body| body.get("error").and_then(|e| e.as_str()).map(str::to_string))
        // Only the plain words the protocol uses: a body never carries anything else into an error.
        .filter(|word| word.len() <= 40 && word.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'));
    ApiError::Status { status, code, retry_after }
}

/** @description A transport failure as an `ApiError` (ureq's words name no secret: headers and bodies aren't in them). */
fn network(e: ureq::Error) -> ApiError {
    ApiError::Network(e.to_string())
}

/**
 * @description Reads a 2xx JSON answer of at most `max` bytes, streamed.
 * @param what - names the answer when it can't be read
 */
fn read_json<T: serde::de::DeserializeOwned>(mut response: ureq::http::Response<ureq::Body>, max: u64, what: &'static str) -> Result<T, ApiError> {
    let mut capped = Capped { inner: response.body_mut().with_config().limit(u64::MAX).reader(), left: max, over: false };
    let parsed = serde_json::from_reader(std::io::BufReader::new(&mut capped));
    if capped.over {
        return Err(ApiError::TooLarge);
    }
    parsed.map_err(|e| if e.is_io() { ApiError::Network(e.to_string()) } else { ApiError::Malformed(what) })
}

/** A reader that ends after `left` bytes and notes whether there was more. */
struct Capped<R> {
    inner: R,
    left: u64,
    /** A byte past the cap was there. */
    over: bool,
}

impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            // One byte more says whether the answer went on.
            let mut probe = [0u8; 1];
            self.over = self.inner.read(&mut probe)? > 0;
            return Ok(0);
        }
        let room = buf.len().min(self.left.min(usize::MAX as u64) as usize);
        let read = self.inner.read(&mut buf[..room])?;
        self.left -= read as u64;
        Ok(read)
    }
}

/**
 * @description The server's version and protocol (`GET /api/health`). Needs no code and no key.
 * @param server - the server's origin
 */
pub fn health(server: &str) -> Result<Health, ApiError> {
    let response = crate::http::api_agent().get(format!("{}/api/health", server.trim_end_matches('/'))).header("accept", "application/json").call().map_err(network)?;
    if !response.status().is_success() {
        return Err(refusal(response));
    }
    read_json(response, SMALL_MAX, "the server's health")
}

/** What claiming an invite sends (`ClaimRequest`). */
pub struct ClaimRequest<'a> {
    /** The join code: a secret until used. */
    pub code: &'a str,
    /** The new person's name (a person code); None for a device code. */
    pub person_name: Option<&'a str>,
    /** This computer's name as the person chose it. */
    pub device_name: &'a str,
    /** `DeviceKeys::public_key`. */
    pub public_key: &'a str,
}

/** How claiming ended. */
#[derive(Debug)]
pub enum Claimed {
    /** The vault took this device: the pairing's ids. */
    Joined(DeviceInfo),
    /** The code was used already (409 `invite-used`): by someone else, or by this key before (server < 0.1.33). */
    InviteUsed,
    /** Any other refusal (a 4xx; a bad request rolls back, so the code isn't used). */
    Refused(ApiError),
    /** No usable answer after every retry: the claim may have landed. */
    NoAnswer(ApiError),
}

/** The claim's body, as JSON (`ClaimRequest`); the code makes it a secret. */
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClaimBody<'a> {
    code: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    person_name: Option<&'a str>,
    device_name: &'a str,
    public_key: &'a str,
}

/** The ids a claim answers with. */
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaimAnswer {
    person_id: String,
    device_id: String,
}

/** Tries a claim makes in all: the first, then after 1, 2, 4, 8 and 16 s (about a minute). */
pub const CLAIM_TRIES: u32 = 6;

/**
 * @description Claims the invite for this device (`POST claim`), with the same key on every try, so a server
 *   0.1.33+ that already took this key answers with the same ids (design §10). No answer, 429 and 5xx are tried
 *   again after `backoff`; anything else ends it at once.
 * @param server - the join target's origin; recorded in the pairing as it is (no trailing slash)
 * @param sleep - waits between tries (`std::thread::sleep` in setup; tests pass a recorder)
 * @returns `NoAnswer` when no try gave the ids. A 2xx whose body can't be read means the claim landed: it is asked
 *   again with the same key (a server 0.1.33+ answers the same ids), and from then on no answer is a refusal or
 *   `InviteUsed` (it is this key that used the code)
 */
pub fn claim(server: &str, vault: &str, request: &ClaimRequest, sleep: &mut dyn FnMut(Duration)) -> Claimed {
    let agent = crate::http::api_agent();
    let body = ClaimBody { code: request.code, person_name: request.person_name, device_name: request.device_name, public_key: request.public_key };
    let body = Zeroizing::new(serde_json::to_vec(&body).expect("strings always serialize"));
    let url = vault_url(server, vault, "claim");
    let mut attempt = 0;
    // A 2xx came back once: the code is used, by this key.
    let mut landed = false;
    loop {
        let answered = agent
            .post(&url)
            .header("x-oxidian-protocol", PROTOCOL_VERSION.to_string())
            .header("content-type", "application/json")
            .header("accept", "application/json")
            .send(&body[..])
            .map_err(network)
            .and_then(|response| if response.status().is_success() { Ok(read_json::<ClaimAnswer>(response, SMALL_MAX, "the claim's answer")) } else { Err(refusal(response)) });
        let error = match answered {
            // The vault took the claim, but its answer didn't arrive whole: asked again, never a refusal.
            Ok(Err(e)) => {
                landed = true;
                e
            }
            Ok(Ok(ids)) => {
                let server = server.trim_end_matches('/').to_string();
                return Claimed::Joined(DeviceInfo { server, vault: vault.to_string(), person_id: ids.person_id, device_id: ids.device_id });
            }
            Err(e) if landed && !e.is_retryable() => return Claimed::NoAnswer(e),
            Err(e) if e.is_code("invite-used") => return Claimed::InviteUsed,
            Err(e) if !e.is_retryable() => return Claimed::Refused(e),
            Err(e) => e,
        };
        attempt += 1;
        if attempt >= CLAIM_TRIES {
            return Claimed::NoAnswer(error);
        }
        let retry_after = match &error {
            ApiError::Status { retry_after, .. } => *retry_after,
            _ => None,
        };
        sleep(backoff(attempt - 1, retry_after));
    }
}

/*
    ──────────────────────────────
             Signed in
    ──────────────────────────────
*/

/** A session token and when to renew it. */
struct Token {
    /** The bearer token: a secret. */
    value: Zeroizing<String>,
    /** Renew from here (`RENEW_BEFORE` before it expires, measured on this computer's monotonic clock). */
    renew_at: Instant,
}

/** What signing in has learned, shared by every worker. */
struct SessionState {
    token: Option<Token>,
    /** Added to this computer's clock to get the server's (from a `Date` header after a 401). */
    offset_ms: i64,
    /** How far this computer's clock was from the server's at the last sign-in, when an answer said. */
    skew_ms: Option<i64>,
}

/** The session answer (router.ts `session`). */
#[derive(Deserialize)]
struct SessionAnswer {
    token: String,
    /** When it expires, on the server's clock. */
    expires: u64,
}

/** The clock signing in reads: milliseconds since 1970 (`SystemTime::now` in setup; tests set it wrong). */
pub type Clock = Box<dyn Fn() -> u64 + Send + Sync>;

/** @description This computer's clock, in milliseconds since 1970. */
pub fn system_clock_ms() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/**
 * A signed-in client for one paired device: renews its session by itself (30 s before it expires) and signs in
 * again once on a 401. Shared by the download's workers (it is `Sync`).
 */
pub struct VaultApi {
    agent: Agent,
    device: DeviceInfo,
    keys: DeviceKeys,
    /** This device's build, reported at sign-in (`SessionRequest.build`): the ready vault's Oxidian version. */
    build: String,
    clock: Clock,
    state: Mutex<SessionState>,
}

impl std::fmt::Debug for VaultApi {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "VaultApi({:?}, <redacted>)", self.device)
    }
}

impl VaultApi {
    /** @param build - the version Oxidian's manifest in the ready vault names */
    #[cfg(test)]
    pub fn new(device: DeviceInfo, keys: DeviceKeys, build: String) -> VaultApi {
        VaultApi::with_clock(device, keys, build, Box::new(system_clock_ms))
    }

    /** `new`, with the clock signing in reads (tests set it wrong to see the `Date` correction). */
    pub fn with_clock(device: DeviceInfo, keys: DeviceKeys, build: String, clock: Clock) -> VaultApi {
        VaultApi { agent: crate::http::api_agent(), device, keys, build, clock, state: Mutex::new(SessionState { token: None, offset_ms: 0, skew_ms: None }) }
    }

    /**
     * @description How far this computer's clock was from the server's at the last sign-in (positive: the server is
     *   ahead), when that was more than `CLOCK_SKEW_WARN_MS`: sync then needs the clock set right.
     */
    pub fn clock_skew_ms(&self) -> Option<i64> {
        self.state.lock().expect("never poisoned: nothing panics holding it").skew_ms.filter(|skew| skew.abs() > CLOCK_SKEW_WARN_MS)
    }

    /** @description The current session token, signing in first when needed. */
    fn token(&self) -> Result<Zeroizing<String>, ApiError> {
        let mut state = self.state.lock().expect("never poisoned: nothing panics holding it");
        if let Some(token) = state.token.as_ref().filter(|token| Instant::now() < token.renew_at) {
            return Ok(token.value.clone());
        }
        state.token = None;
        let first = self.session_request(&mut state);
        let answer = match first {
            // A refused time: the server's own clock is in its Date header; once more at that time.
            Err((ApiError::Status { status: 401, .. }, Some(server_now))) => {
                state.offset_ms = server_now as i64 - (self.clock)() as i64;
                self.session_request(&mut state).map_err(|(e, _)| e)?
            }
            other => other.map_err(|(e, _)| e)?,
        };
        Ok(answer)
    }

    /**
     * @description One `POST session` at this computer's time plus the known offset. Keeps the token on success.
     * @returns the token; or the error and the server's time from its `Date` header, when it sent one
     */
    fn session_request(&self, state: &mut SessionState) -> Result<Zeroizing<String>, (ApiError, Option<u64>)> {
        let at = ((self.clock)() as i64 + state.offset_ms).max(0) as u64;
        let signature = Zeroizing::new(self.keys.session_signature(&self.device.vault, &self.device.device_id, at));
        let body = Zeroizing::new(
            serde_json::to_vec(&serde_json::json!({ "deviceId": self.device.device_id, "at": at, "signature": signature.as_str(), "build": self.build })).expect("serializes"),
        );
        let sent_at = Instant::now();
        let response = self
            .agent
            .post(vault_url(&self.device.server, &self.device.vault, "session"))
            .header("x-oxidian-protocol", PROTOCOL_VERSION.to_string())
            .header("content-type", "application/json")
            .header("accept", "application/json")
            .send(&body[..])
            .map_err(|e| (network(e), None))?;
        let server_now = response.headers().get("date").and_then(|v| v.to_str().ok()).and_then(http_date_ms);
        if let Some(server_now) = server_now {
            // Whole seconds: the Date header has no finer grain, which is far finer than the limit.
            state.skew_ms = Some(server_now as i64 - (self.clock)() as i64);
        }
        if !response.status().is_success() {
            return Err((refusal(response), server_now));
        }
        let answer: SessionAnswer = read_json(response, SMALL_MAX, "the sign-in's answer").map_err(|e| (e, None))?;
        let answer = Zeroizing::new(answer);
        // Its life on the server's clock, measured from the time this device signed.
        let life = Duration::from_millis(answer.expires.saturating_sub(at));
        let renew_at = sent_at + life.saturating_sub(RENEW_BEFORE);
        let value = Zeroizing::new(answer.token.clone());
        state.token = Some(Token { value: value.clone(), renew_at });
        Ok(value)
    }

    /**
     * @description Sends one signed-in request; on a 401 (a session the server no longer takes) signs in again and
     *   sends it once more.
     * @param send - builds and sends the request with the given `authorization` value
     */
    fn authed(&self, send: &dyn Fn(&str) -> Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<ureq::http::Response<ureq::Body>, ApiError> {
        for attempt in 0..2 {
            let token = self.token()?;
            let bearer = Zeroizing::new(format!("Bearer {}", token.as_str()));
            let response = send(&bearer).map_err(network)?;
            if response.status().as_u16() == 401 && attempt == 0 {
                self.state.lock().expect("never poisoned: nothing panics holding it").token = None;
                continue;
            }
            if !response.status().is_success() {
                return Err(refusal(response));
            }
            return Ok(response);
        }
        unreachable!("the second attempt always returns")
    }

    /** @description `<server>/api/vaults/<vault>/<rest>` for this pairing. */
    fn url(&self, rest: &str) -> String {
        vault_url(&self.device.server, &self.device.vault, rest)
    }

    /** @description Every file this device may see, read as it streams in (at most 256 MiB of JSON). */
    pub fn snapshot(&self) -> Result<Snapshot, ApiError> {
        let url = self.url("snapshot");
        let response = self.authed(&|bearer| self.agent.get(&url).header("x-oxidian-protocol", PROTOCOL_VERSION.to_string()).header("authorization", bearer).call())?;
        read_json(response, SNAPSHOT_MAX, "the snapshot")
    }

    /**
     * @description Streams chunk `hash` into `sink` (`GET chunks/<hash>`).
     * @param expected - the chunk's listed size: an answer longer than that is refused as soon as it passes it
     * @returns how many bytes were written (the caller checks size and hash)
     */
    pub fn chunk(&self, hash: &str, expected: u64, sink: &mut dyn Write) -> Result<u64, ApiError> {
        if !is_hash(hash) {
            return Err(ApiError::Malformed("a chunk hash that isn't one"));
        }
        let url = self.url(&format!("chunks/{hash}"));
        let mut response = self.authed(&|bearer| self.agent.get(&url).header("x-oxidian-protocol", PROTOCOL_VERSION.to_string()).header("authorization", bearer).call())?;
        let mut reader = response.body_mut().with_config().limit(CHUNK_MAX + 1).reader();
        let mut buffer = vec![0u8; 64 * 1024];
        let mut written = 0u64;
        loop {
            let read = reader.read(&mut buffer).map_err(|e| ApiError::Network(e.to_string()))?;
            if read == 0 {
                return Ok(written);
            }
            written += read as u64;
            if written > expected.min(CHUNK_MAX) {
                return Err(ApiError::Malformed("a chunk longer than listed"));
            }
            sink.write_all(&buffer[..read]).map_err(ApiError::Sink)?;
        }
    }

    /**
     * @description The texts of up to `NOTE_IDS_MAX` notes as UTF-8 bytes (`POST notes/texts`, server 0.1.33+).
     * @throws 404 from an older server, which has no such route; 400 from a server before round 2 for more than
     *   `NOTE_IDS_OLD` ids
     */
    pub fn note_texts(&self, ids: &[String]) -> Result<NoteTexts, ApiError> {
        assert!(!ids.is_empty() && ids.len() <= NOTE_IDS_MAX, "1 to {NOTE_IDS_MAX} ids a request");
        let body = serde_json::to_vec(&serde_json::json!({ "ids": ids })).expect("serializes");
        let url = self.url("notes/texts");
        let response = self.authed(&|bearer| {
            self.agent
                .post(&url)
                .header("x-oxidian-protocol", PROTOCOL_VERSION.to_string())
                .header("authorization", bearer)
                .header("content-type", "application/json")
                .send(&body[..])
        })?;
        let answer: NoteTextsAnswer = read_json(response, NOTE_TEXTS_MAX, "the note texts")?;
        let mut notes = Vec::with_capacity(answer.notes.len());
        for note in answer.notes {
            let bytes = STANDARD.decode(note.utf8.as_bytes()).map_err(|_| ApiError::Malformed("a note text that isn't base64"))?;
            notes.push(NoteText { file_id: note.file_id, version: note.version, bytes });
        }
        Ok(NoteTexts { notes, missing: answer.missing, later: answer.later, large: answer.large })
    }

    /**
     * @description Up to `BUNDLE_HASHES_MAX` chunks in one answer (`POST chunks/bundle`), each handed to `frames` as
     *   it streams in (`read_frames`): a chunk the server didn't send (missing, not readable here, or past its
     *   16 MiB) comes as absent.
     * @param chunks - the chunks asked for, in order; the answer's frames follow this order
     * @throws 404 or 400 from a server without the route; `Malformed` for an answer that breaks the framing;
     *   `Sink` when `frames` refused bytes (the download is stopping)
     */
    pub fn chunk_bundle(&self, chunks: &[ChunkRef], frames: &mut dyn Frames) -> Result<(), ApiError> {
        assert!(!chunks.is_empty() && chunks.len() <= BUNDLE_HASHES_MAX, "1 to {BUNDLE_HASHES_MAX} chunks a request");
        if !chunks.iter().all(|c| is_hash(&c.hash)) {
            return Err(ApiError::Malformed("a chunk hash that isn't one"));
        }
        let hashes: Vec<&str> = chunks.iter().map(|c| c.hash.as_str()).collect();
        let body = serde_json::to_vec(&serde_json::json!({ "hashes": hashes })).expect("serializes");
        let url = self.url("chunks/bundle");
        let mut response = self.authed(&|bearer| {
            self.agent
                .post(&url)
                .header("x-oxidian-protocol", PROTOCOL_VERSION.to_string())
                .header("authorization", bearer)
                .header("content-type", "application/json")
                .header("accept", "application/octet-stream")
                .send(&body[..])
        })?;
        // The framing caps what is read; this is a second fence for an answer that never ends.
        let most = BUNDLE_BYTES_MAX + (FRAME_HEAD * BUNDLE_HASHES_MAX) as u64 + 1;
        let mut reader = response.body_mut().with_config().limit(most).reader();
        read_frames(&mut reader, chunks, frames)
    }
}

/** @description Whether `hash` is a chunk hash: 64 lower-case hex digits (it goes into a URL or a request as it is). */
fn is_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/*
    ──────────────────────────────
           Chunk bundles
    ──────────────────────────────
    `POST chunks/bundle` answers `application/octet-stream`: one frame per chunk asked (a repeated hash too), in the
    order asked,
    `[32 bytes hash][1 byte: 1 present, 0 absent][8 bytes big-endian length][the chunk's bytes]`. An absent frame
    has length 0: a chunk the device can't read, a missing one, or one past the answer's 16 MiB (the server stops
    at the first that doesn't fit, so it and every later one are absent; they are asked again). Each frame is
    checked against what was asked before a byte of it is passed on.
*/

/** Where a bundle's frames go, as they stream in. */
pub trait Frames {
    /** @description Frame `index` (of the chunks asked) begins; `present` false: the server didn't send it. */
    fn start(&mut self, index: usize, present: bool);
    /**
     * @description Some of frame `index`'s bytes, in order.
     * @throws to stop reading the answer at once (the download is stopping); `read_frames` then answers `Sink`
     */
    fn bytes(&mut self, index: usize, bytes: &[u8]) -> std::io::Result<()>;
    /** @description Frame `index` is complete: every byte its head announced was passed on. */
    fn end(&mut self, index: usize);
}

/**
 * @description Reads a bundle answer: one frame per chunk in `asked`, in that order, each handed to `frames`.
 *   Refused as `Malformed` before any of its bytes are passed on: a frame naming another chunk than the one asked
 *   at its place, a flag other than 0 or 1, an absent frame with a length, a present one whose length isn't its
 *   chunk's listed size, more chunk bytes than `BUNDLE_BYTES_MAX` in all, or anything after the last frame.
 * @returns Ok once every frame was read. On an error, frames before it were already passed on whole; the download
 *   gives them back all the same (presync.rs `give_back`), as the server asks of an answer that broke off.
 * @throws `Network` when the answer stops early (inside a frame or between two), `Sink` when `frames` refused bytes
 */
pub fn read_frames(reader: &mut dyn Read, asked: &[ChunkRef], frames: &mut dyn Frames) -> Result<(), ApiError> {
    let cut = |e: std::io::Error| match e.kind() {
        std::io::ErrorKind::UnexpectedEof => ApiError::Network("the server's answer was cut off".into()),
        _ => ApiError::Network(e.to_string()),
    };
    let mut total = 0u64;
    let mut buffer = vec![0u8; 64 * 1024];
    for (index, chunk) in asked.iter().enumerate() {
        let mut head = [0u8; FRAME_HEAD];
        reader.read_exact(&mut head).map_err(cut)?;
        if hex_of(&head[..32]) != chunk.hash {
            return Err(ApiError::Malformed("a bundle frame for another chunk than the one asked"));
        }
        let length = u64::from_be_bytes(head[33..].try_into().expect("8 bytes"));
        let present = match head[32] {
            0 if length == 0 => false,
            1 => true,
            _ => return Err(ApiError::Malformed("a bundle frame's head isn't one")),
        };
        if present && (length != chunk.size || length > CHUNK_MAX) {
            return Err(ApiError::Malformed("a bundle frame whose length isn't its chunk's"));
        }
        total += length;
        if total > BUNDLE_BYTES_MAX {
            return Err(ApiError::Malformed("a bundle larger than a server sends"));
        }
        frames.start(index, present);
        let mut left = length;
        while left > 0 {
            let room = buffer.len().min(left as usize);
            let read = reader.read(&mut buffer[..room]).map_err(cut)?;
            if read == 0 {
                return Err(ApiError::Network("the server's answer was cut off".into()));
            }
            frames.bytes(index, &buffer[..read]).map_err(ApiError::Sink)?;
            left -= read as u64;
        }
        frames.end(index);
    }
    let mut probe = [0u8; 1];
    match reader.read(&mut probe).map_err(cut)? {
        0 => Ok(()),
        _ => Err(ApiError::Malformed("more after a bundle's last frame")),
    }
}

/** @description Bytes as lower-case hex. */
fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/**
 * @description One bundle frame as a server writes it, for tests: `data` None is an absent frame.
 * @param hash - the chunk's hash as hex (64 digits)
 */
#[cfg(test)]
pub fn frame(hash: &str, data: Option<&[u8]>) -> Vec<u8> {
    let mut out: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&hash[i * 2..i * 2 + 2], 16).expect("hex")).collect();
    out.push(u8::from(data.is_some()));
    out.extend_from_slice(&(data.map_or(0, <[u8]>::len) as u64).to_be_bytes());
    out.extend_from_slice(data.unwrap_or_default());
    out
}

impl zeroize::Zeroize for SessionAnswer {
    fn zeroize(&mut self) {
        self.token.zeroize();
    }
}

/** `notes/texts`'s answer as sent. */
#[derive(Deserialize)]
struct NoteTextsAnswer {
    notes: Vec<NoteTextAnswer>,
    #[serde(default)]
    missing: Vec<String>,
    #[serde(default)]
    later: Vec<String>,
    #[serde(default)]
    large: Vec<String>,
}

/** One note in `notes/texts`'s answer. */
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteTextAnswer {
    file_id: String,
    version: u64,
    /** base64 of the text's UTF-8 bytes. */
    utf8: String,
}

/*
    ──────────────────────────────
             HTTP dates
    ──────────────────────────────
*/

/**
 * @description An HTTP `Date` (IMF-fixdate, RFC 9110 §5.6.7: `Sun, 06 Nov 1994 08:49:37 GMT`) in milliseconds since
 *   1970; None for anything else (the obsolete forms aren't sent by Cloudflare or Bun).
 */
pub fn http_date_ms(text: &str) -> Option<u64> {
    let parts: Vec<&str> = text.split(' ').collect();
    let [_, day, month, year, time, "GMT"] = parts.as_slice() else { return None };
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].iter().position(|m| m == month)? as i64 + 1;
    let (day, year): (i64, i64) = (day.parse().ok()?, year.parse().ok()?);
    let clock: Vec<i64> = time.split(':').map(|n| n.parse().ok()).collect::<Option<_>>()?;
    let [hour, minute, second] = clock.as_slice() else { return None };
    if !(1..=31).contains(&day) || year < 1970 || *hour > 23 || *minute > 59 || *second > 60 {
        return None;
    }
    let seconds = days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second;
    u64::try_from(seconds).ok().map(|s| s * 1000)
}

/** @description Days from 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's `days_from_civil`). */
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/** @description A `Retry-After` value (seconds, or an HTTP date measured from `now`) as a wait. */
fn retry_after(value: &str, now: SystemTime) -> Option<Duration> {
    if let Ok(seconds) = value.trim().parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let at = SystemTime::UNIX_EPOCH + Duration::from_millis(http_date_ms(value.trim())?);
    Some(at.duration_since(now).unwrap_or(Duration::ZERO))
}

/*
    ──────────────────────────────
         A server for tests
    ──────────────────────────────
*/

/** A local HTTP/1.1 server answering from a function, one request per connection (it always closes). */
#[cfg(test)]
pub mod test_server {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /** A request as the test server read it. */
    #[derive(Debug, Clone)]
    pub struct Request {
        pub method: String,
        /** The path and query. */
        pub path: String,
        /** Header names in lower case. */
        pub headers: Vec<(String, String)>,
        pub body: Vec<u8>,
    }

    impl Request {
        /** @description A header's value, by lower-case name. */
        pub fn header(&self, name: &str) -> Option<&str> {
            self.headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
        }

        /** @description The body as JSON. */
        pub fn json(&self) -> serde_json::Value {
            serde_json::from_slice(&self.body).unwrap()
        }
    }

    /** An answer: status, extra headers, body. */
    pub struct Reply {
        pub status: u16,
        pub headers: Vec<(String, String)>,
        pub body: Vec<u8>,
    }

    impl Reply {
        /** @description A JSON answer. */
        pub fn json(status: u16, body: serde_json::Value) -> Reply {
            Reply { status, headers: vec![("content-type".into(), "application/json".into())], body: body.to_string().into_bytes() }
        }

        /** @description Raw bytes. */
        pub fn bytes(status: u16, body: Vec<u8>) -> Reply {
            Reply { status, headers: vec![("content-type".into(), "application/octet-stream".into())], body }
        }

        /** @description Adds a header. */
        pub fn with(mut self, name: &str, value: &str) -> Reply {
            self.headers.push((name.into(), value.into()));
            self
        }
    }

    /** A running server; it stops with the test process. */
    pub struct TestServer {
        /** `http://127.0.0.1:<port>`. */
        pub origin: String,
        /** Every request, in order. */
        pub seen: Arc<Mutex<Vec<Request>>>,
    }

    impl TestServer {
        /** @description Starts a server on a free port that answers every request with `answer`. */
        pub fn start(answer: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> TestServer {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let seen = Arc::new(Mutex::new(Vec::new()));
            let log = seen.clone();
            let answer = Arc::new(answer);
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { continue };
                    let (log, answer) = (log.clone(), answer.clone());
                    std::thread::spawn(move || {
                        let mut reader = BufReader::new(stream.try_clone().unwrap());
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 {
                            return;
                        }
                        let mut words = line.split_whitespace();
                        let (method, path) = (words.next().unwrap_or("").to_string(), words.next().unwrap_or("").to_string());
                        let mut headers = Vec::new();
                        loop {
                            let mut header = String::new();
                            reader.read_line(&mut header).unwrap();
                            let header = header.trim_end();
                            if header.is_empty() {
                                break;
                            }
                            let (name, value) = header.split_once(':').unwrap();
                            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
                        }
                        let length = headers.iter().find(|(n, _)| n == "content-length").map_or(0, |(_, v)| v.parse().unwrap());
                        let mut body = vec![0; length];
                        reader.read_exact(&mut body).unwrap();
                        let request = Request { method, path, headers, body };
                        let reply = answer(&request);
                        log.lock().unwrap().push(request);
                        let mut head = format!("HTTP/1.1 {} X\r\ncontent-length: {}\r\nconnection: close\r\n", reply.status, reply.body.len());
                        for (name, value) in &reply.headers {
                            head.push_str(&format!("{name}: {value}\r\n"));
                        }
                        head.push_str("\r\n");
                        // RECOVER: a client that hung up early (a refused over-long chunk) needs no answer.
                        let _ = stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(&reply.body));
                    });
                }
            });
            TestServer { origin, seen }
        }

        /** @description The requests seen so far whose path starts with `prefix`. */
        pub fn requests(&self, prefix: &str) -> Vec<Request> {
            self.seen.lock().unwrap().iter().filter(|r| r.path.starts_with(prefix)).cloned().collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_server::{Reply, TestServer};
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};

    const VAULT: &str = "family";
    const CODE: &str = "SECRETcode12";

    /** @description A device in the test server's vault. */
    fn device(server: &TestServer) -> DeviceInfo {
        DeviceInfo { server: server.origin.clone(), vault: VAULT.into(), person_id: "p1".into(), device_id: "d1".into() }
    }

    /** @description The `Date` header for `ms` since 1970 (the inverse of `http_date_ms`, for tests). */
    fn http_date(ms: u64) -> String {
        let days = (ms / 86_400_000) as i64;
        let seconds = (ms / 1000) % 86_400;
        // civil_from_days (Howard Hinnant).
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        let names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        format!("Thu, {day:02} {} {year} {:02}:{:02}:{:02} GMT", names[month as usize - 1], seconds / 3600, seconds / 60 % 60, seconds % 60)
    }

    #[test]
    fn http_dates_read_as_the_server_wrote_them() {
        // Expected values from JavaScript's `Date.parse` of the same instants.
        assert_eq!(http_date_ms("Sun, 06 Nov 1994 08:49:37 GMT"), Some(784_111_777_000));
        assert_eq!(http_date_ms("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(http_date_ms("Sat, 13 Dec 2026 10:00:00 GMT"), Some(1_797_156_000_000));
        assert_eq!(http_date_ms("Tue, 29 Feb 2028 23:59:59 GMT"), Some(1_835_481_599_000));
        for bad in ["", "Sun, 06 Nov 1994 08:49:37 UTC", "Sunday, 06-Nov-94 08:49:37 GMT", "Sun, 06 Foo 1994 08:49:37 GMT", "Sun, 32 Nov 1994 08:49:37 GMT"] {
            assert_eq!(http_date_ms(bad), None, "{bad:?}");
        }
        for ms in [0, 784_111_777_000, 1_797_156_000_000, 4_102_444_800_000] {
            assert_eq!(http_date_ms(&http_date(ms)), Some(ms));
        }
    }

    #[test]
    fn backoff_doubles_to_30_seconds_and_honours_the_server() {
        let secs = |attempt, after: Option<u64>| backoff(attempt, after.map(Duration::from_secs)).as_secs();
        assert_eq!((0..7).map(|a| secs(a, None)).collect::<Vec<_>>(), [1, 2, 4, 8, 16, 30, 30]);
        assert_eq!(secs(40, None), 30, "no overflow");
        assert_eq!(secs(0, Some(20)), 20, "Retry-After longer than the doubling wins");
        assert_eq!(secs(4, Some(3)), 16, "never shorter than the doubling");
        assert_eq!(secs(0, Some(100_000)), 300, "capped");
        assert_eq!(retry_after("12", SystemTime::UNIX_EPOCH), Some(Duration::from_secs(12)));
        assert_eq!(retry_after("Thu, 01 Jan 1970 00:01:00 GMT", SystemTime::UNIX_EPOCH), Some(Duration::from_secs(60)));
    }

    /**
     * Copies here of the protocol's numbers (packages/protocol/src): read from the source, so a change there fails
     * here until this side follows.
     */
    #[test]
    fn the_numbers_are_the_protocols() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../packages/protocol/src/");
        let index = std::fs::read_to_string(format!("{root}index.ts")).unwrap();
        assert!(index.contains(&format!("export const PROTOCOL_VERSION = {PROTOCOL_VERSION};")), "PROTOCOL_VERSION");
        let limits = std::fs::read_to_string(format!("{root}limits.ts")).unwrap();
        let line = |key: &str| limits.lines().find(|l| l.trim_start().starts_with(&format!("{key}:"))).unwrap_or_else(|| panic!("{key} is gone")).to_string();
        assert!(line("chunkMax").contains("16 * 1024 * 1024"), "{}", line("chunkMax"));
        assert_eq!(CHUNK_MAX, 16 * 1024 * 1024);
        assert!(line("clockSkewMs").contains("5 * 60_000"), "{}", line("clockSkewMs"));
        assert_eq!(CLOCK_SKEW_MAX_MS, 5 * 60_000);
        // The protocol's batch is NOTE_IDS_MAX; NOTE_IDS_OLD is only what an older server still takes.
        let batch = line("noteTextsBatch").split(':').nth(1).unwrap().trim().trim_end_matches(',').to_string();
        assert_eq!(batch, NOTE_IDS_MAX.to_string(), "noteTextsBatch is {batch}");
        let router = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../server/src/http/router.ts")).unwrap();
        assert!(router.contains("request.headers.get('x-oxidian-protocol')"), "the header's name");
    }

    #[test]
    fn health_reads_the_version_and_needs_nothing_else() {
        let server = TestServer::start(|request| {
            assert_eq!(request.path, "/api/health");
            assert_eq!(request.method, "GET");
            Reply::json(200, serde_json::json!({ "ok": true, "protocol": 1, "version": "0.1.33", "autoUpdate": false }))
        });
        assert_eq!(health(&format!("{}/", server.origin)).unwrap(), Health { version: "0.1.33".into(), protocol: 1 });
        assert!(server.requests("/").iter().all(|r| r.header("authorization").is_none()));

        let old = TestServer::start(|_| Reply::json(404, serde_json::json!({ "error": "not-found" })));
        assert_eq!(health(&old.origin).unwrap_err().status(), Some(404));
        assert!(matches!(health("http://127.0.0.1:1"), Err(ApiError::Network(_))), "nothing listens on port 1");
    }

    #[test]
    fn a_redirect_is_never_followed() {
        // Kills: api_agent following redirects (the bearer token would go to the other address).
        let elsewhere = TestServer::start(|_| Reply::json(200, serde_json::json!({ "files": [], "head": 0 })));
        let target = format!("{}/stolen", elsewhere.origin);
        let server = TestServer::start(move |request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "tok", "expires": system_clock_ms() + 600_000 }));
            }
            Reply::json(302, serde_json::json!({})).with("location", &target)
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[1; 32]), "0.2.1".into());
        assert_eq!(api.snapshot().unwrap_err().status(), Some(302));
        assert!(elsewhere.requests("/").is_empty(), "nothing reached the other address");
    }

    #[test]
    fn a_claim_sends_the_key_and_answers_the_ids() {
        let server = TestServer::start(|request| {
            assert_eq!(request.path, "/api/vaults/family/claim");
            assert_eq!(request.method, "POST");
            assert_eq!(request.header("x-oxidian-protocol"), Some("1"));
            let body = request.json();
            assert_eq!(body, serde_json::json!({ "code": CODE, "deviceName": "Łukasz-PC", "publicKey": "PUB=" }), "no personName for a device code");
            Reply::json(200, serde_json::json!({ "personId": "p1", "deviceId": "d9" }))
        });
        let request = ClaimRequest { code: CODE, person_name: None, device_name: "Łukasz-PC", public_key: "PUB=" };
        let Claimed::Joined(joined) = claim(&format!("{}/", server.origin), VAULT, &request, &mut |_| panic!("no retry")) else {
            panic!("joined")
        };
        assert_eq!(joined, DeviceInfo { server: server.origin.clone(), vault: VAULT.into(), person_id: "p1".into(), device_id: "d9".into() }, "server without its trailing slash");
    }

    #[test]
    fn a_claim_retries_what_may_pass_and_stops_at_what_wont() {
        // (answers in order, expected outcome, waits between tries)
        let cases: [(&[u16], &str, &[u64]); 5] = [
            (&[503, 429, 200], "joined", &[1, 2]),
            (&[409], "used", &[]),
            (&[400], "refused", &[]),
            (&[500, 403], "refused", &[1]),
            (&[502; 6], "no answer", &[1, 2, 4, 8, 16]),
        ];
        for (answers, expected, waits) in cases {
            let answers: Arc<Vec<u16>> = Arc::new(answers.to_vec());
            let calls = Arc::new(AtomicU32::new(0));
            let (served, counted) = (answers.clone(), calls.clone());
            let server = TestServer::start(move |_| {
                let status = served[counted.fetch_add(1, Ordering::SeqCst) as usize];
                match status {
                    200 => Reply::json(200, serde_json::json!({ "personId": "p", "deviceId": "d" })),
                    409 => Reply::json(409, serde_json::json!({ "error": "invite-used" })),
                    status => Reply::json(status, serde_json::json!({ "error": "whatever" })),
                }
            });
            let mut slept = Vec::new();
            let request = ClaimRequest { code: CODE, person_name: Some("Ann"), device_name: "PC", public_key: "PUB=" };
            let outcome = claim(&server.origin, VAULT, &request, &mut |wait| slept.push(wait.as_secs()));
            let got = match &outcome {
                Claimed::Joined(_) => "joined",
                Claimed::InviteUsed => "used",
                Claimed::Refused(_) => "refused",
                Claimed::NoAnswer(_) => "no answer",
            };
            assert_eq!((got, slept.as_slice()), (expected, waits), "{answers:?}");
            assert_eq!(calls.load(Ordering::SeqCst) as usize, answers.len(), "{answers:?}: one request per answer");
            let keys: Vec<_> = server.requests("/").iter().map(|r| r.json()["publicKey"].clone()).collect();
            assert!(keys.iter().all(|k| k == "PUB="), "the same key on every try");
            if let Claimed::Refused(e) | Claimed::NoAnswer(e) = outcome {
                let said = format!("{e} {e:?}");
                assert!(!said.contains(CODE) && !said.contains("PUB="), "no secret in an error: {said}");
            }
        }
    }

    #[test]
    fn a_claim_whose_answer_doesnt_arrive_whole_is_asked_again() {
        // Kills: a 2xx body that can't be read reported as a refusal, or not asked again, or a later 409 read as
        // someone else's use of the code (it was this key's).
        let cut = || Reply::bytes(200, b"{\"personId\":".to_vec()).with("content-type", "application/json");
        let whole = || Reply::json(200, serde_json::json!({ "personId": "p", "deviceId": "d" }));
        let used = || Reply::json(409, serde_json::json!({ "error": "invite-used" }));
        let request = ClaimRequest { code: CODE, person_name: None, device_name: "PC", public_key: "PUB=" };
        type Answer = fn() -> Reply;
        let cases: [(&str, Vec<Answer>, &str, usize); 3] = [("then whole", vec![cut, whole], "joined", 1), ("then 409", vec![cut, used], "no answer", 1), ("always cut", vec![cut; 6], "no answer", 5)];
        for (name, answers, expected, waits) in cases {
            let calls = Arc::new(AtomicU32::new(0));
            let counted = calls.clone();
            let server = TestServer::start(move |_| answers[counted.fetch_add(1, Ordering::SeqCst) as usize]());
            let mut slept = 0;
            let got = match claim(&server.origin, VAULT, &request, &mut |_| slept += 1) {
                Claimed::Joined(_) => "joined",
                Claimed::NoAnswer(_) => "no answer",
                Claimed::InviteUsed => "used",
                Claimed::Refused(_) => "refused",
            };
            assert_eq!((got, slept), (expected, waits), "{name}");
        }
    }

    #[test]
    fn a_wrong_clock_is_corrected_from_the_date_header_once() {
        // The server's clock is the real one; this computer's is 10 minutes slow.
        let server = TestServer::start(|request| {
            let now = system_clock_ms();
            let date = http_date(now);
            if request.path.ends_with("/session") {
                let at = request.json()["at"].as_u64().unwrap();
                if now.abs_diff(at) > CLOCK_SKEW_MAX_MS as u64 {
                    return Reply::json(401, serde_json::json!({ "error": "unauthorized" })).with("date", &date);
                }
                return Reply::json(200, serde_json::json!({ "token": "tok-1", "expires": now + 600_000 })).with("date", &date);
            }
            assert_eq!(request.header("authorization"), Some("Bearer tok-1"));
            Reply::json(200, serde_json::json!({ "files": [], "head": 7 })).with("date", &date)
        });
        let slow: Clock = Box::new(|| system_clock_ms() - 600_000);
        let keys = DeviceKeys::from_seed(&[2; 32]);
        let public = keys.public_key();
        let api = VaultApi::with_clock(device(&server), keys, "0.2.1".into(), slow);
        assert_eq!(api.snapshot().unwrap().head, 7);
        let sessions = server.requests("/api/vaults/family/session");
        assert_eq!(sessions.len(), 2, "signed once more, at the server's time");
        let second = sessions[1].json();
        assert_eq!(second["deviceId"], "d1");
        assert_eq!(second["build"], "0.2.1");
        let at = second["at"].as_u64().unwrap();
        assert!(at.abs_diff(system_clock_ms()) < 5_000, "at the server's time: {at}");
        // The signature is over this device's challenge at that time, in standard base64.
        let signature = second["signature"].as_str().unwrap();
        let verifying = ed25519_dalek::VerifyingKey::from_bytes(&STANDARD.decode(public).unwrap().try_into().unwrap()).unwrap();
        let signature = ed25519_dalek::Signature::from_slice(&STANDARD.decode(signature).unwrap()).unwrap();
        use ed25519_dalek::Verifier;
        assert!(verifying.verify(crate::device_keys::session_challenge(VAULT, "d1", at).as_bytes(), &signature).is_ok());

        let skew = api.clock_skew_ms().expect("10 minutes is worth saying");
        assert!((599_000..=601_000).contains(&skew), "{skew}");
        // Signed in: the next call reuses the session.
        api.snapshot().unwrap();
        assert_eq!(server.requests("/api/vaults/family/session").len(), 2);
    }

    #[test]
    fn an_expired_session_is_renewed_and_a_revoked_device_is_told() {
        let sessions = Arc::new(AtomicU32::new(0));
        let counted = sessions.clone();
        let server = TestServer::start(move |request| {
            if request.path.ends_with("/session") {
                let n = counted.fetch_add(1, Ordering::SeqCst);
                if n == 2 {
                    return Reply::json(403, serde_json::json!({ "error": "revoked", "removed": { "at": 1, "by": "Phone", "byRecovery": false } }));
                }
                return Reply::json(200, serde_json::json!({ "token": format!("tok-{n}"), "expires": system_clock_ms() + 600_000 }));
            }
            // The first token stops working (the server restarted with a new secret).
            if request.header("authorization") == Some("Bearer tok-0") {
                return Reply::json(401, serde_json::json!({ "error": "unauthorized" }));
            }
            Reply::json(200, serde_json::json!({ "files": [], "head": 1 }))
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[3; 32]), "0.2.1".into());
        assert_eq!(api.snapshot().unwrap().head, 1, "a 401 signs in again and sends once more");
        assert_eq!(sessions.load(Ordering::SeqCst), 2);
        api.state.lock().unwrap().token = None;
        let revoked = api.snapshot().unwrap_err();
        assert!(revoked.is_code("revoked") && revoked.status() == Some(403), "{revoked}");
        assert!(api.clock_skew_ms().is_none(), "no Date header, nothing measured");
    }

    #[test]
    fn chunks_stream_and_a_long_one_is_cut_off() {
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let served = data.clone();
        let server = TestServer::start(move |request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            assert!(request.path.starts_with("/api/vaults/family/chunks/"));
            Reply::bytes(200, served.clone())
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[4; 32]), "0.2.1".into());
        let hash = "a".repeat(64);
        let mut sink = Vec::new();
        assert_eq!(api.chunk(&hash, data.len() as u64, &mut sink).unwrap(), data.len() as u64);
        assert_eq!(sink, data);
        assert!(matches!(api.chunk(&hash, 1000, &mut Vec::new()), Err(ApiError::Malformed(_))));
        assert!(matches!(api.chunk("../snapshot", 1, &mut Vec::new()), Err(ApiError::Malformed(_))), "a hash is checked before it goes into a URL");
    }

    #[test]
    fn note_texts_come_as_bytes_and_an_old_server_says_404() {
        let server = TestServer::start(|request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            assert_eq!(request.path, "/api/vaults/family/notes/texts");
            assert_eq!(request.method, "POST");
            assert_eq!(request.json(), serde_json::json!({ "ids": ["n1", "n2", "n3"] }));
            // A BOM, a CR and a lone surrogate's replacement: bytes, not JSON text.
            let utf8 = STANDARD.encode("\u{feff}a\r\n\u{fffd}".as_bytes());
            Reply::json(200, serde_json::json!({ "notes": [{ "fileId": "n1", "version": 4, "utf8": utf8 }], "missing": ["n2"], "later": ["n3"], "large": ["n4"] }))
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[5; 32]), "0.2.1".into());
        let texts = api.note_texts(&["n1".into(), "n2".into(), "n3".into()]).unwrap();
        assert_eq!(texts.notes, [NoteText { file_id: "n1".into(), version: 4, bytes: "\u{feff}a\r\n\u{fffd}".as_bytes().to_vec() }]);
        assert_eq!((texts.missing, texts.later, texts.large), (vec!["n2".to_string()], vec!["n3".to_string()], vec!["n4".to_string()]));
        assert!(!format!("{:?}", texts.notes[0]).contains('a'), "Debug shows no text");

        // One note too large for an answer setup reads: TooLarge, not retried (asking again gets the same).
        let huge = TestServer::start(|request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            let utf8 = STANDARD.encode(vec![b'x'; (NOTE_TEXTS_MAX as usize / 4) * 3 + 3]);
            Reply::json(200, serde_json::json!({ "notes": [{ "fileId": "n1", "version": 1, "utf8": utf8 }], "missing": [], "later": [] }))
        });
        let api = VaultApi::new(device(&huge), DeviceKeys::from_seed(&[5; 32]), "0.2.1".into());
        let error = api.note_texts(&["n1".into()]).unwrap_err();
        assert!(matches!(error, ApiError::TooLarge) && !error.is_retryable(), "{error}");

        let old = TestServer::start(|request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            Reply::json(404, serde_json::json!({ "error": "not-found" }))
        });
        let api = VaultApi::new(device(&old), DeviceKeys::from_seed(&[5; 32]), "0.2.1".into());
        assert_eq!(api.note_texts(&["n1".into()]).unwrap_err().status(), Some(404));
    }

    /** What `read_frames` passed on, as (index, present, bytes, ended). */
    #[derive(Default)]
    struct Recorded(Vec<(usize, bool, Vec<u8>, bool)>);

    impl Frames for Recorded {
        fn start(&mut self, index: usize, present: bool) {
            self.0.push((index, present, Vec::new(), false));
        }

        fn bytes(&mut self, index: usize, bytes: &[u8]) -> std::io::Result<()> {
            let last = self.0.last_mut().unwrap();
            assert_eq!(last.0, index);
            last.2.extend_from_slice(bytes);
            Ok(())
        }

        fn end(&mut self, index: usize) {
            let last = self.0.last_mut().unwrap();
            assert_eq!(last.0, index);
            last.3 = true;
        }
    }

    /** @description A chunk asked for, by its bytes. */
    fn asked(data: &[u8]) -> ChunkRef {
        ChunkRef { hash: crate::presync::sha256_hex(data), size: data.len() as u64 }
    }

    /** @description `read_frames` over `body` for `chunks`: its result and what it passed on. */
    fn frames_of(body: &[u8], chunks: &[ChunkRef]) -> (Result<(), ApiError>, Vec<(usize, bool, Vec<u8>, bool)>) {
        let mut recorded = Recorded::default();
        let result = read_frames(&mut &body[..], chunks, &mut recorded);
        (result, recorded.0)
    }

    #[test]
    fn bundle_frames_are_read_in_order_and_an_absent_one_says_so() {
        let (a, b, c) = (asked(b"alpha"), asked(b""), asked(&[7u8; 100_000]));
        let body = [frame(&a.hash, Some(b"alpha")), frame(&b.hash, None), frame(&c.hash, Some(&[7u8; 100_000]))].concat();
        let (result, seen) = frames_of(&body, &[a.clone(), b.clone(), c.clone()]);
        assert!(result.is_ok(), "{result:?}");
        assert_eq!(seen, [(0, true, b"alpha".to_vec(), true), (1, false, vec![], true), (2, true, vec![7u8; 100_000], true)], "a 100 KB frame arrives whole, in pieces");

        // An empty chunk sent as present: a frame of length 0.
        let body = frame(&b.hash, Some(b""));
        assert_eq!(frames_of(&body, std::slice::from_ref(&b)).1, [(0, true, vec![], true)]);
    }

    #[test]
    fn a_cut_off_bundle_keeps_the_frames_that_came_whole() {
        let (a, c) = (asked(b"alpha"), asked(b"gamma!"));
        let whole = [frame(&a.hash, Some(b"alpha")), frame(&c.hash, Some(b"gamma!"))].concat();
        // Cut inside the second frame's bytes, inside its head, and exactly between the two.
        for (cut, second) in [(whole.len() - 2, Some((1, true, b"gamm".to_vec(), false))), (whole.len() - 6 - 20, None), (whole.len() - 6 - FRAME_HEAD, None)] {
            let (result, seen) = frames_of(&whole[..cut], &[a.clone(), c.clone()]);
            assert!(matches!(&result, Err(e @ ApiError::Network(_)) if e.is_retryable()), "{cut}: {result:?}");
            assert_eq!(seen[0], (0, true, b"alpha".to_vec(), true), "{cut}");
            assert_eq!(seen.get(1).cloned(), second, "{cut}: a frame cut inside never ends");
        }
        assert!(matches!(frames_of(&[], std::slice::from_ref(&a)).0, Err(ApiError::Network(_))), "nothing at all");
    }

    #[test]
    fn a_bundle_that_breaks_its_framing_is_refused_before_its_bytes_pass() {
        let (a, c) = (asked(b"alpha"), asked(b"gamma!"));
        let malformed = |body: &[u8], chunks: &[ChunkRef]| {
            let (result, seen) = frames_of(body, chunks);
            (matches!(result, Err(ApiError::Malformed(_))), seen)
        };
        // Longer than its chunk: refused before a byte of it is passed on.
        let (refused, seen) = malformed(&frame(&a.hash, Some(b"alpha+extra")), std::slice::from_ref(&a));
        assert!(refused && seen.is_empty(), "oversized");
        let (refused, _) = malformed(&frame(&a.hash, Some(b"alph")), std::slice::from_ref(&a));
        assert!(refused, "shorter than its chunk");
        let (refused, seen) = malformed(&[frame(&c.hash, Some(b"gamma!")), frame(&a.hash, Some(b"alpha"))].concat(), &[a.clone(), c.clone()]);
        assert!(refused && seen.is_empty(), "frames out of the order asked");
        let mut flagged = frame(&a.hash, Some(b"alpha"));
        flagged[32] = 2;
        assert!(malformed(&flagged, std::slice::from_ref(&a)).0, "a flag that is neither");
        let mut absent_with_bytes = frame(&a.hash, Some(b"alpha"));
        absent_with_bytes[32] = 0;
        assert!(malformed(&absent_with_bytes, std::slice::from_ref(&a)).0, "absent, yet with a length");
        let (refused, seen) = malformed(&[frame(&a.hash, Some(b"alpha")), b"x".to_vec()].concat(), std::slice::from_ref(&a));
        assert!(refused && seen.len() == 1 && seen[0].3, "something after the last frame (the frame before it stays good)");

        // More than 16 MiB in all: two chunks of 16 MiB each (listed so), the second refused before it starts.
        // (The bytes needn't hash to it: checking a chunk's hash is the caller's.)
        let big = ChunkRef { hash: "ab".repeat(32), size: CHUNK_MAX };
        let head = || {
            let mut head = frame(&big.hash, None);
            head[32] = 1;
            head[33..].copy_from_slice(&CHUNK_MAX.to_be_bytes());
            head
        };
        let mut body = head();
        body.resize(body.len() + CHUNK_MAX as usize, 0);
        body.extend(head());
        let (result, seen) = frames_of(&body, &[big.clone(), big.clone()]);
        assert!(matches!(result, Err(ApiError::Malformed(_))) && seen.len() == 1, "over the answer's cap: {result:?}");
    }

    #[test]
    fn a_bundle_is_asked_with_its_hashes_and_read_as_frames() {
        let (a, b) = (asked(b"alpha"), asked(b"beta"));
        let body = [frame(&a.hash, Some(b"alpha")), frame(&b.hash, None)].concat();
        let server = TestServer::start(move |request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            assert_eq!((request.method.as_str(), request.path.as_str()), ("POST", "/api/vaults/family/chunks/bundle"));
            assert_eq!(request.header("authorization"), Some("Bearer t"));
            Reply::bytes(200, body.clone())
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[7; 32]), "0.2.1".into());
        let mut recorded = Recorded::default();
        api.chunk_bundle(&[a.clone(), b.clone()], &mut recorded).unwrap();
        assert_eq!(recorded.0, [(0, true, b"alpha".to_vec(), true), (1, false, vec![], true)]);
        let sent = server.requests("/api/vaults/family/chunks/bundle");
        assert_eq!(sent[0].json(), serde_json::json!({ "hashes": [a.hash, b.hash] }));

        let bad = ChunkRef { hash: "../snapshot".into(), size: 1 };
        assert!(matches!(api.chunk_bundle(&[bad], &mut Recorded::default()), Err(ApiError::Malformed(_))), "a hash is checked before it is sent");

        // A server without the route: its 404 comes back as it is, for the download to fall back on.
        let old = TestServer::start(|request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            Reply::json(404, serde_json::json!({ "error": "not-found" }))
        });
        let api = VaultApi::new(device(&old), DeviceKeys::from_seed(&[7; 32]), "0.2.1".into());
        assert_eq!(api.chunk_bundle(&[a], &mut Recorded::default()).unwrap_err().status(), Some(404));
    }

    #[test]
    fn the_snapshot_reads_every_field_setup_uses() {
        let server = TestServer::start(|request| {
            if request.path.ends_with("/session") {
                return Reply::json(200, serde_json::json!({ "token": "t", "expires": system_clock_ms() + 600_000 }));
            }
            Reply::json(
                200,
                serde_json::json!({ "head": 42, "files": [
                    { "fileId": "b1", "path": "Pics/a.png", "kind": "blob", "scope": "vault", "owner": "p", "version": 3, "hash": "h", "size": 5, "mtime": 1700000000123u64, "deleted": false, "level": "write", "chunks": [{ "hash": "c", "size": 5 }] },
                    { "fileId": "n1", "path": "a.md", "kind": "note", "scope": "vault", "owner": "p", "version": 9, "hash": "", "size": 0, "mtime": 1.5, "deleted": false, "level": "read" },
                    { "fileId": "x1", "path": "x", "kind": "folder", "version": 1, "deleted": true }
                ]}),
            )
        });
        let api = VaultApi::new(device(&server), DeviceKeys::from_seed(&[6; 32]), "0.2.1".into());
        let snapshot = api.snapshot().unwrap();
        assert_eq!(snapshot.head, 42);
        let [blob, note, other] = snapshot.files.as_slice() else { panic!("three files") };
        assert_eq!((blob.kind, blob.version, blob.size, blob.mtime, blob.chunks.len()), (FileKind::Blob, 3, 5, 1_700_000_000_123.0, 1));
        assert_eq!((note.kind, note.chunks.len(), note.mtime), (FileKind::Note, 0, 1.5));
        assert_eq!((other.kind, other.deleted), (FileKind::Other, true));
    }
}
