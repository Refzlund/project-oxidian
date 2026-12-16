/*
	──────────────────────────────
	   Reading Obsidian's localStorage
	──────────────────────────────
	A small reader for the LevelDB database Chromium keeps Obsidian's localStorage in, enough to read back what
	setup wrote there (src/plugin_trust.rs, src/leveldb.rs): every live write-ahead log, replayed in order. It
	knows nothing setup's Rust knows, so it checks the bytes independently: record checksums, batch framing,
	Blink's value format.

	→ KEY: the log format (leveldb doc/log_format.md): 32 KiB blocks of records, each with a 7-byte header
	  (masked CRC-32C of type + data, u32 LE; length u16 LE; type u8: FULL=1 FIRST=2 MIDDLE=3 LAST=4). A block's
	  tail under 7 bytes is zero padding. A record's data is a write batch: sequence u64 LE, count u32 LE, then per
	  op a tag (1 put, 0 delete), varint32 key length, key, and for a put varint32 value length, value.
	→ KEY: a localStorage item's key is `_app://obsidian.md` 0x00 0x01 `<name>` (`localStorageKey`); its value is
	  Blink's format byte then the string: 0x01 + Latin-1, or 0x00 + UTF-16LE (`blinkText`).
	→ GOTCHA: only logs are read. A database holding tables (`.ldb`) is refused rather than half-read: a fresh
	  sandbox, which every test here starts from, never has one.
*/
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BLOCK = 32 * 1024;
const HEADER = 7;
const FULL = 1;
const FIRST = 2;
const MIDDLE = 3;
const LAST = 4;

/** CRC-32C (Castagnoli, reflected 0x82F63B78) lookup table. */
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

