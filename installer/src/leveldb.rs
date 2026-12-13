/*
    ──────────────────────────────
           LevelDB, on disk
    ──────────────────────────────
    The parts of LevelDB's file format setup needs to add one value to a database whose owner is closed
    (Chromium's localStorage, see plugin_trust.rs): the LOG format (32 KiB blocks of checksummed records),
    the WRITE BATCH inside each log record, the MANIFEST's version edits (which logs are live, the last
    sequence number used), and the files a new database starts with. Tables (.ldb) are never read or
    written: a batch in the newest live log, with a sequence number past every one the database has used,
    wins over whatever the tables hold for the same key.

    Sources, google/leveldb (Chromium vendors it as third_party/leveldatabase/src): doc/log_format.md,
    db/log_format.h, db/log_writer.cc, db/log_reader.cc, db/write_batch.cc, db/dbformat.h,
    db/version_edit.cc, db/version_set.cc (Recover), db/db_impl.cc (NewDB, Recover, RecoverLogFile),
    db/filename.cc, util/crc32c.h (CRC-32C, masked) and util/crc32c_test.cc (the test vectors below).

    Everything here is pure: bytes in, bytes out. Reading the folder and writing the files is the caller's.

    → KEY: every reader here is STRICTER than LevelDB's. LevelDB skips a damaged record, and treats a
      half-written one at the end of a log as the end; appended after either, a new record would be read
      as part of the damage and silently dropped. So anything LevelDB's own writer could not have left
      behind on a clean close is refused, and the caller writes nothing.
*/

use std::fmt;

/** A log file is a sequence of blocks of this many bytes (the last one may be partial). */
pub const BLOCK_SIZE: usize = 32 * 1024;

/** A record's header: masked CRC (4 bytes), payload length (2), type (1). */
const HEADER_SIZE: usize = 7;

/** Record types (db/log_format.h). Zero is reserved for preallocated space, which a closed log never holds. */
const FULL: u8 = 1;
const FIRST: u8 = 2;
const MIDDLE: u8 = 3;
const LAST: u8 = 4;

/** Write-batch entry tags (db/dbformat.h `ValueType`). */
const TAG_DELETION: u8 = 0;
const TAG_VALUE: u8 = 1;

/** A write batch's header: sequence number (fixed64) and entry count (fixed32). */
const BATCH_HEADER: usize = 12;

/** The largest sequence number LevelDB allows (db/dbformat.h `kMaxSequenceNumber`): it packs it into 56 bits. */
const MAX_SEQUENCE: u64 = (1 << 56) - 1;

/** LevelDB's default comparator, which Chromium's DOM storage uses; a database built with another is refused. */
pub const BYTEWISE_COMPARATOR: &str = "leveldb.BytewiseComparator";

/** Levels a table can sit at (db/dbformat.h `config::kNumLevels`); a version edit naming another is damaged. */
const LEVELS: u32 = 7;

/** Why some bytes aren't a LevelDB file setup can safely add to. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormatError(pub String);

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for FormatError {}

/** A result whose error says what in the bytes was unexpected. */
pub type Parsed<T> = Result<T, FormatError>;

fn refuse<T>(what: impl Into<String>) -> Parsed<T> {
    Err(FormatError(what.into()))
}

/*
    ──────────────────────────────
              CRC-32C
    ──────────────────────────────
    Castagnoli's polynomial (reflected 0x82F63B78), as util/crc32c.cc computes it. A log record stores the
    checksum MASKED, because a CRC of data that itself holds CRCs is weak (util/crc32c.h).
*/

/** One CRC step per byte value, built at compile time. */
const CRC32C_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0x82F6_3B78 } else { crc >> 1 };
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

