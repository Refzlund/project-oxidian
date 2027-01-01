import { viewFacts } from '@oxidian/metadata';
import { freshDocument, layoutText } from '@oxidian/notes';
import { agentPathProblem, classifyPath, extensionOf, hiddenFromAgents, secretIn, syncs, type AgentPathProblem } from '@oxidian/paths';
import {
	LIMITS,
	SyncError,
	toBase64,
	type AgentListEntry,
	type AgentTool,
	type AgentToolAnswers,
	type AgentToolArgs,
	type ChunkRef,
	type CommitOp,
	type ErrorCode,
	type Level,
	type Principal
} from '@oxidian/protocol';
import { editorOf, mayWritePath, type Reader } from './access';
import { linesFrom, matchingLines, mayBeText, readCursor, replaceIn, textVersion, TEXT_FILE_MAX, writeCursor, type Cursor, type LineMatch } from './agent-text-tools';
import { withoutOwner } from './files';
import { inExactFolder } from './folder-state';
import { compareKeys, keyRanges, type KeyRange } from './key-ranges';
import type { Batch } from './read-ahead';
import { chunksOf, pathKey, type FileRow } from './rows';
import type { VaultHost } from './vault-host';

/*
	──────────────────────────────
	   Agent tools, in the vault
	──────────────────────────────
	The half of the agent tools (`protocol/agent-tools.ts`) that needs the vault: finding a file by its path as the caller
	sees it, listing, a note's text, and every write. Text files that aren't notes are chunks in storage, which only the
	Worker reads: for those this answers what to read or store, and http/agent-tools.ts finishes the call.

	→ KEY: every file here comes from `visible` or `find`, which ask `Sharing.level` with the caller's own reader. A file
	  hidden from the caller is never named, counted or refused differently from one that isn't there.
	→ KEY: files holding logins and hidden folders are out for everyone here, a person's own device included
	  (`hiddenFromAgents`, `agentPathProblem`), but for the hidden folders a workspace was given (`AgentScope.hidden`): the tools are
	  for programs, and nobody needs those through them.
*/

/** A file kept whole, for the Worker to read: its content's chunks, and the commit version that content is of. */
export interface StoredFile {
	path: string;
	fileId: string;
	version: number;
	hash: string;
	size: number;
	chunks: ChunkRef[];
}

/** One file a search looked in, in the search's order: a note's matching lines, or a text file for the Worker to look in. */
export interface SearchedFile {
	path: string;
	/** Where the search goes on when the answer is full here (`Cursor`); `after`: only its lines past this one. */
	key: string;
	fileId: string;
	after: number;
	matches?: LineMatch[];
	stored?: StoredFile;
}

/** What the vault answers a tool call: done, refused with a sentence, or what the Worker must read or store to finish it. */
export type AgentToolReply<T extends AgentTool = AgentTool> =
	| { done: AgentToolAnswers[T] }
	/** `why`: one sentence for the caller saying what to do. It never repeats what the caller sent, which could be a key. */
	| { refused: { code: ErrorCode; why: string; current?: unknown } }
	/** `read` of a text file. */
	| { read: StoredFile }
	/** `search`: the files looked in; `next` when more are left. */
	| { search: SearchedFile[]; next?: string }
	/**
	 * `write` or `edit` of a file kept whole: the Worker stores the new content and commits it on `base` (null: a new file). `delete` of one with
	 * `expect`: the Worker compares it, and deletes it on `base`.
	 */
	| { store: StoreReply };

export interface StoreReply {
	path: string;
	base: number | null;
	had?: StoredFile;
}

/** Rows one step of a listing reads from the database. */
const ROWS = 250;
/**
 * Stored chunks one call may make the Worker read: well under the Workers free plan's 50 requests a call. A file of
 * `TEXT_FILE_MAX` cut as devices cut has about twelve; one with more than this was cut to cost, and isn't read.
 */
export const READ_CHUNKS = 40;

const PATH_PROBLEMS: Record<AgentPathProblem, string> = {
	secret: "Files with a name like that hold logins or private keys, which don't belong in the vault: leave it out.",
	hidden: "Files and folders whose name starts with a dot can't be made here: pick a name without it.",
	unsafe: 'Some computers can\'t hold that name: leave out < > : " \\ | ? *, names such as con or nul, one with ~ and a number, characters nobody sees, and a dot or space at the end. Write an accented letter as one character.'
};