/** @description CRC-32C of `bytes`. */
function crc32c(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** @description LevelDB's stored form of a CRC (crc32c.h `Mask`), so a CRC of data holding CRCs isn't degenerate. */
function masked(crc: number): number {
	return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

/**
 * @description The write batches a log holds, in order, each record's checksum checked.
 * @param log - a whole `NNNNNN.log` file
 * @throws on a bad checksum, an unknown record type, or a fragment out of order
 */
export function logBatches(log: Uint8Array): Uint8Array[] {
	const view = new DataView(log.buffer, log.byteOffset, log.byteLength);
	const batches: Uint8Array[] = [];
	let pending: Uint8Array[] | null = null;
	let at = 0;
	while (at < log.length) {
		const left = BLOCK - (at % BLOCK);
		if (left < HEADER) {
			at += left;
			continue;
		}
		if (at + HEADER > log.length) break;
		const stored = view.getUint32(at, true);
		const length = view.getUint16(at + 4, true);
		const type = log[at + 6];
		// A zero-length, zero-type record is preallocated space (Chromium's logs can end in zeros): the log ends there.
		if (type === 0 && length === 0) break;
		const data = log.subarray(at + HEADER, at + HEADER + length);
		if (data.length !== length) throw new Error(`log: a record at ${at} runs past the end`);
		const crc = masked(crc32c(log.subarray(at + 6, at + HEADER + length)));
		if (crc !== stored) throw new Error(`log: bad checksum at ${at}`);
		at += HEADER + length;

		if (type === FULL) {
			if (pending) throw new Error('log: a FULL record inside a fragmented one');
			batches.push(data.slice());
		} else if (type === FIRST) {
			if (pending) throw new Error('log: FIRST inside a fragmented record');
			pending = [data.slice()];
		} else if (type === MIDDLE || type === LAST) {
			if (!pending) throw new Error('log: a fragment with no FIRST');
			pending.push(data.slice());
			if (type === LAST) {
				batches.push(Buffer.concat(pending));
				pending = null;
			}
		} else {
			throw new Error(`log: unknown record type ${type} at ${at}`);
		}
	}
	if (pending) throw new Error('log: ends inside a fragmented record');
	return batches;
}

/** One write in a batch: a put (value) or a delete (null). */
export interface BatchOp {
	/** The key's bytes. */
	key: Uint8Array;
	/** The value's bytes; null for a delete. */
	value: Uint8Array | null;
}

/** @description Reads a varint32 at `at`. @returns the value and the offset after it */
function varint32(bytes: Uint8Array, at: number): [number, number] {
	let value = 0;
	for (let shift = 0; shift <= 28; shift += 7) {
		const byte = bytes[at++];
		if (byte === undefined) throw new Error('batch: a varint runs past the end');
		value |= (byte & 0x7f) << shift;
		if (!(byte & 0x80)) return [value >>> 0, at];
	}
	throw new Error('batch: a varint longer than 5 bytes');
}

/**
 * @description The ops of one write batch, checked against its count.
 * @returns the batch's first sequence number and its ops in order
 */
export function batchOps(batch: Uint8Array): { sequence: bigint; ops: BatchOp[] } {
	const view = new DataView(batch.buffer, batch.byteOffset, batch.byteLength);
	if (batch.length < 12) throw new Error('batch: shorter than its header');
	const sequence = view.getBigUint64(0, true);
	const count = view.getUint32(8, true);
	const ops: BatchOp[] = [];
	let at = 12;
	while (at < batch.length) {
		const tag = batch[at++];
		let keyLength: number;
		[keyLength, at] = varint32(batch, at);
		const key = batch.slice(at, at + keyLength);
		at += keyLength;
		if (tag === 1) {
			let valueLength: number;
			[valueLength, at] = varint32(batch, at);
			ops.push({ key, value: batch.slice(at, at + valueLength) });
			at += valueLength;
		} else if (tag === 0) {
			ops.push({ key, value: null });
		} else {
			throw new Error(`batch: unknown tag ${tag}`);
		}
	}
	if (at !== batch.length) throw new Error('batch: an op runs past the end');
	if (ops.length !== count) throw new Error(`batch: says ${count} ops, holds ${ops.length}`);
	return { sequence, ops };
}

/** @description A key's bytes as a Latin-1 string (every byte one char), so a `Map` can hold it. */
export function latin1(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => String.fromCharCode(b)).join('');
}

/**
 * @description Every live key → value of a LevelDB database made only of logs, replayed oldest log first.
 * @param dir - the database folder (`Local Storage\leveldb`)
 * @returns keys as Latin-1 strings (`latin1`) → value bytes; deleted keys are gone
 * @throws when the folder holds a table (`.ldb`/`.sst`), or a log doesn't read
 */
export function readLogDatabase(dir: string): Map<string, Uint8Array> {
	const names = readdirSync(dir);
	const tables = names.filter((n) => /\.(ldb|sst)$/.test(n));
	if (tables.length) throw new Error(`the database holds tables, which this reader doesn't read: ${tables.join(', ')}`);
	const logs = names.filter((n) => /^\d+\.log$/.test(n)).sort((a, b) => Number.parseInt(a) - Number.parseInt(b));
	const live = new Map<string, Uint8Array>();
	for (const log of logs) {
		for (const batch of logBatches(readFileSync(join(dir, log)))) {
			for (const op of batchOps(batch).ops) {
				if (op.value) live.set(latin1(op.key), op.value);
				else live.delete(latin1(op.key));
			}
		}
	}
	return live;
}

/** @description The LevelDB key Chromium keeps the localStorage item `name` under, for Obsidian's origin. */
export function localStorageKey(name: string): string {
	return `_app://obsidian.md\x00\x01${name}`;
}

/**
 * @description The string Blink stored as `value` (its format byte, then Latin-1 or UTF-16LE).
 * @throws on an unknown format byte or an odd UTF-16 length
 */
export function blinkText(value: Uint8Array): string {
	const [format, ...rest] = value;
	if (format === 1) return Buffer.from(rest).toString("latin1");
	if (format === 0 && rest.length % 2 === 0) return Buffer.from(rest).toString('utf16le');
	throw new Error(`not a value Blink stored (format byte ${format}, ${rest.length} bytes)`);
}