/** @description The CRC-32C of `data` (LevelDB's `crc32c::Value`). */
pub fn crc32c(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in data {
        crc = CRC32C_TABLE[((crc ^ u32::from(byte)) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}

/** @description The form a CRC is stored in (rotated right 15 bits, plus a constant). */
pub fn mask(crc: u32) -> u32 {
    crc.rotate_right(15).wrapping_add(0xa282_ead8)
}

/** @description Undoes `mask`. */
pub fn unmask(masked: u32) -> u32 {
    masked.wrapping_sub(0xa282_ead8).rotate_left(15)
}

/*
    ──────────────────────────────
         Numbers in the bytes
    ──────────────────────────────
*/

/** @description Appends `value` as a varint (7 bits a byte, least significant first; util/coding.cc). */
fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push((value as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

/** @description Appends a varint length, then `bytes` (util/coding.cc `PutLengthPrefixedSlice`). */
fn put_length_prefixed(out: &mut Vec<u8>, bytes: &[u8]) {
    put_varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

/** Reads the numbers and strings LevelDB packs, front to back, refusing anything cut short. */
struct Cursor<'a> {
    /** What is left to read. */
    rest: &'a [u8],
}

impl<'a> Cursor<'a> {
    /** @description Takes the next `n` bytes. */
    fn take(&mut self, n: usize, what: &str) -> Parsed<&'a [u8]> {
        if self.rest.len() < n {
            return refuse(format!("{what} is cut short"));
        }
        let (taken, rest) = self.rest.split_at(n);
        self.rest = rest;
        Ok(taken)
    }

    /** @description Takes a little-endian fixed32. */
    fn fixed32(&mut self, what: &str) -> Parsed<u32> {
        Ok(u32::from_le_bytes(self.take(4, what)?.try_into().expect("took 4 bytes")))
    }

    /** @description Takes a little-endian fixed64. */
    fn fixed64(&mut self, what: &str) -> Parsed<u64> {
        Ok(u64::from_le_bytes(self.take(8, what)?.try_into().expect("took 8 bytes")))
    }

    /**
     * @description Takes a varint of at most `max_bytes` bytes (5 for a varint32, 10 for a varint64).
     * @throws when it runs past the end, past `max_bytes`, or past `limit`
     */
    fn varint(&mut self, max_bytes: usize, limit: u64, what: &str) -> Parsed<u64> {
        let mut value = 0u64;
        for i in 0..max_bytes {
            let byte = self.take(1, what)?[0];
            value |= u64::from(byte & 0x7f).checked_shl(7 * i as u32).unwrap_or(0);
            if byte & 0x80 == 0 {
                return if value <= limit { Ok(value) } else { refuse(format!("{what} is out of range")) };
            }
        }
        refuse(format!("{what} is too long"))
    }

    /** @description Takes a varint32. */
    fn varint32(&mut self, what: &str) -> Parsed<u32> {
        Ok(self.varint(5, u64::from(u32::MAX), what)? as u32)
    }

    /** @description Takes a varint64. */
    fn varint64(&mut self, what: &str) -> Parsed<u64> {
        self.varint(10, u64::MAX, what)
    }

    /** @description Takes a varint32 length, then that many bytes. */
    fn length_prefixed(&mut self, what: &str) -> Parsed<&'a [u8]> {
        let len = self.varint32(what)? as usize;
        self.take(len, what)
    }
}

/*
    ──────────────────────────────
               The log
    ──────────────────────────────
    block := record* trailer?    record := crc(4) length(2) type(1) payload[length]
    A record never starts in a block's last 6 bytes; those are zeros (the trailer). A payload too long
    for what is left of a block is split FIRST, MIDDLE…, LAST across blocks (doc/log_format.md).
*/

/**
 * @description Every logical record of a log file (a MANIFEST is one too), in order.
 * @throws on anything LevelDB's writer doesn't leave behind when its database closes cleanly: a bad
 *   checksum, an unknown or zero record type, a record cut short at the end (a writer that died mid-write),
 *   a nonzero trailer, fragments out of order
 */
pub fn read_log(bytes: &[u8]) -> Parsed<Vec<Vec<u8>>> {
    let mut records = Vec::new();
    let mut pending: Option<Vec<u8>> = None;
    let mut pos = 0;

    while pos < bytes.len() {
        let left_in_block = BLOCK_SIZE - pos % BLOCK_SIZE;
        if left_in_block < HEADER_SIZE {
            let trailer = &bytes[pos..bytes.len().min(pos + left_in_block)];
            if trailer.iter().any(|&b| b != 0) {
                return refuse(format!("a block trailer at {pos} isn't zeros"));
            }
            pos += trailer.len();
            continue;
        }
        if bytes.len() - pos < HEADER_SIZE {
            return refuse(format!("the log ends inside a record header at {pos}"));
        }

        let header = &bytes[pos..pos + HEADER_SIZE];
        let stored_crc = u32::from_le_bytes(header[0..4].try_into().expect("4 bytes"));
        let length = usize::from(u16::from_le_bytes([header[4], header[5]]));
        let kind = header[6];
        if HEADER_SIZE + length > left_in_block {
            return refuse(format!("the record at {pos} runs past its block"));
        }
        if pos + HEADER_SIZE + length > bytes.len() {
            return refuse(format!("the log ends inside the record at {pos}"));
        }
        // The CRC covers the type byte and the payload.
        if crc32c(&bytes[pos + 6..pos + HEADER_SIZE + length]) != unmask(stored_crc) {
            return refuse(format!("the record at {pos} fails its checksum"));
        }
        let payload = &bytes[pos + HEADER_SIZE..pos + HEADER_SIZE + length];

        match (kind, pending.as_mut()) {
            (FULL, None) => records.push(payload.to_vec()),
            (FIRST, None) => pending = Some(payload.to_vec()),
            (MIDDLE, Some(record)) => record.extend_from_slice(payload),
            (LAST, Some(record)) => {
                record.extend_from_slice(payload);
                records.push(pending.take().expect("matched Some"));
            }
            (FULL | FIRST | MIDDLE | LAST, _) => return refuse(format!("the record at {pos} is a fragment out of order")),
            _ => return refuse(format!("the record at {pos} has unknown type {kind}")),
        }
        pos += HEADER_SIZE + length;
    }

    if pending.is_some() {
        return refuse("the log ends inside a fragmented record");
    }
    Ok(records)
}

/**
 * @description The bytes LevelDB's log writer adds to a log `existing_len` bytes long to append `record`:
 *   zeros to finish a block with no room for a header, then the record, split at block boundaries
 *   (db/log_writer.cc `Writer::AddRecord`, with the writer resuming where the file ends, as LevelDB does
 *   when it reuses a log).
 * @example `log_record(0, b"x")` is one FULL record: masked CRC, `01 00`, `01`, `x`.
 */
pub fn log_record(existing_len: u64, record: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(record.len() + 2 * HEADER_SIZE);
    let mut offset = (existing_len % BLOCK_SIZE as u64) as usize;
    let mut left = record;
    let mut first = true;

    loop {
        let room = BLOCK_SIZE - offset;
        if room < HEADER_SIZE {
            out.resize(out.len() + room, 0);
            offset = 0;
        }
        let available = BLOCK_SIZE - offset - HEADER_SIZE;
        let (fragment, rest) = left.split_at(left.len().min(available));
        let last = rest.is_empty();
        let kind = match (first, last) {
            (true, true) => FULL,
            (true, false) => FIRST,
            (false, true) => LAST,
            (false, false) => MIDDLE,
        };

        let mut typed = Vec::with_capacity(1 + fragment.len());
        typed.push(kind);
        typed.extend_from_slice(fragment);
        out.extend_from_slice(&mask(crc32c(&typed)).to_le_bytes());
        out.extend_from_slice(&(fragment.len() as u16).to_le_bytes());
        out.extend_from_slice(&typed);

        offset += HEADER_SIZE + fragment.len();
        left = rest;
        first = false;
        if last {
            return out;
        }
    }
}

/*
    ──────────────────────────────
            Write batches
    ──────────────────────────────
    rep := sequence(fixed64) count(fixed32) entry[count]
    entry := 1 key value | 0 key, each a varint32 length then bytes (db/write_batch.cc). The batch's
    entries take sequence numbers sequence, sequence+1, …
*/

/** One change in a write batch. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Op {
    /** Sets `key` to `value`. */
    Put(Vec<u8>, Vec<u8>),
    /** Removes `key`. */
    Delete(Vec<u8>),
}

/** A write batch: changes LevelDB applies together, at consecutive sequence numbers. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteBatch {
    /** The first entry's sequence number. */
    pub sequence: u64,
    /** The changes, in order. */
    pub ops: Vec<Op>,
}

impl WriteBatch {
    /** @description The batch as LevelDB stores it in a log record. */
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&self.sequence.to_le_bytes());
        out.extend_from_slice(&(self.ops.len() as u32).to_le_bytes());
        for op in &self.ops {
            match op {
                Op::Put(key, value) => {
                    out.push(TAG_VALUE);
                    put_length_prefixed(&mut out, key);
                    put_length_prefixed(&mut out, value);
                }
                Op::Delete(key) => {
                    out.push(TAG_DELETION);
                    put_length_prefixed(&mut out, key);
                }
            }
        }
        out
    }

    /**
     * @description Reads a log record as a write batch (db/write_batch.cc `WriteBatch::Iterate`).
     * @throws when it's shorter than the header, an entry is cut short or has an unknown tag, or the
     *   count disagrees with the entries
     *
     * → GOTCHA: a batch with no entries is NOT damage: Chromium writes them (one sits in a Chromium 150 log
     *   from Windows Sandbox, tests/fixtures/local-storage-chromium-150), and it uses no sequence number.
     */
    pub fn decode(record: &[u8]) -> Parsed<WriteBatch> {
        if record.len() < BATCH_HEADER {
            return refuse("a write batch is shorter than its header");
        }
        let mut cursor = Cursor { rest: record };
        let sequence = cursor.fixed64("a write batch's sequence")?;
        let count = cursor.fixed32("a write batch's count")?;

        let mut ops = Vec::new();
        while !cursor.rest.is_empty() {
            let tag = cursor.take(1, "a write batch entry")?[0];
            let key = cursor.length_prefixed("a write batch key")?.to_vec();
            ops.push(match tag {
                TAG_VALUE => Op::Put(key, cursor.length_prefixed("a write batch value")?.to_vec()),
                TAG_DELETION => Op::Delete(key),
                _ => return refuse(format!("a write batch entry has unknown tag {tag}")),
            });
        }
        if ops.len() as u64 != u64::from(count) {
            return refuse("a write batch's count disagrees with its entries");
        }
        Ok(WriteBatch { sequence, ops })
    }

    /** @description The sequence number after this batch's last entry (the next one free, as far as it goes). */
    pub fn next_sequence(&self) -> u64 {
        self.sequence.saturating_add(self.ops.len() as u64)
    }
}