/** Why a text may not go into the vault, as one sentence; null when it may. */
export function secretProblem(text: string): string | null {
	const kind = secretIn(text);
	return kind && `That holds ${kind}. Take it out and try again: logins don't belong in the vault.`;
}

/** Why an edit found nothing it could replace, as one sentence. */
export const findProblem = (times: number): string =>
	times === 0
		? "The text to find isn't in the file: read the file again and copy the piece exactly, spaces and line ends included."
		: `The text to find is there ${times} times: give a longer piece that is there once, or set \`all\` to replace every one.`;

/** A refusal the caller is told about in words. */
class Refused extends Error {
	constructor(
		readonly code: ErrorCode,
		readonly why: string,
		readonly current?: unknown
	) {
		super(why);
	}
}

/** What the tools read of a file: its row, whole, as all of it may count for who sees it. */
type Row = FileRow & {
	/** Live files at its path, itself included: under 2, it shows at its own path (`Files.shownPath`). */
	clashes: number;
};
const COLUMNS = `files.*,
	(SELECT COUNT(*) FROM files g WHERE g.path_key = files.path_key AND g.deleted = 0) AS clashes`;

/** A file the caller may see, at the path they see it at. */
interface Seen {
	row: Row;
	path: string;
	level: Exclude<Level, 'hidden'>;
}

/** One of many that are looked at. */
interface SeenAmong extends Seen {
	/** The files it was read with, which the next question about it is asked for as well (`ReadAhead.during`). */
	batch: Batch;
}

/** The agent tools' vault side. */
export class AgentFiles {
	constructor(private readonly host: VaultHost) {}

	/**
	 * Runs one tool as the caller. `args` have been checked against `AGENT_TOOLS[tool]`.
	 * @throws not-found for a path the caller may not see, or that isn't there; forbidden, path-taken, conflict, too-large,
	 *   claimed, delete-brake, as their messages say. What needs its own words comes back as `refused`, `changed` (current:
	 *   `{ version }`) among them.
	 */
	run<T extends AgentTool>(p: Principal, tool: T, args: AgentToolArgs<T>): AgentToolReply<T> {
		const reader = this.host.people.authorize(p);
		const tools: { [K in AgentTool]: (args: AgentToolArgs<K>) => AgentToolReply<K> } = {
			list: (a) => this.list(reader, a),
			read: (a) => this.read(p, reader, a),
			search: (a) => this.search(reader, a),
			write: (a) => this.write(p, reader, a),
			edit: (a) => this.edit(p, reader, a),
			move: (a) => this.move(p, reader, a),
			delete: (a) => this.remove(p, reader, a)
		};
		try {
			return tools[tool](args);
		} catch (e) {
			if (!(e instanceof Refused)) throw e;
			return { refused: { code: e.code, why: e.why, ...(e.current === undefined ? {} : { current: e.current }) } };
		}
	}

	// ── Reading ──

	/**
	 * Files directly in the folder and the folders in it, counted; `deep`: every file below it. A folder the workspace was
	 * given that holds nothing yet is listed too, or an agent starting on an empty one would see nowhere to write.
	 */
	private list(reader: Reader, args: AgentToolArgs<'list'>): AgentToolReply<'list'> {
		const depth = args.folder === '' ? 0 : args.folder.split('/').length;
		const entries: AgentListEntry[] = [];
		let last: Cursor | null = null;
		let room: number = LIMITS.agentReadChars;
		let open: AgentListEntry | null = null;
		const { ahead } = this.host.sharing;
		for (const seen of this.visible(reader, args.folder, args.after === undefined ? null : readCursor(args.after))) {
			const parts = seen.path.split('/');
			const direct = parts.length === depth + 1;
			const folder = parts.slice(0, depth + 1).join('/');
			if (!args.deep && !direct && open?.path.toLowerCase() === folder.toLowerCase()) open.files!++;
			else {
				if (last && (entries.length >= LIMITS.agentPage || room <= 0)) return { done: { entries, next: writeCursor(last) } };
				open = !args.deep && !direct ? this.folderEntry(reader, folder, 1) : null;
				const entry = open ?? ahead.during(seen.batch, () => this.fileEntry(seen));
				if (args.properties && entry.kind === 'note') room -= this.addProperties(seen.row, entry);
				entries.push(entry);
			}
			last = cursorAt(seen.row);
		}
		for (const folder of this.emptyFolders(reader, args.folder, args.deep ? Infinity : depth + 1)) entries.push(this.folderEntry(reader, folder, 0));
		if (!entries.length && args.after === undefined) this.checkFolder(reader, args.folder);
		return { done: { entries } };
	}

