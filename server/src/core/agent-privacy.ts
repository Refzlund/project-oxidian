import { agentSees } from '@oxidian/access';
import { classifyPath } from '@oxidian/paths';
import { isPrivate } from '@oxidian/metadata';
import { LIMITS } from '@oxidian/protocol';
import { editorOf } from './access';
import type { AgentReader, Agents } from './agents';
import { embedsOf, type Files } from './files';
import { getFile, pathKey, type FileRow } from './rows';
import { factsOf, normaliseTarget, type Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	    Private, for agents
	──────────────────────────────
	What a person keeps Private from other people is worked out in `access`, a row per file and person (sharing.ts). An agent
	reads as its person, who sees all of their own files, so for it the same question is asked here, of the file itself:
	whether a mark, its frontmatter or the notes that embed it keep it Private. Read on every look at a file
	(`Sharing.level`), so what an agent may see is never older than the file.

	→ KEY: when in doubt, Private. A person sees at once that an agent lacks a file; nobody sees that it has one too many.
	→ GOTCHA: `Sharing.resolve` and `files.embedded_ever` say an embed points at every attachment its owner has (its LIKE stops
	  at the NUL in `path_key`; being repaired apart from this). Neither is used here: pictures and embeds are matched by file
	  name, in JavaScript.
*/

/** Whether a person's files are Private to their agents, and telling the agents' machines when that changes. */
export class AgentPrivacy {
	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly files: Files,
		private readonly agents: Agents,
		private readonly configDir: string,
		private readonly now: () => number
	) {}

	/**
	 * @description Whether a file is kept from its person's agents: it's Private (`saysPrivate`), or still in its first hold,
	 *   as other people wait it out. A picture pasted into a Private note arrives before the note says it embeds it, and a
	 *   note made empty before anyone could write `Private: true` in it. Never held from the agent that made the file, and
	 *   another person's file is held by what its person may see of it (`access`).
	 * @param given - a row, or the few columns of one `findNotes` reads (the rest is then read here)
	 */
	kept(given: Pick<FileRow, 'file_id'>, person: string, agentId: string): boolean {
		const row = 'facts' in given ? (given as FileRow) : getFile(this.sql, given.file_id);
		if (!row) return true;
		const held = row.owner === person && this.sharing.newFileHeld(row) && !this.agents.touched(agentId, row.file_id);
		return held || this.saysPrivate(row, agentId);
	}

	/**
	 * Whether a Private mark covers a file, its note says `Private: true`, or it's a picture Private notes embed and no other
	 * note surely does. What can't be told counts as Private (a note whose frontmatter can't be read, a picture its Private
	 * note let go of), except to an agent that made or changed the file itself (`Agents.touched`).
	 */
	saysPrivate(row: FileRow, agentId: string): boolean {
		// Only a mark that hides: one that shares a file says nothing of the sort.
		if (this.sharing.settingsCovering(row).some((mark) => mark.level === 'hidden')) return true;
		if (this.isNote(row)) {
			const facts = factsOf(row);
			return 'error' in facts ? !this.agents.touched(agentId, row.file_id) : isPrivate(facts.properties);
		}
		const naming = this.notesNaming(row);
		if (!naming.length) return this.wasPrivate(row.file_id) && !this.agents.touched(agentId, row.file_id);
		const open = naming.filter(({ note }) => !this.saysPrivate(note, agentId));
		if (open.length === naming.length) return false;
		return !open.some(({ target }) => this.surelyMeans(target, row));
	}

	private isNote(row: FileRow): boolean {
		return row.kind === 'note' || classifyPath(row.path, { configDir: this.configDir }) === 'note';
	}

	// ── Which notes embed a picture ──

	/** Every embed in the vault by the file name it ends in. Memory only, read when first asked for, then kept up (`embedsChanged`). */
	private byName: Map<string, Named[]> | null = null;

	/** The embeds may have been put back as they were (a transaction undone): read again when asked for. */
	forgetEmbeds(): void {
		this.byName = null;
	}

	/** A note's embeds are about to be these. Kept up here, as a vault's first sync would read all of them again for each note. */
	embedsChanged(noteId: string, now: readonly string[]): void {
		if (!this.byName) return;
		for (const target of this.embedsIn(noteId)) {
			const name = baseName(plain(target));
			this.byName.set(name, (this.byName.get(name) ?? []).filter((e) => e.noteId !== noteId));
		}
		for (const target of now) addTo(this.byName, noteId, target);
	}

	/**
	 * The owner's live notes with an embed that may mean this picture, as Obsidian finds a file: by its name or any end of
	 * its path, and by a path relative to the note (`../`), taken for this one whenever the name fits. Not one that is
	 * another file's whole path.
	 */
	private notesNaming(row: FileRow): { note: FileRow; target: string }[] {
		if (!this.byName) {
			this.byName = new Map();
			for (const { note_id, target } of this.sql.all<{ note_id: string; target: string }>('SELECT note_id, target FROM embeds')) addTo(this.byName, note_id, target);
		}
		const path = plain(row.path);
		return (this.byName.get(baseName(path)) ?? []).flatMap(({ noteId, target }) => {
			if (!target.split('/').includes('..') && !endsIn(path, target)) return [];
			if (target !== path && this.isWholePath(target)) return [];
			const note = getFile(this.sql, noteId);
			return note && !note.deleted && note.owner === row.owner ? [{ note, target }] : [];
		});
	}

	/** Whether an embed is some live file's path from the top of the vault, so it means that file. */
	private isWholePath(target: string): boolean {
		return target.includes('/') && this.sql.all('SELECT 1 FROM files WHERE path_key = ? AND deleted = 0', pathKey(target, 'vault', '')).length > 0;
	}

	/** Whether an embed can mean no file but this one: its whole path, or the end of it that no other live file has. */
	private surelyMeans(target: string, row: FileRow): boolean {
		const path = plain(row.path);
		if (path === target) return true;
		if (!endsIn(path, target)) return false;
		return this.sql.all<{ path: string }>("SELECT path FROM files WHERE deleted = 0 AND scope = 'vault'").filter((f) => endsIn(plain(f.path), target)).length === 1;
	}

	/** The attachments of `owner` these embeds (as a note's facts hold them) may mean, by file name alone. Reads all of them. */
	private picturesFor(owner: string, embeds: readonly string[]): string[] {
		const names = new Set(embeds.map((embed) => baseName(plain(normaliseTarget(embed)))));
		if (!names.size) return [];
		return this.sql
			.all<{ file_id: string; path: string }>("SELECT file_id, path FROM files WHERE deleted = 0 AND kind = 'blob' AND scope = 'vault' AND owner = ?", owner)
			.filter((f) => names.has(baseName(plain(f.path))))
			.map((f) => f.file_id);
	}

	/**
	 * The attachments a note's embeds may mean, for `telling`: those it has now, and those it's about to have.
	 * @param next - what its new facts say it embeds
	 */
	picturesOf(note: Pick<FileRow, 'file_id' | 'owner'>, next: readonly string[] = []): string[] {
		// Without an agent to tell, all that's noted down is what a note lets go of (`private_pictures`).
		return this.picturesFor(note.owner, [...this.embedsIn(note.file_id), ...(next.length && this.toTell().length ? next : [])]);
	}

	/** The files a note's new facts can make Private for agents or stop it: none when it's as Private as before and embeds the same. */
	touchedBy(note: FileRow, facts: string): string[] {
		const after = { ...note, facts };
		const [had, next] = [note, after].map((row) => (row.facts ? embedsOf(row.facts) : []));
		if (standing(note) === standing(after) && had.join('\n') === next.join('\n')) return [];
		return [note.file_id, ...this.picturesOf(note, next)];
	}

	/** The agents working now that don't see Private files: the ones there is something to tell. */
	private toTell(): AgentReader[] {
		return this.agents.working().filter((reader) => !reader.agent.includePrivate);
	}

	private embedsIn(noteId: string): string[] {
		return this.sql.all<{ target: string }>('SELECT target FROM embeds WHERE note_id = ?', noteId).map((r) => r.target);
	}

	/** Whether only Private notes embedded a picture when the last of them let go of it (`private_pictures`). */
	private wasPrivate(fileId: string): boolean {
		return this.sql.all('SELECT 1 FROM private_pictures WHERE file_id = ?', fileId).length > 0;
	}

	// ── Telling their machines ──

	/** Inside a change `telling` watches already: what it watches holds everything a change within it can. */
	private watched = false;

	/**
	 * @description Makes a change that can turn files Private or stop it, and tells the machines of every agent for whom one of
	 *   them appeared or went by it (`Files.rescope`). The log says nothing of it to them: what changed is the reading of a
	 *   file, not the file. A file that came into an agent's folders or left them is told by the log itself, and an agent
	 *   that may see Private notes has nothing to be told.
	 * @param files - ids of all the change can affect: the note or picture itself, and the pictures the note embeds, before
	 *   and after
	 */
	telling<T>(files: Iterable<string>, change: () => T): T {
		const ids = this.watched ? [] : [...new Set(files)];
		if (!ids.length) return change();
		const rows = () => ids.map((id) => getFile(this.sql, id));
		const agents = this.toTell();
		const before = agents.map((reader) => rows().map((row) => this.stands(reader, row)));
		const embedded = rows().filter((row): row is FileRow => !!row && !this.isNote(row) && this.notesNaming(row).length > 0 && this.saysPrivate(row, ''));
		this.watched = true;
		let result: T;
		try {
			result = change();
		} finally {
			this.watched = false;
		}
		for (const { file_id } of embedded) {
			const row = getFile(this.sql, file_id);
			if (row && !row.deleted && !this.notesNaming(row).length) this.sql.run('INSERT OR IGNORE INTO private_pictures (file_id) VALUES (?)', file_id);
		}
		agents.forEach((reader, i) => {
			const flipped = rows().some((row, j) => {
				const was = before[i][j];
				const is = this.stands(reader, row);
				return was !== is && was !== 'outside' && is !== 'outside';
			});
			if (flipped) this.files.rescope(reader.agent.agentId);
		});
		return result;
	}

	/** How a file stands to an agent: not in its folders, kept from it there, or there for it to see. */
	private stands(reader: AgentReader, row: FileRow | null): 'outside' | 'kept' | 'seen' {
		if (!row || agentSees(row.path, reader.agent.folders) === 'hidden') return 'outside';
		return this.sharing.level(reader, row) === 'hidden' ? 'kept' : 'seen';
	}

	/**
	 * `telling` for a folder whose marks changed: tells a person's agents that may see anything in it by its path, or a
	 * picture a note in it embeds. Not worked out file by file, as a folder can hold a whole vault.
	 */
	tellUnder(owner: string, folder: string): void {
		const agents = this.toTell().filter((reader) => reader.person === owner);
		if (!agents.length) return;
		const rows = this.sharing.ownFilesIn(owner, folder.replace(/\/+$/, ''));
		const pictures = this.picturesFor(owner, rows.flatMap((row) => (this.isNote(row) ? this.embedsIn(row.file_id) : [])));
		const paths = [...rows.map((row) => row.path), ...pictures.map((id) => getFile(this.sql, id)?.path ?? '')];
		for (const { agent } of agents) if (paths.some((path) => agentSees(path, agent.folders) !== 'hidden')) this.files.rescope(agent.agentId);
	}

	// ── New files, once their hold is over ──

	/** A person made a file: their agents are told of it when its first hold ends (`tick`), as the log's own entry tells them nothing. */
	awaitHold(row: Pick<FileRow, 'file_id' | 'owner'>): void {
		if (!this.toTell().some((reader) => reader.person === row.owner)) return;
		this.sql.run('INSERT OR IGNORE INTO agent_waits (file_id) VALUES (?)', row.file_id);
	}

	/** The same for all of a person's files in their first hold now: an agent of theirs may see other files from now on. */
	awaitAll(owner: string): void {
		this.sql.run(
			`INSERT OR IGNORE INTO agent_waits (file_id) SELECT file_id FROM files
			 WHERE owner = ? AND deleted = 0 AND scope = 'vault' AND (wait_device IS NOT NULL OR created + COALESCE(hold_ms, ?) > ?)`,
			owner,
			LIMITS.holdMs,
			this.now()
		);
	}

	/** Tells agents of the files whose hold is over and that they may see. Returns whether any was: the caller announces the head. */
	tick(): boolean {
		const waiting = this.sql.all<{ file_id: string }>('SELECT file_id FROM agent_waits').map((w) => getFile(this.sql, w.file_id) ?? w.file_id);
		let told = false;
		for (const row of waiting) {
			if (typeof row !== 'string' && !row.deleted && this.sharing.newFileHeld(row)) continue;
			this.sql.run('DELETE FROM agent_waits WHERE file_id = ?', typeof row === 'string' ? row : row.file_id);
			if (typeof row === 'string' || row.deleted) continue;
			for (const reader of this.agents.working()) {
				const { agentId, includePrivate } = reader.agent;
				if (includePrivate || reader.person !== row.owner || this.agents.touched(agentId, row.file_id) || this.sharing.level(reader, row) === 'hidden') continue;
				this.files.log(row.file_id, row.kind === 'note' ? 'note' : 'put', row.path, null, editorOf(reader));
				told = true;
			}
		}
		return told;
	}

	/** When the next of those holds ends; one waiting for its device's edits ends when they arrive, not at a time. */
	nextDue(): number | null {
		return (
			this.sql.all<{ t: number | null }>(
				`SELECT MIN(f.created + COALESCE(f.hold_ms, ?)) AS t FROM agent_waits w JOIN files f ON f.file_id = w.file_id
				 WHERE f.wait_device IS NULL AND f.deleted = 0`,
				LIMITS.holdMs
			)[0]?.t ?? null
		);
	}
}

/** An embed as it's looked up: its note, and what it says, spelled as `plain` does. */
interface Named {
	noteId: string;
	target: string;
}

function addTo(byName: Map<string, Named[]>, noteId: string, target: string): void {
	const spelled = plain(target);
	const list = byName.get(baseName(spelled));
	if (list) list.push({ noteId, target: spelled });
	else byName.set(baseName(spelled), [{ noteId, target: spelled }]);
}

/** What a note's own facts say of its being Private. */
function standing(note: FileRow): 'unread' | 'private' | 'open' {
	const facts = factsOf(note);
	return 'error' in facts ? 'unread' : isPrivate(facts.properties) ? 'private' : 'open';
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** A path as paths and embeds are compared: any capitals, and an accented letter however it is stored (a Mac's disk splits it in two). */
const plain = (path: string) => path.normalize('NFC').toLowerCase();
/** Whether a path is `end`, or ends in it from a folder on. */
const endsIn = (path: string, end: string) => `/${path}`.endsWith(`/${end}`);
