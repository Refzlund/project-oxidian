import {
	LIMITS,
	SERVER_VERSION,
	decodeFrame,
	decodeUpdates,
	encodeFrame,
	FETCHED_AGO_UNSAID,
	IN_HAND_FIELDS,
	pointerOnly,
	withoutFields,
	withUser,
	FRAME,
	fromBase64,
	parse,
	ClientMessage,
	OXIDIAN_PLUGIN_ID,
	PROTOCOL_VERSION,
	SyncError,
	toBase64,
	type CommitOp,
	type FileBuilds,
	type InviteKind,
	type JoinFolders,
	type JoinNestedFolders,
	type JoinFilesListing,
	type JoinInfo,
	type OpenInvite,
	type CommitResult,
	type FileMeta,
	type FilesAtAnswer,
	type FindNotesAnswer,
	type Level,
	type NoteHead,
	type NoteStatesAnswer,
	type NoteTextsAnswer,
	type OthersSeeAnswer,
	type LeftMark,
	type MarkedFolder,
	type OverAnswer,
	type OverRequest,
	type ReplacedRequest,
	type PathSetting,
	type StoredRule,
	type SharingAccess,
	type SharingEntry,
	type SharingTree,
	type Principal,
	type ServerMessage,
	type SubscriptionSpec,
	type UnreadNote,
	type UpdateLeft,
	type WidgetCommand,
	type Agent,
	type AgentChanges,
	type AgentCreateRequest,
	type AgentEditRequest,
	type AgentLogEntry,
	type AgentSelf,
	type AgentSelfNow,
	type AgentTool,
	type AgentUse,
	type AgentToolArgs,
	type Claim,
	type FoldersState,
	type Lane,
	type LaneDiff,
	type LaneDiscardRequest,
	type LaneMergeRequest,
	type LaneMergeResult,
	type LaneOpenRequest,
	type LanesAnswer,
	type LaneTexts,
	type RuleViews
} from '@oxidian/protocol';
import { Attachments } from './attachments';
import { atMost } from './embed-access';
import { Subscriptions, type SubscriptionAnswer } from './subscriptions';
import { textHash } from './text-hash';
import { addTask, noteText, toggleTask, widgetInkPath, widgetNotePath } from './widgets';
import { editProperties } from './frontmatter-edit';
import { aliasesOf, linkedLocation, linkTarget, locationIn, locationNames, locationText, propIn, type LocationNote } from './locations';
import { CALENDARS_NOTE, nameForEvent, parseWhen, PROP, readCalendarSettings } from '@oxidian/calendar';
import { addStrokes, fitsInkLimit, isInkNoteDisposable, newInkNote, parseInkDay, removeStrokes, writeInkDay } from '@oxidian/drawing/ink-day';
import { isElement, type StrokeElement } from '@oxidian/drawing/model';
import { frontmatterBlock, isPrivate, readFacts } from '@oxidian/metadata';
import { textOf, Y } from '@oxidian/notes';
import { editorOf, mayWritePath, type Reader } from './access';
import { AgentFiles, type AgentToolReply } from './agent-files';
import { agentsGet } from './agents-get';
import { AgentMade } from './agent-made';
import { AgentPrivacy } from './agent-privacy';
import { FolderState } from './folder-state';
import { LeftClosed } from './left-closed';
import { LookBack } from './look-back';
import { Lanes } from './lanes';
import { isPdf, MovedNotes, seesMarksInHand } from './marks-in-hand';
import type { RequestPrincipal } from './agent-chats';
import { MESSAGE_SHARE, type MachineInfo, type Over } from './agents';
import type { VaultHost } from './vault-host';
import { CleanUp, VERSION_KEEP_MS } from './clean-up';
import { Files } from './files';
import { FIRST_READ_PAGE, FirstReads } from './first-read';
import { NoteHost, type NoteFacts } from './notes';
import { NoteSegments } from './segments';
import { FactsReread, type NoteReread } from './facts-reread';
import { RulesAgain } from './rules-again';
import { deviceOf, NoteHistory, type NoteVersion } from './note-history';
import { PdfNotes } from './pdf-note-joins';
import { pdfOfNote, type JoinedPdfNotes } from '@oxidian/notes/pdf-notes';
import { applyChange, changeBetween, fileOfKey, joinTexts, writeNoteText } from '@oxidian/notes';
import { namesInEdit, namesInFacts, PUT_ASIDE } from './last-shown';
import { isPhoneNotice, People, type Joined } from './people';
import { checkPhoneInvite, lateStepUpKey, presyncReader, storedFolders } from './phone-links';
import { joinFiles, nestedFolders, topFolders } from './join-folders';
import { ReadAhead } from './read-ahead';
import { readableChunkSizes } from './chunk-bundle';
import { chunksOf, getFile, handedFrom, OVER, pathKey, type FileRow } from './rows';

/** How long a `joinFolders` answer is kept for its code and shape (the setup program asks once or twice per install). */
const JOIN_FOLDERS_MS = 60_000;

/** Note text as the bytes a device writes to disk (WHATWG UTF-8: a lone surrogate becomes EF BF BD, as Node writes it). */
const UTF8 = new TextEncoder();

/** Oxidian's own plugin id and code files, which a join page hands a new device (see `joinPluginFile`). */
export { OXIDIAN_PLUGIN_ID };
export const OXIDIAN_CODE_FILES = ['main.js', 'manifest.json', 'styles.css'];
import { othersSee } from './others-see';
import { REREAD, Sharing, type Editor } from './sharing';
import type { Rule } from '@oxidian/access';
import { embedsOf, type BaseToRead, type LogPage, type WorkerBaseFacts, type WorkerFacts } from './files';
import { migrate } from './schema';
import { Meter } from './meter';
import type { Sql } from './sql';

const GC_EVERY_MS = 86_400_000;
/** Deletions from storage that weren't confirmed are tried again this soon. */
const GC_RETRY_MS = 60_000;
/**
 * Bases handed to the Worker per `basesToRead`: each is a storage read inside one request, which has a budget of
 * them (a Worker's subrequests), so a vault with many old bases is read over a few subscribe requests.
 */
const BASES_PER_READ = 20;

/**
 * The least time between two wakes of one device through the push relay: what a change made right after another
 * waits before the phone hears of it (15 s made moving an event back and forth feel stuck). At most 8 wakes a
 * minute, under the relay's 10 per device (`DEVICE_LIMIT` in relay/wrangler.jsonc) with room for its limiter's
 * approximation: a wake the relay refuses is dropped, and a burst's last wake must not be the one.
 */
export const WAKE_GAP_MS = 7_500;

/** How long a widget command's id is remembered, so a retry of it returns its first result. */
export const COMMAND_KEEP_MS = 7 * 86_400_000;

/**
 * `meta` rows holding when a nudge is next due, by what it's about and whose it is (`nudge:agents:<person>`; nobody's is
 * everyone's): one held back as one of a burst (`nudge`), or the end of an agent's work in a folder (`watchWork`).
 */
const NUDGE = 'nudge:';
type Nudge = Extract<ServerMessage, { t: 'changed' }>['what'];
/** Past every key starting with `NUDGE` (its last character raised by one). */
const NUDGE_END = 'nudge;';

/** Most files one page of a find-notes answer lists; its `next` leads to the rest. */
export const FIND_PAGE = 200;

/**
 * Rows `findNotes` reads from storage at a time, until a page and one more are found. A little over a page, so a
 * listing with a few files hidden from the caller usually takes one read.
 */
export const FIND_CHUNK = 250;

/**
 * GLOB patterns for the paths whose match `findNotes` can't leave to SQLite's `lower` (which folds only A–Z):
 * for an ASCII search, those holding one of the two characters JavaScript lower-cases to ASCII (`İ` U+0130 → `i̇`,
 * Kelvin `K` U+212A → `k`; every other one stays outside ASCII); for any other search, every path holding a
 * character outside printable ASCII.
 */
const FIND_UNFOLDED = { ascii: '*[\u0130\u212a]*', other: '*[^ -~]*' };

/** What `findNotes` reads of a file: enough to decide who sees it and where, never its facts or content. */
type FoundRow = Pick<FileRow, 'file_id' | 'path' | 'path_key' | 'scope' | 'owner'> & {
	/** SQLite's `lower(path)`: the order pages follow, and the key a `next` holds. */
	sort_key: string;
	/** Live files at its `path_key`, itself included: under 2, it shows at its own path (`Files.shownPath`). */
	clashes: number;
};

/** What `findNotes` narrows its search by, besides the text. */
export interface FindOptions {
	/** A page's `next`, to go on after it; absent starts at the beginning. */
	after?: string;
	/** Which files: `note` (Markdown notes, what a Note widget can show; the default) and/or `blob` (the rest). */
	kinds?: readonly string[];
	/** Only this file: the phone finding a widget's note again after it was renamed, without paging the vault. */
	id?: string;
}

/**
 * @description Reads a find-notes `next` back: the listed file it goes on after, by its sort key (SQLite's
 *   `lower(path)`) and id.
 * @param after - the `next` as the caller sent it back
 * @throws bad-request for anything `findNotes` didn't make
 */
function findCursor(after: string): { key: string; fileId: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(after);
	} catch {
		// RECOVER: text that isn't JSON was never a `next` of ours; the caller's request is refused, as any
		// malformed one is, rather than failing as the server's own error.
		throw new SyncError('bad-request');
	}
	if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') throw new SyncError('bad-request');
	return { key: parsed[0], fileId: parsed[1] };
}

/** One live connection, however the platform holds it (a hibernating WebSocket, or Bun's). */
export interface Conn {
	readonly principal: Principal;
	/** Notes this connection has open; persisted with the connection so it survives hibernation. */
	readonly open: Set<string>;
	send(data: string | Uint8Array): void;
	close(code: number, reason: string): void;
	/** Persists `open` after it changes. */
	save(): void;
}

export interface VaultOptions {
	configDir?: string;
	now?: () => number;
	/** Every live connection to this vault. */
	conns: () => Iterable<Conn>;
	/** How often a note being typed in is logged at most (default `LIMITS.noteLogMs`; tests use 0). */
	noteLogMs?: number;
	/** Wakes a device with no socket open (the widget app) through the push relay: "wake device X", nothing else. */
	push?: (device: string, token: string) => void;
}

/** What a device was sent of the log is taken to be there after this long, though it didn't ask for more: sent in vain, it asks again long before. */
const ARRIVES_MS = 5_000;
/** Of how many devices `VaultCore.toldUpTo` is kept: some 100 bytes each. */
const TOLD_DEVICES = 2000;
/** What is remembered of a widget's delete that was refused for words somebody had just written (`VaultCore.widgetCommand`). */
const UNSEEN_WORDS = '{"error":"conflict"}';

/** Of how many notes `VaultCore.lastWords` is kept: some 200 bytes each. */
const LAST_WORDS = 2000;

/**
 * What a device knows of what others wrote in a note. `all`: all of it. `unsure`: what the log told it of. A set: that too, but a delete of its was refused
 * for the rest, so it knows all once it has fetched the note: the parts that it has since.
 */
type Knows = 'all' | 'unsure' | Set<string>;

/** The last words in a note (`VaultCore.lastWords`): the device that wrote them (null: not sure), and what others know of them, or it of those below. */
interface LastWords {
	by: string | null;
	knows: Map<string, Knows>;
}

/**
 * The vault: every decision about people, files, notes and access, on one SQLite database. The Durable Object
 * and the local server are thin shells around it.
 */
/** Whether a file's stored facts say `Private: true` (facts that can't be read count when a line of them says so). */
function isPrivateRow(row: FileRow): boolean {
	if (!row.facts) return false;
	try {
		const facts = JSON.parse(row.facts) as { saysPrivate?: true; properties?: Record<string, unknown> };
		return facts.saysPrivate === true || (!!facts.properties && isPrivate(facts.properties));
	} catch {
		return false;
	}
}

export class VaultCore {
	readonly people: People;
	private readonly firstReads: FirstReads;
	readonly files: Files;
	readonly cleanUp: CleanUp;
	readonly notes: NoteHost;
	readonly segments: NoteSegments;
	readonly history: NoteHistory;
	private readonly pdfNotes: PdfNotes;
	readonly sharing: Sharing;
	private readonly agentPrivacy: AgentPrivacy;
	readonly subs: Subscriptions;
	/** Exact folders and claims. */
	readonly folderState: FolderState;
	private readonly movedNotes: MovedNotes;
	readonly laneBook: Lanes;
	private readonly agentFiles: AgentFiles;
	/** Stored notes' facts read again once after the reader changed (facts-reread.ts). */
	private readonly factsReread: FactsReread;
	/** Rules asked once more of notes that can't be read, after an update (rules-again.ts). */
	private readonly rulesAgain: RulesAgain;
	readonly configDir: string;
	private readonly now: () => number;

	readonly meter: Meter;
	private readonly sql: Sql;

	constructor(
		raw: Sql,
		private readonly options: VaultOptions
	) {
		const steps = migrate(raw);
		const now = options.now ?? Date.now;
		this.now = now;
		this.meter = new Meter(raw, now);
		if (steps) this.meter.updated(steps);
		// Every service writes through this, so the meter counts the vault's writes.
		const counted = this.meter.counted(raw);
		const attachments = new Attachments(counted);
		const ahead = new ReadAhead(counted);
		const sql: Sql = {
			...counted,
			run: (query, ...params) => {
				ahead.written();
				return attachments.write(query, params, () => counted.run(query, ...params));
			},
			tx: (fn) => {
				try {
					return counted.tx(fn);
				} catch (e) {
					// What was read inside it may never have been: the things kept in memory of what it writes.
					ahead.written();
					attachments.forget();
					this.sharing.forgetRules();
					this.agentPrivacy.forgetEmbeds();
					this.sharing.embedAccess.forgetNames();
					this.sharing.lanes.changed();
					this.sharing.keptClosed.forget();
					this.sharing.agentMade.forget();
					throw e;
				}
			}
		};
		this.sql = sql;
		this.configDir = options.configDir ?? '.obsidian';
		this.people = new People(sql, now);
		this.firstReads = new FirstReads(sql);
		this.files = new Files(sql, this.configDir, now, this.people.agents, this.meter);
		this.cleanUp = new CleanUp(sql, now, this.meter);
		this.notes = new NoteHost(sql);
		this.segments = new NoteSegments(sql, this.notes, now, (fileId) => this.readersNow(fileId));
		this.history = new NoteHistory(sql, now);
		this.wokeAt = this.files.head();
		this.sharing = new Sharing(sql, this.files, this.people, attachments, ahead, this.configDir, now);
		this.pdfNotes = new PdfNotes(sql, this.files, this.sharing, now);
		this.files.sharing = this.sharing;
		this.agentPrivacy = new AgentPrivacy(sql, this.sharing, this.files, this.people.agents, this.history, this.configDir, now);
		this.sharing.agentPrivacy = this.agentPrivacy;
		this.sharing.agentMade = new AgentMade(sql, this.sharing, this.agentPrivacy);
		this.sharing.leftClosed = new LeftClosed(sql, this.sharing, now, (fileId) => this.segments.text(fileId));
		this.subs = new Subscriptions(sql, {
			// Every device alike, a phone's widget key included: what its person may (the key's limit is on the
			// calls it may make, see rpc.ts, never on which of its person's files a subscription reads).
			level: (person, row) => {
				const reader = this.people.readerFor(person);
				return reader ? this.sharing.level(reader, row) : 'hidden';
			},
			text: (fileId) => this.segments.text(fileId),
			now,
			inLane: (row) => this.sharing.lanes.isIn(row.path),
			path: (person, row) => {
				const reader = this.people.readerFor(person);
				return reader ? this.files.shownPath(reader, row) : row.path;
			},
			// Only a place the person may read; only its address and coordinates leave it.
			linked: (person, row, properties, locationProps, found) => {
				const names = locationNames(locationProps);
				const asked: string[] = [];
				if (!linkTarget(locationIn(properties, names)?.value)) return { place: null, via: [], asked };
				const reader = this.people.readerFor(person);
				if (!reader) return { place: null, via: [], asked };
				const find = (target: string, from: string) => {
					asked.push(target);
					// Looked up once per batch and folder: each time reads the row of every file.
					const k = JSON.stringify([person, names, target, from.slice(0, from.lastIndexOf('/') + 1)]);
					if (!found.has(k)) found.set(k, this.linkedNote(reader, target, from, names));
					return found.get(k)!;
				};
				return { ...linkedLocation(properties, row.path, { find }, names), asked };
			}
		});
		this.files.onLog = (fileId) => this.subs.touched(fileId);
		this.files.onNamed = (fileId, paths, person, gone) => this.subs.renamed(fileId, paths, person, gone);
		const host: VaultHost = {
			sql,
			configDir: this.configDir,
			people: this.people,
			files: this.files,
			sharing: this.sharing,
			segments: this.segments,
			history: this.history,
			now,
			commit: (p, ops, facts) => this.commit(p, ops, facts),
			setNoteText: (p, fileId, text) => this.setNoteText(p, fileId, text),
			unheard: (p, fileId) => this.unheardByTool(p.device, fileId),
			shown: (p, fileId) => void this.unheardByTool(p.device, fileId),
			copied: (make) => this.folderState.copied(make),
			markChosen: (personId, path) => this.folderState.markChosen(personId, [path]),
			laneClosed: (folder) => this.folderState.laneClosed(folder),
			announceHead: () => this.announceHead(),
			nudge: (what, personId) => this.nudge(what, personId)
		};
		this.folderState = new FolderState(host);
		this.movedNotes = new MovedNotes(sql, now);
		this.laneBook = new Lanes(host);
		this.agentFiles = new AgentFiles(host);
		this.files.beforeWrite = (reader, device, path, kind, fileId) => {
			this.folderState.beforeWrite(reader, device, path, kind, fileId);
			if (reader.agent && kind === 'delete') this.people.agents.mayDelete(reader.agent.agentId, fileId ?? null);
		};
		this.files.afterWrite = (reader, row, kind, made, { from, mayBe } = {}) => {
			if (kind === 'delete' && row.kind === 'note') this.keepDeleted(row.file_id, editorOf(reader));
			if (!reader.agent && made && this.files.ofDevice) this.laneBook.sentAnew(reader, row, mayBe);
			if (!reader.agent) return;
			const action = kind === 'delete' ? 'deleted' : made ? 'new' : kind === 'move' ? 'moved' : 'changed';
			this.people.agents.changed(reader.agent, row.file_id, action, row.path, from);
			this.nudge('agents', reader.person);
		};
		this.rulesAgain = new RulesAgain(sql, this.sharing);
		this.factsReread = new FactsReread(sql, (fileId) => this.rereadFacts(fileId), [this.sharing.shownLater, this.rulesAgain]);
		this.sharing.shownLater.isReading = () => this.factsReread.pending();
	}

	/**
	 * Reads a batch of stored notes' facts again while that is due (facts-reread.ts), opens up files whose
	 * wait is over, and tells everyone the log moved. Called before every request and by the alarm.
	 */
	tick(): void {
		this.rulesAgain.list();
		if (this.sharing.embedAccess.step(this.meter)) {
			this.enforceOpen();
			this.announceHead();
		}
		if (this.factsReread.step(this.meter) > 0) {
			this.enforceOpen();
			this.announceHead();
		}
		// After those: what waited is worked out by what notes say now.
		if (this.sharing.tick() > 0) {
			this.enforceOpen();
			this.announceHead();
		}
		if (this.logDueNotes() > 0) this.announceHead();
		if (this.agentPrivacy.tick()) this.announceHead();
		const over = this.people.agents.ranOut();
		this.exactNoMore(over);
		if (over.length) this.dropGoneMachines();
		this.tellRescoped();
		this.sendDueNudges();
		this.subs.tick();
		this.deliverSubs();
		this.sendDueWakes();
		this.forgetOldCommands();
	}