	private read(p: Principal, reader: Reader, args: AgentToolArgs<'read'>): AgentToolReply<'read'> {
		const { row, path } = this.find(reader, args.path);
		if (row.kind === 'note') {
			const done = readAnswer(path, row.file_id, this.host.segments.text(row.file_id), args);
			// (A part of it doesn't show what is new in the rest.)
			if (done.line === 1 && !done.more) this.host.shown(p, row.file_id);
			return { done };
		}
		checkText(path);
		return { read: this.stored(row, path) };
	}

	/**
	 * Notes and text files in path order, up to `LIMITS.agentSearchFiles` of them and `LIMITS.agentSearchChars`, at least
	 * one. Files too large for `read` are passed over.
	 */
	private search(reader: Reader, args: AgentToolArgs<'search'>): AgentToolReply<'search'> {
		const from = args.after === undefined ? null : readCursor(args.after);
		const files: SearchedFile[] = [];
		let chars = 0;
		let chunks = 0;
		let found = 0;
		let any = false;
		for (const { row, path } of this.visible(reader, args.folder, from)) {
			any = true;
			if (row.kind === 'blob' && (!mayBeText(path) || row.size > TEXT_FILE_MAX)) continue;
			const last = files.at(-1);
			const stored = row.kind === 'blob' ? this.stored(row, path) : undefined;
			if (stored && stored.chunks.length > READ_CHUNKS) continue;
			if (last && (files.length >= LIMITS.agentSearchFiles || chars >= LIMITS.agentSearchChars || found > LIMITS.agentPage || chunks + (stored?.chunks.length ?? 0) > READ_CHUNKS))
				return { search: files, next: writeCursor({ key: last.key, fileId: last.fileId, line: 0 }) };
			const at = cursorAt(row);
			const file: SearchedFile = { path, key: at.key, fileId: at.fileId, after: from?.fileId === row.file_id ? from.line : 0 };
			if (stored) {
				chars += stored.size;
				chunks += stored.chunks.length;
				file.stored = stored;
			} else {
				const text = this.host.segments.text(row.file_id);
				chars += text.length;
				// One more than a page holds, so the Worker can tell that there is more.
				file.matches = matchingLines(text, args.query, file.after, LIMITS.agentPage + 1);
				found += file.matches.length;
			}
			files.push(file);
		}
		if (!any && args.after === undefined) this.checkFolder(reader, args.folder);
		return { search: files };
	}

	// ── Writing ──

	private write(p: Principal, reader: Reader, args: AgentToolArgs<'write'>): AgentToolReply<'write'> {
		const seen = this.lookUp(reader, args.path);
		this.checkPath(reader, seen?.path ?? args.path, seen?.path);
		const problem = secretProblem(args.text);
		if (problem) throw new Refused('forbidden', problem);
		if (!seen) return this.make(p, reader, args);

		if (seen.level !== 'edit') throw new SyncError('forbidden');
		if (args.expect === null) throw new Refused('path-taken', 'A file already has that path: pick another name, or leave out `expect` to replace its text.');
		const { row, path } = seen;
		if (row.kind === 'blob') {
			checkText(path);
			return { store: { path, base: row.version, had: this.stored(row, path) } };
		}
		const before = this.host.segments.text(row.file_id);
		if (args.expect !== undefined) checkVersion(args.expect, textVersion(before));
		if (before !== args.text) this.replaceNote(p, reader, row.file_id, before, args.text);
		return { done: { path, fileId: row.file_id, version: this.versionOf(row.file_id), made: false } };
	}