/*
    ──────────────────────────────
            The MANIFEST
    ──────────────────────────────
    A log of version edits (db/version_edit.cc): tagged fields, the last value of each winning
    (db/version_set.cc `VersionSet::Recover`). CURRENT names the MANIFEST in use.
*/

/** What the MANIFEST says about the logs and sequence numbers, after every edit in it. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manifest {
    /** The comparator the database was built with, if an edit named one. */
    pub comparator: Option<String>,
    /** Logs numbered this or higher are replayed when the database opens. */
    pub log_number: u64,
    /** An older log still replayed (only databases from before 2011 set it), or 0. */
    pub prev_log_number: u64,
    /** The next file number LevelDB will hand out. */
    pub next_file_number: u64,
    /** The highest sequence number in the tables (the live logs may hold higher ones). */
    pub last_sequence: u64,
}

/** Version-edit tags (db/version_edit.cc). 8 was a large-value reference, long gone. */
const EDIT_COMPARATOR: u32 = 1;
const EDIT_LOG_NUMBER: u32 = 2;
const EDIT_NEXT_FILE: u32 = 3;
const EDIT_LAST_SEQUENCE: u32 = 4;
const EDIT_COMPACT_POINTER: u32 = 5;
const EDIT_DELETED_FILE: u32 = 6;
const EDIT_NEW_FILE: u32 = 7;
const EDIT_PREV_LOG_NUMBER: u32 = 9;

/**
 * @description Reads a MANIFEST file: every version edit in it, applied in order.
 * @throws when the log is damaged (see `read_log`), an edit has an unknown tag or a cut-short field, the
 *   comparator isn't LevelDB's default, or no edit gave the log number, next file number and last sequence
 *   (which LevelDB itself refuses too)
 */