	/**
	 * Somebody comes in, or an access: notes that are being read again are read first, about two thousand at most, so that they get no file
	 * that leaves them when all are (shown-later.ts).
	 */
	private readFirst(): void {
		for (let ticks = 0; ticks < 100 && this.factsReread.pending(); ticks++) this.tick();
	}

	/** A note is about to be edited, perhaps before it was read again. */
	private readBefore(fileId: string): void {
		const isChanged = this.factsReread.first(fileId);
		this.rulesAgain.edits(fileId);
		if (!isChanged) return;
		this.enforceOpen();
		this.announceHead();
	}

	/** What only the alarm does, after its `tick`: nobody's request waits for it. */
	tidy(): void {
		this.files.repeats.step();
	}

	/** Drops widget command ids older than `COMMAND_KEEP_MS` (a read only, unless some are due). */
	private forgetOldCommands(): void {
		const cutoff = this.now() - COMMAND_KEEP_MS;
		const oldest = this.sql.all<{ t: number | null }>('SELECT MIN(at) AS t FROM widget_cmds')[0]?.t ?? null;
		if (oldest !== null && oldest < cutoff) this.sql.run('DELETE FROM widget_cmds WHERE at < ?', cutoff);
	}

	/** When `tick` or `tidy` next has work, for the Durable Object's alarm. */
	nextDue(): number | null {
		const wake = this.sql.all<{ t: number | null }>('SELECT MIN(wake_due) AS t FROM devices WHERE wake_due IS NOT NULL')[0]?.t ?? null;
		const logDue = this.sql.all<{ t: number | null }>('SELECT MIN(log_due) AS t FROM files WHERE log_due IS NOT NULL')[0]?.t ?? null;
		const reread = this.factsReread.pending() ? this.now() : null;
		const due = [this.sharing.nextDue(), this.subs.nextDue(), wake, this.gcAt(), logDue, reread, this.nudgeDue(), this.agentPrivacy.nextDue(), this.people.agents.nextExpiry(), this.files.repeats.nextDue()].filter((t): t is number => t !== null);
		return due.length ? Math.min(...due) : null;
	}

	// ── Versions and clean-up ──

	/** A file's kept versions (the owner's files only), each with its chunks so a device can restore it. */
	versions(p: Principal, fileId: string) {
		return this.files.versions(this.people.authorize(p), fileId);
	}

	/** A note's kept earlier texts, newest first (the owner's notes only, as for other files). */
	noteVersions(p: Principal, fileId: string): { path: string; versions: NoteVersion[] } {
		const reader = this.people.authorize(p);
		const row = this.ownNote(reader, fileId, true);
		return { path: row.deleted ? row.path : this.files.shownPath(reader, row), versions: this.history.list(fileId) };
	}

	noteVersion(p: Principal, fileId: string, n: number): { text: string } {
		this.ownNote(this.people.authorize(p), fileId, true);
		const text = this.history.text(fileId, n);
		if (text === null) throw new SyncError('not-found');
		return { text };
	}

	/**
	 * Brings a note back to an earlier text. The text now is kept as a version first, then the change is made as
	 * an ordinary live edit (of what differs between the two texts: `writeNoteText`), so open editors show it at once
	 * and every device gets it.
	 */
	restoreNote(p: Principal, fileId: string, n: number): { kept: number | null } {
		const reader = this.people.authorize(p);
		this.ownNote(reader, fileId);
		const old = this.history.text(fileId, n);
		if (old === null) throw new SyncError('not-found');
		const keys = this.segments.layout(fileId).keys;
		const docs = keys.map((k) => {
			const d = new Y.Doc();
			Y.applyUpdate(d, this.notes.state(k, Y.encodeStateVector(new Y.Doc())).update);
			return d;
		});
		try {
			const texts = docs.map((d) => textOf(d));
			const now = joinTexts(texts);
			if (now === old) return { kept: null };
			const updates = new Map<string, Uint8Array>();
			docs.forEach((d, i) => d.on('update', (u: Uint8Array) => updates.set(keys[i], u)));
			writeNoteText(texts, getFile(this.sql, fileId)!.path, old, 'restore');
			try {
				this.applyNoteUpdates(reader, fileId, [...updates], null, null, p.device);
				this.history.takenOver(fileId, editorOf(reader));
			} catch (e) {
				if (!(e instanceof SyncError && e.code === 'too-large')) throw e;
				// Too much for one segment (say the note was wiped and the old text is all of it): new segments.
				this.rewriteNote(reader, fileId, old, p.device);
			}
			// Kept only once the restore worked: a refused one leaves the history as it was.
			return { kept: this.history.keep(fileId, now, null) };
		} finally {
			docs.forEach((d) => d.destroy());
		}
	}

	/** Replaces a note's whole text with new segments, as the server's own layout change. `device`: whose doing it is. */
	private rewriteNote(reader: Reader, fileId: string, text: string, device: string): void {
		this.readBefore(fileId);
		const row = getFile(this.sql, fileId)!;
		const knew = !this.unheard(device, fileId);
		const layout = this.sql.tx(() => {
			this.pdfNotes.changed(fileId, row.path, [{ before: this.segments.text(fileId), after: text }]);
			const r = this.segments.rewrite(fileId, text, row.path, !!row.private);
			this.noteFactsChanged(editorOf(reader), row, r.facts);
			this.files.log(fileId, 'note', row.path);
			this.history.takenOver(fileId, editorOf(reader));
			return r.layout;
		});
		this.wroteLast(device, fileId, knew, false);
		this.announceLayout(fileId, layout);
		this.announceHead();
	}

	/**
	 * A note just deleted: its text is kept as a version, so its owner can bring it back. Within the delete, which an agent past
	 * its share of the history is refused with it (`NoteHistory.keep`).
	 */
	private keepDeleted(fileId: string, by: string): void {
		const text = this.segments.text(fileId);
		if (text) this.history.keepDeleted(fileId, text, by);
		// Not left in memory: one commit may delete two hundred notes.
		this.segments.forget(fileId);
	}

	/** Makes a PDF's second annotations note part of its first (pdf-note-joins.ts), as a live edit that only adds. Its own text is kept in the first one's history. */
	private joinPdfNote(device: string, reader: Reader, { file_id, path }: FileRow, { text, edits }: JoinedPdfNotes, second: string): void {
		if (!edits.length) return;
		this.history.keep(file_id, second, editorOf(reader));
		const longest = Math.max(...this.segments.layout(file_id).keys.map((key) => this.notes.text(key).length));
		const added = edits.reduce((sum, { insert }) => sum + insert.length, 0);
		// (Found out before anything is written: a refused edit couldn't be taken back in the commit it is part of.)
		if (longest + added > LIMITS.segmentHardCap) {
			this.folderState.beforeWrite(reader, device, path, 'edit');
			this.rewriteNote(reader, file_id, text, device);
		} else this.editSegments(`${device}:join`, reader, file_id, (texts) => edits.forEach(({ from, to, insert }) => applyChange(texts, from, to, insert, 'join')));
	}

	/** `deleted`: a deleted note too (its kept texts can still be read, to bring it back). */
	private ownNote(reader: Reader, fileId: string, deleted = false): FileRow {
		const row = getFile(this.sql, fileId);
		if (!row || row.kind !== 'note' || (row.deleted && !deleted)) throw new SyncError('not-found');
		if (!row.deleted && this.sharing.level(reader, row) === 'hidden') throw new SyncError('not-found');
		if (row.owner !== reader.person) throw new SyncError('forbidden');
		return row;
	}

	/** The caller's own deleted notes and files that can still be brought back. */
	deletedFiles(p: Principal) {
		return this.files.deletedFiles(this.people.authorize(p));
	}

	/**
	 * When the next clean-up is due: daily, in rounds until nothing is left (clean-up.ts), or a minute after one whose deletions
	 * weren't all confirmed. None while the vault's id isn't known (its storage keys need it), so the alarm is never left in the past.
	 */
	private gcAt(): number | null {
		if (!this.people.isSetUp() || !this.vaultId()) return null;
		const meta = (key: string) => this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;
		let at = meta('gc_at');
		if (!at) {
			at = String(this.now() + GC_EVERY_MS);
			this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('gc_at', ?)", at);
		}
		const again = this.cleanUp.unconfirmed() ? meta('gc_retry_at') : this.cleanUp.nextDue();
		return again == null ? Number(at) : Math.min(Number(at), Number(again));
	}

	gcDue(): boolean {
		const at = this.gcAt();
		return at !== null && at <= this.now();
	}

	/**
	 * A round of the clean-up, run by the platform (which owns the chunk storage) when it is due: returns the chunks to delete
	 * from storage, then the platform calls `chunksDeleted` with those it deleted. The day's first round does the rest too.
	 */
	collectGarbage(): string[] {
		const meta = (key: string) => this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;
		// A retry of unconfirmed deletions doesn't move the daily run, nor does another round.
		const first = Number(meta('gc_at') ?? 0) <= this.now();
		if (first) {
			this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('gc_at', ?)", String(this.now() + GC_EVERY_MS));
			this.cleanUp.begin();
			this.sharing.leftClosed.collect(VERSION_KEEP_MS, () => this.cleanUp.room());
			this.sharing.lastShown.collect();
			this.history.collect(VERSION_KEEP_MS, () => this.cleanUp.room());
			// A replaced segment's copy is kept as long as a replaced version: a device offline for longer keeps its
			// unsent edits to it as a conflict copy instead of merged.
			this.segments.collectRetired(this.now() - VERSION_KEEP_MS);
			this.people.agents.forgetOld();
			this.dropGoneMachines();
		}
		this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('gc_retry_at', ?)", String(this.now() + GC_RETRY_MS));
		return this.cleanUp.round(first);
	}

	chunksDeleted(hashes: string[]): void {
		this.cleanUp.deleted(hashes);
	}

	/** The vault's id (its chunk keys' prefix), remembered from the first signed call. */
	private vaultKnown = false;

	rememberVault(vault: string): void {
		if (this.vaultKnown) return;
		this.sql.run("INSERT OR IGNORE INTO meta (key, value) VALUES ('vault', ?)", vault);
		this.vaultKnown = true;
	}

	vaultId(): string | null {
		return this.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'vault'")[0]?.value ?? null;
	}

	// ── Subscriptions ──

	/** Registers (or replaces) one of the calling device's subscriptions; returns its first answer. */
	subscribe(p: Principal, spec: SubscriptionSpec): SubscriptionAnswer {
		return this.subs.register(this.people.authorize(p), p.device, spec);
	}

	/**
	 * A subscription's current answer (the widget app fetches it when woken), one page from `cursor`; or, given
	 * `since` (the version the app has), only what changed since, when that can be told.
	 */
	subscription(p: Principal, subId: string, cursor?: string, since?: number): SubscriptionAnswer {
		return this.subs.answer(this.people.authorize(p), p.device, subId, cursor || undefined, since);
	}

	unsubscribe(p: Principal, subId: string): void {
		this.people.authorize(p);
		this.subs.unregister(p.device, subId);
	}

	/** No base is left to read since this object started (`basesToRead`): new uploads bring their facts along. */
	private basesRead = false;
	/** Bases (`fileId:hash`) that failed to read since this object started: left out until it restarts. */
	private readonly basesFailed = new Set<string>();

	/**
	 * @description Bases whose facts the Worker should read from storage (`setBaseFacts`), a batch at a time: the
	 *   Worker asks along with every subscription answer (rpc.ts `callCore`). Empty once none are left, and then
	 *   without asking the database again until the object restarts (an older server after a rollback may have
	 *   changed one; the next start finds it). Ones that failed to read are left out until then.
	 */
	basesToRead(): BaseToRead[] {
		if (this.basesRead) return [];
		const due = this.files.basesToRead(BASES_PER_READ, this.basesFailed);
		if (!due.length) this.basesRead = true;
		return due;
	}

	/**
	 * @description Stores base facts the Worker read (`basesToRead`): each where the base still has the content
	 *   they were read from. Subscriptions holding a base whose facts changed are told, as for any change to it,
	 *   so a changes-since answer carries it. A base the Worker couldn't read (`facts` null), or that fails here,
	 *   is left out of later batches; the others go on.
	 * @param read - per base: its id, the content hash read, and the stored text (base-facts.ts), or null
	 */
	setBaseFacts(read: { fileId: string; hash: string; facts: string | null }[]): void {
		for (const r of read) {
			const key = `${r.fileId}:${r.hash}`;
			if (r.facts === null) {
				this.basesFailed.add(key);
				continue;
			}
			try {
				if (this.files.storeBaseFacts(r.fileId, r.hash, r.facts)) this.subs.touched(r.fileId);
			} catch (e) {
				// REPORT: a bug with this one base; the rest of the batch is stored, and it isn't offered again
				// until the object restarts, so it can't hold the others back.
				console.error(`[oxidian-server] storing the facts of base ${r.fileId} failed`, e);
				this.basesFailed.add(key);
			}
		}
	}

	/** The widget app's push token (or null): changes then wake it when it has no socket open. */
	setPushToken(p: Principal, token: string | null): void {
		this.people.authorize(p);
		this.sql.run('UPDATE devices SET push_token = ? WHERE device_id = ?', token, p.device);
	}

	/**
	 * Sends what changed in subscriptions, after the request's transaction: over the socket to devices connected,
	 * and a wake through the push relay to the others that have a push token (once per device).
	 * → A phone (a widget key) is sent the change over its socket AND woken: its app holds the socket only while
	 *   open on screen, and a socket a phone lost without closing it would otherwise leave its widgets stale.
	 * → KEY: every request and socket message ends here (`callCore`, `message`), so no change waits for the next
	 *   request. One did: a live note's edit inside its log gathering (`logNote`) was sent only when some other
	 *   device next called, 3–6 s later in use, and the waiting changes live only in memory, which a sleeping
	 *   Durable Object loses.
	 */
	deliverSubs(): void {
		const woken = new Set<string>();
		for (const { device, change } of this.subs.drain()) {
			const msg = JSON.stringify({ t: 'sub', ...change } satisfies ServerMessage);
			let sent = false;
			for (const c of this.options.conns()) {
				if (c.principal.device !== device) continue;
				c.send(msg);
				if (!this.people.limited(device)) sent = true;
			}
			if (sent || woken.has(device) || !this.options.push) continue;
			woken.add(device);
			this.wake(device);
		}
	}

	/**
	 * Wakes a device through the push relay, at most once every WAKE_GAP_MS: a burst of changes (typing in a note a
	 * widget shows) is one wake now and one when the gap ends, never one per keystroke. Google slows down apps
	 * that get many silent urgent pushes.
	 */
	private wake(device: string): void {
		const d = this.sql.all<{ t: string | null; last: number | null; due: number | null }>(
			'SELECT push_token AS t, last_wake AS last, wake_due AS due FROM devices WHERE device_id = ? AND revoked = 0',
			device
		)[0];
		if (!d?.t || !this.options.push) return;
		const now = this.now();
		if (d.last === null || now - d.last >= WAKE_GAP_MS) {
			this.sql.run('UPDATE devices SET last_wake = ?, wake_due = NULL WHERE device_id = ?', now, device);
			this.options.push(device, d.t);
		} else if (d.due === null) {
			this.sql.run('UPDATE devices SET wake_due = ? WHERE device_id = ?', d.last + WAKE_GAP_MS, device);
		}
	}

	private sendDueWakes(): void {
		const now = this.now();
		for (const { device_id } of this.sql.all<{ device_id: string }>('SELECT device_id FROM devices WHERE wake_due IS NOT NULL AND wake_due <= ?', now)) {
			this.sql.run('UPDATE devices SET wake_due = NULL WHERE device_id = ?', device_id);
			this.wake(device_id);
		}
	}

	// ── People ──────────────────────────────────────────────────────────

	/** `vault`: the vault's id (its storage keys' prefix), which the router knows. */
	setup(personName: string, deviceName: string, publicKey: string, vault?: string): Joined {
		if (vault) this.rememberVault(vault);
		return this.people.setup(personName, deviceName, publicKey);
	}

	claim(code: string, personName: string | undefined, deviceName: string, publicKey: string, vault?: string, recoveryHash?: string, phone?: boolean): Joined {
		if (vault) this.rememberVault(vault);
		// The same device claiming again (its first answer was lost): the same ids, and nobody is told twice.
		const again = this.people.claimedBefore(code, publicKey, recoveryHash, phone === true);
		if (again) return again;
		if (this.people.canClaim(code, recoveryHash)) this.readFirst();
		const joined = this.sql.tx(() => {
			const j = this.people.claim(code, personName, deviceName, publicKey, recoveryHash, phone === true);
			this.sharing.addPerson(j.personId);
			// Somebody more to be kept from files, though no file changed.
			this.agentPrivacy.lookAgain();
			this.sharing.lastShown.look(this.people.others(j.personId));
			return j;
		});
		// Joined with a recovery link: the person's devices that are connected now are told at once.
		const notice = this.people.lastNotice(joined.personId);
		if (notice && notice.deviceId === joined.deviceId) {
			const msg = JSON.stringify({ t: 'notice', notice } satisfies ServerMessage);
			for (const c of this.personConns()) if (c.principal.person === joined.personId && c.principal.device !== joined.deviceId) c.send(msg);
		}
		return joined;
	}

	// ── Sharing rules ──

	rules(p: Principal): StoredRule[] {
		return this.sharing.listRules(this.people.authorize(p).person);
	}

	/** Replaces the caller's own rules. Tighter applies at once; looser after the wait. */
	setRules(p: Principal, rules: Omit<Rule, 'owner'>[]): void {
		const reader = this.people.authorize(p);
		this.agentPrivacy.turningRules();
		this.sharing.setRules(reader.person, rules);
		// What a new file of theirs would get changed too, which decides on files no rule names (`AgentPrivacy.narrower`).
		this.agentPrivacy.lookAgain(reader.person);
		this.sharing.lastShown.look([reader.person]);
		this.enforceOpen();
		this.announceHead();
	}

	/** The caller's Private marks from the Sharing view. */
	pathSettings(p: Principal): PathSetting[] {
		return this.sharing.pathSettings(this.people.authorize(p).person);
	}

	/** The caller's Private folders that have nothing in them any more, and where those files seem to be now. Nothing is changed by it. */
	lookBack(p: Principal): LeftMark[] {
		const reader = this.people.authorize(p);
		if (reader.agent) throw new SyncError('forbidden');
		return new LookBack(this.sql, this.sharing, (fileId) => this.history.lastText(fileId)).of(reader.person);
	}

	/** Marks one of the caller's files or folders Private, or clears the mark. Tighter at once; looser after the wait. */
	setPathSetting(p: Principal, kind: PathSetting['kind'], target: string, level: 'hidden' | null): void {
		const reader = this.people.authorize(p);
		const change = () => this.sharing.setPathSetting(reader.person, kind, target, level);
		if (kind === 'file') this.agentPrivacy.telling([target, ...this.agentPrivacy.picturesOf({ file_id: target, owner: reader.person }, reader.person)], reader.person, change);
		else this.agentPrivacy.markFolder(reader.person, target, change);
		this.sharing.lastShown.look([reader.person]);
		this.enforceOpen();
		this.announceHead();
	}