	/** `write` where the caller sees no file: a live note, or a file kept whole. */
	private make(p: Principal, reader: Reader, args: AgentToolArgs<'write'>): AgentToolReply<'write'> {
		if (typeof args.expect === 'string') throw new Refused('not-found', "That file isn't there any more: leave out `expect` to make it again.");
		if (!mayWritePath(reader, args.path, this.host.configDir)) throw new SyncError('forbidden');
		if (!syncs(classifyPath(args.path, { configDir: this.host.configDir }))) throw new Refused('bad-request', "Files in node_modules and .git don't sync: pick another folder.");
		checkText(args.path);
		const whole: AgentToolReply<'write'> = { store: { path: args.path, base: null } };
		this.host.markChosen(reader.person, args.path);
		// A note in a folder of exact files is kept byte for byte, not as a live document.
		if (extensionOf(args.path) !== 'md' || inExactFolder(this.host.sql, args.path)) return whole;
		const pieces = layoutText(args.text, { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap });
		if (!pieces) return whole;
		const updates = pieces.map((piece) => toBase64(freshDocument(piece)));
		const [result] = this.host.commit(p, [{ op: 'note', path: args.path, update: updates[0], mtime: this.host.now(), ...(updates.length > 1 ? { segments: updates } : {}) }]);
		if (!result.ok) throw new SyncError(result.code, undefined, result.current);
		return { done: { path: args.path, fileId: result.fileId, version: this.versionOf(result.fileId), made: true } };
	}

	private edit(p: Principal, reader: Reader, args: AgentToolArgs<'edit'>): AgentToolReply<'edit'> {
		const { row, path, level } = this.find(reader, args.path);
		if (level !== 'edit') throw new SyncError('forbidden');
		if (row.kind === 'blob') {
			checkText(path);
			return { store: { path, base: row.version, had: this.stored(row, path) } };
		}
		const before = this.host.segments.text(row.file_id);
		const edited = editText(before, args);
		if ('refused' in edited) return edited;
		if (edited.text.length > LIMITS.noteLiveMax) throw new SyncError('too-large');
		if (edited.text !== before) this.replaceNote(p, reader, row.file_id, before, edited.text);
		return { done: { path, fileId: row.file_id, version: this.versionOf(row.file_id), replaced: edited.replaced } };
	}

	/** A live note's new text. What someone else wrote last is kept first, also when it was written a moment ago. */
	private replaceNote(p: Principal, reader: Reader, fileId: string, before: string, text: string): void {
		this.host.history.keepOthers(fileId, before, p.device, editorOf(reader));
		this.host.setNoteText(p, fileId, text);
	}

	private move(p: Principal, reader: Reader, args: AgentToolArgs<'move'>): AgentToolReply<'move'> {
		const { row, level } = this.find(reader, args.from);
		this.checkPath(reader, args.to, row.path.slice(0, Math.max(0, row.path.lastIndexOf('/'))));
		if (level !== 'edit') throw new SyncError('forbidden');
		// A note is a live document and any other file isn't: a move alone can't turn one into the other.
		if ((extensionOf(args.to) === 'md') !== (extensionOf(row.path) === 'md'))
			throw new Refused('bad-request', "A move can't turn a note (.md) into another kind of file, or the other way round: write a new file and delete this one.");
		this.commit(p, { op: 'rename', fileId: row.file_id, to: args.to, base: row.version });
		return { done: { path: args.to, fileId: row.file_id } };
	}

	private remove(p: Principal, reader: Reader, args: AgentToolArgs<'delete'>): AgentToolReply<'delete'> {
		const { row, path, level } = this.find(reader, args.path);
		if (level !== 'edit') throw new SyncError('forbidden');
		if (row.kind === 'note') {
			// Words the caller can't have read win over its delete, as over a device's.
			if (args.expect !== undefined) checkVersion(args.expect, this.versionOf(row.file_id), CHANGED_BEFORE_DELETE);
			else if (this.host.unheard(p, row.file_id)) throw new Refused('changed', WRITTEN_BEFORE_DELETE, { version: this.versionOf(row.file_id) });
		} else if (args.expect !== undefined) {
			checkText(path);
			return { store: { path, base: row.version, had: this.stored(row, path) } };
		}
		this.commit(p, { op: 'delete', fileId: row.file_id, base: row.version });
		return { done: { path, fileId: row.file_id } };
	}

	private commit(p: Principal, op: CommitOp): void {
		const [result] = this.host.commit(p, [op]);
		if (!result.ok) throw new SyncError(result.code, undefined, result.current);
	}

