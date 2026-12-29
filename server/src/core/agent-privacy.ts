import { agentSees } from '@oxidian/access';
import { classifyPath } from '@oxidian/paths';
import { isInDoubt, isPrivate, withoutDoubt } from '@oxidian/metadata';
import { LIMITS, type Level } from '@oxidian/protocol';
import { AGENT_EDITOR, editorOf, type Reader } from './access';
import type { AgentReader, Agents } from './agents';
import { embedsOf, type Files } from './files';
import { inFolder } from './folder-state';
import { keepClosed, UNTIL_READ, type Change, type Standing } from './kept-closed';
import type { NoteHistory } from './note-history';
import { getFile, OVER, pathKey, type FileRow, type NoteRef } from './rows';
import { factsOf, normaliseTarget, REREAD, UNSEEN, type Editor, type Sharing } from './sharing';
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
	→ GOTCHA: for `access` and `files.embedded_ever` an embed counts for every attachment its owner has (`Sharing.recompute`). Neither
	  is used here: pictures and embeds are matched by file name, in JavaScript.

	Beside Private there is what is only narrower than its place: kept from somebody who would see a new file in its folder
	(`narrower`). An agent without Private files gets none of those either. A folder somebody can't see at all is another matter:
	a new file there is kept from them too.
*/