	/**
	 * The frontmatter blocks of notes the caller may see, for on-demand placeholders: a few hundred bytes per note
	 * instead of the whole note. A note the caller can't see, or that isn't a note, is left out (as if it didn't exist).
	 */
	noteHeads(p: Principal, fileIds: string[]): NoteHead[] {
		const reader = this.people.authorize(p);
		const heads: NoteHead[] = [];
		for (const fileId of fileIds) {
			const seen = this.visibleNote(reader, fileId);
			if (seen) heads.push({ fileId, version: seen.row.version, head: frontmatterBlock(this.segments.text(fileId)) });
		}
		return heads;
	}

	/**
	 * What is at some paths now, by hash, for a device that must know rather than believe it (the plugin's asked.ts). A note's is
	 * worked out from its text as every edit left it, also one that isn't in the log yet.
	 */
	filesAt(p: Principal, paths: string[]): FilesAtAnswer {
		const reader = this.people.authorize(p);
		const answer: FilesAtAnswer = { files: {}, none: [], later: [] };
		const asked = [...new Set(paths)];
		let read = 0;
		for (const [i, path] of asked.entries()) {
			if (read >= LIMITS.noteTextsBytes) {
				answer.later = asked.slice(i);
				break;
			}
			const row = this.files.seenAt(reader, path);
			if (!row) answer.none.push(path);
			else if (row.kind !== 'note') answer.files[path] = { kind: row.kind, hash: row.hash, ...this.changedAt(reader, row.file_id) };
			else {
				const text = this.segments.textUpTo(row.file_id, LIMITS.noteTextsNoteMax);
				read += text?.length ?? LIMITS.noteTextsNoteMax;
				answer.files[path] = { kind: 'note', hash: text === null ? null : textHash(text), ...this.changedAt(reader, row.file_id) };
			}
		}
		return answer;
	}

	/** When a file last changed for a reader (`FilesAtAnswer`), as the log has it; a note with a change that isn't in the log yet (`logNote`): now. */
	private changedAt(reader: Reader, fileId: string): { changed?: number } {
		if (this.isDue(fileId)) return { changed: this.now() };
		const at = this.sql.all<{ at: number | null }>('SELECT MAX(at) AS at FROM log WHERE file_id = ? AND (person IS NULL OR person = ?)', fileId, reader.person)[0]?.at;
		return at == null ? {} : { changed: at };
	}

	/**
	 * Whether anybody else sees the files at some paths, or would see new ones there: for a program that is about to write
	 * something personal. `folders`: of a new file right in each. With `agents`, also whether the caller's own accesses get them.
	 */
	othersSee(p: Principal, files: string[], folders: string[], agents = false): OthersSeeAnswer {
		const reader = this.people.authorize(p);
		const seen = othersSee(this, reader, files, folders);
		const { sql, sharing, people, agentPrivacy } = this;
		return agents ? { ...seen, agents: agentsGet({ sql, files: this.files, sharing, people, agentPrivacy }, reader, files, folders) } : seen;
	}

	/**
	 * @description Notes' whole texts as UTF-8 bytes, for the setup program's download before Obsidian opens. The
	 *   same access as `noteHeads`. The text is the one every device writes to disk once it syncs the note (all
	 *   segments joined), so the bytes are equal to that file's.
	 * @param p - the signed-in caller (a full device)
	 * @param fileIds - up to `LIMITS.noteTextsBatch` ids, answered in this order (a repeated id once)
	 * @returns `notes` (base64 of the UTF-8 bytes, see `NoteTextsAnswerSchema`); `missing`: ids that aren't a live
	 *   note the caller may see; `large`: notes over `LIMITS.noteTextsNoteMax` bytes, never sent here; `later`: the
	 *   ids left once the answer holds `LIMITS.noteTextsBytes` of text (a note fits an empty answer: the cap is smaller).
	 * @example noteTexts(p, ['a', 'b']) // { notes: [{ fileId: 'a', version: 3, utf8: 'aGk=' }], missing: ['b'], large: [], later: [] }
	 */
	noteTexts(p: Principal, fileIds: string[]): NoteTextsAnswer {
		return this.noteTextsFor(this.people.authorize(p), fileIds);
	}

	/** `noteTexts` for a reader already worked out (the caller's own, or a presync's). */
	private noteTextsFor(reader: Reader, fileIds: string[]): NoteTextsAnswer {
		return this.manyNotes(reader, fileIds, LIMITS.noteTextsBytes, ({ file_id: fileId, version }) => {
			// UTF-8 takes at least one byte per UTF-16 unit, so a text longer than the cap is over it in bytes too; one
			// stored in segments is known as that before it is loaded whole (one stored as a single segment is read).
			const text = this.segments.textUpTo(fileId, LIMITS.noteTextsNoteMax);
			const utf8 = text === null ? null : UTF8.encode(text);
			if (!utf8 || utf8.length > LIMITS.noteTextsNoteMax) return null;
			return { bytes: utf8.length, note: () => ({ fileId, version, utf8: toBase64(utf8) }) };
		});
	}

	/**
	 * @description Many notes' layouts and whole Yjs states, for a device that has nothing of them yet: in one request what
	 *   `noteLayout` and `noteState` say of each. The same access as for each by itself.
	 * @param fileIds - up to `LIMITS.noteStatesBatch` ids, answered in this order (a repeated id once)
	 * @param most - the bytes of state the caller wants in one answer. A note that alone has more is one of the `large` ones: those after it come
	 * @returns as `noteTexts` (one that can't be read is `large` too), by `LIMITS.noteStatesNoteMax` and `LIMITS.noteStatesBytes` of state, or `most`; after `LIMITS.noteStatesLarge` large ones
	 *   the rest is for `later` too
	 */
	noteStates(p: Principal, fileIds: string[], most: number = LIMITS.noteStatesBytes): NoteStatesAnswer {
		const answerMost = Math.min(most, LIMITS.noteStatesBytes);
		const noteMost = Math.min(answerMost, LIMITS.noteStatesNoteMax);
		const wholeOf = (fileId: string) => {
			try {
				return this.segments.wholeUpTo(fileId, noteMost);
			} catch {
				// RECOVER: one that can't be read, say as its stored state is gone. The others come all the same, and whoever asks for it alone is told.
				return null;
			}
		};
		const read = ({ file_id: fileId }: FileRow) => {
			const whole = wholeOf(fileId);
			if (!whole) return null;
			const { layout, segments, bytes } = whole;
			return { bytes, note: () => ({ fileId, layout, segments: segments.map(({ key, update, sv }) => ({ key, update: toBase64(update), sv: toBase64(sv) })) }) };
		};
		return this.manyNotes(this.people.authorize(p), fileIds, answerMost, read, LIMITS.noteStatesLarge);
	}

	/**
	 * @description An answer about many notes: each asked for and taken in turn, until the next would make it longer than `most`.
	 * @param ids - answered in this order, a repeated one once
	 * @param most - the bytes one answer carries
	 * @param read - what the answer has of a note, and how many bytes that is, never more than `most`: that note, and all after it, would be for
	 *   later each time; null: more than one note may have
	 * @param mostLarge - so many of those it reads for nothing before the rest is left for later
	 * @returns `missing`: ids that aren't a live note the reader may see; `large`: those `read` gives none of; `later`: not answered
	 */
	private manyNotes<T>(
		reader: Reader,
		ids: string[],
		most: number,
		read: (row: FileRow) => { bytes: number; note: () => T } | null,
		mostLarge = Infinity
	): { notes: T[]; missing: string[]; large: string[]; later: string[] } {
		const answer = { notes: [] as T[], missing: [] as string[], large: [] as string[], later: [] as string[] };
		const asked = [...new Set(ids)];
		let bytes = 0;
		for (const [i, fileId] of asked.entries()) {
			if (answer.large.length >= mostLarge) {
				answer.later = asked.slice(i);
				break;
			}
			const seen = this.visibleNote(reader, fileId);
			if (!seen) {
				answer.missing.push(fileId);
				continue;
			}
			const got = read(seen.row);
			if (!got) {
				answer.large.push(fileId);
				continue;
			}
			if (bytes + got.bytes > most) {
				answer.later = asked.slice(i);
				break;
			}
			bytes += got.bytes;
			answer.notes.push(got.note());
		}
		return answer;
	}

	/**
	 * Every file the caller can see, as the Sharing view lists them: where they see it, whose it is and what they
	 * may do; for their own files also who else gets it and why. Files hidden from the caller aren't in it at all.
	 */
	sharingTree(p: Principal): SharingTree {
		const reader = this.people.authorize(p);
		const rows = this.sql.all<FileRow>(
			`SELECT * FROM files f WHERE f.deleted = 0 AND f.scope = 'vault' AND (f.owner = ?
			 OR EXISTS (SELECT 1 FROM access a WHERE a.file_id = f.file_id AND a.person_id = ? AND a.level != 'hidden'))
			 ORDER BY f.path`,
			reader.person,
			reader.person
		);
		const access = new Map<string, SharingAccess[]>();
		for (const a of this.sql.all<{ file_id: string; person_id: string; level: Level; pending: Level | null; loosen_at: number | null; held: number; most: Level | null; most_pending: Level | null; most_at: number | null; most_held: number | null }>(
			`SELECT a.*, e.level AS most, e.pending AS most_pending, e.loosen_at AS most_at, e.held AS most_held
			 FROM access a JOIN files f ON f.file_id = a.file_id JOIN people pe ON pe.person_id = a.person_id
			 LEFT JOIN embed_access e ON e.file_id = a.file_id AND e.person_id = a.person_id
			 WHERE f.owner = ? AND f.deleted = 0 AND pe.removed = 0`,
			reader.person
		)) {
			const list = access.get(a.file_id) ?? [];
			list.push(a.most === null ? { person: a.person_id, level: a.level, pending: a.pending, loosenAt: a.loosen_at, held: !!a.held } : atMost(a, { level: a.most, pending: a.most_pending, loosen_at: a.most_at }, !!a.most_held && this.sharing.embedAccess.offers(getFile(this.sql, a.file_id)!, a.person_id)));
			access.set(a.file_id, list);
		}
		const made = this.sharing.waitingMade(reader.person);
		const held = this.sharing.heldFiles(reader.person);
		const unshown = new Set(held.flatMap((file) => (file.unshown && !file.embedded ? [file.fileId] : [])));
		const unclear = new Set(held.flatMap((file) => (file.unclear ? [file.fileId] : [])));
		const entries: SharingEntry[] = [];
		for (const row of rows) {
			const level = this.sharing.level(reader, row);
			if (level === 'hidden') continue;
			const entry: SharingEntry = { fileId: row.file_id, path: this.files.shownPath(reader, row), owner: row.owner, level };
			if (row.owner === reader.person) {
				entry.mine = {
					access: access.get(row.file_id) ?? [],
					property: isPrivateRow(row),
					unreadable: this.sharing.unreadNotes.why(row) ?? undefined,
					settings: this.sharing.settingsCovering(row),
					rules: this.sharing.rulesMatching(row),
					waiting: row.wait_mark === OVER ? unclear.has(row.file_id) : !!row.wait_device,
					agentMade: made.has(row.file_id) || undefined,
					unshown: unshown.has(row.file_id) || undefined,
					unclear: unclear.has(row.file_id) || undefined
				};
			}
			entries.push(entry);
		}
		return { now: this.now(), entries, settings: this.sharing.pathSettings(reader.person) };
	}

	/** The caller's own files held back from others, and why (for "Share now" in settings). */
	heldFiles(p: Principal) {
		return this.sharing.heldFiles(this.people.authorize(p).person);
	}

	/** The caller's folders that are Private since they were found under another name (left-closed.ts). */
	markedFolders(p: Principal): MarkedFolder[] {
		const reader = this.people.authorize(p);
		return reader.agent ? [] : this.sharing.leftClosed.marked(reader.person);
	}

	/** The caller's notes that others don't get as their properties can't be read (unread-notes.ts). */
	unreadNotes(p: Principal): UnreadNote[] {
		const reader = this.people.authorize(p);
		return reader.agent ? [] : this.sharing.unreadNotes.of(reader.person);
	}

	/** How many of the caller's files others don't get any more since every note was read again (shown-later.ts); null: there's nothing to say. */
	leftOthers(p: Principal): UpdateLeft | null {
		const reader = this.people.authorize(p);
		return reader.agent ? null : this.sharing.shownLater.leftOf(reader.person);
	}