	/**
	 * @param known - the file or folder that is there already (`mayWritePath`)
	 * @throws forbidden, saying why, for a name no file may be given (`agentPathProblem`) or that holds a login itself
	 */
	private checkPath(reader: Reader, path: string, known = ''): void {
		const problem = agentPathProblem(path, [known, ...(reader.agent?.folders ?? []).map((f) => f.path)], reader.agent?.hidden);
		const given = problem === 'hidden' ? (reader.agent?.hidden ?? []) : [];
		if (problem) throw new Refused('forbidden', `${PATH_PROBLEMS[problem]}${given.length ? ` Hidden folders you may use, inside the folders you were given: ${given.join(', ')}.` : ''}`);
		const secret = secretProblem(path);
		if (secret) throw new Refused('forbidden', secret);
	}

	// ── Finding files ──

	private find(reader: Reader, path: string): Seen {
		const seen = this.lookUp(reader, path);
		if (!seen) throw new SyncError('not-found');
		return seen;
	}

	/** The file the caller sees at a path, in any letter case: `Plan (Basia).md` included, where a clash shows one. */
	private lookUp(reader: Reader, path: string): Seen | null {
		const plain = withoutOwner(path);
		for (const at of plain === null ? [path] : [path, plain]) {
			for (const row of this.host.sql.all<Row>(`SELECT ${COLUMNS} FROM files WHERE path_key = ? AND deleted = 0 ORDER BY rowid`, pathKey(at, 'vault', ''))) {
				const seen = this.see(reader, row);
				if (seen?.path.toLowerCase() === path.toLowerCase()) return seen;
			}
		}
		return null;
	}

	/**
	 * The files a caller may see below a folder ('' for all), in the order of their paths' lower case, after `from`. Reads
	 * only the parts of the vault the caller was given (`keyRanges`), so an agent's small folder costs what the folder holds.
	 */
	private *visible(reader: Reader, folder: string, from: Cursor | null): Generator<SeenAmong> {
		const after = from && { key: pathKey(from.key, 'vault', ''), id: from.fileId, again: from.line > 0 };
		for (const range of keyRanges(folder, reader.agent)) {
			if (after && compareKeys(range.end, after.key) <= 0) continue;
			yield* this.visibleIn(reader, range, after);
		}
	}

	private *visibleIn(reader: Reader, { start, end }: KeyRange, from: { key: string; id: string; again: boolean } | null): Generator<SeenAmong> {
		let after = from;
		for (;;) {
			const rows = this.host.sql.all<Row>(
				`SELECT ${COLUMNS} FROM files WHERE deleted = 0 AND path_key >= ? AND path_key < ?
				 ${after ? `AND (path_key > ? OR (path_key = ? AND file_id ${after.again ? '>=' : '>'} ?))` : ''} ORDER BY path_key, file_id LIMIT ?`,
				start,
				end,
				...(after ? [after.key, after.key, after.id] : []),
				ROWS
			);
			// (Each is looked at when it's asked for: an access is noted to have been given what it is given, not what comes after.)
			const { ahead } = this.host.sharing;
			const batch = ahead.batchOf(rows);
			for (const row of rows) {
				const seen = ahead.during(batch, () => this.see(reader, row));
				if (seen) yield { ...seen, batch };
			}
			if (rows.length < ROWS) return;
			const last = rows[rows.length - 1];
			after = { key: pathKey(last.path, 'vault', ''), id: last.file_id, again: false };
		}
	}

	private see(reader: Reader, row: Row): Seen | null {
		if (row.scope !== 'vault' || hiddenFromAgents(row.path, reader.agent?.hidden)) return null;
		const level = this.host.sharing.level(reader, row);
		if (level === 'hidden') return null;
		return { row, level, path: row.clashes < 2 ? row.path : this.host.files.shownPath(reader, row) };
	}

	/** The folders a workspace was given at most `depth` parts deep below `folder` (their part at that depth) with no file yet. */
	private emptyFolders(reader: Reader, folder: string, depth: number): string[] {
		const out = new Map<string, string>();
		for (const given of reader.agent?.folders ?? []) {
			const inside = folder === '' ? given.path !== '' : given.path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
			if (!inside || given.level === 'hidden' || hiddenFromAgents(given.path, reader.agent?.hidden)) continue;
			const at = given.path.split('/').slice(0, depth).join('/');
			if (!out.has(at.toLowerCase()) && this.visible(reader, at, null).next().done) out.set(at.toLowerCase(), at);
		}
		return [...out.values()];
	}