/** Whether a person's files are Private to their agents, and telling the agents' machines when that changes. */
export class AgentPrivacy {
	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing,
		private readonly files: Files,
		private readonly agents: Agents,
		private readonly history: NoteHistory,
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
		return this.waitsToBeSeen(row, person, agentId) || this.saysPrivate(row, agentId);
	}

	/** Whether a file of its person's is in its first hold still, and not of an agent's own making. */
	waitsToBeSeen(row: FileRow, person: string, agentId: string): boolean {
		return row.owner === person && this.isNew(row) && !this.agents.touched(agentId, row.file_id);
	}

	/** Whether a file is in its first hold, or is a picture agents weren't told of yet (`agent_waits`) and a note that embeds it is in its own: nobody has seen it, and that note may close it still. */
	private isNew(row: FileRow): boolean {
		if (this.sharing.newFileHeld(row)) return true;
		if (this.isNote(row) || !this.sql.all('SELECT 1 FROM agent_waits WHERE file_id = ?', row.file_id).length) return false;
		return this.notesNaming(row).some(({ notes }) => notes.some((note) => this.sharing.newFileHeld(getFile(this.sql, note.file_id)!)));
	}

	/**
	 * @description Whether a file is narrower than its place: kept from somebody who would see a new file `person` made in its
	 *   folder now. When that can't be told, it is (`Sharing.newFile`).
	 *   Not the agent's own work that nobody closed: a picture it made waits for the note it is in, a note can't be read until
	 *   the agent has finished it, or people wait until its person shares it. Taking those away would take its unfinished work
	 *   off its disk. One somebody else wrote in since, or that a rule, a mark or its note keeps from them, is as any other.
	 * @param person - whose agent it is, and so who its new files belong to
	 */
	narrower(given: Pick<FileRow, 'file_id' | 'owner' | 'path'>, person: string, agentId: string): boolean {
		const shut = this.wouldSee(folderOf(given.path), person, this.sharing.shutOut(given));
		if (!shut.length) return false;
		const row = getFile(this.sql, given.file_id);
		return !row || !this.isOwnWork(row, agentId) || shut.some((other) => this.ownSays(other, row, agentId) === 'hidden');
	}

	/** Who of these people would see a new file `person` made in a folder now. */
	private wouldSee(folder: string, person: string, people: readonly string[]): string[] {
		return people.filter((other) => this.sharing.newFile(person, other, { in: folder }) !== 'kept');
	}

	/**
	 * Whether files stay out of a workspace though they're in its folders and its person reads them, only for being narrower
	 * than their place: for telling the person (`AgentChanges.leftOut`). What others hide from them isn't theirs to know.
	 */
	leavesOut({ person, admin }: Reader, agentId: string): boolean {
		const agent = this.agents.notEnded().find((reader) => reader.agent.agentId === agentId)?.agent;
		if (!agent || agent.includePrivate) return false;
		return this.sql
			.all<FileRow>("SELECT * FROM files f WHERE deleted = 0 AND scope = 'vault' AND (EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.level = 'hidden') OR EXISTS (SELECT 1 FROM embed_access e WHERE e.file_id = f.file_id AND e.level = 'hidden'))")
			.some((row) => this.sharing.lanes.sees(row.path, agent) !== 'hidden' && this.narrower(row, person, agentId) && !this.kept(row, person, agentId) && this.sharing.level({ person, admin }, row) !== 'hidden');
	}

	/** Whether an agent made a file and was the last to write in it. */
	isOwnWork(row: FileRow, agentId: string): boolean {
		if (!this.agents.made(agentId, row.file_id)) return false;
		const by = AGENT_EDITOR + agentId;
		if (row.kind === 'note') return this.history.isOwn(row.file_id, by);
		return this.sql.all<{ by_person: string | null }>('SELECT by_person FROM blob_versions WHERE file_id = ? ORDER BY version DESC LIMIT 1', row.file_id)[0]?.by_person === by;
	}

	/** What an agent's own file says somebody may do with it, a note of its own that embeds it counting by what that says too. */
	private ownSays(person: string, row: FileRow, agentId: string): Level {
		return this.sharing.says(person, row, ({ file_id }) => {
			const note = getFile(this.sql, file_id)!;
			if (!this.sharing.shutOut(note).includes(person)) return 'edit';
			return this.isOwnWork(note, agentId) ? this.sharing.says(person, note, () => 'hidden') : 'hidden';
		});
	}

	/** Whether a file is Private: by what it says itself (`saysItself`), or until its owner shares it (kept-closed.ts). */
	saysPrivate(row: FileRow, agentId: string): boolean {
		const kept = this.sharing.keptClosed.of(row.file_id)?.says;
		if (kept === 'private' || (kept === 'unread' && !this.agents.touched(agentId, row.file_id))) return true;
		return this.saysItself(row, agentId);
	}

	/**
	 * Whether a Private mark covers a file, its note says `Private: true`, or it's a picture Private notes embed and no other
	 * note surely does. What can't be told counts as Private (a note whose frontmatter can't be read, a picture its Private
	 * note let go of), except to an agent that made or changed the file itself (`Agents.touched`).
	 */
	private saysItself(row: FileRow, agentId: string): boolean {
		const says = this.itself(row, agentId);
		return says === 'unread' ? !this.agents.touched(agentId, row.file_id) : says === 'private';
	}

	/** `saysItself`, as `Standing` tells the three apart. `agentId`: for the notes that embed a picture. */
	private itself(row: FileRow, agentId: string): Standing['says'] {
		if (this.marked(row)) return 'private';
		if (this.isNote(row)) return saysOf(row);
		const all = this.notesNaming(row).map((by) => ({ ...by, open: this.openOf(by, row.owner, agentId) }));
		// (Notes that show it only perhaps close it where they're Private, and open nothing.)
		const naming = all.filter((by) => !by.inDoubt || by.open < by.notes.length);
		if (!naming.length) return this.wasPrivate(row.file_id) ? 'unread' : 'open';
		if (naming.every((by) => by.open === by.notes.length) || naming.some((by) => !by.inDoubt && by.open > 0 && this.surelyMeans(by.target, row))) return 'open';
		// (By notes alone that can't be read, it can't be told either: whoever made the picture and has those keeps it.)
		return naming.some((by) => this.isPrivateBy(by, row.owner)) ? 'private' : 'unread';
	}

	/** Whether one of somebody's notes with an embed is surely Private. Kept, as `openOf`. */
	private isPrivateBy({ target, inDoubt, notes, areNotes }: NamedBy, owner: string): boolean {
		const isSure = (note: NoteRef) => {
			const row = getFile(this.sql, note.file_id)!;
			return this.sharing.keptClosed.of(row.file_id)?.says === 'private' || this.itself(row, '') === 'private';
		};
		return areNotes ? this.sharing.attachments.ofName(baseName(target), `private ${owner} ${inDoubt} ${target}`, () => notes.some(isSure)) : notes.some(isSure);
	}

	/** How many of somebody's notes with an embed aren't Private to an agent. Kept (attachments.ts), as many files may go by the same notes. */
	private openOf({ target, inDoubt, notes, areNotes }: NamedBy, owner: string, agentId: string): number {
		const { attachments } = this.sharing;
		const isPrivate = (note: NoteRef) => this.saysPrivate(getFile(this.sql, note.file_id)!, agentId);
		// (What is no note any more goes by others in its turn.)
		if (!areNotes) return notes.filter((note) => !isPrivate(note)).length;
		const known = (note: NoteRef) => attachments.ofFile(note.file_id, `private ${agentId}`, () => isPrivate(note));
		return attachments.ofName(baseName(target), `open ${agentId} ${owner} ${inDoubt} ${target}`, () => notes.filter((note) => !known(note)).length);
	}

	/**
	 * Whether a Private mark covers a file, or did until a moment ago (`KeptClosed.lift`): where it is, or where it stands for in
	 * a lane's base. Only a mark that hides: one that shares it says nothing of the sort.
	 */
	private marked(row: Pick<FileRow, 'file_id' | 'owner' | 'path' | 'handed_from'>): boolean {
		return [row.path, ...this.sharing.lanes.places(row.path)].some(
			(path) => this.sharing.settingsCovering({ ...row, path }).some((mark) => mark.level === 'hidden') || this.sharing.keptClosed.inLifted(row.owner, path)
		);
	}

	/** Whether a mark of somebody's covers whatever they make at a path. */
	marks(owner: string, path: string): boolean {
		return this.marked({ file_id: '', owner, path, handed_from: null });
	}

	private isNote(row: Pick<FileRow, 'path'> & Partial<Pick<FileRow, 'kind'>>): boolean {
		return row.kind === 'note' || classifyPath(row.path, { configDir: this.configDir }) === 'note';
	}

	// ── Many files at once ──

	/** What is asked of one picture after the other, once each, while a request only reads (`reading`). */
	private read: { whole: Map<string, boolean> } | null = null;

	/** Reads what many files are to somebody. Nothing may change meanwhile. */
	reading<T>(work: () => T): T {
		if (this.read) return work();
		this.read = { whole: new Map() };
		try {
			return this.sharing.embedAccess.reading(work);
		} finally {
			this.read = null;
		}
	}

	// ── Which notes embed a picture ──

	/** Every embed in the vault by the file name it ends in. Memory only, read when first asked for (`embedded`), then kept up (`embedsChanged`). */
	private byName: Map<string, Named[]> | null = null;

	private embedded(): Map<string, Named[]> {
		if (!this.byName) {
			this.byName = new Map();
			for (const { note_id, target } of this.sql.all<{ note_id: string; target: string }>('SELECT note_id, target FROM embeds')) addTo(this.byName, note_id, target);
		}
		return this.byName;
	}

	/**
	 * @description The attachments an embed may mean, or stop meaning, once a file comes to these paths or leaves them, for
	 *   `telling`: every one with its name. An embed that is some file's whole path means that file and no other, and a bare
	 *   name surely means a file only while no other has it, so a file made or deleted here can open a Private picture there.
	 */
	namedAs(editor: Editor, ...paths: string[]): string[] {
		// An owner alone may open what is theirs, and there is nobody to tell, nor an access to note something of.
		const alone = (typeof editor !== 'string' || !editor.startsWith(AGENT_EDITOR)) && !this.toTell().length && !this.sharing.agentMade.watches() && this.sql.all('SELECT 1 FROM people WHERE removed = 0 LIMIT 2').length < 2;
		const names = alone ? [] : paths.map((path) => baseName(plain(path))).filter((name) => this.embedded().get(name)?.length);
		return this.picturesNamed(names);
	}

	/** The live attachments of some names (`plain`): one person's, or everybody's. */
	private picturesNamed(names: Iterable<string>, owner?: string): string[] {
		return this.sharing.attachments.named(names, owner).filter((f) => f.scope === 'vault').map((f) => f.id);
	}

	/** The embeds may have been put back as they were (a transaction undone): read again when asked for. */
	forgetEmbeds(): void {
		this.byName = null;
	}

	/** A note's embeds are about to be these. Kept up here, as a vault's first sync would read all of them again for each note. */
	embedsChanged(noteId: string, now: readonly string[]): void {
		this.sharing.embedAccess.embedding(noteId, now);
		if (!this.byName) return;
		for (const target of this.embedsIn(noteId)) {
			const name = baseName(plain(withoutDoubt(target)));
			this.byName.set(name, (this.byName.get(name) ?? []).filter((e) => e.noteId !== noteId));
		}
		for (const target of now) addTo(this.byName, noteId, target);
	}

	/** The names that end so of what is embedded. */
	namesEnding(end: string): string[] {
		return [...this.embedded()].flatMap(([name, embeds]) => (embeds.length && name.endsWith(end) ? [name] : []));
	}

	/** One embed is about to be kept of a note, in place of one (`was`) or beside all it has. (`embedsChanged` goes through every one of them.) */
	embedIs(noteId: string, was: string | null, now: string): void {
		const name = (target: string) => baseName(plain(withoutDoubt(target)));
		this.sharing.embedAccess.embeddingAs((was === null ? [now] : [was, now]).map(name));
		if (!this.byName) return;
		const without = (target: string) => this.byName!.set(name(target), this.embeddedAs(name(target)).filter((e) => e.noteId !== noteId || e.written !== target));
		if (was !== null) without(was);
		// (It may be there already.)
		without(now);
		addTo(this.byName, noteId, now);
	}

	/**
	 * The owner's live notes with an embed that may mean this picture, as Obsidian finds a file: by its name or any end of
	 * its path, and by a path relative to the note (`../`), taken for this one whenever the name fits. Not one that is
	 * another file's whole path.
	 */
	private notesNaming(row: FileRow): NamedBy[] {
		const path = plain(row.path);
		const { byTarget, fromNotes } = this.embedsOfName(baseName(path));
		// Every end of the path from a folder on, and those from a note.
		const targets = new Set([...path.split('/').map((_, i, parts) => parts.slice(i).join('/')), ...fromNotes]);
		return [...targets].flatMap((target) => [byTarget.sure.get(target), byTarget.inDoubt.get(target)].flatMap((ids, i) => {
			if (!ids || (target !== path && this.isWholePath(target))) return [];
			const inDoubt = i > 0;
			const by = this.sharing.attachments.ofEmbeds(baseName(path), `by ${row.owner} ${inDoubt} ${target}`, () => {
				const notes = ids.flatMap((id) => this.sharing.attachments.note(id) ?? []).filter((note) => note.owner === row.owner);
				return { target, inDoubt, notes, areNotes: notes.every((note) => this.isNote(note)) };
			});
			// (One that says nothing of the file doesn't count. The same list otherwise, for what is kept by it.)
			const notes = this.sharing.naming(by.notes, row);
			if (notes.length === by.notes.length) return notes.length ? [by] : [];
			return notes.length ? [{ ...by, notes, areNotes: false }] : [];
		}));
	}

	/** The embeds that end in a file name: by what they say, the notes they're in; and which of them are paths relative to the note. */
	private embedsOfName(name: string): { byTarget: { sure: Map<string, string[]>; inDoubt: Map<string, string[]> }; fromNotes: string[] } {
		return this.sharing.attachments.ofEmbeds(name, 'by target', () => {
			const byTarget = { sure: new Map<string, string[]>(), inDoubt: new Map<string, string[]>() };
			for (const { noteId, target, inDoubt } of this.embeddedAs(name)) {
				const by = inDoubt ? byTarget.inDoubt : byTarget.sure;
				const ids = by.get(target);
				if (ids) ids.push(noteId);
				else by.set(target, [noteId]);
			}
			return { byTarget, fromNotes: [...byTarget.sure.keys(), ...byTarget.inDoubt.keys()].filter((target) => target.split('/').includes('..')) };
		});
	}

	/** The embeds that end in a file name (as `plain` spells it), and the notes they're in, whoever's. */
	embeddedAs(name: string): readonly Named[] {
		return this.embedded().get(name) ?? [];
	}

	/** Whether an embed is some live file's path from the top of the vault, so it means that file. */
	private isWholePath(target: string): boolean {
		if (!target.includes('/')) return false;
		const is = this.read?.whole.get(target) ?? this.sql.all('SELECT 1 FROM files WHERE path_key = ? AND deleted = 0', pathKey(target, 'vault', '')).length > 0;
		this.read?.whole.set(target, is);
		return is;
	}

	/** Whether an embed can mean no file but this one: its whole path, or the end of it that no other live file has. */
	private surelyMeans(target: string, row: FileRow): boolean {
		const path = plain(row.path);
		if (path === target) return true;
		return endsIn(path, target) && this.isOnlyOne(target);
	}

	/** Whether just one live attachment's path ends so, whoever's it is. */
	private isOnlyOne(target: string): boolean {
		const { attachments } = this.sharing;
		return attachments.ofEmbeds(baseName(target), `one ${target}`, () => {
			const paths = attachments.named([baseName(target)]).flatMap((f) => (f.scope === 'vault' && classifyPath(f.path, { configDir: this.configDir }) !== 'note' ? [plain(f.path)] : []));
			return paths.filter((path) => endsIn(path, target)).length === 1;
		});
	}

	/** The attachments of `owner` these embeds (as a note's facts hold them) may mean, by file name alone. */
	private picturesFor(owner: string, embeds: readonly string[]): string[] {
		return this.picturesNamed(embeds.map((embed) => baseName(plain(normaliseTarget(embed)))), owner);
	}

	/**
	 * The attachments a note's embeds may mean, for `telling`: those it has now, and those it's about to have.
	 * @param next - what its new facts say it embeds
	 */
	picturesOf(note: Pick<FileRow, 'file_id' | 'owner'>, editor: Editor, next: readonly string[] = []): string[] {
		// Its owner may open a picture by embedding it. Without an agent to tell, or to note something of, all that's then noted down is
		// what a note lets go of (`private_pictures`).
		const all = next.length && (byOthers(note, editor) || this.toTell().length || this.sharing.agentMade.watches());
		return this.picturesFor(note.owner, [...this.embedsIn(note.file_id), ...(all ? next : [])]);
	}

	/** The attachments of `owner` that any of these notes' embeds may mean, for `telling`. */
	picturesIn(owner: string, noteIds: readonly string[]): string[] {
		if (noteIds.length <= ONE_BY_ONE) return this.picturesFor(owner, noteIds.flatMap((id) => this.embedsIn(id)));
		const notes = new Set(noteIds);
		return this.picturesFor(owner, this.sql.all<{ note_id: string; target: string }>('SELECT note_id, target FROM embeds').flatMap((e) => (notes.has(e.note_id) ? [e.target] : [])));
	}

	/** The files a note's new facts can make Private or open, for `telling`. */
	touchedBy(note: FileRow, facts: string, editor: Editor): string[] {
		const after = { ...note, facts };
		const [had, next] = [note, after].map((row) => (row.facts ? embedsOf(row.facts) : []));
		if (saysOf(note) !== saysOf(after) || had.join('\n') !== next.join('\n')) return [note.file_id, ...this.picturesOf(note, editor, next)];
		// As Private as before, and embedding the same: only a rule can go by what changed.
		return byOthers(note, editor) || this.sharing.keptClosed.of(note.file_id) ? [note.file_id] : [];
	}

	/** Whether a note is kept from agents by what it says itself `after` a change, and wasn't `before` it. */
	closesTo(before: FileRow, after: FileRow): boolean {
		return saysOf(before) === 'open' && saysOf(after) !== 'open';
	}

	/** Whether no note was found that shows a picture, or did when it was Private. */
	isUnshown(row: FileRow): boolean {
		return !this.notesNaming(row).length && !this.wasPrivate(row.file_id);
	}

	/** Whether an agent without Private files sees a file. */
	isSeen(row: FileRow): boolean {
		return this.toTell().some((reader) => this.seenBy(reader, row) === 'seen');
	}

	/** The agents working now that don't see Private files: the ones there is something to tell. */
	private toTell(): AgentReader[] {
		return this.agents.working().filter((reader) => !reader.agent.includePrivate);
	}

	embedsIn(noteId: string): string[] {
		return this.sql.all<{ target: string }>('SELECT target FROM embeds WHERE note_id = ?', noteId).map((r) => r.target);
	}

	/** Whether only Private notes embedded a picture when the last of them let go of it (`private_pictures`). */
	wasPrivate(fileId: string): boolean {
		return this.sql.all('SELECT 1 FROM private_pictures WHERE file_id = ?', fileId).length > 0;
	}

	// ── Telling their machines ──

	/** Files that somebody was just kept from, or no more, and how each stood to the agents before, by the agent's id. */
	private turned = new Map<string, Map<string, ReturnType<AgentPrivacy['seenBy']>>>();

	/** `withoutAsking`: nobody looks at how files stand to agents. */
	private unasked = false;

	/**
	 * Work that keeps people from many files (`EmbedAccess.step`): how each stands to every agent isn't asked, before and after, as that is
	 * more than the work itself. What agents may read goes by it at once all the same; their machines compare when all of it is done
	 * (`compareAll`).
	 */
	withoutAsking<T>(work: () => T): T {
		this.unasked = true;
		try {
			return work();
		} finally {
			this.unasked = false;
		}
	}

	/** Every agent's machines compare what they have with what they may, from the entry in the log this writes now. */
	compareAll(): void {
		this.lookAgain();
		this.files.writeRescopes();
	}

	/**
	 * Somebody is about to be kept from a file, or no more (`Sharing.change`), or someone writes in it: whether agents get it
	 * may turn on that (`narrower`). Told once the request is done (`tellTurned`), as several people may be in it.
	 */
	turning(fileId: string): void {
		if (this.unasked || this.turned.has(fileId)) return;
		const row = getFile(this.sql, fileId);
		this.turned.set(fileId, new Map(this.toTell().map((reader) => [reader.agent.agentId, this.seenBy(reader, row)])));
	}

	/** Somebody's rules are about to change, and with them what a new file beside any other would get: how each stands is asked now. */
	turningRules(): void {
		if (!this.toTell().length) return;
		const kept = this.sql.all<{ file_id: string }>(
			`SELECT f.file_id FROM files f WHERE f.deleted = 0 AND f.scope = 'vault'
			   AND f.file_id IN (SELECT file_id FROM access WHERE level = 'hidden' UNION SELECT file_id FROM embed_access WHERE level = 'hidden')`
		);
		for (const { file_id } of kept) this.turning(file_id);
	}

	/**
	 * @description A file is being opened to somebody, who waits for it until then (`Sharing.change`): the agents that didn't have it
	 *   wait as long. Its owner may only be moving the line that keeps it, and what a machine makes of it meanwhile as a new
	 *   file wouldn't close again with it. One an agent had already stays with it, so a folder's files don't come and go.
	 */
	waitAlong(fileId: string, until: number): void {
		const stood = this.turned.get(fileId);
		const row = stood && getFile(this.sql, fileId);
		if (!row) return;
		for (const { agent } of this.toTell()) {
			if (stood.get(agent.agentId) === 'seen' || this.sharing.lanes.sees(row.path, agent) === 'hidden') continue;
			this.sql.run(
				`INSERT INTO access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, 'hidden', NULL, ?, 0)
				 ON CONFLICT (file_id, person_id) DO UPDATE SET loosen_at = excluded.loosen_at WHERE held = 0`,
				fileId,
				AGENT_EDITOR + agent.agentId,
				until
			);
		}
	}

	/** The agents that wait for a file wait until then instead: it was changed again meanwhile. */
	waitLonger(fileId: string, until: number): void {
		this.sql.run('UPDATE access SET loosen_at = ? WHERE file_id = ? AND person_id LIKE ? AND loosen_at IS NOT NULL', until, fileId, AGENT_EDITOR + '%');
	}

	/** An agent's wait for a file is over (`waitAlong`): told with the rest of the request, if it may see it now. */
	waited(fileId: string, who: string): void {
		this.turning(fileId);
		this.sql.run('DELETE FROM access WHERE file_id = ? AND person_id = ? AND loosen_at <= ?', fileId, who, this.now());
	}

	/** Whether somebody waits for a file in this agent's folders: not one the agent made itself, nor a new one in its first hold. */
	isAwaited(agent: AgentReader['agent']): boolean {
		return this.sql
			.all<FileRow>("SELECT f.* FROM access a JOIN files f ON f.file_id = a.file_id WHERE a.loosen_at IS NOT NULL AND a.level = 'hidden' AND f.deleted = 0")
			.some((row) => this.sharing.lanes.sees(row.path, agent) !== 'hidden' && !this.sharing.newFileHeld(row) && !this.isOwnWork(row, agent.agentId));
	}

	/** Someone writes in a file: what an agent made and is kept from somebody, or lies in a lane, is its own work no more (`isOwnWork`). */
	writing(row: FileRow, editor: string): void {
		if (editor.startsWith(AGENT_EDITOR) || !this.sql.all('SELECT 1 FROM agent_files WHERE file_id = ? AND made = 1', row.file_id).length) return;
		if (this.sharing.shutOut(row).length || this.sharing.lanes.places(row.path).length) this.turning(row.file_id);
	}

	/**
	 * Tells each agent's machines what `turning` was called for: a file they get now by a log entry of its own, and one they
	 * don't any more by comparing (`Files.rescope`), which names nothing. One that came into its folders or left them is told by
	 * the log itself. Returns whether the log has new entries.
	 */
	tellTurned(): boolean {
		if (!this.turned.size) return false;
		const turned = [...this.turned].map(([id, seen]) => ({ row: getFile(this.sql, id), seen })).filter((t): t is { row: FileRow; seen: typeof t.seen } => !!t.row && !t.row.deleted);
		this.turned = new Map();
		let told = false;
		for (const reader of turned.length ? this.toTell() : []) {
			const { agentId } = reader.agent;
			if (this.files.compares(agentId)) continue;
			const flipped = turned.filter(({ row, seen }) => {
				const both = [seen.get(agentId), this.seenBy(reader, row)];
				return both.includes('seen') && both.includes('kept');
			});
			const gained = flipped.filter(({ seen }) => seen.get(agentId) !== 'seen');
			if (gained.length < flipped.length || gained.length > TOLD_ONE_BY_ONE) this.files.rescope(agentId);
			else for (const { row } of gained) this.files.log(row.file_id, row.kind === 'note' ? 'note' : 'put', row.path, null, editorOf(reader));
			told ||= gained.length > 0;
		}
		return told;
	}

	/** Who is in the vault, or somebody's rules, changed: agents compare what they have. `person`: only that person's. */
	lookAgain(person?: string): void {
		for (const reader of this.toTell()) if (person === undefined || reader.person === person) this.files.rescope(reader.agent.agentId);
	}

	/** The change being made, and what is watched for it (`telling`). */
	private watch: Watch | null = null;

	/**
	 * @description Makes a change that can turn files Private or stop it, and tells the machines of every agent for whom one of
	 *   them appeared or went by it (`Files.rescope`). The log says nothing of it to them: what changed is the reading of a
	 *   file, not the file. A file that came into an agent's folders or left them is told by the log itself, and an agent
	 *   that may see Private notes has nothing to be told. What someone other than the owner opened up by it stays closed, and
	 *   what the owner did waits (kept-closed.ts).
	 * → KEY: within another `telling`, the files it names are watched along with the other's, from here on. A new note's
	 *   embeds are only known once it's stored, and skipping them there let a note open the Private pictures it named.
	 * → NOTE: subscriptions look at each changed file once, at its end (`Files.through`).
	 * @param files - ids of all the change can affect: the note or picture itself, and the pictures the note embeds, before
	 *   and after
	 * @param editor - who makes the change
	 */
	telling<T>(files: Iterable<string>, editor: Editor, change: () => T): T {
		return this.files.through(() => this.watched(files, editor, change));
	}

	private watched<T>(files: Iterable<string>, editor: Editor, change: () => T): T {
		const outer = this.watch;
		const watch = outer ?? { agents: null, files: new Map() };
		this.watch = watch;
		try {
			for (const id of files) if (!watch.files.has(id)) watch.files.set(id, this.lookAt(id, editor, (watch.agents ??= this.toTell())));
			const result = change();
			if (!outer) this.settle(watch);
			return result;
		} finally {
			this.watch = outer;
		}
	}

	/** How a file stands before a change to it. */
	private lookAt(id: string, editor: Editor, agents: readonly AgentReader[]): Watched {
		const row = getFile(this.sql, id);
		const seen = agents.map((reader) => this.seenBy(reader, row));
		if (!row) return { by: 'system', stood: null, unseen: false, seen, embedded: false };
		// A note nobody ever read before says nothing of what its person wants, nor does a picture that no note was found to show: it goes by its
		// first reading.
		const isFirst = editor === REREAD && (this.isNote(row) ? !row.facts : this.isUnshown(row));
		const by = editor === null || isFirst ? 'system' : byOthers(row, editor) ? 'other' : 'owner';
		// What someone invited would get matters only when it isn't its owner's change.
		const stood: Standing = by === 'other' ? this.standing(row, by) : { says: this.itself(row, ''), level: 'edit' };
		return { by, stood, unseen: editor === UNSEEN, seen, embedded: !this.isNote(row) && this.notesNaming(row).length > 0 && this.saysPrivate(row, '') };
	}

	/** Once a change is made: what it opened up is kept closed or waits, and who gained or lost a file by it is told. */
	private settle({ agents, files }: Watch): void {
		const now = new Map([...files.keys()].map((id) => [id, getFile(this.sql, id)]));
		for (const [id, { embedded }] of files) {
			const row = now.get(id);
			if (embedded && row && !row.deleted && this.notesNaming(row).every((by) => by.inDoubt)) this.sql.run('INSERT OR IGNORE INTO private_pictures (file_id) VALUES (?)', id);
		}
		const live = [...now.values()].filter((row): row is FileRow => !!row && !row.deleted && row.scope === 'vault');
		// Notes first: a picture goes by the notes that embed it, and by what is kept of those.
		for (const row of [...live.filter((r) => this.isNote(r)), ...live.filter((r) => !this.isNote(r))]) this.keep(row, files.get(row.file_id)!);
		agents?.forEach((reader, i) => {
			const flipped = [...files].some(([id, { seen }]) => {
				const is = this.seenBy(reader, now.get(id) ?? null);
				return seen[i] !== is && seen[i] !== 'outside' && is !== 'outside';
			});
			if (flipped) this.files.rescope(reader.agent.agentId);
		});
		this.sharing.agentMade.closes(() => live.map((row) => row.file_id));
	}

	private keep(row: FileRow, { by, stood, unseen }: Watched): void {
		const { keptClosed } = this.sharing;
		const had = keptClosed.of(row.file_id);
		// What waits to be shared goes on waiting, whichever notes show it by now, until its place or its own words close it.
		if (this.sharing.agentMade.goesOnWaiting(row)) return;
		// Nothing was kept, and nothing its owner may not open at once was there: most changes are this one.
		if (!stood || (!had && (by === 'system' || (by === 'owner' && stood.says !== 'private')))) return;
		keptClosed.set(row.file_id, keepClosed(had, { by, stood, now: this.standing(row, by), until: this.quietUntil(row), unseen }));
	}

	/** Its owner's own opening of a file waits this long from now: for its agents as for people, once it can be read. */
	private quietUntil(row: FileRow): number {
		return this.isNote(row) && saysOf(row) === 'unread' ? UNTIL_READ : this.now() + LIMITS.loosenQuietMs;
	}

	/** How a file stands to an agent: not in its folders, kept from it there, or there for it to see. */
	private seenBy(reader: AgentReader, row: FileRow | null): 'outside' | 'kept' | 'seen' {
		if (!row || agentSees(row.path, reader.agent) === 'hidden') return 'outside';
		return this.sharing.level(reader, row) === 'hidden' ? 'kept' : 'seen';
	}

	/**
	 * How a file stands by itself. A picture its Private note let go of is as good as Private, unless its owner did that: an agent
	 * that worked on it before then sees it again, only not while they may just be moving the embed. By anyone else's change it
	 * isn't held up as something to share: a trusted agent swapping a picture would fill that list.
	 */
	private standing(row: FileRow, by: Change['by']): Standing {
		const says = this.itself(row, '');
		return { says: says === 'unread' && by !== 'owner' && this.wasPrivate(row.file_id) ? 'private' : says, level: this.sharing.newcomerStands(row), itself: this.sharing.newcomerSays(row) };
	}

	/**
	 * @description A file is about to be moved: when that isn't its owner's doing, it is held back from every agent it would come
	 *   into the folders of, as a lane's copy is (`Lanes.guard`), until its owner shares it: they may have meant to keep that
	 *   agent from it. Moved out of an agent's folders, by anyone, there is nothing left to hold. A lane's copy that its owner
	 *   takes out of the lane is a file of its own from then on. (Not where lanes lie: a lane's folder renamed outside Obsidian comes
	 *   here file by file, or, when nothing told the device, as new files: `Lanes.sentAnew`.)
	 */
	moved(mover: Reader, row: FileRow, to: string): void {
		const mine = mover.agent?.agentId;
		const { lanes } = this.sharing;
		const byOwner = editorOf(mover) === row.owner;
		if (byOwner && !lanes.mayLieAt(to)) lanes.letGo(row.file_id);
		const from = byOwner ? [] : this.keptAt(mover, row);
		for (const { agent } of this.agents.notEnded()) {
			const who = AGENT_EDITOR + agent.agentId;
			if (lanes.sees(to, agent) === 'hidden') this.sql.run('DELETE FROM access WHERE file_id = ? AND person_id = ?', row.file_id, who);
			else if (agent.agentId !== mine && from.some((path) => lanes.sees(path, agent) === 'hidden'))
				this.sql.run("INSERT OR REPLACE INTO access (file_id, person_id, level, pending, loosen_at, held) VALUES (?, ?, 'hidden', NULL, NULL, 1)", row.file_id, who);
		}
	}

	/**
	 * The places a file is judged by when someone moves it (`moved`): where it is; in a lane, where it stands for and, for a
	 * copy, where its original is, rather than the lane's own folder, which may be its agent's alone. A copy that wasn't made by the
	 * agent that took it goes by where it is too: it came from a person's device, and may be a file of their own that was taken for a
	 * copy by its name (`Lanes.sentAnew`). One the moving agent made outside a lane was never kept from anyone.
	 */
	private keptAt(mover: Reader, row: FileRow): string[] {
		const { lanes } = this.sharing;
		const copy = lanes.copyOf(row.file_id);
		const original = copy?.base_file_id ? getFile(this.sql, copy.base_file_id) : null;
		const places = lanes.places(row.path);
		if (original) return [original.path, ...places, ...(copy!.by_agent && this.agents.made(copy!.by_agent, row.file_id) ? [] : [row.path])];
		return mover.agent && this.agents.made(mover.agent.agentId, row.file_id) ? places : [row.path];
	}

	/** An edit to a file, whoever's, that may have changed nothing `telling` looks at: its owner's own wait starts again. */
	edited(fileId: string): void {
		const { keptClosed } = this.sharing;
		const kept = keptClosed.of(fileId);
		if (kept?.until && kept.until !== UNTIL_READ) keptClosed.set(fileId, { ...kept, until: this.now() + LIMITS.loosenQuietMs });
	}

	/**
	 * `telling` for a folder whose Private mark its owner sets or takes off. Set, it holds at once; taken off, its files wait as
	 * one does that says Private no more, and agents are told once that is over (`tick`).
	 */
	markFolder(owner: string, folder: string, change: () => void): void {
		const key = folder.replace(/\/+$/, '').toLowerCase();
		const isMarked = () => this.sharing.pathSettings(owner).some((mark) => mark.kind === 'folder' && mark.target.toLowerCase() === key);
		const was = isMarked();
		this.turningBeside(owner, folder);
		change();
		if (was && !isMarked()) this.sharing.keptClosed.lift(owner, key, this.now() + LIMITS.loosenQuietMs);
		else this.tellUnder(owner, folder);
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
		// A lane's files that stand for a place there go by the mark too.
		const inLanes = this.sharing.lanes.mayStandFor(folder);
		for (const { agent } of agents) if (inLanes || paths.some((path) => this.sharing.lanes.sees(path, agent) !== 'hidden')) this.files.rescope(agent.agentId);
	}

	/**
	 * A folder's marks are about to change, or a wait there is about to end: how files elsewhere stand that go by it is asked now
	 * (`turning`), for other people's agents. Of a file in the folder those hear as their person does, whose own access changes with the
	 * mark. A picture that notes there embed, or a lane's file that stands for a place there, their person may see all the while.
	 */
	turningBeside(owner: string, folder: string): void {
		if (!this.toTell().some((reader) => reader.person !== owner)) return;
		const under = folder.replace(/\/+$/, '');
		const { lanes } = this.sharing;
		// (Asked at every mark, so not of all the owner's files.)
		const inLanes = lanes.mayStandFor(under) ? lanes.standing().flatMap((range) => this.sharing.ownFilesFrom(owner, range)) : [];
		const standing = inLanes.filter((row) => lanes.places(row.path).some((place) => inFolder(place, under)));
		const rows = this.sharing.ownFilesIn(owner, under);
		const notes = [...rows, ...standing].filter((row) => this.isNote(row));
		const inIt = new Set(rows.map((row) => row.file_id));
		for (const id of [...standing.map((row) => row.file_id), ...this.picturesIn(owner, notes.map((row) => row.file_id))]) if (!inIt.has(id)) this.turning(id);
	}

	/**
	 * The wait of a folder's files is over (since `until`): it kept all of them from every agent but those with Private files. Other people
	 * may have had some all the while, as one that was moved there meanwhile, or came to have them before it was over; nothing tells their
	 * agents of those. (Of one its person gets from now on the log does, by the entry for that person.)
	 * → KEY: only an agent that sees one of them now. Any other would learn from being told that something was opened.
	 */
	private tellOthers(owner: string, rows: readonly FileRow[], until: number): void {
		let untold = this.toTell().filter((reader) => reader.person !== owner);
		if (!untold.length) return;
		const narrower = new Map<string, boolean>();
		// (The folder can hold a whole vault: what is the same for all of them is asked once, of many files at a time and no more than it takes.)
		for (let i = 0; i < rows.length && untold.length; i += ASKED_TOGETHER) {
			const some = rows.slice(i, i + ASKED_TOGETHER);
			const had = this.hadUnsaid(some, until);
			const open = some.filter((row) => untold.some((reader) => had.get(row.file_id)!.has(reader.person)) && !this.marked(row));
			const shutOut = this.sharing.shutOutOf(open);
			for (const row of open) {
				const having = untold.filter((reader) => had.get(row.file_id)!.has(reader.person));
				const shut = shutOut(row);
				const folder = folderOf(row.path);
				// (As `narrower` has it: none of them made the file, as what an agent makes is its person's.)
				const isNarrower = (person: string) => {
					const key = [person, shut, folder].join(' ');
					const is = narrower.get(key) ?? this.wouldSee(folder, person, shut).length > 0;
					narrower.set(key, is);
					return is;
				};
				const seeing = having.filter((reader) => !isNarrower(reader.person) && this.seenBy(reader, row) === 'seen');
				for (const { agent } of seeing) this.files.rescope(agent.agentId);
				if (seeing.length) untold = untold.filter((reader) => !seeing.includes(reader));
			}
		}
	}

	/** Who has each of these files now without an entry in the log that says so since then. */
	private hadUnsaid(rows: readonly FileRow[], since: number): ReadonlyMap<string, ReadonlySet<string>> {
		const ids = JSON.stringify(rows.map((row) => row.file_id));
		const had = new Map<string, Set<string>>(rows.map((row) => [row.file_id, new Set()]));
		type Found = { file_id: string; person: string };
		const having = this.sql.all<Found>("SELECT a.file_id, a.person_id AS person FROM json_each(?) j CROSS JOIN access a ON a.file_id = j.value WHERE a.level != 'hidden'", ids);
		if (!having.length) return had;
		for (const { file_id, person } of having) had.get(file_id)!.add(person);
		const said = this.sql.all<Found>("SELECT l.file_id, l.person FROM json_each(?) j CROSS JOIN log l ON l.file_id = j.value AND l.action IN ('put', 'note') WHERE l.person IS NOT NULL AND l.at >= ?", ids, since);
		for (const { file_id, person } of said) had.get(file_id)!.delete(person);
		return had;
	}

	// ── New files, once their hold is over ──

	/**
	 * A file was made: its person's agents are told of it when its first hold ends (`tick`), as the log's own entry tells them
	 * nothing. One an agent uploads halfway through writing its frontmatter was never Private: it opens once it's whole. One
	 * its owner made may say anything: it waits for that as if it were Private until now.
	 */
	made(row: FileRow, editor: Editor): void {
		if (this.isNote(row) && saysOf(row) === 'unread')
			this.sharing.keptClosed.set(row.file_id, byOthers(row, editor) ? { level: null, says: null, was: 'edit', until: null } : { level: null, says: 'private', was: null, until: UNTIL_READ });
		this.awaits(row);
	}

	/** Its person's agents are told of a file once its first wait is over (`tick`). */
	awaits(row: Pick<FileRow, 'file_id' | 'owner'>): void {
		if (!this.agents.working().some((reader) => reader.person === row.owner)) return;
		this.sql.run('INSERT OR IGNORE INTO agent_waits (file_id) VALUES (?)', row.file_id);
	}

	/** Not before `awaits` again: no time ends a file's wait, and those that wait here are asked about after each request. */
	awaitsNoMore(fileId: string): void {
		this.sql.run('DELETE FROM agent_waits WHERE file_id = ?', fileId);
	}

	/** The same for all of a person's files in their first hold now, but for those of `awaitsNoMore`: an agent of theirs may see other files from now on. */
	awaitAll(owner: string): void {
		this.sql.run(
			`INSERT OR IGNORE INTO agent_waits (file_id) SELECT file_id FROM files
			 WHERE owner = ? AND deleted = 0 AND scope = 'vault' AND (wait_device IS NOT NULL OR created + COALESCE(hold_ms, ?) > ?) AND wait_mark IS NOT ?`,
			owner,
			LIMITS.holdMs,
			this.now(),
			OVER
		);
	}

	/**
	 * Lets go of what its owner opened up and left quiet since, and tells agents of the new files whose hold is over and that
	 * they may see. Returns whether any of those was: the caller announces the head.
	 */
	tick(): boolean {
		this.letGo();
		const waiting = this.sql.all<{ file_id: string }>('SELECT file_id FROM agent_waits').map((w) => getFile(this.sql, w.file_id) ?? w.file_id);
		let told = false;
		for (const row of waiting) {
			if (typeof row !== 'string' && !row.deleted && this.isNew(row)) continue;
			this.sql.run('DELETE FROM agent_waits WHERE file_id = ?', typeof row === 'string' ? row : row.file_id);
			if (typeof row === 'string' || row.deleted) continue;
			for (const reader of this.agents.working()) {
				const { agentId } = reader.agent;
				if (reader.person !== row.owner || this.agents.touched(agentId, row.file_id) || this.sharing.level(reader, row) === 'hidden') continue;
				this.files.log(row.file_id, row.kind === 'note' ? 'note' : 'put', row.path, null, editorOf(reader));
				told = true;
			}
		}
		return told;
	}

	/** Ends its owner's own waits that are due (`Kept.until`, `KeptClosed.lift`). */
	private letGo(): void {
		const { keptClosed } = this.sharing;
		const due = keptClosed.due(this.now());
		if (due.length) {
			const pictures = due.flatMap((id) => {
				const row = getFile(this.sql, id);
				return row && this.isNote(row) ? this.picturesOf(row, null) : [];
			});
			this.telling([...due, ...pictures], null, () => {
				for (const id of due) {
					const { level, byNotes } = keptClosed.of(id)!;
					keptClosed.set(id, level === null ? null : { level, byNotes, says: null, was: null, until: null });
				}
			});
		}
		// (By one clock: a wait that ended between the two would be over with nobody asked before.)
		const now = this.now();
		for (const { owner, folder } of keptClosed.liftedUntil(now)) this.turningBeside(owner, folder);
		for (const { owner, folder, until } of keptClosed.settleLifted(now)) {
			const rows = this.sharing.ownFilesIn(owner, folder);
			// What can't be read may say Private itself: now that no mark says so, it waits to be read.
			for (const row of rows) {
				const had = keptClosed.of(row.file_id);
				if (this.isNote(row) && this.itself(row, '') === 'unread' && !had?.says) keptClosed.set(row.file_id, { level: had?.level ?? null, says: 'private', was: null, until: UNTIL_READ });
			}
			this.tellUnder(owner, folder);
			this.tellOthers(owner, rows, until);
		}
	}

	/** When the next hold or wait ends; one waiting for its device's edits ends when they arrive, not at a time. */
	nextDue(): number | null {
		const ends = 'f.created + COALESCE(f.hold_ms, ?)';
		// (`CROSS`: from the few that wait to their files. SQLite would go through every file otherwise, and this is asked after each request.)
		const waiting = "FROM agent_waits w CROSS JOIN files f ON f.file_id = w.file_id WHERE f.wait_device IS NULL AND f.deleted = 0";
		const next = this.sql.all<{ t: number | null }>(`SELECT MIN(${ends}) AS t ${waiting} AND ${ends} > ?`, LIMITS.holdMs, LIMITS.holdMs, this.now())[0]?.t ?? null;
		// A picture past its own hold that waits for its note isn't due: the note is. Said to be, the alarm would never rest.
		const over = this.sql.all<FileRow>(`SELECT f.* ${waiting} AND ${ends} <= ?`, LIMITS.holdMs, this.now()).some((row) => !this.isNew(row));
		const times = [over ? this.now() : next, this.sharing.keptClosed.nextDue()].filter((t): t is number => t !== null);
		return times.length ? Math.min(...times) : null;
	}
}

