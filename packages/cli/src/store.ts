/*
	──────────────────────────────
	     What a machine remembers
	──────────────────────────────
	The engine's `LocalStore` as files outside the synced folder. One file, `log`, holds a line per change (`<check> <json>`),
	so a change is one write at its end; it is written anew without what is out of date once that outweighs the rest. A
	value too large for a line is a file of its own in `values/`, named by its line.

	→ KEY: a kill at any moment leaves whole values only. The log's last line may be cut short: it fails its check and is
	  dropped. A large value is on the disk before the line that names it, and the one it replaces goes only after that line.
	→ KEY: only one process may have it open (`Lock`).
*/
import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { fromBase64, randomId, toBase64 } from '@oxidian/protocol';
import type { LocalStore } from '@oxidian/sync-client';
import { replaceFile, syncFolder } from './disk';

/** Encoded values longer than this get a file of their own, read when asked for. */
const LARGE = 4096;
/** The log is written anew when it holds this many lines out of date, and more of those than of the others. */
const STALE_LINES = 2000;

/** Marks what JSON has no form for: `{ [TAG]: 'u8', v: base64 }`. An object with such a key itself is wrapped as `o`. */
const TAG = '$';

function pack(value: unknown): unknown {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
	if (typeof value === 'number') {
		if (Number.isFinite(value)) return value;
		throw new TypeError(`the store can't keep the number ${value}`);
	}
	if (value === undefined) return { [TAG]: 'none' };
	if (value instanceof Uint8Array) return { [TAG]: 'u8', v: toBase64(value) };
	if (Array.isArray(value)) return value.map(pack);
	if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
		const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pack(v)]));
		return TAG in value ? { [TAG]: 'o', v: out } : out;
	}
	// Written as JSON it would come back as something else (a Map as `{}`), found out only after a restart.
	throw new TypeError(`the store can't keep a ${typeof value === 'object' ? value.constructor?.name : typeof value}`);
}

function unpack(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map(unpack);
	const tagged = value as Record<string, unknown>;
	const fields = (from: object) => Object.fromEntries(Object.entries(from).map(([k, v]) => [k, unpack(v)]));
	if (!(TAG in tagged)) return fields(tagged);
	if (tagged[TAG] === 'u8') return fromBase64(tagged.v as string);
	return tagged[TAG] === 'o' ? fields(tagged.v as object) : undefined;
}

/** A value as text, and back: everything `structuredClone` keeps of what the engine stores. */
export const encodeValue = (value: unknown): string => JSON.stringify(pack(value));
export const decodeValue = (text: string): unknown => unpack(JSON.parse(text));

const check = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const line = (record: LogRecord): string => {
	const json = JSON.stringify(record);
	return `${check(json)} ${json}\n`;
};

/** A line of the log: `k`'s value from now on is `t` (encoded) or the file `f`; neither: it's deleted. */
interface LogRecord {
	k: string;
	t?: string;
	f?: string;
}

/** A value held now: its encoded text, or the file it's in. */
interface Held {
	text?: string;
	file?: string;
}

interface Change {
	record: LogRecord;
	/** The held value it makes (none for a delete), whose text goes to a file when it's large. */
	held?: Held;
	/** What its key held before: may still be on its way to a file, but has got there once this change's turn comes. */
	old?: Held;
	/** Done only once a power cut couldn't take it either (`LocalStore.set`). */
	sure?: boolean;
	done: () => void;
	failed: (e: unknown) => void;
}

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';

export class FileStore implements LocalStore {
	private readonly held = new Map<string, Held>();
	private file!: FileHandle;
	/** Bytes of the log that hold whole lines; the next one goes here. */
	private end = 0;
	private lines = 0;
	private staleLines = STALE_LINES;
	private waiting: Change[] = [];
	private writing: Promise<void> | null = null;
	/** Set once a write failed: memory is then ahead of the disk, so nothing more may be built on it, until it's opened anew. */
	private broken: unknown = null;
	/** Told of that failure, once. Whoever has the store open must stop, or it would go on without ever syncing again. */
	onBroken: (e: unknown) => void = () => {};
	/** The log couldn't be read to its end when it was opened, so the store began anew (see `load`). */
	damaged = false;