	/** @throws not-found for a folder that holds nothing the caller may see, unless their workspace was given it or one in it */
	private checkFolder(reader: Reader, folder: string): void {
		const given = reader.agent?.folders.some((f) => f.level !== 'hidden' && !hiddenFromAgents(f.path, reader.agent?.hidden) && `${f.path}/`.toLowerCase().startsWith(`${folder}/`.toLowerCase()));
		if (folder !== '' && !given) throw new SyncError('not-found');
	}

	// ── Entries ──

	private fileEntry({ row, path, level }: Seen): AgentListEntry {
		const note = extensionOf(row.path) === 'md';
		// A note's row keeps the time it was made: when it changed is in the log.
		const logged = row.kind === 'note' ? this.host.sharing.ahead.lastChange(row.file_id) : null;
		return { path, kind: note ? 'note' : 'file', level, size: row.size, mtime: Math.max(row.mtime, logged ?? 0) };
	}

	private folderEntry(reader: Reader, path: string, files: number): AgentListEntry {
		return { path, kind: 'folder', level: mayWritePath(reader, `${path}/new.md`, this.host.configDir) ? 'edit' : 'read', files };
	}

	/** Adds a note's frontmatter to its entry, when it could be read. Returns the characters it took. */
	private addProperties(row: Row, entry: AgentListEntry): number {
		const facts = this.host.sql.all<{ facts: string | null }>('SELECT facts FROM files WHERE file_id = ?', row.file_id)[0]?.facts;
		const read = facts ? viewFacts(JSON.parse(facts)) : null;
		const chars = read ? JSON.stringify(read.properties).length : 0;
		if (read && chars <= LIMITS.agentReadChars) entry.properties = read.properties;
		return chars;
	}

	private stored(row: Row, path: string): StoredFile {
		return { path, fileId: row.file_id, version: row.version, hash: row.hash, size: row.size, chunks: chunksOf(this.host.sql, row.file_id, row.content_version ?? row.version) };
	}

	private versionOf = (fileId: string): string => textVersion(this.host.segments.text(fileId));
}

const cursorAt = (row: Row): Cursor => ({ key: row.path.toLowerCase(), fileId: row.file_id, line: 0 });

/** @throws bad-request, saying what to do instead, for a file that is never text */
function checkText(path: string): void {
	if (!mayBeText(path)) throw new Refused('bad-request', NOT_TEXT);
}

export const NOT_TEXT = "That file isn't text, and these tools only handle text: the `oxidian` program fetches and sends other files.";

/** @throws changed, with the version it has now, unless that is the one the caller read */
function checkVersion(expect: string, now: string, why = CHANGED): void {
	if (expect !== now) throw new Refused('changed', why, { version: now });
}

export const CHANGED = 'The file changed since you read it: read it again, then write with the version you get.';
export const CHANGED_BEFORE_DELETE = 'The file changed since you read it, so it was not deleted: read it again, and delete it only if what is new in it may go too.';
const WRITTEN_BEFORE_DELETE = 'Someone has written in that note, and you may not have seen it, so it was not deleted: read it again, and delete it only if what is new in it may go too.';

/** What `read` answers of a whole text. */
export function readAnswer(path: string, fileId: string, text: string, args: AgentToolArgs<'read'>): AgentToolAnswers['read'] {
	const page = linesFrom(text, args.line, args.lines);
	return { path, fileId, version: textVersion(text), text: page.text, line: args.line, lines: page.lines, more: page.more };
}

/**
 * @description One edit to a whole text, a note's or a file's: refused when `find` isn't there once (`all`: at all), and
 *   when it puts in a login that wasn't in the text (one a person keeps there is theirs to keep).
 */
export function editText(before: string, args: AgentToolArgs<'edit'>): { text: string; replaced: number } | { refused: { code: ErrorCode; why: string } } {
	const edited = replaceIn(before, args.find, args.replace, args.all);
	if ('times' in edited) return { refused: { code: 'conflict', why: findProblem(edited.times) } };
	const secret = secretProblem(args.replace) ?? (secretIn(before) ? null : secretProblem(edited.text));
	return secret ? { refused: { code: 'forbidden', why: secret } } : edited;
}
