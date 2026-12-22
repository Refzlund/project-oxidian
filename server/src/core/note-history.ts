import { utf8 } from '@oxidian/protocol';
import type { Sql } from './sql';

/** A note's text is kept at most this often while it's being edited: the text from before each editing stretch. */
export const NOTE_VERSION_EVERY_MS = 10 * 60_000;
/** Never two versions closer together than this. */
export const NOTE_VERSION_MIN_GAP_MS = 60_000;
/** A change from elsewhere keeps a version when the one before it was at least this long ago. */
export const NOTE_SOURCE_QUIET_MS = 2 * 60_000;
/** Where a note's last change came from is stored at most this often. */
const SOURCE_WRITE_MS = 30_000;
/** A change that takes out at least this many characters, and this share of the segments it changed, keeps one. */
export const NOTE_CUT_MIN = 200;
export const NOTE_CUT_SHARE = 0.3;
/** …and any change that takes out this many, whatever the share (a chapter of a large note). */
export const NOTE_CUT_ALWAYS = 1000;
/** At most this many versions per note, and this many bytes of them; the oldest go first. */
export const NOTE_VERSIONS_MAX = 100;
export const NOTE_HISTORY_BYTES_MAX = 64 * 1024 * 1024;
/** All notes' history together stays under this (a Durable Object holds 10 GB); the oldest go first. */
export const VAULT_HISTORY_BYTES_MAX = 2 * 1024 * 1024 * 1024;
/** Kept in parts no larger than this (a large note can be 16 MB; one SQLite value stays small). */
const PART = 1024 * 1024;

export interface NoteVersion {
	n: number;
	created: number;
	/** Bytes (UTF-8). */
	size: number;
	/** Who made the change that came after it (null: the server, or a restore). */
	by: string | null;
}

/**
 * Earlier texts of notes. When a note changes and its newest kept version is older than ten minutes, the text
 * from just before the change is kept, so each stretch of editing leaves one version behind. Kept 30 days.
 */
export class NoteHistory {
	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

	/**
	 * Whether a change to this note now should keep the text from before it. `source` is where it came from (a
	 * device's editor, a device catching up its disk changes, a widget); `cut` is how many characters it took out
	 * of the `base` characters of the segments it changed. Kept:
	 * - ten minutes after the newest kept text;
	 * - when it comes from elsewhere than the change before, and that one was two minutes ago or more (another
	 *   person, or a program after someone's writing; people typing together don't count, they're never quiet);
	 * - when it takes out a large share of the text (a rewrite, a wipe), even from the same place.
	 * Never more than one a minute, so nothing can push the useful versions out.
	 */
	due(fileId: string, source: string, cut: () => { removed: number; base: number } = () => ({ removed: 0, base: 0 })): boolean {
		const last = this.sql.all<{ created: number | null }>('SELECT MAX(created) AS created FROM note_versions WHERE file_id = ?', fileId)[0]?.created;
		const age = last == null ? Infinity : this.now() - last;
		if (age >= NOTE_VERSION_EVERY_MS) return true;
		if (age < NOTE_VERSION_MIN_GAP_MS) return false;
		const prev = this.lastSource(fileId);
		if (prev && prev.source !== source && this.now() - prev.at >= NOTE_SOURCE_QUIET_MS) return true;
		const { removed, base } = cut();
		return removed >= NOTE_CUT_ALWAYS || (removed >= NOTE_CUT_MIN && removed >= base * NOTE_CUT_SHARE);
	}

	/**
	 * Remembers where the note's last change came from. A change of source is stored at once (so an eviction can't
	 * lose it), but at most one every half minute: two people typing together switch every batch, and those switches
	 * are kept in memory until the next write. The same source is stored again at most every half minute.
	 */
	changedBy(fileId: string, source: string): void {
		const now = this.now();
		const stored = this.sql.all<{ source: string; at: number }>('SELECT source, at FROM note_sources WHERE file_id = ?', fileId)[0];
		const last = this.recent.get(fileId) ?? stored;
		let write = !stored || now - stored.at >= SOURCE_WRITE_MS;
		if (!write && last && last.source !== source) {
			const switched = this.switchedAt.get(fileId);
			write = switched === undefined || now - switched >= SOURCE_WRITE_MS;
			if (write) this.switchedAt.set(fileId, now);
		}
		if (!write) {
			if (this.recent.has(fileId) || stored?.source !== source) this.recent.set(fileId, { source, at: now });
			return;
		}
		this.recent.delete(fileId);
		this.sql.run('INSERT OR REPLACE INTO note_sources (file_id, source, at) VALUES (?, ?, ?)', fileId, source, now);
	}

	/** When each note's source last switched and was stored (see `changedBy`). */
	private readonly switchedAt = new Map<string, number>();

	/** Changes not stored yet (see `changedBy`). */
	private readonly recent = new Map<string, { source: string; at: number }>();

	private lastSource(fileId: string): { source: string; at: number } | undefined {
		return this.recent.get(fileId) ?? this.sql.all<{ source: string; at: number }>('SELECT source, at FROM note_sources WHERE file_id = ?', fileId)[0];
	}

	/**
	 * @description Keeps a note's text from just before an agent replaces it, when someone else changed it last: however
	 *   recent the newest version is, so what they just wrote can always be brought back. Asked before the write, while
	 *   the note's last source is still theirs.
	 * → KEY: not when another agent's machine changed it last. Two agents writing in turn would otherwise push a person's
	 *   versions out of the ones kept; between agents, `due` alone decides.
	 * @param text - the whole note's text now
	 * @param device - the device or machine about to write. A last change from an unknown place counts as someone else's
	 * @param by - who is about to write (`editorOf`), as in `keep`
	 * @returns the version's number; null when nothing was kept
	 */
	keepOthers(fileId: string, text: string, device: string, by: string | null): number | null {
		const last = this.lastDevice(fileId);
		if (last !== null && (last.device === device || last.agent)) return null;
		return this.keep(fileId, text, by);
	}