	/** What becomes of a file that is there and holds now what another one held, by its device (`OverAnswer`). */
	over(p: Principal, { fileId, mayBe, alike, ...is }: OverRequest): OverAnswer {
		const reader = this.people.authorize(p);
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || this.sharing.level(reader, row) === 'hidden') throw new SyncError('not-found');
		if (reader.agent || !this.sharing.leftClosed.showsAnother(row, is, { person: reader.person, device: p.device }, mayBe && { ids: mayBe, alike, more: false })) return { over: 'edit' };
		return { over: row.owner === reader.person ? 'replace' : 'beside' };
	}

	/**
	 * Something else was put in the place of notes on the caller's device: what they held until then went, and a new file may be that
	 * (left-closed.ts). Of those only that the caller may write, as nobody else puts anything there.
	 */
	replaced(p: Principal, files: ReplacedRequest['files']): void {
		const reader = this.people.authorize(p);
		if (reader.agent) return;
		const by = { person: reader.person, device: p.device };
		this.sharing.leftClosed.begins();
		this.sql.tx(() => {
			for (const { fileId, ...held } of files) {
				const row = getFile(this.sql, fileId);
				if (row && !row.deleted && this.sharing.level(reader, row) === 'edit') this.sharing.leftClosed.replaced(row, by, held);
			}
			this.sharing.leftClosed.settle(by);
		});
		for (const person of this.sharing.leftClosed.takeNews()) this.nudge('held', person);
	}

	/** Which of some files somebody is kept from, for the caller's own device (`ClosedAnswer`). One they can't know of isn't among them. */
	closedOf(p: Principal, fileIds: string[]): string[] {
		const reader = this.people.authorize(p);
		if (reader.agent) return [];
		// (And their copies in lanes: a new file that may be one of those is kept from whom its original is, see `Lanes.sentAnew`.)
		const isCopy = (fileId: string) => !!this.sharing.lanes.copyOf(fileId)?.base_file_id && getFile(this.sql, fileId)?.owner === reader.person;
		const closed = new Set(this.sharing.leftClosed.closedOf(fileIds, reader.person));
		return fileIds.filter((fileId) => closed.has(fileId) || isCopy(fileId));
	}

	/** Which of some files a new one of an agent's could show to somebody (`NewFileAnswer`). */
	newFile(p: Principal, path: string, files: { fileId: string; hash: string }[]): string[] {
		return this.sharing.shownBy(this.people.authorize(p), path, files);
	}

	/** The owner's "Share as it is now" for a file someone else's change held back. */
	release(p: Principal, fileId: string): void {
		this.sharing.release(fileId, this.people.authorize(p).person);
		this.announceHead();
	}

	removal(deviceId: string) {
		return this.people.removal(deviceId);
	}

	deviceKey(deviceId: string): { publicKey: string; personId: string } | null {
		const d = this.people.device(deviceId);
		return d && !d.revoked ? { publicKey: d.public_key, personId: d.person_id } : null;
	}

	/**
	 * After the Worker checked a session's signature: the device is seen now (shown in settings), with the build it
	 * reported (`SessionRequest.build`).
	 */
	signedIn(deviceId: string, build: string | null = null): void {
		this.people.seen(deviceId, build);
	}

	/** The caller's own sync colour, which everyone then sees with their name (comment authors). */
	setColor(p: Principal, color: string): void {
		this.people.setColor(this.people.authorize(p).person, color);
	}

	/**
	 * How long the caller's new empty notes are held from others while they type, in ms (`LIMITS.noteHoldChoices`):
	 * their own choice, or the default. It counts for notes made from now on.
	 */
	noteHold(p: Principal): number {
		const person = this.people.authorize(p).person;
		return this.sql.all<{ h: number | null }>('SELECT note_hold AS h FROM people WHERE person_id = ?', person)[0]?.h ?? LIMITS.holdMs;
	}

	/** Sets `noteHold` for the caller. @throws SyncError('bad-request') for a length that isn't one of the choices. */
	setNoteHold(p: Principal, ms: number): void {
		const person = this.people.authorize(p).person;
		if (!(LIMITS.noteHoldChoices as readonly number[]).includes(ms)) throw new SyncError('bad-request');
		this.sql.run('UPDATE people SET note_hold = ? WHERE person_id = ?', ms, person);
	}

	/**
	 * @description How many devices sync a file, and how many of them are on an older build than `min` (or never
	 *   said). The devices are those of everyone who may read the file now or once a sharing wait ends, so someone
	 *   about to get it counts too. A device that keeps the file on demand, or one that hasn't connected in a long
	 *   time, still counts: it may fetch the file and merge into it later.
	 * @param p - the caller, who must be able to read the file
	 * @param fileId - the file
	 * @param min - the oldest Oxidian build that qualifies
	 * @param companion - the oldest companion app build that qualifies; absent leaves the phone apps' widget keys
	 *   out (their edits are made by the server)
	 * @throws not-found for a file the caller can't see, or one that's deleted
	 */
	fileBuilds(p: Principal, fileId: string, min: string, companion?: string): FileBuilds {
		const reader = this.people.authorize(p);
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || this.sharing.level(reader, row) === 'hidden') throw new SyncError('not-found');
		return this.people.builds(this.sharing.readers(row), min, companion);
	}

	/** A widget app's limited key may only use its own calls (see rpc.ts); this refuses it, and an agent, everything else. */
	requireFull(p: Principal): void {
		if (this.people.authorize(p).agent) throw new SyncError('forbidden');
		if (this.people.limited(p.device)) throw new SyncError('forbidden');
	}

	// ── Agents (agents.ts) ──

	/** Whether a call is made by an agent's machine: it is then held to `AGENT_METHODS` (rpc.ts). */
	isAgent(p: Principal | undefined): boolean {
		return typeof p?.device === 'string' && this.people.agents.isMachine(p.device);
	}

	/**
	 * Every call an agent's machine makes over HTTP, before it runs: counted, with those of its workspace's other machines.
	 * @param allowed - the method is one of `AGENT_METHODS`
	 * @throws agent-ended; forbidden for a method that isn't its to call
	 */
	agentCalls(p: RequestPrincipal, allowed: boolean): void {
		const { agent } = this.people.authorize(p);
		if (agent) this.people.agents.countCall(agent.agentId);
		if (!allowed) {
			this.agentRefused(p, 1);
			throw new SyncError('forbidden');
		}
		this.people.agents.heardFrom(p);
		this.folderState.heard(p.device);
	}

	/**
	 * An agent's machine was refused something outside what it may see or do, `times` times: its person reads how often in
	 * the workspace's log. Nothing for a machine whose workspace just ended.
	 */
	agentRefused(p: Principal, times: number): void {
		const agentId = this.readerNow(p)?.agent?.agentId;
		if (agentId && times > 0) this.people.agents.refused(agentId, times);
	}

	/** An agent's change was refused with `history-full`: its person is told, once an hour. */
	agentHistoryFull(p: Principal): void {
		const reader = this.readerNow(p);
		if (reader?.agent && this.people.agents.historyFull(reader.agent.agentId)) this.nudge('agents', reader.person);
	}

	/** Before sign-in: a machine showing a workspace's key (the Worker hashed its secret). See `Agents.signIn`. */
	agentSignIn(agentId: string, secretHash: string, info: MachineInfo): { person: string; device: string; agent: AgentSelf } {
		const { rescoped, ...joined } = this.people.agents.signIn(agentId, secretHash, info);
		this.sharing.agentMade.startsOver(joined.device);
		if (rescoped) {
			this.files.rescope(agentId);
			this.tellRescoped();
		}
		return joined;
	}

	agentCreate(p: Principal, req: AgentCreateRequest, secretHash: string): Agent {
		this.people.authorize(p);
		this.readFirst();
		const agent = this.people.agents.create(this.people.authorize(p), req, secretHash, p.device);
		this.sharing.agentMade.forget();
		if (agent.hiddenExact) this.folderState.markChosen(p.person);
		this.agentPrivacy.awaitAll(p.person);
		this.nudge('agents', p.person);
		// As when a device joins: someone at a device that isn't theirs must not get themselves a way in unnoticed.
		this.people.noteAgent(p.person, p.device, agent.agentId);
		this.announceNotice(p.person, p.device);
		return agent;
	}

	agentList(p: Principal): Agent[] {
		return this.people.agents.list(this.people.authorize(p));
	}

	/** Changes a workspace; when what it may see changed, its open notes are closed and its machines told, at once. */
	agentEdit(p: Principal, agentId: string, req: AgentEditRequest): Agent {
		const { agent, rescoped, exact } = this.people.agents.edit(this.people.authorize(p), agentId, req);
		this.sharing.agentMade.forget();
		if (exact) this.folderState.unmarkChosen(p.person, exact);
		if (agent.hiddenExact) this.folderState.markChosen(p.person);
		if (rescoped) this.nudge('folders');
		if (rescoped) {
			this.files.rescope(agentId);
			this.agentPrivacy.awaitAll(p.person);
			this.tellRescoped();
		}
		this.nudge('agents', p.person);
		return agent;
	}

	/**
	 * Agents whose view changed other than by a file moving (`Files.rescope`): what they had open and may not see now is
	 * closed at once, and their machines told. Called when each request is done (rpc.ts, `message`, `tick`).
	 */
	tellRescoped(): void {
		// (Never whoever else is here, nor the access: only its person can do something about it.)
		for (const person of new Set([...this.sharing.agentMade.takeNews(), ...this.sharing.lastShown.takeNews(), ...this.sharing.unreadNotes.takeNews(), ...this.sharing.shownLater.takeNews()])) this.nudge('held', person);
		const told = this.agentPrivacy.tellTurned();
		if (this.files.writeRescopes()) this.enforceOpen();
		else if (!told) return;
		this.announceHead();
	}

	agentRotate(p: Principal, agentId: string, secretHash: string): Agent {
		const agent = this.people.agents.rotate(this.people.authorize(p), agentId, secretHash);
		this.dropGoneMachines();
		this.nudge('agents', p.person);
		return agent;
	}

	agentEnd(p: Principal, agentId: string): void {
		const over = this.people.agents.end(this.people.authorize(p), agentId);
		this.exactNoMore([over]);
		this.dropGoneMachines();
		this.nudge('agents', over.personId);
	}

	/** Agents are over: the hidden folders kept exact for them are so no more, but for what another of their person's keeps so. */
	private exactNoMore(over: readonly Over[]): void {
		for (const { personId, exact } of over) if (exact) this.folderState.unmarkChosen(personId, exact);
	}

	/** Closes the sockets of agents' machines that may see nothing any more: dropped, or of a workspace that is over. */
	private dropGoneMachines(): void {
		this.kick((c) => !this.people.device(c.principal.device) && !this.readerNow(c.principal));
	}

	/**
	 * What a workspace changed (`Agents.changes`), each file at the place its person sees it at now, when they still do.
	 * @param opened - its person just opened its page: whether files stay out is worked out too, which looks at many of them
	 * @param chat - only what this chat changed or may have; '' for what nobody can say the chat of
	 */
	agentChanges(p: Principal, agentId: string, before?: number, opened = false, chat?: string): AgentChanges {
		const reader = this.people.authorize(p);
		const page = this.people.agents.changes(reader, agentId, before, chat);
		for (const change of page.changes) {
			const now = this.visibleFile(reader, change.fileId);
			if (now) change.path = this.files.shownPath(reader, now.row);
		}
		if (opened && this.agentPrivacy.leavesOut(reader, agentId)) page.leftOut = true;
		return page;
	}

	/** The chats and machines that use a workspace. */
	agentUse(p: Principal, agentId: string): AgentUse {
		return this.people.agents.use(this.people.authorize(p), agentId);
	}

	agentLog(p: Principal, agentId: string): AgentLogEntry[] {
		return this.people.agents.entries(this.people.authorize(p), agentId);
	}

	agentSeen(p: Principal, agentId: string, at: number): void {
		this.people.agents.seen(this.people.authorize(p), agentId, at);
	}

	/** Its person lets a workspace delete again for an hour, after `delete-brake`. */
	agentAllowDeletes(p: Principal, agentId: string): void {
		this.people.agents.allowDeletes(this.people.authorize(p), agentId);
		this.nudge('agents', p.person);
	}

	/** Nothing but one request, for the Worker to say of one it answers by itself (`countRequest`): `agentCalls` counts it. */
	agentRequest(p: Principal): void {
		this.people.authorize(p);
	}

	/** Whether something was counted that a sleep would forget: `saveCounts` is then due (do.vault.ts). */
	countsUnsaved(): boolean {
		return this.agentCallsUnsaved() || this.meter.unsaved();
	}

	saveCounts(): void {
		this.saveAgentCalls();
		this.meter.flush();
	}

	/** Whether agents' requests are among it. */
	agentCallsUnsaved(): boolean {
		return this.people.agents.callsUnsaved();
	}

	saveAgentCalls(): void {
		this.people.agents.saveCalls();
	}

	/** @param closed - whether what it writes now is closed to everybody else is asked too */
	agentSelf(p: Principal, closed = false): AgentSelfNow {
		const reader = this.people.authorize(p);
		if (!reader.agent) throw new SyncError('forbidden');
		const self = this.people.agents.selfOf(p.device);
		return closed && reader.agent.includePrivate ? { ...self, closedToOthers: this.sharing.closedToOthers(reader) } : self;
	}

	/** One agent tool, as far as the vault alone can take it (agent-files.ts). For full devices too: a person's own use. */
	agentTool<T extends AgentTool>(p: Principal, tool: T, args: AgentToolArgs<T>): AgentToolReply<T> {
		return this.agentFiles.run(p, tool, args);
	}

	folders(p: Principal): FoldersState {
		return this.folderState.state(p);
	}

	setExactFolder(p: Principal, path: string, on: boolean): void {
		this.folderState.setExact(p, path, on);
	}

	claimFolder(p: Principal, folder: string): Claim {
		return this.folderState.claim(p, folder);
	}

	releaseClaim(p: Principal, folder: string): void {
		this.folderState.release(p, folder);
	}

	lanes(p: Principal): LanesAnswer {
		return { lanes: this.laneBook.list(p), folders: this.laneBook.folders(p) };
	}

	laneOpen(p: Principal, req: LaneOpenRequest): Lane {
		return this.laneBook.open(p, req);
	}

	laneDiff(p: Principal, laneId: string): LaneDiff {
		return this.laneBook.diff(p, laneId);
	}

	laneTexts(p: Principal, laneId: string, path: string): LaneTexts {
		return this.laneBook.texts(p, laneId, path);
	}

	laneTake(p: Principal, laneId: string, paths: string[], remove: boolean): LaneDiff {
		return this.laneBook.take(p, laneId, paths, remove);
	}

	laneMerge(p: Principal, laneId: string, req: LaneMergeRequest): LaneMergeResult {
		return this.laneBook.merge(p, laneId, req);
	}

	laneDiscard(p: Principal, laneId: string, req: LaneDiscardRequest): void {
		this.laneBook.discard(p, laneId, req);
	}

	/** See `VaultHost.setNoteText`. A text too large for one segment's edit is stored as new segments, as a restore does. */
	private setNoteText(p: Principal, fileId: string, text: string): void {
		const reader = this.people.authorize(p);
		if (this.readable(reader, fileId) !== 'edit') throw new SyncError('forbidden');
		try {
			this.editSegments(`widget:${p.device}`, reader, fileId, (texts) => writeNoteText(texts, getFile(this.sql, fileId)!.path, text, 'widget'));
		} catch (e) {
			if (!(e instanceof SyncError && e.code === 'too-large')) throw e;
			this.folderState.beforeWrite(reader, p.device, getFile(this.sql, fileId)!.path, 'edit');
			// What an ordinary edit does as it's applied (`applyNoteUpdates`): the text before is kept, first, as an agent may be
			// refused by that, and an agent's change listed.
			this.history.keep(fileId, this.segments.text(fileId), editorOf(reader));
			this.rewriteNote(reader, fileId, text, p.device);
			this.files.afterWrite(reader, getFile(this.sql, fileId)!, 'edit', false);
		}
	}

	/** When each kind of nudge last went to a person (or everyone). Memory only: after a sleep the next one just goes at once. */
	private readonly nudged = new Map<string, number>();

	/** See `VaultHost.nudge`. The first goes at once, and one more when the gap ends if others came within it. */
	private nudge(what: Nudge, personId?: string): void {
		const conns = (what === 'folders' ? this.fullConns() : this.personConns()).filter((c) => !personId || c.principal.person === personId);
		// Nobody to tell: they ask when they connect.
		if (!conns.length) return;
		const key = `${NUDGE}${what}:${personId ?? ''}`;
		const now = this.now();
		const last = this.nudged.get(key) ?? -Infinity;
		if (now - last < LIMITS.agentNudgeMs) return this.nudgeAt(key, last + LIMITS.agentNudgeMs);
		this.nudged.set(key, now);
		const msg = JSON.stringify({ t: 'changed', what } satisfies ServerMessage);
		for (const c of conns) c.send(msg);
		if (what === 'agents' && personId) this.watchWork(personId);
	}

	/**
	 * Has a person's plugin told once more when the next folder an agent works in counts as left (`LIMITS.agentWorkingMs`),
	 * so its mark goes.
	 */
	private watchWork(personId: string): void {
		const stops = this.people.agents.workStops(personId);
		if (stops !== null) this.nudgeAt(`${NUDGE}agents:${personId}`, stops);
	}

	/**
	 * Has a nudge go at a time (`sendDueNudges`). Stored: the vault can have slept by then, its sockets kept, and nothing else
	 * would tell them. An earlier time already stored stands: that nudge asks again when the work stops.
	 */
	private nudgeAt(key: string, at: number): void {
		const stored = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0];
		if (stored && Number(stored.value) > this.now() && Number(stored.value) <= at) return;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, String(at));
	}

	private nudgesDue(): { key: string; at: number }[] {
		return this.sql.all<{ key: string; value: string }>('SELECT key, value FROM meta WHERE key >= ? AND key < ?', NUDGE, NUDGE_END).map((r) => ({ key: r.key, at: Number(r.value) }));
	}

	private nudgeDue(): number | null {
		const due = this.nudgesDue().map((n) => n.at);
		return due.length ? Math.min(...due) : null;
	}

	private sendDueNudges(): void {
		for (const { key, at } of this.nudgesDue()) {
			if (at > this.now()) continue;
			// Forgotten first: with nobody left to tell, `nudge` does nothing, and this would stay due for ever.
			this.sql.run('DELETE FROM meta WHERE key = ?', key);
			const [what, personId] = key.slice(NUDGE.length).split(':');
			this.nudge(what as Nudge, personId || undefined);
		}
	}

	// ── Widget commands (the companion app) ──

	/**
	 * @description A widget's small edit, made as an ordinary change: to-dos and properties as a live edit of the
	 * note (facts read again, access worked out, open editors updated), new and deleted notes as an ordinary
	 * commit by the widget's person. A command with an `id` that was applied before returns its first result and
	 * changes nothing (a retry after a lost answer); a refused one is not remembered, so it can be tried again. Only a delete that was
	 * refused for words somebody just wrote is: sent again as it was, nobody there has been told, and the next one would go (`unheardByTool`).
	 * @param p - the caller (a widget key or a full device)
	 * @param cmd - the command, as `WidgetCommandSchema` checked it
	 * @returns per command: `{ fileId }`; add-note `{ fileId, path }`; ink `{ fileId, path, deleted }`
	 * @throws forbidden (a note the person may only read; a new note where they may not make one, as a commit),
	 *   not-found, conflict (a to-do that changed), changed (a property that changed; `detail` holds the current
	 *   values), path-taken (add-note: a note they see is there), too-large (an Ink day over 256 KB), bad-request
	 */
	widgetCommand(p: Principal, cmd: WidgetCommand): unknown {
		const reader = this.people.authorize(p);
		if (cmd.id) {
			const done = this.sql.all<{ result: string }>('SELECT result FROM widget_cmds WHERE device_id = ? AND cmd_id = ?', p.device, cmd.id)[0];
			if (done?.result === UNSEEN_WORDS) throw new SyncError('conflict');
			if (done) return JSON.parse(done.result);
		}
		const result = this.runWidgetCommand(p, reader, cmd);
		this.answered(p, cmd, JSON.stringify(result));
		return result;
	}

	/** Remembers what a command was answered, by its id. */
	private answered(p: Principal, { id }: WidgetCommand, result: string): void {
		if (id) this.sql.run('INSERT OR REPLACE INTO widget_cmds (device_id, cmd_id, result, at) VALUES (?, ?, ?, ?)', p.device, id, result, this.now());
	}

	/** Applies one widget command (see `widgetCommand`) and returns its result. */
	private runWidgetCommand(p: Principal, reader: Reader, cmd: WidgetCommand): unknown {
		if (cmd.t === 'add-note') return this.addNote(p, reader, cmd);
		if (cmd.t === 'ink') return this.ink(p, reader, cmd);
		if (this.readable(reader, cmd.fileId) !== 'edit') throw new SyncError('forbidden');
		if (cmd.t === 'delete-note') {
			const row = getFile(this.sql, cmd.fileId)!;
			// (What somebody wrote in it a moment ago may not show there yet.)
			if (this.unheardByTool(p.device, cmd.fileId)) {
				this.answered(p, cmd, UNSEEN_WORDS);
				throw new SyncError('conflict');
			}
			const [result] = this.commit(p, [{ op: 'delete', fileId: row.file_id, base: row.version }]);
			if (!result.ok) throw new SyncError(result.code);
			return { fileId: cmd.fileId };
		}
		if (cmd.t === 'set-properties') {
			this.setProperties(p, reader, cmd);
			return { fileId: cmd.fileId };
		}
		// Each segment as a document of its own; the edit lands in the segments it covers (usually one).
		this.editSegments(`widget:${p.device}`, reader, cmd.fileId, (texts, whole) => {
			const edit = cmd.t === 'toggle-task' ? toggleTask(whole, cmd.n, cmd.done, cmd.expect) : addTask(whole, cmd.text);
			if (edit === 'not-found' || edit === 'conflict') throw new SyncError(edit);
			if (edit) applyChange(texts, edit.at, edit.at + edit.remove, edit.insert, 'widget');
		});
		return { fileId: cmd.fileId };
	}

	/**
	 * Loads a note's segments as documents, lets `change` edit their texts, and applies what changed as one live
	 * edit.
	 * @param source - what made it, for the note's history (`applyNoteUpdates`)
	 * @param change - edits `texts` (the segments' texts, in order); `whole` is the note's text before
	 */
	private editSegments(source: string | null, reader: Reader, fileId: string, change: (texts: Y.Text[], whole: string) => void, only?: number): void {
		const keys = this.segments.layout(fileId).keys;
		const used = only === undefined ? keys : keys.slice(only, only + 1);
		const docs = used.map((k) => {
			const d = new Y.Doc();
			Y.applyUpdate(d, this.notes.state(k, Y.encodeStateVector(new Y.Doc())).update);
			return d;
		});
		try {
			const texts = docs.map((d) => textOf(d));
			const updates = new Map<string, Uint8Array>();
			docs.forEach((d, i) =>
				d.on('update', (u: Uint8Array) => {
					const before = updates.get(used[i]);
					updates.set(used[i], before ? Y.mergeUpdates([before, u]) : u);
				})
			);
			change(texts, joinTexts(texts));
			if (updates.size) this.applyNoteUpdates(reader, fileId, [...updates], null, source);
		} finally {
			docs.forEach((d) => d.destroy());
		}
	}

	/**
	 * `set-properties`: the named properties' frontmatter lines, edited in place in the note's first segment
	 * (where the frontmatter always is). Refused with `changed` when a property it sets now differs from the
	 * value the device last saw.
	 */
	private setProperties(p: Principal, reader: Reader, cmd: Extract<WidgetCommand, { t: 'set-properties' }>): void {
		const row = getFile(this.sql, cmd.fileId)!;
		this.editSegments(
			`widget:${p.device}`,
			reader,
			cmd.fileId,
			([first]) => {
				const text = first.toString();
				// A note whose frontmatter isn't valid YAML (Obsidian shows none of its properties) or is too large
				// to read is refused, untouched. The line editor reads its own result back and refuses an edit that
				// would break the YAML or change what wasn't asked (`editProperties`, 'unreadable').
				const read = readFacts(row.path, text);
				if (!read.ok) throw new SyncError('bad-request');
				if (cmd.expect) {
					const now = read.value.properties;
					const differs: Record<string, unknown> = {};
					for (const name of Object.keys(cmd.set ?? {})) {
						const seen = propIn(cmd.expect, name);
						if (!seen) continue;
						const current = propIn(now, name)?.value ?? null;
						if (JSON.stringify(current) !== JSON.stringify(seen.value ?? null)) differs[name] = current;
					}
					if (Object.keys(differs).length) throw new SyncError('changed', undefined, differs);
				}
				const edits = editProperties(text, cmd);
				if (edits === 'unreadable') throw new SyncError('bad-request');
				// Last first, so every offset still points where it was worked out.
				first.doc!.transact(() => {
					for (const e of edits) {
						if (e.remove) first.delete(e.at, e.remove);
						if (e.insert) first.insert(e.at, e.insert);
					}
				}, 'widget');
			},
			0
		);
	}

	/** Whether a path is taken for this reader: a live file there that they can see. */
	private pathTaken(reader: Reader, path: string | null): boolean {
		if (!path) return false;
		return this.sql
			.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(path, 'vault', reader.person))
			.some((row) => this.sharing.level(reader, row) !== 'hidden');
	}

	/**
	 * `add-note`: a new note wherever its person may make one, as a commit from any of their devices may (it goes
	 * through `commit`: not over a file they see, not in a folder only an admin may write to). Named as given, or
	 * from the title the calendar's way (`nameForEvent`: a taken name gets the day, an empty title `Event <day>`),
	 * with `Title` written when the name can't be the title.
	 */
	private addNote(p: Principal, reader: Reader, cmd: Extract<WidgetCommand, { t: 'add-note' }>): { fileId: string; path: string } {
		const properties: Record<string, string | number | boolean | string[]> = { ...(cmd.properties ?? {}) };
		let name = cmd.name;
		if (name === undefined) {
			const when = parseWhen(propIn(properties, PROP.start)?.value) ?? { day: new Date(this.now()).toISOString().slice(0, 10), minutes: null };
			const named = nameForEvent(cmd.title ?? '', when.day, when.minutes, (n) => this.pathTaken(reader, widgetNotePath(cmd.folder, n)));
			name = named.name;
			if (named.title !== null) properties[propIn(properties, PROP.title)?.key ?? PROP.title] = named.title;
		}
		const path = widgetNotePath(cmd.folder, name);
		if (!path) throw new SyncError('bad-request');
		const doc = new Y.Doc();
		textOf(doc).insert(0, noteText(properties, cmd.body ?? ''));
		const [result] = this.commit(p, [{ op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: this.now() }]);
		doc.destroy();
		if (!result.ok) throw new SyncError(result.code);
		return { fileId: result.fileId, path };
	}

	/**
	 * `ink`: strokes added (or replaced, by id) and removed in the day's Ink note, `<Ink Folder>/<day>.md` (the
	 * folder from the Calendars note). The note is made on the first stroke and deleted when it holds nothing
	 * more; a day past 256 KB is refused. Strokes are merged one by one into the note as it is now, so two phones
	 * writing on the same day both keep theirs.
	 */
	private ink(p: Principal, reader: Reader, cmd: Extract<WidgetCommand, { t: 'ink' }>): { fileId: string | null; path: string; deleted: boolean } {
		const strokes = (cmd.add ?? []) as unknown[];
		if (!strokes.every((s) => isElement(s) && s.type === 'stroke')) throw new SyncError('bad-request');
		// The Ink Folder is typed into a note, so it gets the same checks as any path a device sends: no empty,
		// `.` or `..` part and no hidden folder (else `../../x` would be stored outside the vault), and the
		// reader's right to write there.
		const path = widgetInkPath(this.inkFolder(reader), cmd.day);
		if (!path) throw new SyncError('bad-request');
		if (!mayWritePath(reader, path, this.configDir)) throw new SyncError('forbidden');
		const row = this.sql
			.all<FileRow>("SELECT * FROM files WHERE path_key = ? AND deleted = 0 AND kind = 'note'", pathKey(path, 'vault', reader.person))
			.find((r) => this.sharing.level(reader, r) !== 'hidden');
		const change = (ink: ReturnType<typeof parseInkDay>) => removeStrokes(addStrokes(ink, strokes as StrokeElement[]), cmd.remove ?? []);
		if (!row) {
			const empty = parseInkDay('');
			const ink = change({ ...empty, day: [empty.day[0], cmd.height ?? empty.day[1]] });
			if (!ink.strokes.length) return { fileId: null, path, deleted: false };
			const text = newInkNote(cmd.day, ink);
			if (!fitsInkLimit(text)) throw new SyncError('too-large');
			const doc = new Y.Doc();
			textOf(doc).insert(0, text);
			const [result] = this.commit(p, [{ op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: this.now() }]);
			doc.destroy();
			if (!result.ok) throw new SyncError(result.code);
			return { fileId: result.fileId, path, deleted: false };
		}
		if (this.sharing.level(reader, row) !== 'edit') throw new SyncError('forbidden');
		const before = this.segments.text(row.file_id);
		const ink = change(parseInkDay(before));
		if (isInkNoteDisposable(before, ink)) {
			const [result] = this.commit(p, [{ op: 'delete', fileId: row.file_id, base: row.version }]);
			if (!result.ok) throw new SyncError(result.code);
			return { fileId: row.file_id, path, deleted: true };
		}
		const after = writeInkDay(before, ink);
		if (!fitsInkLimit(after)) throw new SyncError('too-large');
		if (after !== before) this.editSegments(`widget:${p.device}`, reader, row.file_id, (texts) => writeNoteText(texts, row.path, after, 'widget'));
		return { fileId: row.file_id, path, deleted: false };
	}

	/** The Ink folder named in the Calendars note (when the person can read it), else the default. */
	private inkFolder(reader: Reader): string {
		const note = this.sql
			.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(CALENDARS_NOTE, 'vault', reader.person))
			.find((r) => this.sharing.level(reader, r) !== 'hidden');
		const facts = note?.facts ? (JSON.parse(note.facts) as { properties?: Record<string, unknown> }) : null;
		return readCalendarSettings(facts?.properties ?? null).inkFolder;
	}

	/**
	 * The note a location link names, for a linked location: found as Obsidian finds a link (the path, else the
	 * note of that name nearest the linking note), else by an alias among notes with a location; only among
	 * notes the reader may read.
	 * @param names - the place property names (`locationNames`): a note "with a location" has one under any of them
	 */
	private linkedNote(reader: Reader, target: string, fromPath: string, names: readonly string[]): LocationNote | null {
		const wanted = target.replace(/^\/+/, '').replace(/\.md$/i, '').toLowerCase() + '.md';
		const folder = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1).toLowerCase() : '';
		const readable = (r: FileRow) => this.sharing.level(reader, r) !== 'hidden';
		// By `path_key`, which JavaScript lower-cased: SQLite's `lower` leaves every capital but A–Z as it is.
		const named = this.sql
			.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND kind = 'note' AND instr(path_key, ?) > 0", wanted)
			.filter((r) => {
				const path = r.path.toLowerCase();
				return (path === wanted || path.endsWith('/' + wanted)) && readable(r);
			})
			.sort((a, b) => {
				const score = (r: FileRow) => {
					const path = r.path.toLowerCase();
					return path === wanted ? 0 : path === folder + wanted ? 1 : 2;
				};
				return score(a) - score(b) || a.path.length - b.path.length || a.path.localeCompare(b.path);
			});
		const note = (r: FileRow): LocationNote | null => {
			const facts = r.facts ? (JSON.parse(r.facts) as { properties?: Record<string, unknown> }) : null;
			return facts?.properties ? { fileId: r.file_id, path: r.path, properties: facts.properties } : null;
		};
		if (named.length) return note(named[0]);
		const alias = target.toLowerCase();
		for (const r of this.sql.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND kind = 'note' AND facts LIKE '%alias%'")) {
			const n = note(r);
			if (!n || !locationText(locationIn(n.properties, names)?.value)) continue;
			if (aliasesOf(n.properties).some((a) => a.toLowerCase() === alias) && readable(r)) return n;
		}
		return null;
	}

	/**
	 * @description Lists and searches, by path, the files a device's person may see, for the Note widget's picker: a
	 *   phone's widget key finds what its person's full devices find. One page at a time, in path order (any
	 *   capitals); only ids and paths, never a file's content. Storage is read `FIND_CHUNK` rows at a time and only
	 *   until a page and one more are found; files whose path can't hold `q` are left out by the query itself.
	 * @param q - text the path, as the person sees it, must hold (any capitals); empty lists every file
	 * @param options - see `FindOptions`; none lists notes from the beginning
	 * @returns up to `FIND_PAGE` files; `more` when others follow, with `next` to ask for them
	 * @throws bad-request for an `after` that isn't a `next` this made, or an unknown kind
	 * @example findNotes(p, 'shop') → { notes: [{ fileId, path: 'Lists/shopping.md', basename: 'shopping' }], more: false }
	 */
	findNotes(p: Principal, q: string, options: FindOptions = {}): FindNotesAnswer {
		const reader = this.people.authorize(p);
		const asked = options.kinds ?? ['note'];
		if (!asked.length || asked.some((k) => k !== 'note' && k !== 'blob')) throw new SyncError('bad-request');
		// Each once: `kinds=note,note,…` from a URL must not bind a query parameter per repeat.
		const kinds = [...new Set(asked)];
		const wanted = q.trim().toLowerCase();

		const notes: FindNotesAnswer['notes'] = [];
		// → KEY: the cursor names the last file LISTED, never the last one read: a hidden file's path and id must
		// not reach the caller, not even inside `next`. `read` is where reading has got to, and stays in here.
		let next = '';
		let read = options.after === undefined ? null : findCursor(options.after);
		for (;;) {
			const rows = this.findChunk(kinds, read, options.id, wanted);
			for (const row of rows) {
				read = { key: row.sort_key, fileId: row.file_id };
				// Unshared path: matched on the path itself, before any lookup (most files a search reads fail here).
				if (wanted && row.clashes < 2 && !row.path.toLowerCase().includes(wanted)) continue;
				if (this.sharing.level(reader, row) === 'hidden') continue;
				const path = row.clashes < 2 ? row.path : this.files.shownPath(reader, row);
				if (wanted && !path.toLowerCase().includes(wanted)) continue;
				if (notes.length === FIND_PAGE) return { notes, more: true, next };
				notes.push({ fileId: row.file_id, path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '') });
				next = JSON.stringify([row.sort_key, row.file_id]);
			}
			if (rows.length < FIND_CHUNK) return { notes, more: false };
		}
	}

	/**
	 * @description One chunk of `findNotes`' reading: live files of these kinds after `after`, in its order (SQLite's
	 *   `lower(path)`, then the file id, so a page never repeats or skips a file that stays put), at most `FIND_CHUNK`.
	 *   With `wanted`, only files whose path, as anyone may be shown it, can hold it: a superset, which the caller
	 *   narrows in JavaScript's lower case.
	 * @param after - the last file read (its sort key and id); null starts at the beginning
	 * @param id - only this file
	 * @param wanted - the search, already in JavaScript's lower case; empty keeps every file
	 */
	private findChunk(kinds: readonly string[], after: { key: string; fileId: string } | null, id: string | undefined, wanted: string): FoundRow[] {
		const where = [`deleted = 0`, `kind IN (${kinds.map(() => '?').join(', ')})`];
		const params: (string | number)[] = [...kinds];
		if (after) {
			where.push('(lower(path) > ? OR (lower(path) = ? AND file_id > ?))');
			params.push(after.key, after.key, after.fileId);
		}
		if (id !== undefined) {
			where.push('file_id = ?');
			params.push(id);
		}
		if (wanted) {
			// Its path holds the text in SQLite's lower case; or it has a character SQLite doesn't fold the way
			// JavaScript does (`FIND_UNFOLDED`); or another live file shares its key, so it may be shown with its
			// owner's name added (`Plan (Basia).md`), which the text may be in.
			where.push(
				`(instr(lower(path), ?) > 0 OR path GLOB ?
				 OR EXISTS (SELECT 1 FROM files o WHERE o.path_key = files.path_key AND o.deleted = 0 AND o.file_id != files.file_id))`
			);
			params.push(wanted, /^[\x00-\x7f]*$/.test(wanted) ? FIND_UNFOLDED.ascii : FIND_UNFOLDED.other);
		}
		return this.sql.all<FoundRow>(
			`SELECT lower(path) AS sort_key, file_id, path, path_key, scope, owner,
			 (SELECT COUNT(*) FROM files o WHERE o.path_key = files.path_key AND o.deleted = 0) AS clashes
			 FROM files WHERE ${where.join(' AND ')} ORDER BY lower(path), file_id LIMIT ?`,
			...params,
			FIND_CHUNK
		);
	}

	/** The calling device as the server knows it, with its person's name. */
	device(p: Principal): { deviceId: string; personId: string; personName: string; name: string; kind: 'full' | 'widget' | 'agent'; folders: string[] | null } {
		const { agent, person } = this.people.authorize(p);
		// An agent's machine asks for its ticket through here too; what it may do is in `agentSelf`.
		if (agent) return { deviceId: p.device, personId: person, personName: this.people.person(person)?.name ?? '', name: this.people.agents.machineName(p.device), kind: 'agent', folders: null };
		const d = this.people.device(p.device)!;
		const kind = this.people.limited(p.device) ? 'widget' : 'full';
		const personName = this.people.person(d.person_id)?.name ?? '';
		// `folders`: phone apps before folders were dropped read it, and take an empty list as "nothing hidden";
		// leaving it out would keep the folders they stored when they paired (DeviceAnswerSchema).
		return { deviceId: d.device_id, personId: d.person_id, personName, name: d.name, kind, folders: kind === 'widget' ? [] : null };
	}

	/**
	 * The caller's registered step-up key, or null: for the Worker, which checks a phone's invite signature against
	 * it (router.ts), never sent to a device.
	 */
	stepUpKey(p: Principal): string | null {
		this.people.authorize(p);
		return this.people.stepUpKey(p.device);
	}

	/**
	 * @description Registers the caller's step-up key, once (`People.setStepUpKey`). The first key registered is the
	 *   one every later link is checked against, so one registered well after the device joined (`lateStepUpKey`) is
	 *   told to the person's other devices, in the same transaction, and at once to those connected.
	 * @param publicKey - as the Worker checked it: a P-256 SPKI, base64url (http/step-up.ts `stepUpPublicKey`)
	 * @throws forbidden for a full device, which no invite of its asks a step-up of (and the late notice says
	 *   "your phone"); conflict when the device already has a different key
	 */
	setStepUpKey(p: Principal, publicKey: string): void {
		const reader = this.people.authorize(p);
		if (!this.people.limited(p.device)) throw new SyncError('forbidden');
		const told = this.sql.tx(() => {
			const stored = this.people.setStepUpKey(p.device, publicKey);
			if (!stored || !lateStepUpKey(this.people.device(p.device)!.created, this.now())) return false;
			this.people.notePhone(reader.person, p.device, { kind: 'step-up-key' });
			return true;
		});
		if (told) this.announceNotice(reader.person, p.device);
	}

	/** The calling device removes itself (the phone app's "Unpair"; a widget key can't use `revokeDevice`). */
	unpair(p: Principal): void {
		const reader = this.people.authorize(p);
		// An agent's machine leaves its workspace; it can join again with the key.
		if (reader.agent) this.people.agents.leave(p.device);
		else this.people.revokeDevice(reader, p.device, p.device);
		this.firstReads.forgetRemoved();
		this.subs.dropDevices({ device: p.device });
		this.kick((c) => c.principal.device === p.device);
	}

	/**
	 * The phone app's report on its reminders: on or off, how far ahead they're planned (ms, or null), and the calendar
	 * views whose reminder rules it rings (undefined: it didn't say). It counts from when the phone began to fetch what it
	 * planned from (`fetchedAgo`, ms), as it knows of nothing that changed after. An app that doesn't say it yet is taken to
	 * have begun `FETCHED_AGO_UNSAID` ago: not counted at all, everything would ring twice until it's updated. When it said
	 * something senseless (null), the views it names aren't kept: Obsidian would take a note's last change for one the phone has.
	 */
	reportReminders(p: Principal, on: boolean, plannedUntil: number | null, ruleViews?: RuleViews, fetchedAgo: number | null = FETCHED_AGO_UNSAID): void {
		this.people.authorize(p);
		this.sql.run(
			'INSERT OR REPLACE INTO reminder_status (device_id, person_id, on_, planned_until, at, rule_views) VALUES (?, ?, ?, ?, ?, ?)',
			p.device,
			p.person,
			on ? 1 : 0,
			plannedUntil,
			Math.floor(this.now() - (fetchedAgo ?? 0)),
			ruleViews && fetchedAgo !== null ? JSON.stringify(ruleViews) : null
		);
	}

	/** The latest report of each of the caller's person's phones (devices still paired), newest first. */
	reminderStatus(p: Principal): { phones: { deviceId: string; name: string; on: boolean; plannedUntil: number | null; at: number; ruleViews?: RuleViews }[] } {
		const reader = this.people.authorize(p);
		const rows = this.sql.all<{ device_id: string; name: string; on_: number; planned_until: number | null; at: number; rule_views: string | null }>(
			`SELECT r.device_id, d.name, r.on_, r.planned_until, r.at, r.rule_views FROM reminder_status r JOIN devices d ON d.device_id = r.device_id
			 WHERE r.person_id = ? AND d.revoked = 0 AND d.person_id = r.person_id ORDER BY r.at DESC`,
			reader.person
		);
		return {
			phones: rows.map((r) => ({
				deviceId: r.device_id,
				name: r.name,
				on: !!r.on_,
				plannedUntil: r.planned_until,
				at: r.at,
				...(r.rule_views ? { ruleViews: JSON.parse(r.rule_views) as RuleViews } : {})
			}))
		};
	}

	/** Throws unless the caller is an admin (for server-wide settings, which the Worker keeps). */
	requireAdmin(p: Principal): void {
		if (!this.people.authorize(p).admin) throw new SyncError('forbidden');
	}

	/** Requests and writes per hour, newest first (admins only): the request budget and the diagnostics. */
	usage(p: Principal, hours = 48) {
		this.requireAdmin(p);
		return this.meter.report(Math.min(Math.max(1, Math.floor(hours)), 24 * 14));
	}

	/** Before inviting someone (admins only): how many of the vault's shared files they would see. */
	invitePreview(p: Principal): { files: number; edit: number; read: number; hidden: number } {
		if (!this.people.authorize(p).admin) throw new SyncError('forbidden');
		return this.sharing.previewNewcomer();
	}

	/**
	 * @description Makes a one-time invite code (`People.invite`, whose rules hold for every caller). A phone (a
	 *   widget key) needs the step-up too, and its `widget` invite may name only folders within its own
	 *   (phone-links.ts `checkPhoneInvite`); a `device` or `person` link it makes is told to its person's other
	 *   devices, in the same transaction as the code, and at once to those connected.
	 * @param folders - a widget key's folders before server 0.1.36, ignored from a full device; checked, never stored,
	 *   from a phone. Its place is kept so a Worker from before then, still answering mid-deploy, lines its arguments up
	 *   with this one.
	 * @param stepUp - the step-up's `at` when the Worker checked its signature against the caller's registered key
	 *   (router.ts); a phone is refused without it, or with one no newer than its last accepted, which this records
	 * @throws forbidden, not-found (as `People.invite`); forbidden from a phone without a new step-up or naming a
	 *   folder outside its own
	 */
	invite(p: Principal, kind: InviteKind, admin?: boolean, folders?: unknown, personId?: string, vaultName?: string, stepUp?: unknown): string {
		const reader = this.people.authorize(p);
		const phone = this.people.limited(p.device);
		const code = this.sql.tx(() => {
			if (phone) {
				const device = this.people.device(p.device)!;
				this.people.spendStepUp(p.device, checkPhoneInvite(kind, stepUp, device.step_up_at, storedFolders(device.folders), folders));
			}
			const made = this.people.invite(reader, kind, admin, personId, vaultName);
			if (phone && kind !== 'widget') this.people.notePhone(reader.person, p.device, { kind: 'phone-link', link: kind });
			return made;
		});
		if (phone && kind !== 'widget') this.announceNotice(reader.person, p.device);
		return code;
	}

	/**
	 * Sends the person's newest notice to their connected full devices, other than the device it is about (which
	 * `notices` leaves out too), and a phone notice ('phone-link', 'step-up-key') only to those whose plugin shows it
	 * (`People.showsPhoneNotices`, as `notices` filters). The rest read it with their next welcome or `GET notices`.
	 */
	private announceNotice(personId: string, about: string): void {
		const notice = this.people.lastNotice(personId);
		if (!notice) return;
		const msg = JSON.stringify({ t: 'notice', notice } satisfies ServerMessage);
		for (const c of this.personConns()) {
			const device = c.principal.device;
			if (c.principal.person !== personId || device === about) continue;
			if (isPhoneNotice(notice.kind) && !this.people.showsPhoneNotices(device)) continue;
			c.send(msg);
		}
	}

	openInvites(p: Principal): OpenInvite[] {
		return this.people.openInvites(this.people.authorize(p));
	}

	cancelInvite(p: Principal, code: string): void {
		this.people.cancelInvite(this.people.authorize(p), code);
	}

	/** Before sign-in: what a join page may show about a code (null when it can't be used). Never uses it up. */
	peekInvite(code: string): JoinInfo | null {
		return typeof code === 'string' ? this.people.peek(code) : null;
	}

	/**
	 * Before sign-in, for a join page holding a usable code: the chunks of one of Oxidian's own code files as the
	 * vault has them, so a new device starts with the version the vault's other devices run. Null when the code
	 * can't be used or the vault has no such file (no device has synced Oxidian's code yet).
	 */
	joinPluginFile(code: string, name: string): { chunks: { hash: string; size: number }[]; size: number } | null {
		if (!this.peekInvite(code) || !OXIDIAN_CODE_FILES.includes(name)) return null;
		const path = `${this.configDir}/plugins/${OXIDIAN_PLUGIN_ID}/${name}`;
		const row = this.sql.all<FileRow>('SELECT * FROM files WHERE path_key = ? AND deleted = 0', pathKey(path, 'vault', ''))[0];
		if (!row || row.kind !== 'blob') return null;
		return { chunks: chunksOf(this.sql, row.file_id, row.content_version ?? row.version), size: row.size };
	}

	/**
	 * Before sign-in, for the setup program holding a usable code: the vault's top-level folders as the device
	 * joining with it would get them (`JoinFolders`), or with `nested` its folders at every depth
	 * (`JoinNestedFolders`). Null when the code can't be used (as `peekInvite`: never a widget or recovery code, nor
	 * a removed person's link).
	 *
	 * → KEY: the answer goes to whoever holds the code, and the code's MAKER always does. So it names only what
	 *   both the joiner and the maker may see: a person code gets what a newcomer sees now (files still in their
	 *   first wait count as hidden) that the maker sees too; a device code is answered only when its maker made it
	 *   for themselves (an admin's code for someone else's device would show the admin that person's own folders).
	 *   The files are filtered BEFORE folders are counted, so a subfolder holding only what one of them can't see is
	 *   never named, at any depth.
	 * → NOTE: worked out over the whole vault, so an answer is kept for `JOIN_FOLDERS_MS` per code and shape.
	 * @param nested - true for every depth; anything else (an older Worker sends nothing) for the top level only
	 * @param withFiles - true to list the files too (`JoinFilesListing`, join-folders.ts `joinFiles`), from the SAME
	 *   filtered files the folders are counted from; anything else (an older Worker sends nothing) for folders only
	 * @throws SyncError('forbidden') for a device code made for someone else
	 */
	joinFolders(code: string, nested?: unknown, withFiles?: unknown): ((JoinFolders | JoinNestedFolders) & JoinFilesListing) | null {
		const info = this.peekInvite(code);
		const maker = info ? this.people.inviteMaker(code) : null;
		const makerReader = maker ? this.people.readerFor(maker) : null;
		if (!info || !makerReader) return null;
		if (info.kind === 'device' && info.personId !== makerReader.person) throw new SyncError('forbidden');

		const now = this.now();
		for (const [key, kept] of this.joinFoldersKept) if (kept.until <= now) this.joinFoldersKept.delete(key);
		const tree = nested === true;
		const listFiles = withFiles === true;
		const keptKey = `${tree ? 'tree' : 'top'}${listFiles ? '+files' : ''} ${code}`;
		const kept = this.joinFoldersKept.get(keptKey);
		if (kept) return kept.answer;

		const seen =
			info.kind === 'person'
				? this.sharing
						.newcomerLevels()
						.filter((x) => x.level !== 'hidden' && !this.sharing.newFileHeld(x.row))
						.map((x) => x.row)
						.filter((row) => this.sharing.level(makerReader, row) !== 'hidden')
				: this.sql
						.all<FileRow>("SELECT * FROM files WHERE deleted = 0 AND (scope = 'vault' OR owner = ?)", makerReader.person)
						.filter((row) => this.sharing.level(makerReader, row) !== 'hidden');
		const answer = { folders: tree ? nestedFolders(seen) : topFolders(seen), ...(listFiles ? joinFiles(seen) : {}) };
		this.joinFoldersKept.set(keptKey, { answer, until: now + JOIN_FOLDERS_MS });
		return answer;
	}

	/**
	 * `joinFolders` answers by shape and code (`top <code>` / `tree <code>`, either with `+files`), each until a
	 * moment (ms). Memory only: a restarted vault works them out again.
	 */
	private readonly joinFoldersKept = new Map<string, { answer: (JoinFolders | JoinNestedFolders) & JoinFilesListing; until: number }>();

	/** Replaces the caller's recovery link with one whose code hashes to `hash` (the Worker makes the code). */
	setRecovery(p: Principal, hash: string): { created: number } {
		if (!/^[0-9a-f]{64}$/.test(hash)) throw new SyncError('bad-request');
		return this.people.setRecovery(this.people.authorize(p), hash);
	}

	recovery(p: Principal): { created: number | null } {
		return this.people.recovery(this.people.authorize(p));
	}

	/** This device's unseen notices (the same as in "welcome"), for a device without a socket. */
	notices(p: Principal) {
		this.people.authorize(p);
		return this.people.notices(p.person, p.device);
	}

	seeNotices(p: Principal, id: number): void {
		this.people.authorize(p);
		this.people.seeNotices(p.device, id);
	}

	cancelRecovery(p: Principal): void {
		this.people.cancelRecovery(this.people.authorize(p));
	}

	/** Everyone in the vault; devices (with when each was last seen) are everyone's for an admin, else the caller's own. */
	listPeople(p: Principal) {
		const reader = this.people.authorize(p);
		const all = this.people.list();
		return reader.admin ? all : { people: all.people, devices: all.devices.filter((d) => d.personId === reader.person) };
	}

	revokeDevice(p: Principal, deviceId: string): void {
		this.people.revokeDevice(this.people.authorize(p), deviceId, p.device);
		this.firstReads.forgetRemoved();
		this.subs.dropDevices({ device: deviceId });
		this.kick((c) => c.principal.device === deviceId);
	}

	/** Removes a person: their devices stop, and their shared files go to the admin who removed them. */
	removePerson(p: Principal, personId: string): void {
		const reader = this.people.authorize(p);
		this.sql.tx(() => {
			this.exactNoMore(this.people.remove(reader, personId));
			this.firstReads.forgetRemoved();
			this.subs.dropDevices({ person: personId });
			const rows = this.sql.all<FileRow>('SELECT * FROM files WHERE owner = ? AND deleted = 0', personId);
			// What their notes embed of the admin's own is left as it is, also for whoever is invited next.
			const embedded = this.agentPrivacy.picturesIn(reader.person, rows.map((row) => row.file_id));
			this.agentPrivacy.telling(embedded, personId, () => this.takeOver(reader, personId, rows));
			this.agentPrivacy.lookAgain();
			this.sharing.lastShown.look([reader.person, ...this.people.others(reader.person)]);
		});
		this.enforceOpen();
		this.kick((c) => c.principal.person === personId);
		this.announceHead();
	}

	/** Somebody's files, after their devices stopped, become `reader`'s, and their own personal ones go. */
	private takeOver(reader: Reader, personId: string, rows: readonly FileRow[]): void {
		for (const row of rows) {
			if (row.scope === 'person') {
				this.sql.run('UPDATE files SET deleted = 1, version = version + 1 WHERE file_id = ?', row.file_id);
				// Their versions start their time too, so the clean-up frees them later.
				this.sql.run('UPDATE blob_versions SET replaced = ? WHERE file_id = ? AND replaced IS NULL', this.now(), row.file_id);
				this.files.log(row.file_id, 'delete', row.path, null, personId);
			} else {
				const chain = JSON.stringify([...handedFrom(row), personId]);
				// The new owner never sees versions from before: they may hold text that was hidden from them.
				this.sql.run('UPDATE files SET owner = ?, handed_from = ?, version = version + 1, history_from = ? WHERE file_id = ?', reader.person, chain, this.now(), row.file_id);
				this.history.dropFile(row.file_id);
				this.sql.run('DELETE FROM access WHERE file_id = ? AND person_id = ?', row.file_id, reader.person);
				this.sharing.embedAccess.forget(reader.person, row.file_id);
				this.files.log(row.file_id, row.kind === 'note' ? 'note' : 'put', row.path, null, reader.person);
			}
		}
		this.sql.run('DELETE FROM access WHERE person_id = ?', personId);
		this.sharing.leftClosed.forgetPerson(personId);
		this.sharing.embedAccess.forget(personId);
		this.sharing.embedAccess.forgetNames();
		this.sharing.handOverRules(personId, reader.person);
		const shared = rows.filter((row) => row.scope !== 'person');
		this.sharing.handOver(personId, shared.map((row) => row.file_id));
		// Two files of one name are told apart by their owners' names: for everybody else they now go by the new one's.
		for (const row of shared) this.subs.renamed(row.file_id, [row.path], null);
		this.sharing.embedAccess.tookOver(reader.person, shared.filter((row) => row.kind !== 'note').map((row) => row.path), personId);
	}

	// ── Files ───────────────────────────────────────────────────────────

	missing(p: Principal, hashes: string[], toStore = false): string[] {
		return this.files.missing(this.people.authorize(p), hashes, toStore);
	}

	/** Called by the Worker after it stored a chunk in R2 and checked its hash. */
	chunkPresent(p: Principal, hash: string, size: number): void {
		this.files.chunkPresent(this.people.authorize(p), hash, size);
	}

	canReadChunk(p: Principal, hash: string): boolean {
		return this.files.canReadChunk(this.people.authorize(p), hash);
	}

	/** `facts`: what the Worker read from whole-file notes and bases, one entry per op (null for the rest). */
	/**
	 * `marker`: the device's live-edit count when it committed new files (null: none given, as the server's own files
	 * and older devices' commits with nothing typed yet). Its new files wait for those edits (see `Files.holdNew`).
	 * `markAfter`: the device sends a mark once this commit is answered, which its new attachments wait for.
	 * `fromDevice`: a device's own commit (the router's), not a file the server makes itself (a widget's): its new
	 * files are held as its build allows (see `Files.holdNew`). `run`: `CommitRequest.run`.
	 */
	commit(p: Principal, ops: CommitOp[], facts: (WorkerFacts | WorkerBaseFacts | null)[] = [], marker: number | null = null, markAfter = false, fromDevice = false, run: string | null = null): CommitResult[] {
		const reader = this.people.authorize(p);
		const hold =
			marker === null && !fromDevice ? null : { device: p.device, mark: marker ?? 0, ahead: marker !== null && marker > this.appliedMark(p.device), markAfter, run };
		// (Not within the op: what refuses it there would undo this too.)
		this.folderState.markChosen(p.person, ops.flatMap((op) => (op.op === 'note' || (op.op === 'put' && op.base === null) ? [op.path] : [])));
		this.sharing.leftClosed.begins();
		const unseen: string[] = [];
		const results = this.files.commit(
			reader,
			ops,
			{
				unseen: (fileId, has) => {
					// (The server's own deletes, `fromDevice` false, are of what it read or made in the same step.)
					const isUnseen = has ? this.segments.textBeyond(fileId, has) : fromDevice && this.unheard(p.device, fileId);
					if (isUnseen) unseen.push(fileId);
					return isUnseen;
				},
				create: (fileId, updates, path) => {
					const facts = this.segments.create(fileId, updates, path);
					this.pdfNotes.made(fileId, path, p.device, () => this.segments.text(fileId));
					return facts;
				},
				annotations: (reader, op, updates, isUnsure) =>
					this.pdfNotes.arrives(reader, p.device, op, updates, isUnsure, {
						textOf: (fileId) => this.segments.text(fileId),
						join: (first, joined, second) => this.joinPdfNote(p.device, reader, first, joined, second)
					})
			},
			facts,
			hold,
			p.device
		);
		for (const [i, r] of results.entries()) {
			const read = facts[i];
			if (!r.ok && PUT_ASIDE.has(r.code) && read && 'facts' in read) this.noteUntaken(reader.person, () => namesInFacts(read.facts));
		}
		if (hold && !reader.agent) this.sql.tx(() => this.sharing.leftClosed.settle({ person: reader.person, device: p.device }));
		// (A PDF's first annotations note goes to the others now: pdf-note-joins.ts.)
		const opened = ops.some((op) => op.op === 'note' && pdfOfNote(op.path) !== null) && this.sharing.tick() > 0;
		if (opened) this.enforceOpen();
		// Only who can do something about it is told: the caller by the answer, somebody else whose files they are by themselves.
		for (const person of this.sharing.leftClosed.takeNews()) {
			const answer = results.find((r) => r.ok);
			if (person !== reader.person) this.nudge('held', person);
			else if (answer?.ok) answer.waits = true;
		}
		for (const [i, r] of results.entries()) if (r.ok && ops[i].op === 'delete') this.closeEverywhere(r.fileId, 'deleted');
		// A file moved out of someone's sight, as a folder's marks moving can, is closed where they have it open, as after a rule
		// change: left open, its later delete would tell them of it.
		if (ops.some((op) => op.op === 'folder' || op.op === 'rename')) this.enforceOpen();
		for (const [i, op] of ops.entries()) if (op.op === 'folder' && results[i].ok) this.folderState.folderMoved(op.from, op.to, reader.person);
		for (const person of this.people.agents.logBrakes()) this.nudge('agents', person);
		// → GOTCHA: not for an answer that only says what is there already (`had`): its device, told of a change, would look, find its note
		//   unanswered still, and send it again at once, for as long as the answers get lost.
		for (const fileId of unseen) this.knowsNow(p.device, fileId, new Set());
		// (One commit may delete a note once more, and say then what its device has of it: that one went, and nothing is told of it after that.)
		const isTold = this.tellNow(unseen.filter((fileId) => !getFile(this.sql, fileId)!.deleted));
		if (isTold || opened || results.some((r) => r.ok || (r.joined && !r.had))) this.announceHead();
		return results;
	}

	/**
	 * @description The log from `since` on, a page at a time.
	 * @param most - the longest page the caller wants (at most `LIMITS.changesPage`). Absent, from a plugin that keeps its place
	 *   only between pages: short ones until it has read the log to its end once (first-read.ts)
	 * @param atEnd - an agent's machine that has nothing yet: only where the log ends. To a person's device it says nothing
	 */
	changes(p: Principal, since: number, most?: number, atEnd = false): LogPage {
		const reader = this.people.authorize(p);
		const page = reader.agent
			? this.files.changes(reader, since, undefined, atEnd ? p.device : undefined)
			: this.files.changes(reader, since, Math.min(most ?? (this.firstReads.underWay(p.device) ? FIRST_READ_PAGE : Infinity), LIMITS.changesPage));
		this.toldTo(p.device, since, page.next);
		if (reader.agent) return page;
		if (!page.more) this.firstReads.done(p.device);
		return page;
	}

	snapshot(p: Principal, below?: readonly string[]): ReturnType<Files['snapshot']> {
		return this.files.snapshot(this.people.authorize(p), below);
	}

	file(p: Principal, fileId: string): FileMeta {
		return this.files.file(this.people.authorize(p), fileId);
	}

	// ── Presync: a phone installing the vault before its Obsidian joins ──
	// Each takes the join code the phone made for that vault, reads as a full device of the phone's person would
	// (phone-links.ts `presyncReader`), through the same read paths as the ordinary call, and leaves the code unused.

	/** `snapshot`, for a phone holding an unused device code of its own person's. */
	presyncSnapshot(p: Principal, code: string): { files: FileMeta[]; head: number } {
		return this.files.snapshot(presyncReader(this.people, p, code));
	}

	/** `noteTexts`, for a phone holding an unused device code of its own person's. */
	presyncNoteTexts(p: Principal, code: string, fileIds: string[]): NoteTextsAnswer {
		return this.noteTextsFor(presyncReader(this.people, p, code), fileIds);
	}

	/** `canReadChunk`, for a phone holding an unused device code of its own person's. */
	presyncCanReadChunk(p: Principal, code: string, hash: string): boolean {
		return this.files.canReadChunk(presyncReader(this.people, p, code), hash);
	}

	// ── Chunk bundles: many chunks in one answer (http/bundle.ts) ──

	/** Each asked chunk's size when the caller may read it and the vault holds it, else null (chunk-bundle.ts). */
	bundleChunks(p: Principal, hashes: string[]): (number | null)[] {
		return readableChunkSizes(this.files, this.sql, this.people.authorize(p), hashes);
	}

	/** `bundleChunks`, for a phone holding an unused device code of its own person's (`presyncReader`). */
	presyncBundleChunks(p: Principal, code: string, hashes: string[]): (number | null)[] {
		return readableChunkSizes(this.files, this.sql, presyncReader(this.people, p, code), hashes);
	}

	// ── Notes ───────────────────────────────────────────────────────────

	/**
	 * HTTP fallback and catch-up for closed notes: what a device with `sv` is missing of one segment (`key`: the
	 * file id for a note in one segment). A segment no longer in the note's layout is refused (old-epoch).
	 */
	noteState(p: Principal, key: string, sv: string): { update: string; sv: string } {
		const reader = this.people.authorize(p);
		const fileId = fileOfKey(key);
		this.readable(reader, fileId);
		const { keys } = this.segments.layout(fileId);
		if (!keys.includes(key)) throw new SyncError('old-epoch');
		const state = this.notes.state(key, fromBase64(sv));
		// What a refused delete makes a device do: it brings the note back, with all that is in it.
		const knows = this.lastWords.get(fileId)?.knows.get(p.device);
		if (knows instanceof Set) {
			knows.add(key);
			if (keys.every((part) => knows.has(part))) this.knowsNow(p.device, fileId, 'all');
		}
		return { update: toBase64(state.update), sv: toBase64(state.sv) };
	}

	/** @throws not-found for a note that's gone, but for one deleted with all of `update` in it (`deletedWith`) */
	noteUpdate(p: Principal, key: string, update: string): void {
		const reader = this.people.authorize(p);
		const bytes = fromBase64(update);
		if (this.deletedWith(reader, key, bytes)) return;
		this.applyNoteUpdate(reader, key, bytes, null, `${p.device}:sync`);
	}

	/**
	 * Whether a note was deleted with everything in it that `update` says. A device with words that may never have got here asks so before
	 * it deletes its file, too (`NoteDocs.hadAll`). Only of a delete that this reader is told of (`Files.changes`).
	 */
	private deletedWith(reader: Reader, key: string, update: Uint8Array): boolean {
		const row = getFile(this.sql, fileOfKey(key));
		if (!row?.deleted || row.kind !== 'note' || this.sharing.level(reader, row) === 'hidden') return false;
		try {
			return this.segments.has(key, update);
		} finally {
			// Not left in memory, as after its delete (`keepDeleted`).
			this.segments.forget(row.file_id);
		}
	}

	/**
	 * @description What the server last had of a segment a layout change replaced (`NoteSegments.retiredState`): a
	 *   device moves its edits to that segment that never reached the server onto the new segments by merging
	 *   against it. Only for someone who may read the note now and could when the segment was replaced.
	 * @param key - the replaced segment's key
	 * @param sv - the device's state vector of its copy of that segment, base64 (an empty one: the whole state)
	 * @throws SyncError `not-found` when the note can't be read, the segment was never replaced here or its copy was
	 *   collected, or the caller couldn't read the note when it was replaced
	 */
	noteRetired(p: Principal, key: string, sv: string): { update: string; sv: string } {
		const reader = this.people.authorize(p);
		this.readable(reader, fileOfKey(key));
		// An agent, as itself: its person could read the note then, and it perhaps not (`readersNow`).
		const state = this.segments.retiredState(key, fromBase64(sv), editorOf(reader));
		return { update: toBase64(state.update), sv: toBase64(state.sv) };
	}

	/**
	 * The people who may read a note now, by person id: its owner and everyone its sharing shows it to, but not
	 * someone still in a sharing wait (`Sharing.readers` counts those). And the agents that may, each as `editorOf` names it.
	 */
	private readersNow(fileId: string): string[] {
		const row = getFile(this.sql, fileId);
		if (!row) return [];
		const people = this.sharing.readers(row).filter((person) => {
			const reader = this.people.readerFor(person);
			return !!reader && this.sharing.level(reader, row) !== 'hidden';
		});
		const agents = this.people.agents.working().filter((reader) => this.sharing.level(reader, row) !== 'hidden');
		return [...people, ...agents.map(editorOf)];
	}

	/** A note's segments, in order. */
	noteLayout(p: Principal, fileId: string): { layout: number; keys: string[] } {
		this.readable(this.people.authorize(p), fileId);
		return this.segments.layout(fileId);
	}

	/** A device's layout change (a segment grew past twice the target): checked, applied, then announced. */
	proposeLayout(p: Principal, fileId: string, base: number, replace: string[], svs: string[], updates: string[]): { layout: number; keys: string[] } {
		const reader = this.people.authorize(p);
		if (this.readable(reader, fileId) !== 'edit') throw new SyncError('forbidden');
		this.readBefore(fileId);
		const row = getFile(this.sql, fileId)!;
		this.folderState.beforeWrite(reader, p.device, row.path, 'edit');
		const result = this.sql.tx(() => {
			const r = this.segments.propose(fileId, base, replace, svs.map(fromBase64), updates.map(fromBase64), row.path, !!row.private);
			this.noteFactsChanged(editorOf(reader), row, r.facts);
			this.files.log(fileId, 'note', row.path);
			return r.layout;
		});
		this.announceLayout(fileId, result);
		this.announceHead();
		return result;
	}

	private announceLayout(fileId: string, layout: { layout: number; keys: string[] }): void {
		const row = getFile(this.sql, fileId);
		if (!row) return;
		const msg = JSON.stringify({ t: 'layout', file: fileId, layout: layout.layout, keys: layout.keys } satisfies ServerMessage);
		for (const c of this.fullConns()) if (c.open.has(fileId) && this.levelOf(c, row) !== 'hidden') c.send(msg);
	}

	/**
	 * After a note's facts were read again: stored, access worked out, embeds updated. `editor`: who changed the
	 * note (REREAD: the server, reading it again with a newer reader), which decides whether looser access waits or
	 * is held (sharing.ts `recompute`).
	 */
	private noteFactsChanged(editor: Editor, row: FileRow, facts: { facts: string }): void {
		// Typing that leaves the properties, tasks and embeds as they were changes nothing here.
		if (facts.facts === row.facts) return;
		const embedsBefore = embedsOf(row.facts ?? '{}');
		const embeds = embedsOf(facts.facts);
		this.sharing.lastShown.lettingGo(row, facts.facts, editor);
		// Private or not now, for agents too: the note, and the pictures it embedded and embeds.
		this.agentPrivacy.telling(this.agentPrivacy.touchedBy(row, facts.facts, editor), editor, () => {
			const added = editor === REREAD ? [] : this.sharing.shownLater.added(row, facts.facts);
			this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', facts.facts, row.file_id);
			// (Which files it shows beside its embeds says nothing of the note itself.)
			if (editor !== REREAD || !sameBut(SHOWN, row.facts, facts.facts)) this.sharing.changed(row.file_id, editor);
			if (embeds.join('\n') !== embedsBefore.join('\n') || added.length) this.sharing.setEmbeds(row.file_id, embeds, editor, added);
		});
		// Another alias, or a place of its own, may be what a place link waits for.
		this.subs.renamed(row.file_id, [], null);
	}

	/**
	 * @description Reads a stored note's facts again (facts-reread.ts), and when they changed, takes them as after
	 *   an edit nobody made (REREAD): stored, sharing worked out again (stricter at once, looser held until the
	 *   owner shares it as it is now), subscriptions told. Facts new only in their reader version (`reader`) are
	 *   stored and subscriptions told, but sharing isn't worked out again: nothing it reads changed, and that work
	 *   costs every attachment the note embeds, for every person. Its text is only read. One transaction: a note
	 *   that fails keeps what it had.
	 * @param fileId - a file the pass lists as a live note; one gone or no longer live reads as unchanged
	 */
	private rereadFacts(fileId: string): NoteReread {
		return this.sql.tx(() => {
			const row = getFile(this.sql, fileId);
			if (!row || row.deleted || row.kind !== 'note') return { changed: false, chars: 0 };
			const read = this.segments.reread(fileId, row.path);
			if (read.facts.facts === row.facts) return { changed: false, chars: read.chars };
			if (sameBut(['reader'], row.facts, read.facts.facts)) {
				this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', read.facts.facts, fileId);
				// A view reads facts from an older reader as unread (filter-vault.ts): these now read as current.
				this.subs.touched(fileId);
				return { changed: false, chars: read.chars };
			}
			const { shownLater } = this.sharing;
			if (shownLater.closesLast(row, read.facts.facts)) return { changed: false, chars: read.chars };
			if (sameBut(SHOWN, row.facts, read.facts.facts) && this.sharing.keepsLater(row, read.facts.facts, embedsOf(read.facts.facts))) {
				this.sql.run('UPDATE files SET facts = ? WHERE file_id = ?', read.facts.facts, fileId);
				return { changed: false, chars: read.chars };
			}
			shownLater.reading(() => this.agentPrivacy.picturesOf(row, REREAD, embedsOf(read.facts.facts)), () => this.noteFactsChanged(REREAD, row, read.facts));
			// (Which files it shows beside its embeds is nothing that a view reads, and takes nothing from anybody yet.)
			const changed = !sameBut(SHOWN, row.facts, read.facts.facts);
			if (changed) this.subs.touched(fileId);
			return { changed, chars: read.chars };
		});
	}

	// ── Sockets ─────────────────────────────────────────────────────────

	connected(conn: Conn): void {
		try {
			// A widget app's limited key may listen: it is sent its own subscriptions' changes and nothing else
			// (`fullConns`), and a message from it closes the socket (`message`).
			this.people.authorize(conn.principal);
		} catch {
			conn.close(4001, 'unauthorized');
		}
	}

	/**
	 * The connections of full devices: everything but phones, whose widget keys only listen to their own
	 * subscriptions. Every broadcast goes to these; a phone's socket is sent only its own subscriptions' changes
	 * (`deliverSubs`), and is closed with the rest when its device is removed (`kick`).
	 */
	private fullConns(): Conn[] {
		return [...this.options.conns()].filter((c) => this.isFull(c.principal) || this.isAgent(c.principal));
	}

	/** Whether a caller is a full device of a person's, still theirs. One the vault doesn't know is nobody's. */
	private isFull({ device }: Principal): boolean {
		const row = this.people.device(device);
		return !!row && !row.revoked && row.kind !== 'widget';
	}

	/**
	 * `fullConns` less agents' machines: a person's own devices, for what is theirs alone to know (a device joined as them,
	 * what their agents did).
	 */
	private personConns(): Conn[] {
		return [...this.options.conns()].filter((c) => this.isFull(c.principal));
	}

	message(conn: Conn, data: string | ArrayBuffer | Uint8Array): void {
		this.meter.message();
		this.tick();
		let reader: Reader;
		try {
			reader = this.people.authorize(conn.principal);
			if (this.people.limited(conn.principal.device)) throw new SyncError('forbidden');
		} catch {
			conn.close(4003, 'revoked');
			return;
		}
		if (reader.agent) this.people.agents.countCall(reader.agent.agentId, MESSAGE_SHARE);
		try {
			if (typeof data === 'string') this.control(conn, reader, data);
			else this.frame(conn, reader, data);
		} catch (e) {
			const code = e instanceof SyncError ? e.code : 'bad-request';
			// A refused edit names its note, so the device can deal with it rather than lose it.
			const frame = typeof data === 'string' ? null : decodeFrame(data);
			const file = frame && frame.type !== FRAME.awareness ? fileOfKey(frame.file) : undefined;
			if (file && code === 'too-large') this.tooLarge.set(conn, new Set(this.tooLarge.get(conn)).add(file));
			// (Nothing is said then, but what follows is done all the same.)
			const unsaid = !!file && code === 'conflict' && !!this.tooLarge.get(conn)?.has(file);
			if (!unsaid) conn.send(JSON.stringify({ t: 'error', code, ...(file ? { file } : {}) } satisfies ServerMessage));
			if (reader.agent && file && (code === 'forbidden' || code === 'not-found')) this.agentRefused(conn.principal, 1);
			if (code === 'history-full') this.agentHistoryFull(conn.principal);
		}
		this.tellRescoped();
		this.deliverSubs();
	}

	/**
	 * The notes each connection was just told an edit of is too large, until it opens them again: every device keeps such an
	 * edit aside, puts the note back, and opens it again.
	 * → KEY: until then an edit that builds on the refused one gets no answer. Told `conflict`, the device would catch up
	 *   with the note as it still has it, the refused edit in it, and be refused a second time. Up to 0.8.3 it then writes
	 *   what was typed since over the copy it had just kept.
	 */
	private readonly tooLarge = new WeakMap<Conn, Set<string>>();

	private control(conn: Conn, reader: Reader, text: string): void {
		const msg = parse(ClientMessage, safeJson(text));
		if (!msg) throw new SyncError('bad-request');
		// Subscriptions are worked out for a person, not within a workspace's folders.
		if (reader.agent && !AGENT_MESSAGES.has(msg.t)) throw new SyncError('forbidden');
		if (msg.t === 'hello') {
			// The welcome answers the device's hello, so it can't be sent before the device is listening.
			if (msg.v !== PROTOCOL_VERSION) {
				conn.close(4026, 'outdated-client');
				return;
			}
			const welcome: ServerMessage = {
				t: 'welcome',
				person: conn.principal.person,
				device: conn.principal.device,
				head: this.files.head(),
				mark: this.appliedMark(conn.principal.device),
				version: SERVER_VERSION,
				notices: reader.agent ? [] : this.people.notices(conn.principal.person, conn.principal.device),
				...(!reader.agent && this.sharing.waitsForMark(conn.principal.device) ? { owed: true } : {})
			};
			conn.send(JSON.stringify(welcome));
			// Connected while an agent works: told when it stops, as the devices that saw it start are.
			if (!reader.agent) this.watchWork(reader.person);
			// Something came into their list while none of their devices was there to hear of it. (Each tells of the same once.)
			const { leftClosed, agentMade, lastShown, unreadNotes, shownLater } = this.sharing;
			if (!reader.agent && (leftClosed.hasList(reader.person) || agentMade.hasWaiting(reader.person) || lastShown.hasWaiting(reader.person) || unreadNotes.mayHave(reader.person) || shownLater.leftOf(reader.person)))
				conn.send(JSON.stringify({ t: 'changed', what: 'held' } satisfies ServerMessage));
			return;
		}
		if (msg.t === 'close') {
			conn.open.delete(msg.file);
			conn.save();
			// An agent's machine having had it open says nothing about whether its person is done typing.
			if (reader.agent) return;
			// A new note of theirs that they left (its editor closed, not let go in Reading view or as sync stopped),
			// open on none of their other devices: its hold ends now (see `Sharing.closed`).
			const person = conn.principal.person;
			const openElsewhere = [...this.options.conns()].some((c) => c !== conn && c.principal.person === person && c.open.has(msg.file));
			if (msg.left === true && !openElsewhere && this.sharing.closed(msg.file, person)) this.tick();
			return;
		}
		if (msg.t === 'mark') {
			// Messages on one socket are handled in order, so every edit frame before this one is applied.
			this.applyMark(conn.principal.device, msg.n, msg.run, msg.caughtUp);
			return;
		}
		if (msg.t === 'subscribe') {
			const answer = this.subs.register(reader, conn.principal.device, msg.sub);
			conn.send(JSON.stringify({ t: 'sub-answer', ...answer } satisfies ServerMessage));
			return;
		}
		if (msg.t === 'unsubscribe') {
			this.subs.unregister(conn.principal.device, msg.id);
			return;
		}
		if (msg.presence) {
			// Presence alone: the file's cursors passed on as a note's are (`frame`), with no document, so any file the
			// person may read has one (a PDF's pointers, with or without its companion note).
			const seen = this.visibleFile(reader, msg.file);
			if (!seen) throw new SyncError('not-found');
			conn.open.add(msg.file);
			conn.save();
			const answer: ServerMessage = { t: 'opened', file: msg.file, update: '', sv: '', level: seen.level === 'edit' ? 'edit' : 'read', layout: 0, keys: [msg.file], presence: true };
			conn.send(JSON.stringify(answer));
			return;
		}
		const level = this.readable(reader, msg.file);
		const layout = this.segments.layout(msg.file);
		this.tooLarge.get(conn)?.delete(msg.file);
		conn.open.add(msg.file);
		conn.save();
		const lvl = level === 'edit' ? 'edit' : 'read';
		if (layout.keys.length === 1 && layout.keys[0] === msg.file) {
			const state = this.notes.state(msg.file, fromBase64(msg.sv));
			conn.send(JSON.stringify({ t: 'opened', file: msg.file, update: toBase64(state.update), sv: toBase64(state.sv), level: lvl, layout: layout.layout, keys: layout.keys } satisfies ServerMessage));
			return;
		}
		// In segments: each segment's state vector now, then what the device lacks, one frame per segment, so no
		// message ever holds the whole note.
		const svs: Record<string, string> = {};
		const missing: [string, Uint8Array][] = [];
		for (const key of layout.keys) {
			const theirs = msg.svs?.[key];
			const state = this.notes.state(key, theirs ? fromBase64(theirs) : Y.encodeStateVector(new Y.Doc()));
			svs[key] = toBase64(state.sv);
			missing.push([key, state.update]);
		}
		conn.send(JSON.stringify({ t: 'opened', file: msg.file, update: '', sv: '', level: lvl, layout: layout.layout, keys: layout.keys, svs } satisfies ServerMessage));
		for (const [key, update] of missing) if (update.length > 2) conn.send(encodeFrame({ type: FRAME.update, file: key, payload: update }));
	}

	private frame(conn: Conn, reader: Reader, data: ArrayBuffer | Uint8Array): void {
		const frame = decodeFrame(data);
		// `file` is a segment's key; the note is open by its file id.
		const fileId = frame ? fileOfKey(frame.file) : '';
		if (!frame || !conn.open.has(fileId)) throw new SyncError('bad-request');
		if (frame.type === FRAME.update || frame.type === FRAME.updates) {
			let parts: [string, Uint8Array][] | null = [[frame.file, frame.payload]];
			if (frame.type === FRAME.updates) {
				// One edit over several segments of this note: its `file` is the note, every key one of its segments.
				parts = decodeUpdates(frame.payload);
				if (!parts || frame.file !== fileId || parts.some(([k]) => fileOfKey(k) !== fileId)) throw new SyncError('bad-request');
			}
			try {
				this.deviceEdit(reader, fileId, parts, conn, `${conn.principal.device}:live`);
			} catch (e) {
				// An update for a segment the layout replaced: the device gets the current layout and catches up.
				if (e instanceof SyncError && e.code === 'old-epoch') {
					const layout = this.segments.layout(fileId);
					conn.send(JSON.stringify({ t: 'layout', file: fileId, layout: layout.layout, keys: layout.keys } satisfies ServerMessage));
					return;
				}
				throw e;
			}
			return;
		}
		// Cursors: passed on to everyone else who has the note (or a file's presence) open and may read it. From someone
		// who may only read it, without what they'd have in hand (`IN_HAND_FIELDS`): they change nothing, so they
		// preview nothing.
		const seen = this.visibleFile(reader, fileId);
		if (!seen) throw new SyncError('not-found');
		// An agent's cursor says whose it is by the name its person gave it, never one it picks: it could pick a person's.
		const whole = reader.agent ? withUser(frame.payload, this.people.agents.shownAs(reader.agent.agentId)) : frame.payload;
		const payload = whole && (seen.level === 'edit' ? whole : withoutFields(whole, IN_HAND_FIELDS));
		if (!payload) return;
		const others = this.fullConns().filter((other) => other !== conn && other.open.has(fileId));
		if (!others.length) return;
		const { row } = seen;
		const framed = (part: Uint8Array) => encodeFrame(part === frame.payload ? frame : { ...frame, payload: part });
		const out = framed(payload);
		// On a PDF, what somebody has in hand goes by the note its marks are kept in, and only their pointer by the PDF. (Whether anything is
		// in hand is asked of the whole: a reader's was taken out above.)
		const pointer = isPdf(row) ? pointerOnly(whole) : whole;
		const sees = pointer === whole ? null : seesMarksInHand({ sql: this.sql, sharing: this.sharing, files: this.files, moved: this.movedNotes }, reader, conn.principal.device, row);
		const rest = sees && pointer && framed(pointer);
		for (const other of others) {
			const who = this.readerNow(other.principal);
			if (!who || this.sharing.level(who, row) === 'hidden') continue;
			if (!sees || sees(who)) other.send(out);
			else if (rest) other.send(rest);
		}
	}

	/**
	 * One live edit: applied, facts read again, access worked out, and only then stored and passed on, with no
	 * outside call in between. Text typed after `Private: true` never reaches anyone who just lost access.
	 */
	private applyNoteUpdate(reader: Reader, key: string, update: Uint8Array, from: Conn | null, source: string): void {
		this.deviceEdit(reader, fileOfKey(key), [[key, update]], from, source);
	}

	/** `applyNoteUpdates` of what a device wrote. One that is refused for good it puts aside, and what that embeds is noted (last-shown.ts). */
	private deviceEdit(reader: Reader, fileId: string, parts: [string, Uint8Array][], from: Conn | null, source: string): void {
		try {
			this.applyNoteUpdates(reader, fileId, parts, from, source);
		} catch (e) {
			const code = e instanceof SyncError ? e.code : null;
			// (So does one on top of it, piece by piece: `tooLarge`.)
			const follows = code === 'conflict' && !!from && !!this.tooLarge.get(from)?.has(fileId);
			if (code !== null && (follows || PUT_ASIDE.has(code))) this.noteUntaken(reader.person, () => namesInEdit(this.segments, fileId, parts, !follows && code !== 'not-found'));
			throw e;
		}
	}

	/** Notes what a text embeds that wasn't taken. One that can't be read stands for any name. */
	private noteUntaken(person: string, read: () => ReturnType<typeof namesInEdit>): void {
		const failed = (e: unknown) => console.error('[oxidian-server] noting what a text embeds that was not taken failed', e);
		try {
			let names: ReturnType<typeof read> = 'any';
			try {
				names = read();
			} catch (e) {
				failed(e);
			}
			this.sharing.lastShown.refused(person, names);
		} catch (e) {
			// REPORT: the device has to hear why the text wasn't taken, and puts it aside by that.
			failed(e);
		}
	}

	/**
	 * Updates to one or more segments of a note, as one edit: all are applied, or (one refused: past the cap, or a
	 * segment the layout replaced) none, so an edit over a boundary never lands half.
	 */
	/** `source`: the device (or widget key) the change came from, for history; null keeps no version (a restore, by `device`). */
	private applyNoteUpdates(
		reader: Reader,
		fileId: string,
		parts: [string, Uint8Array][],
		from: Conn | null,
		source: string | null,
		device = source === null ? null : deviceOf(source)
	): void {
		this.readBefore(fileId);
		const row = getFile(this.sql, fileId);
		if (!row || row.kind !== 'note' || row.deleted) throw new SyncError('not-found');
		const level = this.sharing.level(reader, row);
		if (level === 'hidden') throw new SyncError('not-found');
		if (level !== 'edit') {
			// → GOTCHA: an update Yjs makes holds every deletion its document knows. Up to 0.8.3 a device sends that as its answer to
			//   an opening and in each catch-up, also for someone who wrote nothing. Refused, a new device never got the note, and
			//   an open one started over, to send the same again.
			if (parts.every(([key, update]) => this.segments.has(key, update))) return;
			throw new SyncError('forbidden');
		}
		// `source` starts with the device's id, but for a widget's own and the server's: only an agent needs it told apart.
		this.folderState.beforeWrite(reader, from?.principal.device ?? source?.replace(/^widget:/, '').split(':')[0] ?? null, row.path, 'edit');
		let split: { layout: number; keys: string[] } | null = null;
		let logged = true;
		const changed: [string, Uint8Array][] = [];
		// The segment that was split.
		let splitKey = '';
		// What was drawn on a PDF with no connection comes in one piece, in a catch-up, and may be as much as a first save. Refused, all of it
		// would go from the PDF, and a mark that was deleted with it would be back.
		// → KEY: only of one part: the split below stops after the first that is too large, and one left as it is takes no stroke any more.
		const max = !from && parts.length === 1 && pdfOfNote(row.path) !== null ? LIMITS.noteLiveMax : LIMITS.segmentHardCap;
		// (What comes by a tool or a widget is by a caller that may never read the log.)
		const knew = device === null || !this.unheard(device, fileId, !source?.startsWith('widget:'));
		let result: true | null;
		try {
			result = this.sql.tx(() => {
				const keysBefore = this.segments.layout(fileId).keys;
				// Each changed segment's text from before this edit (the first, if one is changed twice).
				const pre = new Map<string, string>();
				const post = new Map<string, string>();
				let facts: NoteFacts | null = null;
				for (const [key, update] of parts) {
					// Over the socket, an edit whose own beginning was refused or lost is refused too: the device then catches up,
					// with all of it. In a catch-up there is nothing more to ask for: a piece that can't be used even then is
					// one the device can't use either.
					const applied = this.segments.apply(key, update, row.path, false, from !== null, max);
					if (!applied) continue;
					changed.push([key, applied.update]);
					if (!pre.has(key)) pre.set(key, applied.before);
					post.set(key, applied.after);
					// Each is the whole note's facts after that part: the last one stands.
					if (applied.facts) facts = applied.facts;
				}
				if (!changed.length) return null;
				this.agentPrivacy.writing(row, editorOf(reader));
				if (source !== null) {
					// How much this edit took out: worked out only when the cheaper checks leave it to decide.
					const cut = () => {
						let removed = 0;
						let base = 0;
						for (const [key, was] of pre) {
							removed += changeBetween(was, post.get(key)!)?.remove ?? 0;
							base += was.length;
						}
						return { removed, base };
					};
					const by = editorOf(reader);
					// What a person wrote since is in no version yet: an agent takes nothing out before it is, however fresh the last one.
					const theirs = !!reader.agent && !this.history.isAgents(fileId);
					const keeps = this.history.due(fileId, source, cut) || (theirs && cut().removed > 0);
					if (keeps) {
						// The whole note as it was: the changed segments' earlier texts, the rest as they are.
						const before = keysBefore.map((k) => pre.get(k) ?? this.notes.text(k)).join('');
						if (before !== '') this.history.keep(fileId, before, by);
					}
					if (theirs && !keeps) this.history.addedTo(fileId, source);
					else this.history.changedBy(fileId, source, by);
				}
				this.pdfNotes.changed(fileId, row.path, [...pre].map(([key, before]) => ({ before, after: post.get(key)! })));
				// First of all noted as the agent's (`afterWrite` says it again): a frontmatter it is halfway through writing
				// would otherwise hide its own note from it (`AgentPrivacy`).
				if (reader.agent) this.people.agents.changed(reader.agent, fileId, 'changed', row.path);
				if (facts) this.noteFactsChanged(editorOf(reader), row, facts);
				// Typed into while new: its first hold starts again (see `Sharing.typed`), and while its agents wait for it.
				this.sharing.typed(row, reader.person);
				this.agentPrivacy.edited(fileId);
				// Near the hard cap, the server splits the segment itself, from its own current text.
				for (const [key] of changed) {
					const near = this.segments.splitIfNear(key, row.path, false);
					if (near) {
						this.noteFactsChanged(editorOf(reader), getFile(this.sql, fileId)!, near.facts);
						split = near.layout;
						splitKey = key;
						break;
					}
				}
				logged = this.logNote(fileId, row.path);
				return true;
			});
		} catch (e) {
			// The transaction stored none of it; the documents in memory may hold it, or the parts before the refused one. Left
			// there, the device's catch-up would find nothing missing, and it would never be stored.
			if (changed.length) this.segments.forget(fileId);
			throw e;
		}
		if (!result) return;
		if (device !== null) this.wroteLast(device, fileId, knew, source !== null);
		const updated = getFile(this.sql, fileId)!;
		// Passed on one segment at a time: every device reads those, and each part is whole on its own. (One too large for a message comes with
		// the segments that its own was split into.)
		const outs = changed.filter(([key, update]) => key !== splitKey || update.length <= LIMITS.messageMax).map(([key, update]) => encodeFrame({ type: FRAME.update, file: key, payload: update }));
		for (const other of this.fullConns()) {
			if (!other.open.has(fileId) || other === from) continue;
			if (this.levelOf(other, updated) === 'hidden') {
				other.open.delete(fileId);
				other.save();
				other.send(JSON.stringify({ t: 'closed', file: fileId, reason: 'hidden' } satisfies ServerMessage));
			} else for (const out of outs) other.send(out);
		}
		if (split) this.announceLayout(fileId, split);
		if (logged) this.announceHead();
		this.files.afterWrite(reader, updated, 'edit', false);
	}

	/**
	 * Logs a live note's change, unless it was logged less than `noteLogMs` ago: then once that time is up (by
	 * `tick`), so typing doesn't make every other device fetch the log each second. Subscriptions hear at once.
	 * Returns whether it was logged now.
	 *
	 * → KEY: a note's first change after it was made waits only `noteFirstLogMs` from its making. Obsidian makes a
	 *   new note empty and the first text follows; at the full wait, every other device showed the new note empty
	 *   for up to 30 s. Typing after that first entry is gathered as before.
	 */
	private logNote(fileId: string, path: string): boolean {
		const gather = this.options.noteLogMs ?? LIMITS.noteLogMs;
		const last = this.sql.all<{ at: number }>("SELECT at FROM log WHERE file_id = ? AND action = 'note' AND person IS NULL ORDER BY seq DESC LIMIT 1", fileId)[0]?.at;
		// The entry logged is still the note's making (a note's later entries replace it: see `Files.log`).
		const made = this.sql.all<{ created: number }>('SELECT created FROM files WHERE file_id = ?', fileId)[0]?.created;
		const wait = last !== undefined && made !== undefined && last <= made ? Math.min(gather, LIMITS.noteFirstLogMs) : gather;
		if (wait <= 0 || last === undefined || this.now() - last >= wait) {
			this.files.log(fileId, 'note', path);
			if (this.isDue(fileId)) this.sql.run('UPDATE files SET log_due = NULL WHERE file_id = ?', fileId);
			return true;
		}
		const pending = this.sql.all<{ d: number | null }>('SELECT log_due AS d FROM files WHERE file_id = ?', fileId)[0]?.d;
		if (pending == null) this.sql.run('UPDATE files SET log_due = ? WHERE file_id = ?', last + wait, fileId);
		this.subs.touched(fileId);
		return false;
	}

	/**
	 * How far each device is in the log: up to where it had it when it asked last (`has`), and with what it was sent then (`sent`, `at`), which may not
	 * have come there. The one heard of last is at the end. In memory only, as `lastWords` is: `unheard` alone goes by them, and does without.
	 */
	private readonly toldUpTo = new Map<string, { has: number; sent: number; at: number }>();

	/**
	 * Where the log ended as the server woke. Until a device asks for the log again, what was told by then counts as heard: a program asks before it deletes
	 * anything, and the server sleeps only once nobody has asked for anything for a while. (It also starts anew with a new version, or after a crash, at any
	 * moment. Of what was told right before that, what was still on its way counts as heard too.)
	 */
	private readonly wokeAt: number;

	/**
	 * By a note's id: who knows of the words in it, where that isn't just what the history and the log say (`unheard`): the last ones were written on top
	 * of words that their device hadn't heard of; they came by a restore, of which the history doesn't say who did it; or a device was told of them or shown
	 * them otherwise. Each writing ends what was known. The note changed last is at the end. Forgotten, whoever is asked about it goes by the log alone
	 * (`NoteHistory.bySeveral`).
	 */
	private readonly lastWords = new Map<string, LastWords>();

	/**
	 * @description Whether somebody else wrote in a note and the device hasn't been told: for a delete that doesn't say what its device has of the
	 *   note (`CommitOp`'s `has`), so that words which nobody there can have seen aren't deleted.
	 * → KEY: that the device wrote in it last itself says nothing: an older program sends what was still to be sent, and its delete right behind it, with
	 *   the words that it wrote on top of never shown to anybody there (`wroteLast`).
	 * → KEY: refused, it's told of them (`knowsNow`, `tellNow`), and once it has them its next delete goes, unless somebody wrote since.
	 * → NOTE: not noticed where a device asked for the log twice while its delete, or its own words before it, were on the way here.
	 * @param asks - whether the device reads the log. Of a key or a phone's widget, which don't, it isn't known: there what was written lately counts
	 */
	private unheard(device: string, fileId: string, asks = true): boolean {
		const words = this.wordsOf(fileId);
		const knows = words?.knows.get(device);
		if (!words || knows === 'all' || (words.by === device && !knows)) return false;
		// (What is typed in a note it has open goes there as it comes.)
		for (const c of this.fullConns()) if (c.principal.device === device && c.open.has(fileId)) return false;
		if (this.isDue(fileId)) return true;
		const [entry] = this.sql.all<{ seq: number; at: number }>("SELECT seq, at FROM log WHERE file_id = ? AND action = 'note' AND person IS NULL ORDER BY seq DESC LIMIT 1", fileId);
		if (!entry) return false;
		const told = this.toldUpTo.get(device);
		if (!told) return asks ? entry.seq > this.wokeAt : this.now() - entry.at < LIMITS.noteLogMs;
		return entry.seq > (this.now() - told.at < ARRIVES_MS ? told.has : told.sent);
	}

	/** `lastWords` of a note, or what the history says of who wrote them. Undefined: nobody wrote in it since it was made. */
	private wordsOf(fileId: string): LastWords | undefined {
		const words = this.lastWords.get(fileId);
		if (words) return words;
		const last = this.history.lastDevice(fileId);
		return last ? { by: last.several ? null : last.device, knows: new Map() } : undefined;
	}

	/**
	 * Notes that a device wrote in a note. `knew`: whether it knew of all that was in it (`unheard`, asked before). If so there's nothing to keep, where the
	 * history says who wrote (`isKept`; else see `NoteHistory.takenOver`).
	 */
	private wroteLast(device: string, fileId: string, knew: boolean, isKept: boolean): void {
		this.lastWords.delete(fileId);
		if (!knew) this.history.bySeveral(fileId);
		if (!knew || !isKept) this.keepWords(fileId, { by: device, knows: new Map(knew ? [] : [[device, 'unsure']]) });
	}

	/** Notes what a device knows of what others wrote in a note, if anybody did. */
	private knowsNow(device: string, fileId: string, knows: Knows): void {
		const words = this.wordsOf(fileId);
		words?.knows.set(device, knows);
		if (words) this.keepWords(fileId, words);
	}

	/** Keeps `lastWords` of a note: of the notes that had any last, `LAST_WORDS` at most. */
	private keepWords(fileId: string, words: LastWords): void {
		this.lastWords.delete(fileId);
		this.lastWords.set(fileId, words);
		if (this.lastWords.size > LAST_WORDS) this.lastWords.delete(this.lastWords.keys().next().value!);
	}

	/**
	 * `unheard`, of a delete that isn't a device's commit but asked for by hand, or by an agent. The answer tells of it, so asked again it goes. So does
	 * one after the note was shown whole (`VaultHost.shown`), which is noted in the same way.
	 */
	private unheardByTool(device: string, fileId: string): boolean {
		const isUnheard = this.unheard(device, fileId, false);
		if (isUnheard) this.knowsNow(device, fileId, 'all');
		return isUnheard;
	}

	/** Notes how far a device is in the log (`toldUpTo`): of the devices heard of last, `TOLD_DEVICES` at most. */
	private toldTo(device: string, has: number, sent: number): void {
		this.toldUpTo.delete(device);
		this.toldUpTo.set(device, { has, sent, at: this.now() });
		if (this.toldUpTo.size > TOLD_DEVICES) this.toldUpTo.delete(this.toldUpTo.keys().next().value!);
	}

	/** Whether a note's last change waits to be logged (`logNote`). */
	private isDue(fileId: string): boolean {
		return this.sql.all<{ d: number | null }>('SELECT log_due AS d FROM files WHERE file_id = ?', fileId)[0]?.d != null;
	}

	/** Logs what waits of these notes (`logNote`) now. Returns whether there was any. */
	private tellNow(fileIds: readonly string[]): boolean {
		const due = fileIds.filter((fileId) => this.isDue(fileId));
		if (due.length)
			this.sql.tx(() => {
				for (const fileId of due) {
					this.files.log(fileId, 'note', getFile(this.sql, fileId)!.path);
					this.sql.run('UPDATE files SET log_due = NULL WHERE file_id = ?', fileId);
				}
			});
		return due.length > 0;
	}

	/** Live notes whose log entry is due (see `logNote`). Returns how many were logged. */
	private logDueNotes(): number {
		const due = this.sql.all<{ file_id: string; path: string; deleted: number }>(
			'SELECT file_id, path, deleted FROM files WHERE log_due IS NOT NULL AND log_due <= ?',
			this.now()
		);
		for (const f of due) {
			if (!f.deleted) this.files.log(f.file_id, 'note', f.path);
			this.sql.run('UPDATE files SET log_due = NULL WHERE file_id = ?', f.file_id);
		}
		return due.length;
	}

	/**
	 * The same over HTTP, from a device without a socket: it sends this only once its edits went over HTTP and
	 * were answered (so they're applied), with nothing on a socket that could still be on its way.
	 */
	mark(p: Principal, n: number, run?: string, caughtUp?: boolean): void {
		this.people.authorize(p);
		this.applyMark(p.device, n, run, caughtUp);
	}

	private applyMark(device: string, n: number, run?: string, caughtUp?: boolean): void {
		this.sql.tx(() => {
			this.people.applyMark(device, n);
			this.sharing.marked(device, n, run, caughtUp);
		});
	}

	private appliedMark(device: string): number {
		return this.people.appliedMark(device);
	}

	private readable(reader: Reader, fileId: string) {
		const seen = this.visibleNote(reader, fileId);
		if (!seen) throw new SyncError('not-found');
		return seen.level;
	}

	/**
	 * A live note the reader may see, with their level: null for an unknown or deleted file, one kept whole (a
	 * blob), or one hidden from them. Every route that hands out a note's text asks this, so they agree.
	 */
	private visibleNote(reader: Reader, fileId: string): { row: FileRow; level: Exclude<Level, 'hidden'> } | null {
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted || row.kind !== 'note') return null;
		const level = this.sharing.level(reader, row);
		return level === 'hidden' ? null : { row, level };
	}

	/** A file the reader may see, of any kind (a note or one kept whole), with their level; null otherwise. */
	private visibleFile(reader: Reader, fileId: string): { row: FileRow; level: Exclude<Level, 'hidden'> } | null {
		const row = getFile(this.sql, fileId);
		if (!row || row.deleted) return null;
		const level = this.sharing.level(reader, row);
		return level === 'hidden' ? null : { row, level };
	}

	private levelOf(conn: Conn, row: FileRow) {
		const reader = this.readerNow(conn.principal);
		return reader ? this.sharing.level(reader, row) : 'hidden';
	}

	/**
	 * Who a connection reads as at this moment, as if it called now; null when that is nobody: a device that was removed, a
	 * machine that was dropped or whose workspace is over.
	 * → KEY: never worked out from the person alone. A socket outlives its row for a moment, and a machine without one would
	 *   then be taken for the person it works for, who sees everything.
	 */
	private readerNow(p: Principal): Reader | null {
		try {
			return this.people.authorize(p);
		} catch (e) {
			// RECOVER: it may see nothing: nothing is passed on to it, and its next message closes its socket.
			if (!(e instanceof SyncError)) throw e;
			return null;
		}
	}

	private closeEverywhere(fileId: string, reason: 'deleted' | 'hidden'): void {
		for (const c of this.fullConns()) {
			if (!c.open.delete(fileId)) continue;
			c.save();
			c.send(JSON.stringify({ t: 'closed', file: fileId, reason } satisfies ServerMessage));
		}
		this.segments.forget(fileId);
	}

	/** Closes every open note a connection may no longer read (after a rule change or a wait ended). */
	private enforceOpen(): void {
		for (const c of this.fullConns()) {
			for (const fileId of [...c.open]) {
				const row = getFile(this.sql, fileId);
				if (row && !row.deleted && this.levelOf(c, row) !== 'hidden') continue;
				c.open.delete(fileId);
				c.save();
				c.send(JSON.stringify({ t: 'closed', file: fileId, reason: 'hidden' } satisfies ServerMessage));
			}
		}
	}

	private announceHead(): void {
		this.deliverSubs();
		const msg = JSON.stringify({ t: 'head', head: this.files.head() } satisfies ServerMessage);
		for (const c of this.fullConns()) c.send(msg);
	}

	private kick(match: (c: Conn) => boolean): void {
		for (const c of this.options.conns()) if (match(c)) c.close(4003, 'revoked');
	}
}

/** What an agent's machine may send over its socket. */
const AGENT_MESSAGES: ReadonlySet<ClientMessage['t']> = new Set(['hello', 'open', 'close', 'mark'] as const);

function safeJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/** What facts say besides what the note itself is: the files it shows beside its embeds, and which reader read it. */
const SHOWN = ['reader', 'shows'];

/**
 * @description Whether two facts texts say the same but for some of their fields: the reader version they carry (`reader`, @oxidian/
 *   metadata `stamp`), as facts kept before the stamp and the same facts read again do. Anything else, an
 *   unreadable text included, reads as a real change (`rereadFacts` then works sharing out again).
 * @param kept - a note's stored facts (null: none)
 * @param read - its facts read again
 */
function sameBut(fields: readonly string[], kept: string | null, read: string): boolean {
	const unstamped = (text: string): string | null => {
		const facts = safeJson(text);
		if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return null;
		return JSON.stringify(Object.fromEntries(Object.entries(facts).filter(([field]) => !fields.includes(field))));
	};
	if (kept === null) return false;
	const a = unstamped(kept);
	return a !== null && a === unstamped(read);
}
