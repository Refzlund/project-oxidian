import { IN_DOUBT, isInDoubt, SHOWS_ANY, withoutDoubt } from '@oxidian/metadata';
import type { UpdateLeft } from '@oxidian/protocol';
import { agentOf } from './access';
import { nameOf, type Attachment } from './attachments';
import type { LastStep, NoteReread } from './facts-reread';
import type { Meter } from './meter';
import { getFile, type FileRow } from './rows';
import { normaliseTarget, REREAD, type Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Counted once all is read
	──────────────────────────────
	Who gets a file goes by all the notes that show it. When every note is read again (facts-reread.ts) more is found of what each shows, and
	by the first of them alone a file would leave people who get it by the next. So what is found of a file that others have counts for
	nothing until every note has been read: it's kept in `embeds` as `name|`, which nothing takes for a name. Then those rows count, all of
	a name at once, and its files are worked out again as nobody's change (sharing.ts REREAD): stricter at once, looser held.

	- An edit counts at once, as ever: only what is found of a note as it was waits, so a note is read before it's edited (facts-reread.ts `first`).
	  One that closes the note takes along all that it shows.
	- A new file, and one that nobody else has for the notes that show it, is closed by what is found of it at once (`rowsOf`, `came`).
	- A note that is closed itself by being read again, and shows files that others have, comes after all others (`closesLast`).
	- Somebody who changed such a file, or shows it in a note of their own, keeps it (embed-access.ts KEEPS), by the note as long as it does.
	  Nobody else gets it by that.
	- Its owner is told at the end, once, of how many files that was, and how many stay with somebody so; and never which to anybody else.

	→ KEY: all of it is in the database, each name or note with its count in one transaction, so it goes on wherever it was cut off.
	→ NOTE: notes kept as whole files aren't read again (facts-reread.ts): what one shows beside its embeds counts from its next upload on.
*/

/** Stands behind a target that doesn't count yet, before the mark of one in doubt. No link has it in its name. */
const LATER = '|';
/** In `meta`: the notes that are closed after all others were read, by id; and how many of somebody's files left others, by theirs. */
const LAST = 'closes-last:';
const LEFT = 'left-others:';
/** So long somebody hears of that. */
const TOLD_MS = 30 * 24 * 60 * 60 * 1000;
/** A step ends once it has asked for this much (`Meter.asked`), as in embed-access.ts. */
const ASKED_PER_STEP = 20_000;

/** What `LEFT` keeps: how many files left others, how many stay with somebody for work of theirs, and when all was read; null: it isn't yet. */
interface Count {
	files: number;
	stay: number;
	at: number | null;
}

const later = (target: string) => withoutDoubt(target) + LATER + (isInDoubt(target) ? IN_DOUBT : '');
/** Whether a target in `embeds` counts for nothing yet. */
export const isLater = (target: string): boolean => withoutDoubt(target).endsWith(LATER);
/** That target as it counts then. */
export const counted = (target: string): string => (isLater(target) ? withoutDoubt(target).slice(0, -LATER.length) + (isInDoubt(target) ? IN_DOUBT : '') : target);

export class ShownLater implements LastStep {
	/** Whether notes are still read again, or what was found of them still doesn't count (the vault sets it). */
	isReading: () => boolean = () => false;
	/** A note that comes last is read: all others have been. */
	private closing = false;
	/** Names and notes that failed: not again before the server restarts. */
	private readonly failed = new Set<string>();
	private readonly news = new Set<string>();

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly now: () => number
	) {}

	private get isOpen(): boolean {
		return !this.closing && this.isReading();
	}

	// ── While notes are read ──

	/**
	 * What `embeds` keeps of a note's targets: those that don't count yet as `target|`.
	 * @param before - what it has of them now. What counts already goes on counting, and what waits goes on waiting
	 * @param isReread - the note was read again, and nobody changed it
	 * @param added - what counts at once by the edit, also where the note showed it before (`added`)
	 */
	rowsOf(note: FileRow, targets: readonly string[], before: readonly string[], isReread: boolean, added: readonly string[] = []): string[] {
		if (!this.isOpen) return [...targets];
		const waits = (target: string) => !before.includes(target) && (isReread ? this.areHad(note.owner, target) : before.includes(later(target)) && !added.includes(target));
		return targets.map((target) => (waits(target) ? later(target) : target));
	}

	/** What an edit that gives a note these facts puts into its text; one that closes the note, all that the note shows. */
	added(note: FileRow, facts: string): string[] {
		if (!this.isOpen) return [];
		const had = new Set(textsIn(note.facts, 'embeds').map(normaliseTarget));
		const added = textsIn(facts, 'embeds').map(normaliseTarget).filter((target) => !had.has(target));
		return this.sharing.wouldClose(note, facts) ? [...added, ...this.sharing.agentPrivacy.embedsIn(note.file_id).filter(isLater).map(counted)] : added;
	}

	/** Whether all the files of somebody's that a target may mean are ones that others have. */
	private areHad(owner: string, target: string): boolean {
		if (target === SHOWS_ANY) return false;
		const files = this.sharing.attachments.named([nameOf(withoutDoubt(target))], owner).filter((file) => !isNote(file) && mayMean(target, file));
		return files.length > 0 && files.every((file) => this.isHad(file.id));
	}

	/** Somebody has it. Or an access does, whoever is invited next would, or it has gone by its place alone: if it isn't new, or about to open. */
	private isHad(fileId: string): boolean {
		if (this.sharing.isHad(fileId)) return true;
		const row = getFile(this.sql, fileId)!;
		const waits = this.sharing.newFileHeld(row) || this.sql.all('SELECT 1 FROM access WHERE file_id = ? AND pending IS NOT NULL LIMIT 1', fileId).length > 0;
		return !waits && (this.sharing.agentPrivacy.isUnshown(row) || this.sharing.newcomerGets(row) !== 'hidden' || this.sharing.agentPrivacy.isSeen(row));
	}

	/** A new file is there: what was found for its name counts at once too, or it would open by its place meanwhile. */
	came(row: FileRow): void {
		if (row.kind !== 'blob' || row.scope !== 'vault' || !this.isOpen) return;
		for (const { noteId, written } of [...this.sharing.agentPrivacy.embeddedAs(nameOf(row.path) + LATER)]) {
			if (!mayMean(counted(written), row)) continue;
			this.sharing.agentPrivacy.embedIs(noteId, null, counted(written));
			this.sql.run('INSERT OR IGNORE INTO embeds (note_id, target) VALUES (?, ?)', noteId, counted(written));
		}
	}

	/** Whether a note that would be closed to somebody by what was read of it now, with files that others have, is left for the end. */
	closesLast(note: FileRow, facts: string): boolean {
		if (!this.isOpen || !this.sharing.wouldClose(note, facts)) return false;
		const shows = [...textsIn(facts, 'embeds'), ...textsIn(facts, 'shows'), ...this.sharing.agentPrivacy.embedsIn(note.file_id).map(counted)].map(normaliseTarget);
		if (!shows.some((target) => this.areHad(note.owner, target))) return false;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', LAST + note.file_id, '1');
		return true;
	}

	// ── After that ──

	/**
	 * @description Every note has been read: what was found of files counts now, as much as one step takes.
	 * @param read - reads a note again
	 */
	step(meter: Pick<Meter, 'asked'>, read: (fileId: string) => NoteReread): ReturnType<LastStep['step']> {
		const until = meter.asked + ASKED_PER_STEP;
		let changed = 0;
		const doing = (what: string, work: () => void) => {
			try {
				this.sql.tx(work);
				changed++;
			} catch (e) {
				// REPORT: a bug with this one. Its rows are as they were, for the next start, and the others go on.
				console.error(`[oxidian-server] working out who gets files again failed for ${what}`, e);
				this.failed.add(what);
			}
		};
		for (const name of this.sharing.agentPrivacy.namesEnding(LATER)) {
			if (this.failed.has(name)) continue;
			if (meter.asked >= until) return { changed, more: true, failed: false };
			doing(name, () => this.nameCounts(name));
		}
		for (const { key } of this.sql.all<{ key: string }>('SELECT key FROM meta WHERE key >= ? AND key < ?', ...rangeOf(LAST))) {
			if (this.failed.has(key)) continue;
			if (meter.asked >= until) return { changed, more: true, failed: false };
			doing(key, () => this.closes(key, read));
		}
		return { changed, more: false, failed: this.failed.size > 0 };
	}

	/** Whose files left others hears of it now. */
	over(): void {
		for (const { key, value } of this.sql.all<{ key: string; value: string }>('SELECT key, value FROM meta WHERE key >= ? AND key < ?', ...rangeOf(LEFT))) {
			const [owner, count] = [key.slice(LEFT.length), JSON.parse(value) as Count];
			if (count.at !== null) continue;
			this.keepCount(owner, { ...count, at: this.now() });
			this.news.add(owner);
		}
	}

	/** All that was found of a name counts from now on, and its files are worked out by it. (Which of them an embed means turns on no other name.) */
	private nameCounts(name: string): void {
		const { agentPrivacy, attachments } = this.sharing;
		const rows = [...agentPrivacy.embeddedAs(name)];
		const owners = new Set(rows.flatMap(({ noteId }) => attachments.note(noteId)?.owner ?? []));
		const files = attachments.named([name.slice(0, -LATER.length)]).filter((file) => owners.has(file.owner) && !isNote(file)).map((file) => file.id);
		agentPrivacy.telling(files, REREAD, () => {
			this.count(rows);
			this.leaving(files, () => files.forEach((id) => this.sharing.recompute(id, REREAD)));
		});
	}

	private closes(key: string, read: (fileId: string) => NoteReread): void {
		this.sql.run('DELETE FROM meta WHERE key = ?', key);
		this.closing = true;
		try {
			read(key.slice(LAST.length));
		} finally {
			this.closing = false;
		}
	}

	private count(rows: readonly { noteId: string; written: string }[]): void {
		for (const { noteId, written } of [...rows]) {
			this.sharing.agentPrivacy.embedIs(noteId, written, counted(written));
			this.sql.run('UPDATE OR REPLACE embeds SET target = ? WHERE note_id = ? AND target = ?', counted(written), noteId, written);
		}
	}

	/** Makes the changes that come of a note read again: by one that comes last, files may leave others (`leaving`). */
	reading(files: () => readonly string[], change: () => void): void {
		if (this.closing) this.leaving(files(), change);
		else change();
	}

	/**
	 * Makes a change by which files may leave others. Whoever has some work of theirs in one keeps it. How many left, and how many stay with
	 * somebody so, is counted for their owners.
	 */
	leaving(files: readonly string[], change: () => void): void {
		const had = files.flatMap((id) => {
			const row = getFile(this.sql, id);
			const people = row && !row.deleted ? this.whoHas(row) : [];
			return row && people.length ? [{ row, people }] : [];
		});
		const { embedAccess } = this.sharing;
		const isTheirs = this.theirs();
		// (All are asked before one is kept.)
		const theirs = had.map(({ row, people }) => people.filter((person) => isTheirs(row, person)));
		const kept = had.flatMap(({ row }, i) => theirs[i].filter((person) => !embedAccess.keeps(row.file_id, person)).map((person) => ({ row, person })));
		for (const { row, person } of kept) embedAccess.keep(row, person);
		change();
		// (One that no note of its owner's shows isn't closed by any, whatever has its name: there was nothing to keep.)
		for (const { row, person } of kept) {
			const now = getFile(this.sql, row.file_id);
			if (now && embedAccess.keeps(row.file_id, person) && !embedAccess.naming(now).all.length) embedAccess.forget(person, row.file_id);
		}
		had.forEach(({ row, people }, i) => {
			const has = this.whoHas(row);
			const left = people.some((person) => !has.includes(person));
			const stays = theirs[i].some((person) => embedAccess.keeps(row.file_id, person));
			if (left || stays) this.counts(row.owner, { files: Number(left), stay: Number(stays) });
		});
	}

	/** A note of somebody's shows some file no more: those of somebody else's that they kept for that alone (`leaving`) leave them. */
	letGo(person: string): void {
		const { agentPrivacy, embedAccess } = this.sharing;
		const isTheirs = this.theirs();
		for (const id of embedAccess.keptBy(person)) {
			const row = getFile(this.sql, id);
			if (!row || row.deleted || isTheirs(row, person)) continue;
			agentPrivacy.telling([id], REREAD, () => {
				embedAccess.forget(person, id);
				this.sharing.recompute(id, REREAD);
			});
		}
	}

	private whoHas(row: FileRow): string[] {
		return this.sharing.others(row.owner).filter((person) => this.sharing.level({ person, admin: false }, row) !== 'hidden');
	}

	/** Whether somebody changed a file of somebody else's, or shows it in a note of theirs. Many files may have one name: what is known of that is kept. */
	private theirs(): (row: FileRow, person: string) => boolean {
		const { embedAccess } = this.sharing;
		const shown = new Map<string, Map<string, ReadonlySet<string>>>();
		return (row, person) => {
			const name = nameOf(row.path);
			let byPerson = shown.get(name);
			if (!byPerson) shown.set(name, (byPerson = new Map([...embedAccess.embeddersOf(name)].map((who) => [who, embedAccess.shownBy(who, name)]))));
			return !!byPerson.get(person)?.has(row.file_id) || this.changedBy(row.file_id).has(person);
		};
	}

	/** Who changed a file, by themselves or by an access of theirs. */
	private changedBy(fileId: string): Set<string> {
		const editors = this.sql.all<{ by_person: string | null }>('SELECT DISTINCT by_person FROM blob_versions WHERE file_id = ?', fileId);
		return new Set(editors.flatMap(({ by_person: editor }) => this.personOf(editor) ?? []));
	}

	private personOf(editor: string | null): string | null {
		const agent = agentOf(editor);
		return agent === null ? editor : (this.sql.all<{ person_id: string }>('SELECT person_id FROM agents WHERE agent_id = ?', agent)[0]?.person_id ?? null);
	}

	// ── Telling their owner ──

	/** Counts more of somebody's files, those not told of yet. */
	private counts(owner: string, more: Pick<Count, 'files' | 'stay'>): void {
		const before = this.countOf(owner);
		const { files, stay } = before && before.at === null ? before : { files: 0, stay: 0 };
		this.keepCount(owner, { files: files + more.files, stay: stay + more.stay, at: null });
	}

	private countOf(owner: string): Count | null {
		const kept = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', LEFT + owner)[0]?.value;
		return kept === undefined ? null : (JSON.parse(kept) as Count);
	}

	private keepCount(owner: string, count: Count): void {
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', LEFT + owner, JSON.stringify(count));
	}

	/** How many of somebody's files left others when all notes were read, how many stay with somebody, and when that was over; null: none, or it's long ago. */
	leftOf(owner: string): UpdateLeft | null {
		const { files, stay, at } = this.countOf(owner) ?? { files: 0, stay: 0, at: null };
		return at !== null && this.now() - at < TOLD_MS ? { files, ...(stay > 0 && { stay }), at } : null;
	}

	/** Whose files left others since this was last asked. */
	takeNews(): string[] {
		const people = [...this.news];
		this.news.clear();
		return people;
	}
}

/** A note kept as a whole file is an attachment by its row: no embed says who gets it. */
const isNote = ({ path }: Pick<Attachment, 'path'>) => /\.md$/i.test(path);

/** A list of names that stored facts have. */
function textsIn(facts: string | null, list: 'embeds' | 'shows'): string[] {
	const names = facts === null ? [] : (JSON.parse(facts) as Partial<Record<typeof list, string[]>>)[list];
	return Array.isArray(names) ? names : [];
}

/** Whether a target, as `embeds` keeps it, may mean a file: its path, or an end of it, wherever the note is. */
function mayMean(target: string, { path }: Pick<Attachment, 'path'>): boolean {
	const end = withoutDoubt(target).normalize('NFC').replace(/^(\.\.\/)+/, '');
	return `/${path.normalize('NFC').toLowerCase()}`.endsWith(`/${end}`);
}

/** The first key that begins with a prefix (which ends in a colon), and the first after all of them. */
const rangeOf = (prefix: string): [string, string] => [prefix, `${prefix.slice(0, -1)};`];