	private constructor(private readonly dir: string) {}

	private at(...parts: string[]): string {
		return join(this.dir, ...parts);
	}

	/** Opens the store in `dir`, making it when it isn't there. */
	static async open(dir: string): Promise<FileStore> {
		const store = new FileStore(dir);
		await mkdir(store.at('values'), { recursive: true, mode: 0o700 });
		await store.load();
		return store;
	}

	/**
	 * Reads the log. A cut-off last line is what a kill leaves, and is dropped. A bad line with good ones after it is a
	 * damaged file: what follows was built on it, so the store begins anew, as it does when a value's file is gone. That loses no work: the engine then takes the
	 * folder's files for ones it hasn't met, and compares each with the server's.
	 */
	private async load(): Promise<void> {
		const bytes = await readFile(this.at('log')).catch((e: unknown) => {
			if (isMissing(e)) return Buffer.alloc(0);
			throw e;
		});
		let bad = false;
		for (let from = 0; from < bytes.length; ) {
			const to = bytes.indexOf(10, from);
			const record = to < 0 ? null : readLine(bytes.toString('utf8', from, to));
			if (!record) bad = true;
			else if (bad) {
				this.damaged = true;
				break;
			} else {
				this.lines++;
				this.end = to + 1;
				if (record.t === undefined && record.f === undefined) this.held.delete(record.k);
				else this.held.set(record.k, { text: record.t, file: record.f });
			}
			if (to < 0) break;
			from = to + 1;
		}
		// A power cut may keep a line and lose the file it names, on a disk that doesn't write in the order it's asked to.
		const kept = new Set(await readdir(this.at('values')));
		if ([...this.held.values()].some((h) => h.file !== undefined && !kept.has(h.file))) this.damaged = true;
		if (this.damaged) {
			this.held.clear();
			this.end = this.lines = 0;
			await rename(this.at('log'), this.at('log.damaged'));
		}

		// Made when it isn't there, then opened for writing at a place (`a` always writes at the end).
		await (await open(this.at('log'), 'a', 0o600)).close();
		this.file = await open(this.at('log'), 'r+');
		await this.file.truncate(this.end);
		const used = new Set([...this.held.values()].map((h) => h.file));
		// Left by a kill between a value's file and its line, or between a line and the removal of what it replaced.
		for (const name of kept) if (!used.has(name)) await rm(this.at('values', name), { force: true });
	}

	async get<T>(key: string): Promise<T | undefined> {
		for (;;) {
			const held = this.held.get(key);
			if (!held) return undefined;
			if (held.text !== undefined) return decodeValue(held.text) as T;
			try {
				return decodeValue(await readFile(this.at('values', held.file!), 'utf8')) as T;
			} catch (e) {
				// Replaced while it was opened: the newer value is there by now.
				if (isMissing(e) && this.held.get(key) !== held) continue;
				throw e;
			}
		}
	}

	set(key: string, value: unknown, sure = false): Promise<void> {
		const text = encodeValue(value);
		const old = this.held.get(key);
		const held: Held = { text };
		this.held.set(key, held);
		return this.queue({ record: { k: key, t: text }, held, sure }, old);
	}

	delete(key: string): Promise<void> {
		const old = this.held.get(key);
		if (!old) return Promise.resolve();
		this.held.delete(key);
		return this.queue({ record: { k: key } }, old);
	}

	async keys(prefix: string): Promise<string[]> {
		return this.keysNow(prefix);
	}

	/** `keys`, for who can't wait. */
	keysNow(prefix: string): string[] {
		return [...this.held.keys()].filter((k) => k.startsWith(prefix));
	}

