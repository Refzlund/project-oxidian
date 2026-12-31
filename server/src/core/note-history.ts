import { SyncError, utf8 } from '@oxidian/protocol';
import { AGENT_EDITOR } from './access';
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
/** All notes' history together stays under this (a Durable Object holds 10 GB); the oldest go first. What agents' changes keep is apart: */
export const VAULT_HISTORY_BYTES_MAX = 2 * 1024 * 1024 * 1024;
/**
 * …one workspace's changes may have this much kept, and all of them together this much. Past it a workspace's own earlier texts
 * go, and once only others' are left its change is refused (`history-full`): what a person wrote is never dropped for it.
 */
export const AGENT_HISTORY_BYTES_MAX = 256 * 1024 * 1024;
export const AGENTS_HISTORY_BYTES_MAX = 2 * 1024 * 1024 * 1024;
/** Kept in parts no larger than this (a large note can be 16 MB; one SQLite value stays small). */
const PART = 1024 * 1024;
/** SQL: a version kept because an agent changed the note. */
const BY_AGENT = `by_person LIKE '${AGENT_EDITOR}%'`;

const isAgent = (by: string | null | undefined): boolean => !!by?.startsWith(AGENT_EDITOR);
/** Who wrote a text of which only this is known: not an agent. */
const SOMEONE = 'someone';

/** Whose text a version is (`note_versions.own`). */
const TEXT = {
	/** A person's, or nobody knows whose. */
	person: 0,
	/** The agent's that then replaced it: the only ones its changes may push out. */
	own: 1,
	/** An agent's, replaced by a person or another agent. */
	agents: 2
} as const;

/** Where a note's last change came from. `by`: who made it (`editorOf`); null from before that was kept. `several`: see `NoteHistory.bySeveral`. */
interface Source {
	source: string;
	at: number;
	by: string | null;
	several?: true;
}

/** Stands behind a source in `note_sources` that is `several`. What reads it without knowing of this still finds the device (`deviceOf`). */
const SEVERAL = ':several';

/** A piece of a kept text, as the platform hands bytes over. */
interface Part {
	data: Uint8Array | ArrayBuffer;
}

/** The device a change came from. A source is a device and what it did: `<device>:live`, `<device>:sync`, `widget:<device>`. */
export const deviceOf = (source: string): string => source.replace(/^widget:/, '').split(':')[0];