	/** The device or machine that changed a note last, and whether it is an agent's; null when that isn't known. */
	lastDevice(fileId: string): { device: string; agent: boolean } | null {
		// A source is a device and what it did: `<device>:live`, `<device>:sync`, `widget:<device>`.
		const device = this.lastSource(fileId)?.source.replace(/^widget:/, '').split(':')[0];
		return device === undefined ? null : { device, agent: this.sql.all('SELECT 1 FROM agent_machines WHERE device_id = ?', device).length > 0 };
	}

	/** Keeps `text` as a version, unless it's the same as the newest kept one. Returns its number, or null. */
	keep(fileId: string, text: string, by: string | null): number | null {
		const latest = this.sql.all<{ n: number }>('SELECT MAX(n) AS n FROM note_versions WHERE file_id = ?', fileId)[0]?.n ?? null;
		if (latest !== null && this.text(fileId, latest) === text) return null;
		// Numbers never come back once versions expire: a list left open never restores the wrong text.
		const next = this.sql.all<{ next: number }>('SELECT next FROM note_version_next WHERE file_id = ?', fileId)[0]?.next ?? 1;
		const n = Math.max(next, (latest ?? 0) + 1);
		this.sql.run('INSERT OR REPLACE INTO note_version_next (file_id, next) VALUES (?, ?)', fileId, n + 1);
		const bytes = utf8.encode(text);
		const parts = Math.max(1, Math.ceil(bytes.length / PART));
		this.sql.run('INSERT INTO note_versions (file_id, n, created, size, by_person, parts) VALUES (?, ?, ?, ?, ?, ?)', fileId, n, this.now(), bytes.length, by, parts);
		for (let i = 0; i < parts; i++)
			this.sql.run('INSERT INTO note_version_parts (file_id, n, part, data) VALUES (?, ?, ?, ?)', fileId, n, i, bytes.slice(i * PART, (i + 1) * PART));
		const extra = this.sql.all<{ n: number }>('SELECT n FROM note_versions WHERE file_id = ? ORDER BY n DESC LIMIT -1 OFFSET ?', fileId, NOTE_VERSIONS_MAX);
		for (const e of extra) this.drop(fileId, e.n);
		// By size: the newest is always kept, then as many as fit, newest first.
		let total = 0;
		for (const v of this.sql.all<{ n: number; size: number }>('SELECT n, size FROM note_versions WHERE file_id = ? ORDER BY n DESC', fileId)) {
			total += v.size;
			if (v.n !== n && total > NOTE_HISTORY_BYTES_MAX) this.drop(fileId, v.n);
		}
		let vault = this.sql.all<{ s: number | null }>('SELECT SUM(size) AS s FROM note_versions')[0]?.s ?? 0;
		while (vault > VAULT_HISTORY_BYTES_MAX) {
			const oldest = this.sql.all<{ file_id: string; n: number; size: number }>('SELECT file_id, n, size FROM note_versions ORDER BY created LIMIT 1')[0];
			if (!oldest || (oldest.file_id === fileId && oldest.n === n)) break;
			this.drop(oldest.file_id, oldest.n);
			vault -= oldest.size;
		}
		return n;
	}

	list(fileId: string): NoteVersion[] {
		return this.sql
			.all<{ n: number; created: number; size: number; by_person: string | null }>(
				'SELECT n, created, size, by_person FROM note_versions WHERE file_id = ? ORDER BY n DESC',
				fileId
			)
			.map((r) => ({ n: r.n, created: r.created, size: r.size, by: r.by_person }));
	}

	text(fileId: string, n: number): string | null {
		const parts = this.sql.all<{ data: Uint8Array | ArrayBuffer }>('SELECT data FROM note_version_parts WHERE file_id = ? AND n = ? ORDER BY part', fileId, n);
		if (!parts.length) return null;
		const chunks = parts.map((p) => (p.data instanceof Uint8Array ? p.data : new Uint8Array(p.data)));
		const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
		let at = 0;
		for (const c of chunks) {
			all.set(c, at);
			at += c.length;
		}
		return new TextDecoder().decode(all);
	}

	/** Drops versions made longer ago than `keepMs`. */
	collect(keepMs: number): void {
		for (const v of this.sql.all<{ file_id: string; n: number }>('SELECT file_id, n FROM note_versions WHERE created < ?', this.now() - keepMs))
			this.drop(v.file_id, v.n);
	}

	/** Every kept text of a note (it was handed to someone who mustn't read them). */
	dropFile(fileId: string): void {
		this.sql.run('DELETE FROM note_sources WHERE file_id = ?', fileId);
		this.recent.delete(fileId);
		this.switchedAt.delete(fileId);
		this.sql.run('DELETE FROM note_version_parts WHERE file_id = ?', fileId);
		this.sql.run('DELETE FROM note_versions WHERE file_id = ?', fileId);
	}

	private drop(fileId: string, n: number): void {
		this.sql.run('DELETE FROM note_version_parts WHERE file_id = ? AND n = ?', fileId, n);
		this.sql.run('DELETE FROM note_versions WHERE file_id = ? AND n = ?', fileId, n);
	}
}