pub fn read_manifest(bytes: &[u8]) -> Parsed<Manifest> {
    let (mut comparator, mut log_number, mut prev_log_number, mut next_file_number, mut last_sequence) = (None, None, 0, None, None);

    for edit in read_log(bytes)? {
        let mut cursor = Cursor { rest: &edit };
        while !cursor.rest.is_empty() {
            match cursor.varint32("a version edit tag")? {
                EDIT_COMPARATOR => {
                    let name = cursor.length_prefixed("the comparator name")?;
                    comparator = Some(String::from_utf8_lossy(name).into_owned());
                }
                EDIT_LOG_NUMBER => log_number = Some(cursor.varint64("the log number")?),
                EDIT_PREV_LOG_NUMBER => prev_log_number = cursor.varint64("the previous log number")?,
                EDIT_NEXT_FILE => next_file_number = Some(cursor.varint64("the next file number")?),
                EDIT_LAST_SEQUENCE => last_sequence = Some(cursor.varint64("the last sequence")?),
                EDIT_COMPACT_POINTER => {
                    level(&mut cursor)?;
                    internal_key(&mut cursor)?;
                }
                EDIT_DELETED_FILE => {
                    level(&mut cursor)?;
                    cursor.varint64("a deleted file's number")?;
                }
                EDIT_NEW_FILE => {
                    level(&mut cursor)?;
                    cursor.varint64("a new file's number")?;
                    cursor.varint64("a new file's size")?;
                    internal_key(&mut cursor)?;
                    internal_key(&mut cursor)?;
                }
                tag => return refuse(format!("a version edit has unknown tag {tag}")),
            }
        }
    }

    if let Some(name) = &comparator
        && name != BYTEWISE_COMPARATOR
    {
        return refuse(format!("the database uses the comparator {name:?}"));
    }
    match (log_number, next_file_number, last_sequence) {
        (Some(log_number), Some(next_file_number), Some(last_sequence)) => Ok(Manifest { comparator, log_number, prev_log_number, next_file_number, last_sequence }),
        _ => refuse("the MANIFEST lacks the log number, next file number or last sequence"),
    }
}

/** @description Takes a table level, which must be one LevelDB has (db/version_edit.cc `GetLevel`). */
fn level(cursor: &mut Cursor) -> Parsed<u32> {
    let level = cursor.varint32("a level")?;
    if level < LEVELS { Ok(level) } else { refuse(format!("a version edit names level {level}")) }
}

/** @description Takes an internal key (a table's smallest or largest), which is never empty. */
fn internal_key(cursor: &mut Cursor) -> Parsed<()> {
    if cursor.length_prefixed("an internal key")?.is_empty() { refuse("a version edit has an empty internal key") } else { Ok(()) }
}

/**
 * @description The MANIFEST of a new database, byte for byte what LevelDB's `DBImpl::NewDB` writes: one
 *   edit with the comparator, log number 0, next file 2 and last sequence 0, in `VersionEdit::EncodeTo`'s
 *   field order.
 */
pub fn new_manifest() -> Vec<u8> {
    let mut edit = Vec::new();
    put_varint(&mut edit, EDIT_COMPARATOR.into());
    put_length_prefixed(&mut edit, BYTEWISE_COMPARATOR.as_bytes());
    put_varint(&mut edit, EDIT_LOG_NUMBER.into());
    put_varint(&mut edit, 0);
    put_varint(&mut edit, EDIT_NEXT_FILE.into());
    put_varint(&mut edit, 2);
    put_varint(&mut edit, EDIT_LAST_SEQUENCE.into());
    put_varint(&mut edit, 0);
    log_record(0, &edit)
}

/*
    ──────────────────────────────
             File names
    ──────────────────────────────
    db/filename.cc: logs are `%06llu.log`, MANIFESTs `MANIFEST-%06llu`; CURRENT holds the MANIFEST's name
    and a newline.
*/

/** @description A log file's name: `000003.log`. */
pub fn log_name(number: u64) -> String {
    format!("{number:06}.log")
}

/** @description A MANIFEST's name: `MANIFEST-000001`. */
pub fn manifest_name(number: u64) -> String {
    format!("MANIFEST-{number:06}")
}

/** @description The number of a log file's name (`000045.log` → 45); None for any other name. */
pub fn log_number(file_name: &str) -> Option<u64> {
    let digits = file_name.strip_suffix(".log")?;
    number(digits)
}

/**
 * @description The MANIFEST that CURRENT names (`MANIFEST-000001\n` → 1).
 * @throws when CURRENT holds anything else (LevelDB needs the newline; a name not of that shape isn't one
 *   setup has seen)
 */
pub fn current_manifest(current: &[u8]) -> Parsed<u64> {
    std::str::from_utf8(current)
        .ok()
        .and_then(|text| text.strip_suffix('\n'))
        .and_then(|name| name.strip_prefix("MANIFEST-"))
        .and_then(number)
        .map_or_else(|| refuse("CURRENT doesn't name a MANIFEST"), Ok)
}