/** Of more notes than this at once, what they embed is read in one go. */
const ONE_BY_ONE = 50;
/** Files an agent gets at once are told each by a log entry; past this many, its machines compare instead. */
const TOLD_ONE_BY_ONE = 20;
/** The folder a file is in; '' at the top of the vault. */
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
/** Files of which who has them is asked at once. */
const ASKED_TOGETHER = 100;

/** A change being made, and how the files it can affect stood before it. */
interface Watch {
	/** The agents there is something to tell, from when the first file was named; null: none was yet. */
	agents: AgentReader[] | null;
	files: Map<string, Watched>;
}

/** A file as a change found it. */
interface Watched {
	by: Change['by'];
	/** Null: there was no such file. */
	stood: Standing | null;
	/** `Change.unseen` (kept-closed.ts). */
	unseen: boolean;
	/** To each of `Watch.agents`. */
	seen: ('outside' | 'kept' | 'seen')[];
	/** A picture only Private notes embedded. */
	embedded: boolean;
}

/** Somebody's live notes that say the same to embed a file. `areNotes`: each is one still, by its path. */
interface NamedBy {
	target: string;
	/** They show it only perhaps. */
	inDoubt: boolean;
	notes: readonly NoteRef[];
	areNotes: boolean;
}

/** An embed as it's looked up: its note, and what it says, spelled as `plain` does, and as `embeds` keeps it (metadata's `isInDoubt` and all). */
export interface Named {
	noteId: string;
	target: string;
	written: string;
	inDoubt: boolean;
}

function addTo(byName: Map<string, Named[]>, noteId: string, written: string): void {
	const target = plain(withoutDoubt(written));
	const named = { noteId, target, written, inDoubt: isInDoubt(written) };
	const list = byName.get(baseName(target));
	if (list) list.push(named);
	else byName.set(baseName(target), [named]);
}

/** Whether a change to a file isn't its owner's own, nor the system's (a hand-over). */
const byOthers = (row: Pick<FileRow, 'owner'>, editor: Editor): boolean => editor !== null && editor !== row.owner;

/** What a note's own facts say of its being Private, also when its block can't be read as a whole but says that. */
function saysOf(note: FileRow): Standing['says'] {
	const facts = factsOf(note);
	if ('error' in facts) return facts.saysPrivate ? 'private' : 'unread';
	return isPrivate(facts.properties) ? 'private' : 'open';
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** A path as paths and embeds are compared: any capitals, and an accented letter however it is stored (a Mac's disk splits it in two). */
const plain = (path: string) => path.normalize('NFC').toLowerCase();
/** Whether a path is `end`, or ends in it from a folder on. */
const endsIn = (path: string, end: string) => `/${path}`.endsWith(`/${end}`);
