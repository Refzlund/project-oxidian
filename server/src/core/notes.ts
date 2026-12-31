import { LIMITS, SyncError } from '@oxidian/protocol';
import { readFacts, isPrivate, storedFacts } from '@oxidian/metadata';
import { docFrom, joinParts, splitUpdate, textOf, Y } from '@oxidian/notes';
import { bytes, type Sql } from './sql';

interface Loaded {
	doc: Y.Doc;
	stored: number;
	used: number;
	/** Rough memory cost: two bytes per character of text. */
	cost: number;
}

export interface NoteFacts {
	private: boolean;
	facts: string;
	/** A new note's first state holds no text but white space (Obsidian's "New note"); only `create` says. */
	empty?: boolean;
}

/** Durable Object SQLite refuses rows over 2 MB, so every stored update is cut into parts of at most 1 MB. */
const PART_MAX = 1024 * 1024;
/**
 * Small updates are merged into the note's newest stored row while it's under this size: typing writes one row
 * per batch either way, but then a compaction deletes a few rows rather than one per batch (deletes are billed).
 */
const TAIL_MAX = 64 * 1024;
/**
 * The state vector of a device that has nothing of a document: no clients.
 * → GOTCHA: written out, not asked of a new document. That one draws a random number for its id, which a Worker may not do before its first
 *   request: it wouldn't start at all, and only on Cloudflare.
 */
const NOTHING = new Uint8Array([0]);

/**
 * Keeps the Yjs documents of notes being edited, and reads their facts itself after each change, so access
 * rules never depend on what a device claims. Least recently used documents are dropped past the memory budget.
 */
export class NoteHost {
	private readonly loaded = new Map<string, Loaded>();
	private clock = 0;

	constructor(private readonly sql: Sql) {}

	/** A new note: validates and stores its first state. A note whose facts can't be read starts private. */
	create(fileId: string, update: Uint8Array, path: string): NoteFacts {
		let doc: Y.Doc;
		try {
			doc = docFrom(update);
		} catch {
			throw new SyncError('bad-request');
		}
		this.store(fileId, update);
		this.remember(fileId, { doc, stored: 1, used: 0, cost: 0 });
		const text = textOf(doc).toString();
		return { ...factsOf(path, text, true), empty: !text.trim() };
	}

	text(fileId: string): string {
		return textOf(this.load(fileId).doc).toString();
	}

	/** What a peer with `stateVector` is missing, plus the server's own state vector. */
	state(fileId: string, stateVector: Uint8Array): { update: Uint8Array; sv: Uint8Array } {
		const { doc } = this.load(fileId);
		let missing: Uint8Array;
		try {
			missing = Y.encodeStateAsUpdate(doc, stateVector);
		} catch {
			throw new SyncError('bad-request');
		}
		return { update: missing, sv: Y.encodeStateVector(doc) };
	}

	/**
	 * All of a document's state, for somebody who has nothing of it.
	 * → KEY: one that wasn't loaded isn't kept: a device that joins asks for thousands in a row, none of which anybody has open.
	 */
	whole(fileId: string): { update: Uint8Array; sv: Uint8Array } {
		const isLoaded = this.loaded.has(fileId);
		try {
			return this.state(fileId, NOTHING);
		} finally {
			if (!isLoaded) this.forget(fileId);
		}
	}