/** @description Digits only (`parse` alone takes a leading `+`), as a file number. */
fn number(digits: &str) -> Option<u64> {
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/*
    ──────────────────────────────
        Adding to a closed database
    ──────────────────────────────
*/

/** How to add one write batch to a closed database: which log gets which bytes. */
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Append {
    /** The log the batch goes at the end of: the newest one LevelDB replays when it opens. */
    pub log_number: u64,
    /** The batch, numbered past every sequence number the database has used. */
    pub batch: WriteBatch,
    /** The bytes to add at the end of that log. */
    pub bytes: Vec<u8>,
}

/**
 * @description The batches of the logs LevelDB replays when it opens, in the order it replays them: every
 *   log numbered `log_number` or higher, or `prev_log_number` (db/db_impl.cc `DBImpl::Recover`), oldest
 *   first. Older logs are leftovers LevelDB ignores, so they aren't read.
 * @param logs - every `*.log` file in the database's folder: its number and bytes
 * @returns each live log's number, length and batches
 * @throws when a live log or a batch in one isn't clean (see `read_log`)
 */
pub fn live_logs(manifest: &Manifest, logs: &[(u64, &[u8])]) -> Parsed<Vec<(u64, usize, Vec<WriteBatch>)>> {
    let is_live = |number: u64| number >= manifest.log_number || (manifest.prev_log_number != 0 && number == manifest.prev_log_number);
    let mut live: Vec<&(u64, &[u8])> = logs.iter().filter(|(number, _)| is_live(*number)).collect();
    live.sort_by_key(|(number, _)| *number);

    let mut read = Vec::with_capacity(live.len());
    for &&(number, bytes) in &live {
        let in_log = |e: FormatError| FormatError(format!("log {number}: {e}"));
        let batches = read_log(bytes).map_err(in_log)?.iter().map(|record| WriteBatch::decode(record).map_err(in_log)).collect::<Parsed<Vec<_>>>()?;
        read.push((number, bytes.len(), batches));
    }
    Ok(read)
}

/**
 * @description Plans adding `ops` to a closed database as one write batch: at the end of the newest live
 *   log (LevelDB replays the live logs oldest first, and a later sequence number wins), numbered one past
 *   the highest sequence the MANIFEST or any live log has used.
 * @param logs - every `*.log` file in the database's folder: its number and bytes
 * @throws when no log is live, a live log isn't clean (see `live_logs`), or the sequence numbers have run out
 */
pub fn plan_append(manifest: &Manifest, logs: &[(u64, &[u8])], ops: Vec<Op>) -> Parsed<Append> {
    let live = live_logs(manifest, logs)?;
    let Some(&(newest, newest_len, _)) = live.last() else {
        return refuse("the database has no live log");
    };

    let logged = live.iter().flat_map(|(_, _, batches)| batches).map(WriteBatch::next_sequence);
    let next = logged.fold(manifest.last_sequence.saturating_add(1), u64::max);
    if next.saturating_add(ops.len() as u64) > MAX_SEQUENCE {
        return refuse("the database has run out of sequence numbers");
    }

    let batch = WriteBatch { sequence: next, ops };
    let bytes = log_record(newest_len as u64, &batch.encode());
    Ok(Append { log_number: newest, batch, bytes })
}

/**
 * @description Checks a log read back after appending: it must be the log from before with exactly the
 *   planned bytes added, still clean, and its last record the planned batch.
 * @throws when any of that isn't so (then the caller cuts the log back to `before`)
 */
pub fn check_appended(before: &[u8], after: &[u8], append: &Append) -> Parsed<()> {
    if after.len() != before.len() + append.bytes.len() || after[..before.len()] != *before || after[before.len()..] != *append.bytes {
        return refuse("the log doesn't hold what was appended");
    }
    match read_log(after)?.last() {
        Some(record) if WriteBatch::decode(record)? == append.batch => Ok(()),
        _ => refuse("the log's last record isn't the appended batch"),
    }
}

/**
 * @description The value the live logs last give `key`, as LevelDB will see it once it has replayed them:
 *   Some(value) after a put, None after a delete or when no live log mentions the key (the tables, not
 *   read here, may still hold one).
 * @throws when a live log isn't clean (see `live_logs`)
 */
pub fn logged_value(manifest: &Manifest, logs: &[(u64, &[u8])], key: &[u8]) -> Parsed<Option<Vec<u8>>> {
    let mut value = None;
    for (_, _, batches) in live_logs(manifest, logs)? {
        for op in batches.into_iter().flat_map(|batch| batch.ops) {
            match op {
                Op::Put(k, v) if k == key => value = Some(v),
                Op::Delete(k) if k == key => value = None,
                _ => {}
            }
        }
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    /** A batch of puts, for tests. */
    fn puts(sequence: u64, pairs: &[(&str, &str)]) -> WriteBatch {
        WriteBatch { sequence, ops: pairs.iter().map(|(k, v)| Op::Put(k.as_bytes().to_vec(), v.as_bytes().to_vec())).collect() }
    }

    /** A log holding `records`, written one after another as LevelDB's writer does. */
    fn log_of(records: &[Vec<u8>]) -> Vec<u8> {
        let mut log = Vec::new();
        for record in records {
            let bytes = log_record(log.len() as u64, record);
            log.extend_from_slice(&bytes);
        }
        log
    }

    #[test]
    fn crc32c_matches_leveldbs_test_vectors() {
        // util/crc32c_test.cc, from RFC 3720 section B.4.
        assert_eq!(crc32c(&[0u8; 32]), 0x8a91_36aa);
        assert_eq!(crc32c(&[0xffu8; 32]), 0x62a8_ab43);
        assert_eq!(crc32c(&(0..32u8).collect::<Vec<_>>()), 0x46dd_794e);
        assert_eq!(crc32c(&(0..32u8).rev().collect::<Vec<_>>()), 0x113f_db5c);
        let data: [u8; 48] = [
            0x01, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00,
            0x00, 0x14, 0x00, 0x00, 0x00, 0x18, 0x28, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        assert_eq!(crc32c(&data), 0xd996_3a56);
        let crc = crc32c(b"foo");
        assert_ne!(mask(crc), crc);
        assert_eq!(unmask(mask(crc)), crc);
        assert_eq!(unmask(unmask(mask(mask(crc)))), crc);
    }

    /** A clean log exactly `len` bytes long: records that each fill the rest of a block, or up to `len`. */
    fn filler(len: usize) -> Vec<u8> {
        let mut log = Vec::new();
        while log.len() < len {
            let room = (len - log.len()).min(BLOCK_SIZE - log.len() % BLOCK_SIZE);
            assert!(room >= HEADER_SIZE, "no clean log ends {room} bytes into a block's last record");
            let next = log_record(log.len() as u64, &vec![1; room - HEADER_SIZE]);
            log.extend_from_slice(&next);
        }
        assert_eq!(log.len(), len);
        log
    }

    #[test]
    fn a_record_appended_at_any_offset_reads_back_whole() {
        // Offsets that exercise the writer's cases: an empty log, a record that fits, one that must be
        // split, exactly 7 bytes left (an empty FIRST), 1..6 left (a zero trailer, then a new block), and
        // a log several blocks long.
        let small = puts(9, &[("_app://obsidian.md\0\x01enable-plugin-0123456789abcdef", "\x01true")]).encode();
        let big = vec![0x5a; 70_000];
        for existing in [0, 40, BLOCK_SIZE - 60, BLOCK_SIZE - 7, BLOCK_SIZE - 6, BLOCK_SIZE - 1, BLOCK_SIZE, 3 * BLOCK_SIZE + 50] {
            for record in [&small, &big] {
                let mut log = filler(existing);
                let before = read_log(&log).unwrap().len();
                let added = log_record(log.len() as u64, record);
                log.extend_from_slice(&added);
                let records = read_log(&log).unwrap();
                assert_eq!(records.len(), before + 1, "offset {existing}");
                assert_eq!(records.last().unwrap(), record, "offset {existing}");
            }
        }
    }

    /**
     * A record header built from literals, not from this file's constants: masked CRC of the type byte and
     * payload, the payload's length, the type (1 FULL, 2 FIRST, 3 MIDDLE, 4 LAST in db/log_format.h).
     */
    fn literal_header(kind: u8, payload: &[u8]) -> Vec<u8> {
        let typed = [&[kind][..], payload].concat();
        [&mask(crc32c(&typed)).to_le_bytes()[..], &(payload.len() as u16).to_le_bytes(), &[kind]].concat()
    }

    #[test]
    fn a_record_longer_than_two_blocks_is_split_where_leveldb_splits_it() {
        // Written out by hand from doc/log_format.md, so a wrong block size or swapped fragment types in this
        // file can't agree with themselves: 32768-byte blocks, 7-byte headers, so 32761 payload bytes a block.
        let payload: Vec<u8> = (0..70_000u32).map(|i| (i % 251) as u8).collect();
        let (first, rest) = payload.split_at(32_761);
        let (middle, last) = rest.split_at(32_761);
        let by_hand = [literal_header(2, first), first.to_vec(), literal_header(3, middle), middle.to_vec(), literal_header(4, last), last.to_vec()].concat();
        assert_eq!(by_hand.len(), 65_536 + 7 + 4_478);
        assert_eq!(&by_hand[32_768 + 6..32_768 + 7], &[3], "the MIDDLE header opens the second block");
        assert_eq!(&by_hand[65_536 + 6..65_536 + 7], &[4], "the LAST header opens the third block");

        assert_eq!(log_record(0, &payload), by_hand);
        assert_eq!(read_log(&by_hand).unwrap(), vec![payload.clone()]);

        // Started 100 bytes before a block's end: FIRST takes 93 bytes, then LAST in the next block.
        let small = &payload[..500];
        let mut at_100_left = vec![0u8; 0];
        at_100_left.extend_from_slice(&literal_header(1, &vec![7; 32_661]));
        at_100_left.extend_from_slice(&vec![7; 32_661]);
        assert_eq!(at_100_left.len(), 32_668);
        let expected = [literal_header(2, &small[..93]), small[..93].to_vec(), literal_header(4, &small[93..]), small[93..].to_vec()].concat();
        assert_eq!(log_record(32_668, small), expected);
        let whole = [at_100_left, expected].concat();
        assert_eq!(read_log(&whole).unwrap().last().unwrap(), small);
    }

    #[test]
    fn a_log_chromium_split_over_three_blocks_reads_whole() {
        // Chromium 150's own live log (Windows Sandbox, 2026-12-12) after Obsidian stored a 70 000-character
        // value: that batch starts in the first block and runs through the second (MIDDLE, type 3) into the
        // third (LAST, type 4).
        let log = include_bytes!("../tests/fixtures/local-storage-chromium-150-big-log/000004.log");
        assert_eq!((log[32_768 + 6], log[65_536 + 6]), (3, 4));
        let big = b"_app://obsidian.md\x00\x01big2".as_slice();
        let value = read_log(log).unwrap().iter().flat_map(|record| WriteBatch::decode(record).unwrap().ops).find_map(|op| match op {
            Op::Put(key, value) if key == big => Some(value),
            _ => None,
        });
        assert_eq!(value, Some([&[1u8][..], &[b'y'; 70_000]].concat()));
    }

    #[test]
    fn seven_bytes_left_starts_with_an_empty_first_fragment() {
        // doc/log_format.md: with exactly 7 bytes left, the writer emits a FIRST record of zero bytes.
        let added = log_record((BLOCK_SIZE - 7) as u64, b"abc");
        assert_eq!(added[6], FIRST);
        assert_eq!(&added[4..6], &[0, 0]);
        assert_eq!(added[HEADER_SIZE + 6], LAST);
    }

    #[test]
    fn a_damaged_or_unfinished_log_is_refused() {
        let good = log_of(&[puts(1, &[("a", "1")]).encode(), puts(2, &[("b", "2")]).encode()]);
        assert_eq!(read_log(&good).unwrap().len(), 2);

        let mut bad_crc = good.clone();
        bad_crc[HEADER_SIZE] ^= 1;
        let mut unknown_type = good.clone();
        unknown_type[6] = 9;
        let mut zero_record = good.clone();
        zero_record.extend_from_slice(&[0; HEADER_SIZE]);
        let mut middle_alone = good.clone();
        middle_alone.extend_from_slice(&log_record(good.len() as u64, b"x"));
        let at = good.len() + 6;
        middle_alone[at] = MIDDLE;
        let crc = mask(crc32c(&[MIDDLE, b'x'])).to_le_bytes();
        middle_alone[good.len()..good.len() + 4].copy_from_slice(&crc);
        // The writer died inside the next record's header, and inside its payload.
        let next = log_record(good.len() as u64, b"next");
        let header_cut = [&good[..], &next[..3]].concat();
        let payload_cut = [&good[..], &next[..next.len() - 1]].concat();

        for (name, bytes) in [
            ("bad checksum", bad_crc),
            ("unknown type", unknown_type),
            ("zero record", zero_record),
            ("a header cut short", header_cut),
            ("a payload cut short", payload_cut),
            ("a fragment out of order", middle_alone),
        ] {
            assert!(read_log(&bytes).is_err(), "{name}");
        }

        // A FIRST without its LAST: the writer died between the fragments.
        let split = log_record((BLOCK_SIZE - 20) as u64, &[7; 100]);
        let unfinished = [filler(BLOCK_SIZE - 20), split[..20].to_vec()].concat();
        assert!(read_log(&unfinished).is_err(), "a FIRST with no LAST");

        // The trailer: zeros are fine (the writer died after padding the block); anything else isn't.
        let mut trailer = filler(BLOCK_SIZE - 6);
        trailer.extend_from_slice(&[0, 0, 0]);
        assert!(read_log(&trailer).is_ok(), "a zero trailer at the end is fine");
        trailer.push(1);
        assert!(read_log(&trailer).is_err(), "a nonzero trailer");
    }

    #[test]
    fn a_write_batch_round_trips_and_a_malformed_one_is_refused() {
        let batch = WriteBatch { sequence: 0x0102_0304_0506, ops: vec![Op::Put(b"VERSION".to_vec(), b"1".to_vec()), Op::Delete(b"gone".to_vec()), Op::Put(vec![0; 200], vec![])] };
        let bytes = batch.encode();
        assert_eq!(&bytes[..12], &[6, 5, 4, 3, 2, 1, 0, 0, 3, 0, 0, 0]);
        assert_eq!(WriteBatch::decode(&bytes).unwrap(), batch);
        assert_eq!(batch.next_sequence(), 0x0102_0304_0509);

        let mut wrong_count = bytes.clone();
        wrong_count[8] = 4;
        let mut unknown_tag = bytes.clone();
        unknown_tag[12] = 7;
        for (name, bytes) in [("too short", bytes[..11].to_vec()), ("wrong count", wrong_count), ("unknown tag", unknown_tag), ("cut short", bytes[..bytes.len() - 1].to_vec())] {
            assert!(WriteBatch::decode(&bytes).is_err(), "{name}");
        }
    }

    #[test]
    fn the_new_database_manifest_is_what_leveldb_writes() {
        let manifest = new_manifest();
        // The edit, field by field: tag 1 + "leveldb.BytewiseComparator", 2 → 0, 3 → 2, 4 → 0.
        let mut edit = vec![1, 26];
        edit.extend_from_slice(b"leveldb.BytewiseComparator");
        edit.extend_from_slice(&[2, 0, 3, 2, 4, 0]);
        assert_eq!(read_log(&manifest).unwrap(), vec![edit]);
        assert_eq!(read_manifest(&manifest).unwrap(), Manifest { comparator: Some(BYTEWISE_COMPARATOR.into()), log_number: 0, prev_log_number: 0, next_file_number: 2, last_sequence: 0 });
    }

    #[test]
    fn later_manifest_edits_win_and_table_entries_are_skipped() {
        let mut later = Vec::new();
        put_varint(&mut later, EDIT_NEW_FILE.into());
        later.extend_from_slice(&[0, 5]);
        put_varint(&mut later, 1234);
        put_length_prefixed(&mut later, b"a\x01\x00\x00\x00\x00\x00\x00\x00");
        put_length_prefixed(&mut later, b"z\x01\x09\x00\x00\x00\x00\x00\x00");
        later.extend_from_slice(&[EDIT_DELETED_FILE as u8, 0, 4, EDIT_LOG_NUMBER as u8, 6, EDIT_PREV_LOG_NUMBER as u8, 0, EDIT_NEXT_FILE as u8, 8, EDIT_LAST_SEQUENCE as u8]);
        put_varint(&mut later, 300);
        later.extend_from_slice(&[EDIT_COMPACT_POINTER as u8, 1]);
        put_length_prefixed(&mut later, b"k\x01\x00\x00\x00\x00\x00\x00\x00");

        let mut manifest = new_manifest();
        manifest.extend_from_slice(&log_record(manifest.len() as u64, &later));
        let read = read_manifest(&manifest).unwrap();
        assert_eq!((read.log_number, read.next_file_number, read.last_sequence), (6, 8, 300));

        // A level past LevelDB's seven, an unknown tag, another comparator.
        for bad in [vec![EDIT_DELETED_FILE as u8, 7, 1], vec![8, 0], {
            let mut edit = vec![1, 3];
            edit.extend_from_slice(b"odd");
            edit.extend_from_slice(&[2, 0, 3, 2, 4, 0]);
            edit
        }] {
            let mut damaged = new_manifest();
            damaged.extend_from_slice(&log_record(damaged.len() as u64, &bad));
            assert!(read_manifest(&damaged).is_err(), "{bad:?}");
        }
        assert!(read_manifest(&log_record(0, &[EDIT_LOG_NUMBER as u8, 0])).is_err(), "an edit that leaves fields unset");
    }

    #[test]
    fn file_names_are_leveldbs() {
        assert_eq!(log_name(3), "000003.log");
        assert_eq!(manifest_name(1), "MANIFEST-000001");
        assert_eq!(log_number("000045.log"), Some(45));
        assert_eq!(log_number("1234567.log"), Some(1_234_567));
        for other in ["000045.ldb", "LOG", "LOG.old", "+00045.log", ".log", "MANIFEST-000001"] {
            assert_eq!(log_number(other), None, "{other}");
        }
        assert_eq!(current_manifest(b"MANIFEST-000001\n"), Ok(1));
        for other in [&b"MANIFEST-000001"[..], b"MANIFEST-\n", b"manifest-000001\n", b"MANIFEST-000001\r\n"] {
            assert!(current_manifest(other).is_err(), "{other:?}");
        }
    }

    #[test]
    fn an_append_goes_to_the_newest_live_log_past_every_sequence() {
        let manifest = Manifest { comparator: None, log_number: 45, prev_log_number: 0, next_file_number: 47, last_sequence: 100 };
        let old = log_of(&[puts(1, &[("x", "stale")]).encode()]);
        let live = log_of(&[puts(150, &[("a", "1"), ("b", "2")]).encode()]);
        let newer_live = log_of(&[puts(160, &[("c", "3")]).encode()]);
        let logs: Vec<(u64, &[u8])> = vec![(44, &old), (46, &newer_live), (45, &live)];

        let append = plan_append(&manifest, &logs, vec![Op::Put(b"k".to_vec(), b"v".to_vec())]).unwrap();
        assert_eq!(append.log_number, 46);
        assert_eq!(append.batch.sequence, 161);
        let mut after = newer_live.clone();
        after.extend_from_slice(&append.bytes);
        assert_eq!(WriteBatch::decode(read_log(&after).unwrap().last().unwrap()).unwrap(), append.batch);

        // The MANIFEST's last sequence counts when the logs are behind it.
        let ahead = Manifest { last_sequence: 500, ..manifest.clone() };
        assert_eq!(plan_append(&ahead, &logs, vec![]).unwrap().batch.sequence, 501);

        // An empty live log, as LevelDB leaves one it opened and closed without writing.
        let empty: Vec<(u64, &[u8])> = vec![(45, &[])];
        let append = plan_append(&manifest, &empty, vec![Op::Delete(b"k".to_vec())]).unwrap();
        assert_eq!((append.log_number, append.batch.sequence), (45, 101));

        // Only obsolete logs, or a damaged live one: nothing is planned.
        assert!(plan_append(&manifest, &[(44, &old)], vec![]).is_err());
        let damaged = &live[..live.len() - 1];
        assert!(plan_append(&manifest, &[(45, damaged)], vec![]).is_err());
        // An obsolete log is never read, damaged or not.
        let skipped: Vec<(u64, &[u8])> = vec![(44, damaged), (45, &live)];
        assert!(plan_append(&manifest, &skipped, vec![]).is_ok());
    }

    #[test]
    fn an_append_is_checked_byte_for_byte_and_the_last_logged_word_wins() {
        let manifest = Manifest { comparator: None, log_number: 3, prev_log_number: 0, next_file_number: 4, last_sequence: 0 };
        let before = log_of(&[puts(1, &[("k", "old"), ("other", "x")]).encode()]);
        let append = plan_append(&manifest, &[(3, &before)], vec![Op::Put(b"k".to_vec(), b"new".to_vec())]).unwrap();
        let after = [&before[..], &append.bytes].concat();
        assert_eq!(check_appended(&before, &after, &append), Ok(()));
        assert_eq!(logged_value(&manifest, &[(3, &before)], b"k").unwrap(), Some(b"old".to_vec()));
        assert_eq!(logged_value(&manifest, &[(3, &after)], b"k").unwrap(), Some(b"new".to_vec()));
        assert_eq!(logged_value(&manifest, &[(3, &after)], b"missing").unwrap(), None);
        let deleted = [&after[..], &log_record(after.len() as u64, &WriteBatch { sequence: 9, ops: vec![Op::Delete(b"k".to_vec())] }.encode())].concat();
        assert_eq!(logged_value(&manifest, &[(3, &deleted)], b"k").unwrap(), None);

        // An earlier record replaced by another of the same length with its own good checksum: the log reads
        // clean and ends in the planned batch, so only the comparison with `before` sees it.
        let rewritten = log_of(&[puts(1, &[("k", "odd"), ("other", "x")]).encode()]);
        assert_eq!(rewritten.len(), before.len());
        assert!(read_log(&rewritten).is_ok());
        let changed_before = [&rewritten[..], &append.bytes].concat();
        let another = plan_append(&manifest, &[(3, &before)], vec![Op::Put(b"k".to_vec(), b"else".to_vec())]).unwrap();
        for (name, bad) in [
            ("cut short", after[..after.len() - 1].to_vec()),
            ("longer", [&after[..], &[0]].concat()),
            ("changed before the append", changed_before),
            ("another batch", [&before[..], &another.bytes].concat()),
        ] {
            assert!(check_appended(&before, &bad, &append).is_err(), "{name}");
        }
    }
}