	private queue(change: Pick<Change, 'record' | 'held' | 'sure'>, old: Held | undefined): Promise<void> {
		if (this.broken) return Promise.reject(this.broken);
		return new Promise((done, failed) => {
			this.waiting.push({ ...change, old, done, failed });
			this.writing ??= this.writeAll();
		});
	}

	/** Writes what waits, everything that came meanwhile in one go, until nothing does. */
	private async writeAll(): Promise<void> {
		// What is set together (a record's two keys) goes in one write.
		await Promise.resolve();
		while (this.waiting.length) {
			const changes = this.waiting;
			this.waiting = [];
			try {
				const text: string[] = [];
				for (const c of changes) text.push(line(await this.placed(c)));
				const bytes = Buffer.from(text.join(''));
				for (let at = 0; at < bytes.length; ) at += (await this.file.write(bytes, at, bytes.length - at, this.end + at)).bytesWritten;
				// A kill loses nothing that was written; a power cut may, until the disk itself has it.
				if (changes.some((c) => c.sure)) await this.file.datasync();
				this.end += bytes.length;
				this.lines += changes.length;
			} catch (e) {
				this.broken = e;
				// Half a line would hide every later one, had there been any. The next start drops it as well.
				await this.file.truncate(this.end).catch(() => undefined);
				for (const c of [...changes, ...this.waiting.splice(0)]) c.failed(e);
				this.onBroken(e);
				break;
			}
			for (const c of changes) c.done();
			try {
				for (const c of changes) if (c.old?.file) await rm(this.at('values', c.old.file), { force: true });
				if (this.lines - this.held.size > Math.max(this.staleLines, this.held.size)) await this.rewrite();
			} catch {
				// RECOVER: nothing is lost, it only takes more room: the next start clears the files away, and the log is
				// written anew later (another program holding it for a moment is the usual reason).
				this.staleLines = this.lines * 2;
			}
		}
		// → GOTCHA: in the same step as the last look at `waiting`: a change that came between the two would wait for ever.
		this.writing = null;
	}

	/** The record to write for a change, its value put in a file first when it's large. */
	private async placed({ record, held }: Change): Promise<LogRecord> {
		if (!held || record.t === undefined || record.t.length <= LARGE) return record;
		const name = randomId(12);
		const file = await open(this.at('values', name), 'wx', 0o600);
		try {
			await file.writeFile(record.t);
			// On the disk before its line is, or a power cut could keep the line alone.
			await file.sync();
		} finally {
			await file.close();
		}
		// Its name too, which some disks keep apart from what is in it.
		await syncFolder(this.at('values'));
		held.file = name;
		held.text = undefined;
		return { k: record.k, f: name };
	}

	/** Writes the log anew with only what holds now, and puts it in the old one's place. */
	private async rewrite(): Promise<void> {
		// Changes still waiting are in `held` already, not in their files: they're written again after, which is harmless.
		const records = [...this.held].map(([k, h]): LogRecord => (h.file === undefined ? { k, t: h.text } : { k, f: h.file }));
		const bytes = Buffer.from(records.map(line).join(''));
		const next = await open(this.at('log.new'), 'w', 0o600);
		try {
			await next.writeFile(bytes);
			await next.sync();
		} finally {
			await next.close();
		}
		// Windows renames over no open file.
		await this.file.close();
		try {
			await replaceFile(this.at('log.new'), this.at('log'));
			this.end = bytes.length;
			this.lines = records.length;
		} finally {
			// The old log when it couldn't be replaced: as good, only longer.
			this.file = await open(this.at('log'), 'r+');
		}
	}

	/** Waits for what is being written, flushes it to the disk, and lets go of the files. */
	async close(): Promise<void> {
		while (this.writing) await this.writing;
		this.broken ??= new Error('the store is closed');
		await this.file.sync().catch(() => undefined);
		await this.file.close();
	}
}

/** A line's record, or null when it's cut off or damaged. */
function readLine(text: string): LogRecord | null {
	const json = text.slice(17);
	if (text[16] !== ' ' || check(json) !== text.slice(0, 16)) return null;
	return JSON.parse(json) as LogRecord;
}