	/**
	 * Applies a device's update. Returns null when it changed nothing (Yjs emits no update event then; deletions
	 * do emit one, though they don't move the state vector). Otherwise the note's facts, read again only when the
	 * text changed. `wasPrivate` is what a failed read keeps (failing closed). Call inside a transaction: if
	 * storing fails, the loaded document is dropped so memory never runs ahead of storage.
	 * → KEY: `update` in the answer is what the document itself says changed, and that is what is stored and to be passed
	 *   on, not the update as it came. A piece that builds on one the server doesn't have can't be used: Yjs would keep it
	 *   aside and take it in once the other came, saying so only then, so storage and the other devices never got it. No
	 *   document here holds such a piece (`dropWaiting`): whoever has it still sees it missing in the state vector.
	 * @param options.whole - refuse an update with such a piece, and take nothing of it: for one sent as it was typed,
	 *   whose sender has the missing piece and is to send all of it again. Without it, the rest is taken.
	 * @throws SyncError `conflict` when it was refused so. (Every device since 0.7.0 answers that by catching up.)
	 */
	apply(
		fileId: string,
		update: Uint8Array,
		path: string,
		wasPrivate: boolean,
		options: { facts?: boolean; whole?: boolean; check?: (text: string) => void } = {}
	): { facts: NoteFacts | null; textChanged: boolean; before: string; after: string; update: Uint8Array } | null {
		const entry = this.load(fileId);
		const textBefore = textOf(entry.doc).toString();
		let change = null as Uint8Array | null;
		const take = (made: Uint8Array) => void (change = made);
		entry.doc.on('update', take);
		try {
			Y.applyUpdate(entry.doc, update, 'remote');
		} catch {
			this.forget(fileId);
			throw new SyncError('bad-request');
		} finally {
			entry.doc.off('update', take);
		}
		if (dropWaiting(entry.doc) && options.whole) {
			if (change) this.forget(fileId);
			throw new SyncError('conflict');
		}
		if (!change) return null;
		try {
			// A segment pushed past its cap is refused before anything is stored.
			options.check?.(textOf(entry.doc).toString());
			if (this.store(fileId, change, true)) entry.stored++;
			if (entry.stored >= LIMITS.compactEvery) this.compact(fileId, entry);
		} catch (e) {
			this.forget(fileId);
			throw e;
		}
		const text = textOf(entry.doc).toString();
		entry.cost = text.length * 2;
		this.evict();
		const textChanged = text !== textBefore;
		return { facts: textChanged && options.facts !== false ? factsOf(path, text, wasPrivate) : null, textChanged, before: textBefore, after: text, update: change };
	}

	/** Whether the document holds everything `update` says: applied, it would change nothing. */
	has(key: string, update: Uint8Array): boolean {
		const { doc } = this.load(key);
		try {
			return Y.snapshotContainsUpdate(Y.snapshot(doc), update);
		} catch {
			throw new SyncError('bad-request');
		}
	}

	/**
	 * Whether there is text in the document now that whoever has `stateVector` of it hasn't got. What was typed since and is out
	 * again, or was only taken out, is no text.
	 */
	textBeyond(key: string, stateVector: Uint8Array): boolean {
		const { store } = this.load(key).doc;
		let theirs: Map<number, number>;
		try {
			theirs = Y.decodeStateVector(stateVector);
		} catch {
			throw new SyncError('bad-request');
		}
		for (const [client, structs] of store.clients) {
			const known = theirs.get(client) ?? 0;
			for (let i = structs.length - 1; i >= 0; i--) {
				const struct = structs[i];
				if (struct.id.clock + struct.length <= known) break;
				if (struct instanceof Y.Item && !struct.deleted && struct.countable) return true;
			}
		}
		return false;
	}

	forget(fileId: string): void {
		this.loaded.get(fileId)?.doc.destroy();
		this.loaded.delete(fileId);
	}

	/** A new segment's first state (validated), without reading facts. Returns its text. */
	createSegment(key: string, update: Uint8Array): string {
		let doc: Y.Doc;
		try {
			doc = docFrom(update);
		} catch {
			throw new SyncError('bad-request');
		}
		this.store(key, update);
		this.remember(key, { doc, stored: 1, used: 0, cost: 0 });
		return textOf(doc).toString();
	}

	stateVector(key: string): Uint8Array {
		return Y.encodeStateVector(this.load(key).doc);
	}

	/** Drops a segment that a layout change replaced, once its kept copy is collected: its stored updates too. */
	remove(key: string): void {
		this.forget(key);
		this.sql.run('DELETE FROM note_parts WHERE file_id = ?', key);
	}