/** A kept text, put together from its pieces in their order; null when there are none. */
function textOf(parts: readonly Part[]): string | null {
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
		private readonly now: () => number,
		/** Bytes: of what people's changes keep, one workspace's, and all of theirs together. Smaller only in tests. */
		readonly limits = { vault: VAULT_HISTORY_BYTES_MAX, agent: AGENT_HISTORY_BYTES_MAX, agents: AGENTS_HISTORY_BYTES_MAX }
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
	 * → KEY: that an agent's writing isn't the last any more is stored at once: until then what a person just wrote would count
	 *   as the agent's own, which it may push out (`keep`).
	 * @param by - who made it (`editorOf`)
	 */
	changedBy(fileId: string, source: string, by: string | null): void {
		const now = this.now();
		const stored = this.stored(fileId);
		const last = this.recent.get(fileId) ?? stored;
		let write = !stored || now - stored.at >= SOURCE_WRITE_MS || (isAgent(stored.by) && stored.by !== by);
		if (!write && last && last.source !== source) {
			const switched = this.switchedAt.get(fileId);
			write = switched === undefined || now - switched >= SOURCE_WRITE_MS;
			if (write) this.switchedAt.set(fileId, now);
		}
		if (!write) {
			if (stored && !stored.several && deviceOf(stored.source) !== deviceOf(source)) this.bySeveral(fileId);
			if (this.recent.has(fileId) || stored?.source !== source || stored.by !== by || stored.several) this.recent.set(fileId, { source, at: now, by });
			return;
		}
		this.recent.delete(fileId);
		this.sql.run('INSERT OR REPLACE INTO note_sources (file_id, source, at, by_person) VALUES (?, ?, ?, ?)', fileId, source, now, by);
	}

	/**
	 * The last words in a note aren't, or may not be, those of the device that is said to have changed it last, or it hadn't heard of all below them: another
	 * wrote too, within the half minute in which that isn't stored (`changedBy`), or by a change `changedBy` isn't told of. Stored at once and only once, until
	 * a source is again: only so is it known after an eviction that nobody can be taken to know what is in the note. All else goes by that source as before.
	 */
	bySeveral(fileId: string): void {
		const recent = this.recent.get(fileId);
		if (recent) recent.several = true;
		this.sql.run('UPDATE note_sources SET source = source || ? WHERE file_id = ? AND source NOT LIKE ?', SEVERAL, fileId, `%${SEVERAL}`);
	}

	/**
	 * A change `changedBy` isn't told of (a restore, a text written anew) made a note someone's. Whose is written down only when
	 * that was an agent's until now: it matters for nothing else. The device stays the one before: `bySeveral`.
	 */
	takenOver(fileId: string, by: string): void {
		const last = this.lastSource(fileId);
		if (this.isAgents(fileId) && last?.by !== by) this.changedBy(fileId, last?.source ?? 'server', by);
		this.bySeveral(fileId);
	}

	/**
	 * `changedBy` for an agent's change that took nothing out of a text `isAgents` says isn't an agent's, and before which no
	 * version was kept: the text stays that person's. Said to be the agent's, what they wrote would be in no version when the
	 * agent takes it out next.
	 */
	addedTo(fileId: string, source: string): void {
		const by = this.lastSource(fileId)?.by;
		this.changedBy(fileId, source, by && !isAgent(by) ? by : SOMEONE);
	}

	/** When each note's source last switched and was stored (see `changedBy`). */
	private readonly switchedAt = new Map<string, number>();

	/** Changes not stored yet (see `changedBy`). */
	private readonly recent = new Map<string, Source>();

	private lastSource(fileId: string): Source | undefined {
		return this.recent.get(fileId) ?? this.stored(fileId);
	}

	private stored(fileId: string): Source | undefined {
		const [row] = this.sql.all<Source>('SELECT source, at, by_person AS by FROM note_sources WHERE file_id = ?', fileId);
		return row?.source.endsWith(SEVERAL) ? { ...row, source: row.source.slice(0, -SEVERAL.length), several: true } : row;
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
		if (last !== null && (last.agent || (last.device === device && !this.lastSource(fileId)?.by))) return null;
		return this.keep(fileId, text, by);
	}

	/**
	 * The device or machine that changed a note last, and whether it is an agent's; null when that isn't known. `several`: the last words needn't be that
	 * device's, nor need it know of all the others' (`bySeveral`).
	 */
	lastDevice(fileId: string): { device: string; agent: boolean; several: boolean } | null {
		const last = this.lastSource(fileId);
		if (!last) return null;
		const device = deviceOf(last.source);
		return { device, several: !!last.several, agent: last.by === null ? this.sql.all('SELECT 1 FROM agent_machines WHERE device_id = ?', device).length > 0 : isAgent(last.by) };
	}

	/** Whether the text a note has now is an agent's, any one's: it wrote last, or made the note and nobody wrote in it since. */
	isAgents(fileId: string): boolean {
		return this.lastDevice(fileId)?.agent ?? this.sql.all('SELECT 1 FROM agent_files WHERE file_id = ? AND made = 1', fileId).length > 0;
	}

	/** Whether the text a note has now is a workspace's own: it wrote last, or made the note and nobody wrote in it since. */
	isOwn(fileId: string, agent: string): boolean {
		const last = this.lastSource(fileId);
		if (last) return last.by === agent;
		return this.sql.all('SELECT 1 FROM agent_files WHERE agent_id = ? AND file_id = ? AND made = 1', agent.slice(AGENT_EDITOR.length), fileId).length > 0;
	}

	/**
	 * @description Keeps `text` as a version, unless it's the same as the newest kept one. What is over the limits then goes, the
	 *   oldest first: of what people's changes keep, for a person's; of the workspace's own earlier texts, for an agent's.
	 * → KEY: an agent's change never drops anything else, in this note or another. Deleted notes are only here, so whoever can
	 *   fill the history could otherwise erase what a person deleted or wrote before.
	 * @param by - who is about to replace or delete it (`editorOf`); null: the server, or a restore
	 * @returns its number, or null: also for an agent's own text, once others' fill its share
	 * @throws history-full for an agent replacing someone else's text, when only others' are left to drop: its change must not be
	 *   made then
	 */
	keep(fileId: string, text: string, by: string | null): number | null {
		// Whole or not at all: a text left behind by a refused change would say there is a fresh one, and let the next through (`due`).
		return this.sql.tx(() => this.store(fileId, text, by));
	}

	/**
	 * @description `keep` for a note that is being deleted. Its newest kept text is what it can be brought back as, and says since
	 *   when: one that is just this text already, from before some change that was taken back, counts from now, as any other would.
	 */
	keepDeleted(fileId: string, text: string, by: string): void {
		if (this.keep(fileId, text, by) !== null) return;
		const newest = this.sql.all<{ n: number }>('SELECT MAX(n) AS n FROM note_versions WHERE file_id = ?', fileId)[0]?.n ?? null;
		if (newest === null || this.text(fileId, newest) !== text) return;
		this.sql.run('UPDATE note_versions SET created = ? WHERE file_id = ? AND n = ?', this.now(), fileId, newest);
		// What a person deletes is theirs to bring back: no agent's later changes push it out.
		if (!isAgent(by)) this.sql.run('UPDATE note_versions SET by_person = ?, own = ? WHERE file_id = ? AND n = ?', by, this.isAgents(fileId) ? TEXT.agents : TEXT.person, fileId, newest);
	}

	private store(fileId: string, text: string, by: string | null): number | null {
		const latest = this.sql.all<{ n: number }>('SELECT MAX(n) AS n FROM note_versions WHERE file_id = ?', fileId)[0]?.n ?? null;
		if (latest !== null && this.text(fileId, latest) === text) return null;
		// Numbers never come back once versions expire: a list left open never restores the wrong text.
		const next = this.sql.all<{ next: number }>('SELECT next FROM note_version_next WHERE file_id = ?', fileId)[0]?.next ?? 1;
		const n = Math.max(next, (latest ?? 0) + 1);
		this.sql.run('INSERT OR REPLACE INTO note_version_next (file_id, next) VALUES (?, ?)', fileId, n + 1);
		const bytes = utf8.encode(text);
		const parts = Math.max(1, Math.ceil(bytes.length / PART));
		const agent = isAgent(by) ? by : null;
		const own = agent && this.isOwn(fileId, agent) ? TEXT.own : this.isAgents(fileId) ? TEXT.agents : TEXT.person;
		this.sql.run(
			'INSERT INTO note_versions (file_id, n, created, size, by_person, parts, own) VALUES (?, ?, ?, ?, ?, ?, ?)',
			fileId,
			n,
			this.now(),
			bytes.length,
			by,
			parts,
			own
		);
		for (let i = 0; i < parts; i++)
			this.sql.run('INSERT INTO note_version_parts (file_id, n, part, data) VALUES (?, ?, ?, ?)', fileId, n, i, bytes.slice(i * PART, (i + 1) * PART));
		if (agent) {
			this.dropOver(fileId, n, `by_person = ? AND own = ${TEXT.own}`, agent);
			if (!this.fitAgent(agent, fileId, n)) {
				if (own !== TEXT.own) throw new SyncError('history-full');
				this.drop(fileId, n);
				return null;
			}
		} else {
			this.dropOver(fileId, n, `(by_person IS NULL OR NOT ${BY_AGENT})`);
			if (!this.fitVault(fileId, n)) return null;
		}
		return n;
	}

	/** Of a note's versions that `which` names, drops those over the limits of one note; `n`, just kept, always stays. */
	private dropOver(fileId: string, n: number, which: string, ...params: string[]): void {
		let count = 0;
		let total = 0;
		for (const v of this.sql.all<{ n: number; size: number }>(`SELECT n, size FROM note_versions WHERE file_id = ? AND ${which} ORDER BY n DESC`, fileId, ...params)) {
			count++;
			total += v.size;
			if (v.n !== n && (count > NOTE_VERSIONS_MAX || total > NOTE_HISTORY_BYTES_MAX)) this.drop(fileId, v.n);
		}
	}

	/**
	 * The history of the vault within its limit, what agents' changes keep left out of it. Agents' texts go first: a person who
	 * deletes a folder an agent filled would otherwise pay for it with their own history. `n`, just kept, stays when it is a
	 * person's.
	 * @returns whether it did
	 */
	private fitVault(fileId: string, n: number): boolean {
		const kept = `(by_person IS NULL OR NOT ${BY_AGENT})`;
		let stays = true;
		let vault = this.sql.all<{ s: number | null }>(`SELECT SUM(size) AS s FROM note_versions WHERE ${kept}`)[0]?.s ?? 0;
		while (vault > this.limits.vault) {
			const oldest = this.sql.all<{ file_id: string; n: number; size: number }>(
				`SELECT file_id, n, size FROM note_versions WHERE ${kept} AND NOT (file_id = ? AND n = ? AND own = ${TEXT.person}) ORDER BY own != ${TEXT.person} DESC, created LIMIT 1`,
				fileId,
				n
			)[0];
			if (!oldest) break;
			this.drop(oldest.file_id, oldest.n);
			vault -= oldest.size;
			if (oldest.file_id === fileId && oldest.n === n) stays = false;
		}
		return stays;
	}

	/** What a workspace's changes keep, within its share and that of all of them, by dropping its own earlier texts. False: they aren't enough. */
	private fitAgent(agent: string, fileId: string, n: number): boolean {
		const sums = this.sql.all<{ mine: number | null; all_: number | null }>(`SELECT SUM(CASE WHEN by_person = ? THEN size END) AS mine, SUM(size) AS all_ FROM note_versions WHERE ${BY_AGENT}`, agent)[0];
		let over = Math.max((sums?.mine ?? 0) - this.limits.agent, (sums?.all_ ?? 0) - this.limits.agents);
		while (over > 0) {
			const oldest = this.sql.all<{ file_id: string; n: number; size: number }>(
				`SELECT file_id, n, size FROM note_versions WHERE by_person = ? AND own = ${TEXT.own} AND NOT (file_id = ? AND n = ?) ORDER BY created LIMIT 1`,
				agent,
				fileId,
				n
			)[0];
			if (!oldest) return false;
			this.drop(oldest.file_id, oldest.n);
			over -= oldest.size;
		}
		return true;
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
		return textOf(this.sql.all<Part>('SELECT data FROM note_version_parts WHERE file_id = ? AND n = ? ORDER BY part', fileId, n));
	}

	/** The newest text kept of a note, which for a deleted one is what it was deleted with; null when none is kept any more. */
	lastText(fileId: string): string | null {
		return textOf(this.sql.all<Part>('SELECT data FROM note_version_parts WHERE file_id = ? AND n = (SELECT MAX(n) FROM note_versions WHERE file_id = ?) ORDER BY part', fileId, fileId));
	}

	/** Drops versions made longer ago than `keepMs`, the oldest first, as long as there is `room` for the rows that takes. */
	collect(keepMs: number, room: () => number): void {
		for (const v of this.sql.all<{ file_id: string; n: number }>('SELECT file_id, n FROM note_versions WHERE created < ? ORDER BY created', this.now() - keepMs)) {
			if (room() <= 0) return;
			this.drop(v.file_id, v.n);
		}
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