	/** Stores an update; returns whether that made a new stored row (rather than growing the newest one). */
	private store(fileId: string, update: Uint8Array, gather = false): boolean {
		const last = this.sql.all<{ n: number | null }>('SELECT MAX(upd) AS n FROM note_parts WHERE file_id = ?', fileId)[0]?.n ?? 0;
		if (gather && last > 0 && update.length < TAIL_MAX) {
			const rows = this.sql.all<{ part: number; data: Uint8Array }>('SELECT part, data FROM note_parts WHERE file_id = ? AND upd = ?', fileId, last);
			if (rows.length === 1 && rows[0].part === 0) {
				const tail = bytes(rows[0].data);
				if (tail.length + update.length <= TAIL_MAX) {
					let merged: Uint8Array | null = null;
					try {
						merged = Y.mergeUpdates([tail, update]);
					} catch {
						// A damaged stored row: the update goes in a row of its own.
					}
					if (merged) {
						this.sql.run('UPDATE note_parts SET data = ? WHERE file_id = ? AND upd = ? AND part = 0', merged, fileId, last);
						return false;
					}
				}
			}
		}
		splitUpdate(update, PART_MAX).forEach((part, i) =>
			this.sql.run('INSERT INTO note_parts (file_id, upd, part, data) VALUES (?, ?, ?, ?)', fileId, last + 1, i, part)
		);
		return true;
	}

	private compact(fileId: string, entry: Loaded): void {
		const merged = Y.encodeStateAsUpdate(entry.doc);
		this.sql.tx(() => {
			this.sql.run('DELETE FROM note_parts WHERE file_id = ?', fileId);
			this.store(fileId, merged);
		});
		entry.stored = 1;
	}

	private load(fileId: string): Loaded {
		const hit = this.loaded.get(fileId);
		if (hit) {
			hit.used = ++this.clock;
			return hit;
		}
		const rows = this.sql.all<{ upd: number; data: Uint8Array }>(
			'SELECT upd, data FROM note_parts WHERE file_id = ? ORDER BY upd, part',
			fileId
		);
		if (!rows.length) throw new SyncError('not-found');
		const doc = new Y.Doc();
		let stored = 0;
		doc.transact(() => {
			for (let i = 0; i < rows.length; ) {
				const parts: Uint8Array[] = [];
				const upd = rows[i].upd;
				for (; i < rows.length && rows[i].upd === upd; i++) parts.push(bytes(rows[i].data));
				stored++;
				try {
					Y.applyUpdate(doc, joinParts(parts));
				} catch {
					// A damaged stored update is skipped rather than making the note unreadable forever.
				}
			}
		});
		const entry = { doc, stored, used: 0, cost: textOf(doc).length * 2 };
		this.remember(fileId, entry);
		return entry;
	}

	private remember(fileId: string, entry: Loaded): void {
		// (Stored by a server from before `apply` refused them.)
		dropWaiting(entry.doc);
		entry.used = ++this.clock;
		entry.cost ||= textOf(entry.doc).length * 2;
		this.loaded.set(fileId, entry);
		this.evict(fileId);
	}

	/** Drops least recently used documents while the loaded ones cost more than the budget. */
	private evict(keep?: string): void {
		let total = 0;
		for (const e of this.loaded.values()) total += e.cost;
		while (total > LIMITS.noteMemoryBudget && this.loaded.size > 1) {
			let oldest: string | null = null;
			let min = Infinity;
			for (const [id, e] of this.loaded)
				if (id !== keep && e.used < min) {
					min = e.used;
					oldest = id;
				}
			if (!oldest) return;
			total -= this.loaded.get(oldest)!.cost;
			this.forget(oldest);
		}
	}
}

/**
 * @description Takes out of the document the pieces it can't use yet, because they build on others it doesn't have. They
 *   show neither in its text nor in its state vector, but Yjs hands them on with the rest.
 * @returns whether there were any
 */
function dropWaiting({ store }: Y.Doc): boolean {
	const waited = store.pendingStructs !== null || store.pendingDs !== null;
	store.pendingStructs = null;
	store.pendingDs = null;
	return waited;
}

/**
 * Reads a note's facts; when they can't be read, the note keeps `fallback` privacy (fail closed). A note whose
 * frontmatter isn't valid YAML keeps the rest of its facts beside the error, for views (`storedFacts`).
 */
export function factsOf(path: string, text: string, fallback: boolean): NoteFacts {
	const result = readFacts(path, text);
	return { private: result.ok ? isPrivate(result.value.properties) : fallback, facts: JSON.stringify(storedFacts(result)) };
}
