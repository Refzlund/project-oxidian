import { encodeFrame, encodeUpdates, FRAME, fromBase64, LIMITS, randomId, SyncError, toBase64, type ErrorCode, type FileMeta, type Frame, type NoteHas, type NoteStates, type ServerMessage } from '@oxidian/protocol';
import { fileOfKey, joinTexts, layoutText, recordLinesOf, recordOf, setSegmentsText, singleLayout, textOf, Y, type Layout } from '@oxidian/notes';
import { rebaseLines } from '@oxidian/content';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import { Ahead, AHEAD_MS, AHEAD_ROUND_MS } from './ahead';
import type { Api } from './api';
import type { Connection } from './connection';
import type { Clock, LocalStore } from './ports';
import type { Progress } from './progress';

/** Changes that came from the server; everything else is ours and gets sent. */
export const REMOTE = Symbol('remote');

/**
 * Store key: the notes with edits made here that the server may not have yet (`[fileId, edit count]`), kept until
 * a welcome's count passes them. A note listed here may hold text on this disk and in its agreed text that the
 * server never got.
 */
export const EDITED_NOTES = 'edited-notes';
/** Store key: the highest edit count this device can have told the server (`NoteDocs.told`). */
export const TOLD_MARK = 'edit-mark-told';
/** The state vector of an empty document. */
const NOTHING_SEEN = Y.encodeStateVector(new Y.Doc());
/** Why an open note is let go of that is neither deleted nor hidden: another program may have put another file over it (`SyncEngine.mayTakeIn`). */
export const PUT_OVER = 'put-over';
/** The notes of `NoteDocs.turned`, in the store. */
const TURNED_DOWN = 'turned-down';
/** The notes of `NoteDocs.onlyHere`, in the store. */
const ONLY_HERE = 'only-here';
/** Why an open note is let go of that was deleted elsewhere: it goes, or stays with what was written here, and the engine says which (`stays`, `file-removed`). */
export const DELETED_THERE = 'deleted-there';
/** What a segment's document is stored under, before the segment's own key. */
const DOC = 'doc:';
/** The note a key in the store is of; null for the edit count and the edited-notes list, which are of all of them. */
const noteOf = (key: string) => (key.startsWith(DOC) ? fileOfKey(key.slice(DOC.length)) : null);
/** How soon a write the store refused is tried again, and how long that wait may grow. */
const [FIRST_RETRY_MS, LAST_RETRY_MS] = [1000, 60_000];
/** How many times in a row a note that is started over is opened again at once (`NoteDocs.openAgain`), and the longest wait after that. */
const [OPENINGS_AT_ONCE, LONGEST_OPENING_WAIT_MS] = [5, 60_000];
/** Started over this long after its last opening went out, a note is in no such row. */
const OPENINGS_APART_MS = 10_000;

export interface LiveNote {
	fileId: string;
	/** The first segment as it is now (a note in one segment: the whole note). */
	readonly doc: Y.Doc;
	readonly text: Y.Text;
	/** Every segment's text, in order, as the layout is now. */
	segments(): Y.Text[];
	/** The segments' keys, in the same order. */
	keys(): string[];
	/**
	 * Whether every segment's document is here. Not while the note is being started again from the server
	 * (`reset`): `segments()` would then fail, and `onLayout` follows once it's whole again.
	 */
	ready?(): boolean;
	/** Called after the note's segments changed (split or joined): an editor binds again. */
	onLayout(fn: () => void): void;
	awareness: Awareness;
	level: 'read' | 'edit';
	/**
	 * Whether the server has answered this opening (since the last reconnect): until then `level` is a default
	 * ('edit'), not the server's word.
	 */
	readonly answered?: boolean;
	/**
	 * Called when the server closes the note for this device (it became hidden, or was deleted and may stay here: `DELETED_THERE`), and when
	 * another file may have been put over its own (`PUT_OVER`): then the note is still there, and is opened again once it's known what became
	 * of it.
	 * → KEY: a view that has the note on the screen always listens for this, from the moment it's bound: by that alone it's known here that what is in
	 *   the note is read (`NoteDocs.seen`). One that is still opening, or was let go of before any view was bound, isn't.
	 */
	onClosed(fn: (reason: string) => void): void;
	/**
	 * Called when `level` changes: the server's answer to opening can come after the note was bound (opened
	 * offline, or before the socket connected), or say otherwise after a reconnect.
	 */
	onLevel?(fn: () => void): void;
	/**
	 * The editor is done with the note it was bound to: the document is written over the file, where that holds a save of
	 * the editor's own. Anything else in it another program saved, and that is merged in. This opening's `onLayout`,
	 * `onClosed` and `onLevel` callbacks are dropped (as on `release`).
	 * `saved`: the text Obsidian last saved from the editor, or loaded into it, asked for as the file is written, since
	 * Obsidian's last save may land after the close. A save of the editor's own is known by it, and another program's is
	 * merged against it. Not known (undefined): anything but the text agreed before it opened, and the document's own as it
	 * closed, is another program's, and merged in as on `release`. Nothing that is in the file alone is ever written over.
	 * `own`: from an editor that can't say what was saved from it, whether a text is one it had. An older save of its own,
	 * merged in, would undo what others did since.
	 */
	close(saved?: () => string | undefined, own?: (text: string) => boolean): void;
	/**
	 * Lets the note go while its editor stays on it (it was opened, then not bound; or a bound editor was let go):
	 * the document is never written over the file, which may hold a save made meanwhile; it's merged in as any save.
	 * `base`: from a bound editor, the text Obsidian last saved from it, merged against instead of the text agreed
	 * before it opened (the document holds every change since, so an older save isn't taken for an edit).
	 * `own`: whether a text is one that Obsidian is just saving from it, over `base`. All of that is in the document.
	 */
	release(base?: string, own?: (text: string) => boolean): void;
}

/**
 * A file's presence alone (`NoteDocs.openPresence`): who else has it open and where they are, with no document,
 * so a file that isn't a note (a PDF) can have one. Nothing is read from or written to the file.
 */
export interface LivePresence {
	fileId: string;
	readonly awareness: Awareness;
	/** The server's word on this person's access to the file ('edit' until it answered). */
	readonly level: 'read' | 'edit';
	/** Whether the server answered (since the last reconnect): a server without presence alone (before the next server release) never does for a file that isn't a note. */
	readonly answered: boolean;
	/** Called each time the server answers (after every reconnect too), and when `level` changes. */
	onAnswer(fn: () => void): void;
	/** Called when the server closes it for this device (the file became hidden or was deleted). */
	onClosed(fn: (reason: string) => void): void;
	/** Done with it: this device's place is taken back from the others. */
	close(): void;
}

interface Live {
	/** Presence alone: no document is loaded, synced or written for it (`openPresence`). */
	presenceOnly?: true;
	/** Called on each answer to a presence's opening (`LivePresence.onAnswer`). */
	answered?: (() => void)[];
	awareness: Awareness;
	/** The awareness's own document: never a segment, so a reset or new layout can't destroy the awareness. */
	presence: Y.Doc;
	level: 'read' | 'edit';
	opened: boolean;
	closed: ((reason: string) => void)[];
	layoutChanged: (() => void)[];
	levelChanged: (() => void)[];
	refs: number;
	/** How many views have it on the screen (`LiveNote.onClosed`): some of `refs` may still be opening. */
	views: number;
	/** Resolves once the server said "opened" (with this person's level), or after a short wait offline. */
	ready: Promise<void>;
	settle: () => void;
}

/** A segment on the server: what this device lacks of it, and the server's state vector. */
interface SegmentState {
	update: Uint8Array;
	sv: Uint8Array;
}

/** All the server had of a note at some moment (`NoteDocs.bringAhead`). */
interface Brought {
	/** When it came. */
	at: number;
	layout: Layout;
	/** Each segment's whole state, by key. */
	states: Map<string, SegmentState>;
}

/** A write the store hasn't taken (`NoteDocs.owed`). */
interface Owed {
	/** What to write when it's tried again, the latest there is. */
	now: () => unknown;
	/** The store refused it, and whoever asks was told of its note (`unkept`); otherwise it only waits for the list. */
	told: boolean;
}

/**
 * Each note's Yjs document on this device: loaded from the offline copy, kept in step with the server over the
 * socket while open, and over HTTP otherwise.
 */
export class NoteDocs {
	private readonly docs = new Map<string, Y.Doc>();
	private readonly live = new Map<string, Live>();
	/** Notes (ids) that were on the screen since this start: their documents may have more than their files, and that was read, but for `notYetWritten`. */
	private readonly wasShown = new Set<string>();
	/**
	 * Segments that others' words came into while no view had their note on the screen, and aren't known to be in its file yet: the state vector from
	 * before that. Those of a note that is on the screen now are read by whoever has it there.
	 */
	private readonly notYetWritten = new Map<string, Uint8Array>();
	private readonly dirty = new Set<string>();
	private cancelFlush: (() => void) | null = null;
	/** The writes to the store, one after the other (`keep`). Never rejects: what the store refused is in `owed`. */
	private saving: Promise<void> = Promise.resolve();
	/** What the store refused (it's full, say), and documents that wait for the list (`write`), by key. In memory until they're in. */
	private readonly owed = new Map<string, Owed>();
	/** The store's last refusal. */
	private refusal: unknown = null;
	/** The notes `saved` threw for: once theirs is in, their files are written after all (`onRemoteChange`). */
	private readonly waiting = new Set<string>();
	private cancelRetry: (() => void) | null = null;
	private retryWait = FIRST_RETRY_MS;
	private flushing: Promise<void> | null = null;
	/** Live note edits this device has made, counted for the commit marker, and the last count the server was told. */
	private made = 0;
	private markSent = 0;
	private cancelMark: (() => void) | null = null;
	/** Each note's count at its last edit here, until the server's count passes it: those are synced again on connect. */
	private edited = new Map<string, number>();
	/** Each note's count as of which the server answered, over HTTP, that it has all that was written here (`isUnanswered`). */
	private readonly answered = new Map<string, number>();
	/** Each note's count as of which all that was written here went out: answered for, or into an open connection, for which there is no answer. */
	private readonly wentOut = new Map<string, number>();
	/**
	 * Each note's count that the last session left, where nothing says that those words stayed here: whether they went out then isn't known any more.
	 * → GOTCHA: also once a welcome has a lower count. That is told now and then only, so the server may have the words all the same.
	 */
	private readonly leftBefore = new Map<string, number>();
	/**
	 * Notes with words that the server turned down as it has no such note any more, until the log says what became of it.
	 * → KEY: apart from `edited`, whose count goes on. What is new here waits on the server for that count, and mustn't wait for these: a
	 *   file that another program has open can keep them for long.
	 */
	private readonly turned = new Set<string>();
	/**
	 * Notes that were written in without a connection, until that is sent: the server surely has none of it. What went into a connection that
	 * closed then may have arrived, and isn't among them.
	 */
	private readonly onlyHere = new Set<string>();
	/** Of those, the ones the last session left, each with its count then, until a welcome says what the server has. */
	private readonly unsure = new Map<string, number>();
	/** Notes that are here as the server gave them when they were started over (`reset`), with nothing written in them on this device since. */
	private readonly asGiven = new Set<string>();
	/**
	 * Notes with edits the server refused, until that's dealt with (`settled`), and those being started over: no mark goes out meanwhile. Each
	 * with how many refusals of it wait: the first one dealt with says nothing of the next.
	 */
	private readonly startingOver = new Map<string, number>();
	/**
	 * The highest count this device can have told the server, kept in the store by itself (`keepTold`).
	 * → KEY: never taken from the count of edits made. With an older copy of the device put back, a few more edits offline than the server
	 *   had counted since hid that it had counted more, and its count then took notes off the list that it never got.
	 */
	private told = 0;
	/**
	 * The last catch-up left notes unsent (no connection, or the server failed one). They wait for the next edit, pass or
	 * welcome: tried again at once they'd only fail again, and on a phone that costs battery.
	 */
	stalled = false;
	/** Called when the server refuses this device's changes to a note (it's read-only for this person). */
	refused: (fileId: string, code?: string) => void = () => {};
	/**
	 * Called when another agent's machine holds the folder of a note edited here (`detail`: its `Claim`). The edit stays in
	 * the document and isn't tried again until `retryParked`.
	 */
	claimed: (fileId: string, detail: unknown) => void = () => {};
	/** What the last catch-up (`flush`) couldn't send its notes for: the first failure's code. */
	private flushError: ErrorCode | null = null;
	/** Notes whose edits wait for a claimed folder to be free (see `claimed`). */
	private readonly parked = new Set<string>();
	/** Called with the level the server gave this person on a note it opened (every "opened", changed or not). */
	leveled: (fileId: string, level: 'read' | 'edit') => void = () => {};
	/** Whether the server takes one edit over several segments as one message (0.1.17+). */
	batches = false;
	/** Counts note bytes sent and received. */
	progress: Progress | null = null;
	/**
	 * Called when the store first refuses a note's changes (or, with no note, the list of notes with edits not sent
	 * yet), and with no error once everything it refused is in it.
	 */
	unkept: (fileId: string | null, error?: unknown) => void = () => {};
	/** Each note's segments, as this device last agreed with the server (a note not here: one segment). */
	private readonly layouts = new Map<string, Layout>();
	private readonly layoutChecks = new Map<string, () => void>();
	/**
	 * Each open note's edits not sent yet, sent together (one edit over a segment boundary: one message). The first
	 * edit after a quiet spell goes at once; later ones wait for the rest of `batchMs`, so a burst (a paste, a
	 * drag in a drawing) goes as a few messages, while typing still reaches everyone as it happens.
	 */
	private readonly outgoing = new Map<string, [string, Uint8Array][]>();
	private readonly lastSent = new Map<string, number>();
	private readonly sendTimers = new Map<string, () => void>();
	/** How long typing's edits are gathered before they go out (`LIMITS.liveBatchMs`). */
	batchMs: number = LIMITS.liveBatchMs;
	/** How often this device's cursor goes out at most (`LIMITS.awarenessMs`). */
	awarenessMs: number = LIMITS.awarenessMs;
	/**
	 * Called when unsent edits couldn't be moved onto a note's new segments (they clash with another device's, or the
	 * server keeps no copy to merge against): this device's text of the note, with them.
	 */
	layoutConflict: (fileId: string, text: string) => void = () => {};
	/** Each note's layout changes being taken, one at a time (`adoptLayout`). */
	private readonly adopting = new Map<string, Promise<unknown>>();
	/** Notes fetched before their turn, each for its next `sync` (`bringAhead`). */
	private readonly ahead = new Ahead<Brought>(LIMITS.aheadBytes, () => this.api.news);
	private cancelAhead: (() => void) | null = null;

	constructor(
		private readonly api: Api,
		private readonly store: LocalStore,
		private readonly conn: Connection,
		private readonly clock: Clock,
		private readonly onRemoteChange: (fileId: string) => void,
		private presence: { name: string; color: string }
	) {}

	/** Picks up the edit count saved last time (counts never go back, or a new file could skip its wait). */
	async load(): Promise<void> {
		this.stopped = false;
		this.hasCaughtUp = false;
		this.api.run = this.api.forAgent ? undefined : randomId(9);
		this.made = Math.max(this.made, (await this.store.get<number>('edit-mark')) ?? 0);
		for (const [id, n] of (await this.store.get<[string, number][]>(EDITED_NOTES)) ?? []) {
			this.made = Math.max(this.made, n);
			this.edited.set(id, n);
			// → KEY: to be sent until the server's count says it has them (`welcomed`). The first pass is often done before the
			//   socket is up, and with nothing in line it told the server over HTTP that it had every edit: the list was
			//   emptied, and what was written offline before the restart stayed on this device alone.
			this.dirty.add(id);
			this.unsure.set(id, n);
		}
		for (const id of (await this.store.get<string[]>(TURNED_DOWN)) ?? []) this.turned.add(id);
		for (const id of (await this.store.get<string[]>(ONLY_HERE)) ?? []) this.onlyHere.add(id);
		for (const [id, n] of this.edited) if (!this.turned.has(id)) this.leftBefore.set(id, n);
		// (A store from before this was kept has none: then it's what was made up to now, and what is made from here on is told apart.)
		const told = await this.store.get<number>(TOLD_MARK);
		this.told = Math.max(this.told, told ?? this.made);
		this.made = Math.max(this.made, this.told);
		if (told === undefined) this.keepTold();
		this.retrySoon();
	}

	/** For a commit: new files are held on the server until it has this device's edits up to this count. */
	get marker(): number {
		return this.made;
	}

	/**
	 * The marker for a new file's commit. When every edit has already been sent, the mark goes out first, on the
	 * socket, so the server usually has it before the commit and the file only waits the usual 30 seconds.
	 */
	markerForCommit(): number {
		this.markWanted = true;
		this.sendMark();
		return this.made;
	}

	/**
	 * A new attachment was just committed: the server holds it from other people until this device's next mark
	 * (so the embed a note gets a moment after a paste arrives first, and makes it private if the note is), so the
	 * mark goes out now, even with no edit since the last.
	 */
	markAfterCommit(): void {
		this.markWanted = true;
		this.markAgain = true;
		this.sendMark();
	}

	/** A mark is owed even if no edit was made since the last (see `markAfterCommit`). */
	private markAgain = false;
	/** A mark went into the socket since its welcome, whose count the welcome would have confirmed (`disconnected`). */
	private markOnSocket = false;

	/** What the folder held as this start began has gone up (`caughtUp`). */
	private hasCaughtUp = false;
	/** New files of this device may wait on the server for a mark once it has caught up: by its welcome, or as one went out before that. */
	private isMarkOwed = false;

	/** The engine has looked through the whole folder since this start began, and the server has what it found: marks say so from now on. */
	caughtUp(): void {
		this.hasCaughtUp = true;
		this.markOwed();
	}

	/**
	 * New files wait on the server for a mark that an earlier start of sync never sent, and there may be no edit to send one for.
	 * → KEY: not before the folder was looked through, as a note that shows such a file may have changed while nothing synced.
	 */
	private markOwed(): void {
		if (!this.isMarkOwed || !this.hasCaughtUp) return;
		this.isMarkOwed = false;
		this.markWanted = true;
		this.markAgain = true;
		this.scheduleMark();
	}

	/**
	 * The server's count from the welcome: the device's own count is never below it.
	 * @param owed - `welcome.owed`; an older server says none, and is sent no mark for it
	 */
	welcomed(mark: number, owed = false): void {
		// → GOTCHA: the server counted more than this device ever told it, by what it remembers: its own count started over (a
		//   folder put in its place) or wasn't written down. Its numbers then say nothing about the listed notes.
		const behind = mark > this.told;
		this.made = Math.max(this.made, mark);
		this.markSent = mark;
		this.markOnSocket = false;
		// Edits the server may not have (sent into a socket that closed, or never sent before the app quit) are
		// caught up over HTTP first; only then does the mark go out.
		for (const [id, n] of this.edited) {
			if (behind) {
				if (n <= mark) {
					this.edited.set(id, ++this.made);
					for (const known of [this.leftBefore, this.wentOut]) if (known.get(id) === n) known.set(id, this.made);
				}
			} else if (n <= mark) {
				this.edited.delete(id);
				// (Written in again since, it may be waiting for that. Nor does the count say anything of what was turned down.)
				if (this.unsure.get(id) === n && !this.turned.has(id)) this.sent(id);
				continue;
			}
			// (Refused already, it's about to be dealt with: sent again now, it would be refused and told of once more.)
			if (!this.live.get(id) && !this.startingOver.has(id)) this.dirty.add(id);
		}
		this.unsure.clear();
		this.saveEdited();
		this.tells(mark);
		if (this.dirty.size) this.scheduleFlush();
		this.scheduleMark();
		this.isMarkOwed = owed;
		this.markOwed();
	}

	/** The server is told this count, or said that it has it. */
	private tells(count: number): void {
		if (count <= this.told) return;
		this.told = count;
		this.keepTold();
	}

	/**
	 * Keeps the count told, in its turn: once a mark, never once an edit.
	 * → KEY: never while the store refuses the list of edited notes. Ahead of that list, the count would say of notes on the old one that the
	 *   server's own count is about them.
	 */
	private keepTold(): void {
		this.saving = this.saving
			.then(async () => {
				if (!this.owed.has(EDITED_NOTES)) await this.store.set(TOLD_MARK, this.told);
			})
			// RECOVER: with a lower count kept, the next start compares the listed notes once more, and nothing else.
			.catch(() => undefined);
	}

	private saveEdited(): void {
		this.keep(EDITED_NOTES, () => [...this.edited]);
	}

	/**
	 * @description Queues a write to the store. One it refuses is reported and tried again; the writes after it go on.
	 * @param now - what to write when its turn comes, the latest there is; undefined: nothing any more
	 */
	private keep(key: string, now: () => unknown): void {
		this.saving = this.saving
			.then(() => this.write(key, now))
			// REPORT: a bug in whoever was told of a refusal. It mustn't stop the writes after this one.
			.catch((e: unknown) => console.error('[Oxidian] Sync: telling that a note could not be kept failed.', e));
	}

	/** One write to the store, in its turn (see `keep`). */
	private async write(key: string, now: () => unknown): Promise<void> {
		// → KEY: a document with edits this device knows aren't sent never goes in before the list of such notes. That one
		//   refused, it's tried again first, and refused again, the document waits: Obsidian ending with the document in and the
		//   list not, the next start would take its edits for sent, and nobody would get them until the note is opened.
		// → GOTCHA: only such a document, and only behind the list. One that waits without need is behind its file, and as Obsidian
		//   ends, the next start reads what everyone has already in from the file as new: it's in the note twice, for everyone.
		// → NOTE: that it isn't sent isn't always known: not on a line that died unnoticed (up to 35 s), nor in the 50 ms in
		//   which typing is gathered. So the list is tried again before any document of a note on it, waiting or not.
		const list = this.owed.get(EDITED_NOTES);
		const fileId = noteOf(key);
		if (list && key.startsWith(DOC) && this.edited.has(fileId!)) {
			await this.write(EDITED_NOTES, list.now);
			if (this.owed.has(EDITED_NOTES) && (this.dirty.has(fileId!) || this.parked.has(fileId!))) return void this.owed.set(key, { now, told: !!this.owed.get(key)?.told });
		}
		try {
			const value = now();
			if (value !== undefined) await this.store.set(key, value);
		} catch (e) {
			const told = [...this.owed].some(([k, other]) => other.told && noteOf(k) === fileId);
			this.owed.set(key, { now, told: true });
			this.refusal = e;
			this.retrySoon();
			if (!told) this.unkept(fileId, e);
			return;
		}

		if (!this.owed.delete(key)) return;
		if (key === EDITED_NOTES) this.keepWaiting();
		for (const id of this.waiting) if (!this.stopped && !this.owedOf(id).length && this.waiting.delete(id)) this.onRemoteChange(id);
		if (this.owed.size) return;
		this.retryWait = FIRST_RETRY_MS;
		this.unkept(null);
	}

	/** Keeps the documents that wait for the list (`write`), of one note or of all: they needn't wait for the next try. */
	private keepWaiting(fileId?: string): void {
		for (const [key, { now, told }] of this.owed) {
			if (told || (fileId && noteOf(key) !== fileId)) continue;
			// (In by its turn, there's nothing left to write.)
			this.keep(key, () => (this.owed.has(key) ? now() : undefined));
		}
	}

	/** The server has all of a note's edits. Its document waits for the list no more: it'd be behind its file (`write`). */
	private sent(fileId: string): void {
		this.allWentOut(fileId);
		this.setOnlyHere(fileId, false);
		if (this.dirty.delete(fileId)) this.keepWaiting(fileId);
	}

	private allWentOut(fileId: string): void {
		const made = this.edited.get(fileId);
		if (made !== undefined) this.wentOut.set(fileId, made);
	}

	/** What isn't in the store yet of a note's documents (none: of every note's), and of the two lists. */
	private owedOf(fileId?: string): [string, Owed][] {
		return [...this.owed].filter(([key]) => !fileId || (noteOf(key) ?? fileId) === fileId);
	}

	/** Tries what the store refused again in a while: after a second, then after twice as long each time, up to a minute. */
	private retrySoon(): void {
		if (this.stopped || this.cancelRetry || !this.owed.size) return;
		this.cancelRetry = this.clock.after(this.retryWait, () => {
			this.cancelRetry = null;
			this.retryWait = Math.min(this.retryWait * 2, LAST_RETRY_MS);
			for (const [key, { now }] of [...this.owed]) this.keep(key, now);
		});
	}

	/** The notes whose changes the store refuses now, and why. */
	get refusedNotes(): { fileIds: string[]; why: unknown } {
		return { fileIds: [...new Set([...this.owed.keys()].flatMap((key) => noteOf(key) ?? []))], why: this.refusal };
	}

	/** One segment's document (a note in one segment: keyed by its file id). */
	async doc(key: string): Promise<Y.Doc> {
		const hit = this.docs.get(key);
		if (hit) return hit;
		const saved = await this.store.get<Uint8Array>(`doc:${key}`);
		const again = this.docs.get(key);
		if (again) return again;
		const doc = new Y.Doc();
		if (saved) Y.applyUpdate(doc, saved, REMOTE);
		this.adopt(key, doc);
		return doc;
	}

	async layoutOf(fileId: string): Promise<Layout> {
		const hit = this.layouts.get(fileId);
		if (hit) return hit;
		const saved = await this.store.get<Layout>(`layout:${fileId}`);
		const layout = this.layouts.get(fileId) ?? saved ?? singleLayout(fileId);
		this.layouts.set(fileId, layout);
		return layout;
	}

	async setLayout(fileId: string, layout: Layout): Promise<void> {
		this.layouts.set(fileId, layout);
		await this.store.set(`layout:${fileId}`, layout);
	}

	/**
	 * @description Whether this device holds any of a note's Yjs state, loaded or saved. A note it has a record of but
	 *   never synced (its file list was imported from the setup program, or kept through a folder reset) has none,
	 *   and `texts` would read it as an EMPTY document. Loads nothing and saves nothing.
	 */
	async hasState(fileId: string): Promise<boolean> {
		for (const key of (await this.layoutOf(fileId)).keys) {
			const loaded = this.docs.get(key);
			if (loaded ? loaded.store.clients.size > 0 : hasContent((await this.store.get<Uint8Array>(`doc:${key}`)) ?? NO_UPDATE)) return true;
		}
		return false;
	}

	/** A note's file has this text now: what came from others is there too, unless more did meanwhile. */
	async written(fileId: string, text: string): Promise<void> {
		const { keys } = await this.layoutOf(fileId);
		if (keys.some((key) => this.notYetWritten.has(key)) && (await this.text(fileId)) === text) this.forgetNotYetWritten(fileId);
	}

	/** Whether a note is on the screen. */
	private isShown(fileId: string): boolean {
		return !!this.live.get(fileId)?.views;
	}

	private forgetNotYetWritten(fileId: string): void {
		for (const key of this.notYetWritten.keys()) if (fileOfKey(key) === fileId) this.notYetWritten.delete(key);
	}

	/**
	 * @description What of a note was seen on this device: for its delete, which the server refuses while there is text in it beyond that
	 *   (`CommitOp`'s `has`). Undefined: its text was never here, a stand-in's or that of a note known from a list.
	 * → KEY: not simply what its document has. Words of others may come into that after the file went and before its delete is sent: no file ever
	 *   had them, nor was any view there to show them. So it's the document as it was before those (`notYetWritten`), unless its text is what the
	 *   file had last.
	 * → NOTE: where that isn't known (Oxidian ended in between), nothing counts as seen, and the note comes back, once.
	 * @param had - whether a text is the one that the file had last
	 */
	async seen(fileId: string, had: (text: string) => boolean | Promise<boolean>): Promise<NoteHas | undefined> {
		if (!(await this.hasState(fileId))) return undefined;
		const { keys } = await this.layoutOf(fileId);
		const docs = await Promise.all(keys.map((key) => this.doc(key)));
		// (All of it as it is in one moment: more may come while the text is looked at.)
		const [text, all] = [joinTexts(docs.map((doc) => textOf(doc))), docs.map((doc) => Y.encodeStateVector(doc))];
		const before = keys.map((key) => this.notYetWritten.get(key));
		const isKnown = this.wasShown.has(fileId) || before.some((sv) => sv);
		if (await had(text)) return Object.fromEntries(keys.map((key, i) => [key, toBase64(all[i])]));
		return isKnown ? Object.fromEntries(keys.map((key, i) => [key, toBase64(before[i] ?? all[i])])) : {};
	}

	/** A note's segments, in order. */
	async texts(fileId: string): Promise<Y.Text[]> {
		const layout = await this.layoutOf(fileId);
		return Promise.all(layout.keys.map(async (k) => textOf(await this.doc(k))));
	}

	/** Takes over a segment's document made before the note had an id (a new note). */
	adopt(key: string, doc: Y.Doc): void {
		const fileId = fileOfKey(key);
		this.docs.set(key, doc);
		doc.on('update', (update: Uint8Array, origin: unknown, _: Y.Doc, { beforeState }: Y.Transaction) => {
			if (origin === REMOTE) {
				if (!this.isShown(fileId) && !this.notYetWritten.has(key)) this.notYetWritten.set(key, Y.encodeStateVector(beforeState));
				this.save(key, doc);
				this.onRemoteChange(fileId);
				return;
			}
			this.made++;
			const made = this.made;
			this.edited.set(fileId, made);
			this.asGiven.delete(fileId);
			// → KEY: listed before the document is kept. Ended in between the other way round, the next start found the edit in
			//   the document and in the file, and on no list: it was taken for sent.
			this.saveEdited();
			if (!this.conn.connected) this.setOnlyHere(fileId, true);
			this.keep('edit-mark', () => this.made);
			this.save(key, doc);
			this.scheduleMark();
			this.checkLayoutSoon(fileId);
			const live = this.live.get(fileId);
			if (live?.opened) {
				this.queueOut(fileId, key, update);
				return;
			}
			this.dirty.add(fileId);
			this.scheduleFlush();
		});
		this.save(key, doc);
	}

	private queueOut(fileId: string, key: string, update: Uint8Array): void {
		// Stopped: the edit is in the document and listed as not sent; the next start's catch-up sends it.
		if (this.stopped) {
			this.dirty.add(fileId);
			return;
		}
		const queue = this.outgoing.get(fileId);
		if (queue) {
			queue.push([key, update]);
			return;
		}
		this.outgoing.set(fileId, [[key, update]]);
		const wait = (this.lastSent.get(fileId) ?? -Infinity) + this.batchMs - this.clock.now();
		if (wait <= 0) queueMicrotask(() => this.sendOutgoing(fileId));
		else
			this.sendTimers.set(
				fileId,
				this.clock.after(wait, () => {
					this.sendTimers.delete(fileId);
					this.sendOutgoing(fileId);
				})
			);
	}

	/** Sends a note's gathered edits now (when it closes, say), rather than at the end of its second. */
	private sendNow(fileId: string): void {
		this.sendTimers.get(fileId)?.();
		this.sendTimers.delete(fileId);
		this.sendOutgoing(fileId);
	}

	/** Sends a note's gathered edits as one message (each segment's updates merged). */
	private sendOutgoing(fileId: string): void {
		const queue = this.outgoing.get(fileId);
		this.outgoing.delete(fileId);
		if (!queue?.length) return;
		this.lastSent.set(fileId, this.clock.now());
		// The commit marker waits for these (see `sendMark`).
		if (this.made > this.markSent) this.scheduleMark();
		const byKey = new Map<string, Uint8Array[]>();
		for (const [k, u] of queue) byKey.set(k, [...(byKey.get(k) ?? []), u]);
		const parts = [...byKey].map(([k, us]) => [k, us.length === 1 ? us[0] : Y.mergeUpdates(us)] as const);
		const frame =
			parts.length === 1 || !this.batches
				? encodeFrame({ type: FRAME.update, file: parts[0][0], payload: parts[0][1] })
				: encodeFrame({ type: FRAME.updates, file: fileId, payload: encodeUpdates(parts) });
		if (this.live.get(fileId)?.opened) {
			// An older server: one frame per segment, as it reads them.
			const frames = parts.length > 1 && !this.batches ? parts.map(([k, u]) => encodeFrame({ type: FRAME.update, file: k, payload: u })) : [frame];
			if (frames.every((f) => this.conn.send(f))) {
				this.allWentOut(fileId);
				if (this.progress) for (const f of frames) this.progress.uploaded.bytes += f.length;
				return;
			}
		}
		// Not sent: the next catch-up sends what the server lacks, segment by segment.
		this.dirty.add(fileId);
		this.scheduleFlush();
	}

	/**
	 * @description Resolves once the note's documents, the edit count and the edited-notes list are in the store. What it
	 *   refused of them before is tried again first.
	 * @param fileId - none: every note's
	 * @throws what the store said when it refuses them: nothing may count on those words being kept here
	 */
	async saved(fileId?: string): Promise<void> {
		await this.saving;
		const refused = this.owedOf(fileId);
		if (!refused.length) return;
		for (const [key, { now }] of refused) this.keep(key, now);
		await this.saving;
		if (!this.owedOf(fileId).length) return;
		if (fileId) this.waiting.add(fileId);
		throw this.refusal;
	}

	/** A note's whole text, its segments joined. */
	async text(fileId: string): Promise<string> {
		return joinTexts(await this.texts(fileId));
	}

	/**
	 * @description Fetches notes that this device has nothing of yet before their turn, many with one request: the next `sync` of each finds
	 *   it here then, once. What doesn't come this way `sync` fetches by itself, so nothing that fails here is told of: it meets it again.
	 * → KEY: what is here is a little older than what `sync` would get, and never taken for more than that. Whatever happened to the note
	 *   since (edited, split, moved, deleted, closed to this person) the log tells of after the place this device has read up to, as for a
	 *   note that was fetched by itself just before. With the log read again, none of it is here any more (`Ahead`).
	 * @param files - in the order they are about to be fetched. Left out: notes this device has something of, ones with much in them (each
	 *   is to be fetched by itself), and all from `putOff` on
	 * @param most - bytes, at most `LIMITS.aheadBytes`: over a slow line fewer
	 * @returns those that have more in them than there was room for; and the first note that has to be asked for again, if not all fitted in. (Only
	 *   the server knows how much a note has: the `size` in its list is 0 for every note.)
	 */
	async bringAhead(files: readonly FileMeta[], most: number = LIMITS.aheadBytes): Promise<{ large: string[]; putOff?: string }> {
		const tooLarge: string[] = [];
		let came = 0;
		const began = this.clock.now();
		// → KEY: not once it's through. The timer from the time before would go off meanwhile, and all that comes would be let go of unread. What is
		//   left from then is known to be too old by itself (`takeAhead`).
		this.cancelAhead?.();
		try {
			let ids: string[] = [];
			for (const { kind, deleted, fileId } of files) if (kind === 'note' && !deleted && !this.isHere(fileId) && (await this.isNew(fileId))) ids.push(fileId);
			while (ids.length && this.ahead.isWorthAsking && !this.stopped) {
				const { round } = this.ahead;
				const asked = ids.slice(0, LIMITS.noteStatesBatch);
				const { notes, large, later } = await this.api.noteStates(asked, most - came);
				tooLarge.push(...large);
				for (const note of notes) {
					const brought = broughtOf(note, this.clock.now());
					const bytes = [...brought.states.values()].reduce((n, { update, sv }) => n + update.length + sv.length, 0);
					came += bytes;
					if (came > LIMITS.aheadBytes || !this.ahead.put(round, note.fileId, brought, bytes)) return { large: tooLarge };
				}
				// (Only now: a page that something on the way answers with has nothing of all this in it.)
				this.ahead.answered();
				ids = [...later, ...ids.slice(asked.length)];
				// (Not again with what little room is left: a note that has more than that would count as a large one. Nor where nothing came: the
				// first ones are large, and wait for no more answers of that kind. Nor over a line that has become slow: the first would be too old by then.)
				if (ids.length && (!notes.length || most - came < LIMITS.noteStatesBytes || this.clock.now() - began > AHEAD_ROUND_MS)) return { large: tooLarge, putOff: ids[0] };
			}
		} catch (e) {
			// RECOVER: see above.
			this.ahead.failed(e);
		} finally {
			this.cancelAhead?.();
			this.cancelAhead = this.stopped ? null : this.clock.after(AHEAD_MS, () => this.forgetAhead());
		}
		return { large: tooLarge };
	}

	/** Whether a note is here already (`bringAhead`), and not too old, for its next `sync`. */
	isHere(fileId: string): boolean {
		const brought = this.ahead.get(fileId);
		return !!brought && this.clock.now() - brought.at <= AHEAD_MS;
	}

	/** Lets go of what `bringAhead` fetched and nobody took. */
	forgetAhead(): void {
		this.cancelAhead?.();
		this.cancelAhead = null;
		this.ahead.clear();
	}

	/** Whether this device has nothing of a note: neither its text, nor an editor on it, nor words the server may lack. */
	private async isNew(fileId: string): Promise<boolean> {
		return !this.isInUse(fileId) && !(await this.hasState(fileId));
	}

	/** Whether an editor is on a note, or words of it are here that the server may lack. */
	private isInUse(fileId: string): boolean {
		return this.live.has(fileId) || this.isUnanswered(fileId) || this.notSent(fileId);
	}

	/**
	 * What was brought of a note, if it may still be used. It is let go of in any case.
	 * → KEY: at once where something is written in it here: let go of just then (`drop`), that goes up only with a catch-up that has its documents.
	 */
	private takeAhead(fileId: string): Promise<Brought | undefined> | undefined {
		const brought = this.ahead.get(fileId);
		if (!brought) return undefined;
		const isFresh = this.isHere(fileId);
		this.ahead.drop(fileId);
		if (!isFresh || this.isInUse(fileId)) return undefined;
		return this.hasState(fileId).then((has) => (has ? undefined : brought));
	}

	/** What the server has of a segment and `doc` doesn't: as it was brought, or asked for now. */
	private async stateOf(key: string, doc: Y.Doc, brought?: Brought): Promise<SegmentState> {
		const state = brought?.states.get(key);
		if (state) return state;
		const { update, sv } = await this.api.noteState(key, toBase64(Y.encodeStateVector(doc)));
		return { update: fromBase64(update), sv: fromBase64(sv) };
	}

	/**
	 * Two-way catch-up over HTTP, segment by segment: take what the server has, send what it lacks. When the
	 * server's segments changed meanwhile, the new layout is taken first. Returns the bytes each way, and
	 * `changed`: whether the server's answer changed the note here (text added or removed that this device
	 * didn't have).
	 * → GOTCHA: the bytes received don't say that. The server answers with every deletion the note ever had, whatever
	 *   this device already holds, so any note once edited by a deletion "receives" bytes on every sync: its own
	 *   upload read back, a note only moved. Only the document's own update event tells a real change.
	 */
	async sync(fileId: string): Promise<{ received: number; sent: number; changed: boolean }> {
		const traffic = { received: 0, sent: 0, changed: false };
		// The new segments' state comes down here: received, and a change when the text here changed with it (a
		// note this device had only a record of gets all of its text this way when the server keeps it in
		// several segments; a split of a note already here changes nothing).
		const adopt = async (layout: Layout) => {
			const adopted = await this.adoptLayout(fileId, layout, brought);
			traffic.received += adopted.received;
			traffic.changed ||= adopted.changed;
		};
		const taken = this.takeAhead(fileId);
		let brought = taken && (await taken);
		/** Whether all of it was counted as its segments were taken. */
		let isCounted = false;
		// An edit made while the requests are out may have missed what went up: the note stays dirty then.
		const editedBefore = this.edited.get(fileId);
		const changed = (_update: Uint8Array, origin: unknown) => {
			if (origin === REMOTE) traffic.changed = true;
		};
		for (let attempt = 0; ; attempt++) {
			try {
				// (Known to have other segments than the one that any note has at first: the server needn't refuse that one.)
				if (brought && brought.layout.layout > (await this.layoutOf(fileId)).layout) {
					await adopt(brought.layout);
					isCounted = true;
				}
				for (const key of (await this.layoutOf(fileId)).keys) {
					const doc = await this.doc(key);
					const { update: theirs, sv } = await this.stateOf(key, doc, brought);
					// Yjs reports an update only for items or deletions the document didn't have.
					doc.on('update', changed);
					try {
						Y.applyUpdate(doc, theirs, REMOTE);
					} finally {
						doc.off('update', changed);
					}
					const ours = lacking(doc, theirs, sv);
					if (ours) await this.api.noteUpdate(key, toBase64(ours));
					if (hasContent(theirs) && !isCounted) traffic.received += theirs.length;
					if (ours) traffic.sent += ours.length;
				}
				break;
			} catch (e) {
				if (!(e instanceof SyncError && e.code === 'old-epoch') || attempt >= 3) throw e;
				// (From now on the server is asked.)
				brought = undefined;
				isCounted = false;
				await adopt(await this.api.noteLayout(fileId));
			}
		}
		if (editedBefore !== undefined) this.answered.set(fileId, editedBefore);
		this.setTurned(fileId, false);
		if (this.edited.get(fileId) === editedBefore) this.sent(fileId);
		else this.scheduleFlush();
		if (this.progress) {
			this.progress.downloaded.bytes += traffic.received;
			this.progress.uploaded.bytes += traffic.sent;
		}
		return traffic;
	}

	/*
		──────────────────────────────
		   Taking a new layout
		──────────────────────────────
		A layout change replaces runs of a note's segments with fresh documents made from their text: a split or join
		a device proposed, or the server's own rebuild (its split near the cap, a restore too large for one segment).
		Every Yjs item in a replaced segment is gone, so an edit of this device's that the server never got (sent into
		a socket the change refused, typed while offline, read in from disk while the network was down) can only
		reach the new segments as text, merged against what the server had of the replaced ones: the server keeps
		that copy (`noteRetired`), and it is the one exact base. Ours is that copy with this device's documents
		applied over it, which Yjs merges as it would have merged the edits live.

		→ KEY: not the agreed text (`text:<id>`). That is what this disk and the document last agreed on, and it moves
		  when a disk edit is read in, before the edit is sent: merged against it, an unsent edit of a closed note
		  read as nobody's and was dropped without a word; against an open note's agreed text (from its opening),
		  every edit since read as a clash and went to a conflict copy.
		→ KEY: everything is fetched before anything changes here, and from the last fetch to the swap nothing waits:
		  a failed request leaves the old layout to be taken again, and a keystroke can't land in a document between
		  being read and being destroyed.
		→ GOTCHA: a server that keeps no copies (it answers the request with a 404: an unknown route), or a copy
		  collected after about 30 days, leaves no base. Edits this device may still owe the server (`unsent`) then
		  go to a conflict copy whenever the texts differ: visible, where a guess could drop them.
	*/

	/**
	 * @description The note's segments changed on the server: the new ones are fetched and taken, and this device's
	 *   edits to the replaced ones that the server never got are moved onto them (see the section note). On a clash
	 *   with another device's change, the server's text stays and ours is handed to `layoutConflict`. It runs in this
	 *   note's turns (`inTurn`), so it never interleaves with another take or this device's own split landing, and
	 *   asking again for a change already waiting joins it.
	 * @param brought - what `bringAhead` had of the note, for a device that has nothing of it: its segments needn't be fetched
	 * @returns the bytes of the server's state received for the new segments, and whether the note's text here
	 *   changed with them (`sync`'s `changed`)
	 * @throws when a request fails: nothing changed here then, and the next catch-up or opening takes it again
	 */
	adoptLayout(fileId: string, layout: Layout, brought?: Brought): Promise<{ received: number; changed: boolean }> {
		// (An open note whose take keeps failing is announced the layout again on every refused frame.)
		const waiting = this.takes.get(fileId);
		if (waiting && sameLayout(waiting.layout, layout)) return waiting.turn;
		const turn = this.inTurn(fileId, () => this.takeLayout(fileId, layout, brought));
		this.takes.set(fileId, { layout, turn });
		const done = () => {
			if (this.takes.get(fileId)?.turn === turn) this.takes.delete(fileId);
		};
		turn.then(done, done);
		return turn;
	}

	/** Each note's latest asked-for layout change, while it waits or runs: an ask for the same layout joins it. */
	private readonly takes = new Map<string, { layout: Layout; turn: Promise<{ received: number; changed: boolean }> }>();

	/**
	 * @description Runs `work` after every earlier turn of this note's layout changes, whether those worked or not
	 *   (each caller hears its own turn's outcome). A change taken from the server (`takeLayout`) and this device's
	 *   own split or join landing (`landProposal`) are both turns, so neither ever reads documents the other is
	 *   swapping, and no edit is moved twice.
	 */
	private inTurn<T>(fileId: string, work: () => Promise<T>): Promise<T> {
		const turn = (this.adopting.get(fileId) ?? Promise.resolve()).then(work, work);
		this.adopting.set(fileId, turn);
		const done = () => {
			if (this.adopting.get(fileId) === turn) this.adopting.delete(fileId);
		};
		turn.then(done, done);
		return turn;
	}

	/** `adoptLayout`'s work, in one of the note's turns. */
	private async takeLayout(fileId: string, layout: Layout, brought?: Brought): Promise<{ received: number; changed: boolean }> {
		const old = await this.layoutOf(fileId);
		if (sameLayout(old, layout)) {
			this.reopenIfOwed(fileId);
			return { received: 0, changed: false };
		}
		// → GOTCHA: documents this device never had state for read as empty text, which is no edit of ours: merged
		//   as one, it would delete the whole note.
		const hadState = await this.hasState(fileId);
		const loaded = await Promise.all(old.keys.map((k) => this.doc(k)));
		const removed = old.keys.filter((k) => !layout.keys.includes(k));

		const copies = hadState ? await this.serverCopies(removed) : null;
		let received = 0;
		const made: [string, Y.Doc][] = [];
		for (const key of layout.keys) {
			if (old.keys.includes(key)) continue;
			const isNew = !this.docs.has(key);
			const doc = await this.doc(key);
			if (isNew) made.push([key, doc]);
			const { update: theirs } = await this.stateOf(key, doc, brought);
			Y.applyUpdate(doc, theirs, REMOTE);
			if (hasContent(theirs)) received += theirs.length;
		}

		// Moved meanwhile outside these turns (the note was dropped, say): this take is stale, and leaves nothing.
		if (this.layouts.get(fileId) !== old) {
			for (const copy of copies?.values() ?? []) copy.destroy();
			for (const [key, doc] of made) {
				doc.destroy();
				if (this.docs.get(key) !== doc) continue;
				this.docs.delete(key);
				await this.saving;
				await this.store.delete(`doc:${key}`);
			}
			return { received, changed: false };
		}

		// From here to the swap nothing waits (see the section note).
		const mine = old.keys.map((k, i) => this.docs.get(k) ?? loaded[i]);
		const oldText = joinTexts(mine.map((d) => textOf(d)));
		const texts = layout.keys.map((k) => textOf(this.docs.get(k)!));
		const theirs = joinTexts(texts);
		const edits = copies && editsOver(old.keys, layout.keys, (k) => textOf(this.docs.get(k)!).toString(), withOurs(copies, old.keys, mine));
		// (No copy to merge against: see the section note's GOTCHA.)
		const keepAside = hadState && !copies && oldText !== theirs && this.unsent(fileId);

		const stored = this.setLayout(fileId, layout);
		for (const key of removed) {
			this.docs.get(key)?.destroy();
			this.docs.delete(key);
		}
		// (Edits gathered for the socket that name a replaced segment are refused by the server, which then announces
		// the layout again: the opening that follows sends what it lacks of the new segments, these moved edits too.)
		if (edits) {
			const merged = rebaseLines(edits.base, edits.ours, theirs);
			if ('text' in merged) writeMoved(texts, merged.text);
			else this.layoutConflict(fileId, edits.ours);
		} else if (keepAside) this.layoutConflict(fileId, oldText);
		this.layoutSwapped(fileId);
		this.reopenIfOwed(fileId);

		await stored;
		await this.saving;
		for (const key of removed) await this.store.delete(`doc:${key}`);
		return { received, changed: theirs !== oldText };
	}

	/**
	 * Tells the note's openings its segments changed, right after the swap and before anything waits: an editor
	 * binds to the new documents at once. Told later, it went on typing into destroyed ones, and rebinding then reset
	 * the editor over that typing.
	 */
	private layoutSwapped(fileId: string): void {
		// (Which of the new ones has what isn't in the file yet isn't known: all of it counts as that.)
		if ([...this.notYetWritten.keys()].some((key) => fileOfKey(key) === fileId))
			for (const key of this.layouts.get(fileId)?.keys ?? []) if (!this.notYetWritten.has(key)) this.notYetWritten.set(key, NOTHING_SEEN);
		for (const fn of [...(this.live.get(fileId)?.layoutChanged ?? [])]) fn();
	}

	/** Notes whose new layout met on opening couldn't be taken: once it is, the note is opened again (`reopenIfOwed`). */
	private readonly reopen = new Set<string>();

	/** Opens a note live again once its layout is taken, if an opening's take of it failed (`reopen`). */
	private reopenIfOwed(fileId: string): void {
		if (this.reopen.delete(fileId) && this.live.has(fileId)) this.sendOpen(fileId);
	}

	/**
	 * @description What the server last had of each of a note's replaced segments, rebuilt here as a document of its
	 *   own (`serverCopy`), by key.
	 * @returns null when the server keeps no copy of one: any 404, whether it names the copy as collected
	 *   (`not-found`) or knows no such request at all (a server that keeps no copies; its answer may have no body)
	 * @throws when a request fails otherwise
	 */
	private async serverCopies(keys: string[]): Promise<Map<string, Y.Doc> | null> {
		const copies = new Map<string, Y.Doc>();
		try {
			for (const key of keys) copies.set(key, await this.serverCopy(key, await this.doc(key)));
		} catch (e) {
			for (const copy of copies.values()) copy.destroy();
			if (e instanceof SyncError && (e.code === 'not-found' || e.status === 404)) return null;
			throw e;
		}
		return copies;
	}

	/**
	 * @description What the server last had of one replaced segment, rebuilt: from this device's document and what it
	 *   lacks of the server's copy, when this device holds nothing the server didn't have (the usual case, one small
	 *   request); else the server's whole copy, since a deletion of ours the server never got leaves no text here to
	 *   rebuild that copy from.
	 * @param key - the replaced segment's key
	 * @param mine - this device's document of it
	 */
	private async serverCopy(key: string, mine: Y.Doc): Promise<Y.Doc> {
		const answer = await this.api.noteRetired(key, toBase64(Y.encodeStateVector(mine)));
		const missing = fromBase64(answer.update);
		const sv = fromBase64(answer.sv);
		const copy = new Y.Doc();
		if (!lacking(mine, missing, sv)) {
			Y.applyUpdate(copy, Y.encodeStateAsUpdate(mine));
			Y.applyUpdate(copy, missing);
			return copy;
		}
		const whole = await this.api.noteRetired(key, toBase64(Y.encodeStateVector(new Y.Doc())));
		Y.applyUpdate(copy, fromBase64(whole.update));
		return copy;
	}

	/**
	 * After an edit here: soon, whether a segment grew past twice the target (split) or shrank to little (join). A
	 * check that fails is reported unless the server is just out of reach or refused (`layoutCheckFailed`).
	 */
	private checkLayoutSoon(fileId: string): void {
		if (this.stopped || this.layoutChecks.has(fileId)) return;
		this.layoutChecks.set(
			fileId,
			this.clock.after(1000, () => {
				this.layoutChecks.delete(fileId);
				void this.checkLayout(fileId).catch((e: unknown) => this.layoutCheckFailed(fileId, e));
			})
		);
	}

	/**
	 * @description A layout check that threw. A sync error (offline, or the server refusing the catch-up first) is
	 *   RECOVERED: the next edit checks again, as it would anyway, and nothing is lost meanwhile (the note keeps its
	 *   segments, and the server splits one near the cap itself). Anything else is a bug: REPORTED with the note. No
	 *   notice either way: there is nothing for the person to do.
	 */
	private layoutCheckFailed(fileId: string, error: unknown): void {
		if (error instanceof SyncError) return;
		console.error(`[Oxidian] Sync: checking whether note ${fileId} needs its segments split or joined failed.`, error);
	}

	/**
	 * @description A new layout announced over the socket (or met on opening) that couldn't be taken: a request
	 *   failed, and nothing changed here. Reported once per failure (asks joined to one take share it), unless it is
	 *   expected (`expectedSyncError`); the note is caught up over HTTP soon, which meets the change again (`sync`,
	 *   on `old-epoch`) and takes it.
	 */
	private layoutFailed(fileId: string, error: unknown): void {
		if (!expectedSyncError(error) && !this.reported.has(error as object)) {
			if (typeof error === 'object' && error) this.reported.add(error);
			console.error(`[Oxidian] Sync: couldn't take note ${fileId}'s new segments; trying again.`, error);
		}
		this.dirty.add(fileId);
		this.scheduleFlush();
	}

	/** Failures already reported, so one shared by several callers is reported once. */
	private readonly reported = new WeakSet<object>();

	/**
	 * Proposes a layout change when a segment passed twice the target size (split at line starts) or shrank to
	 * an eighth of it next to a neighbour (joined). The server refuses it if any of those segments changed since
	 * (someone typed there); the next edit tries again from the newer text.
	 */
	async checkLayout(fileId: string): Promise<void> {
		const sizes = { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap };
		const layout = await this.layoutOf(fileId);
		const texts = await this.texts(fileId);
		let at = texts.findIndex((t) => t.length > sizes.splitAt);
		let count = 1;
		let pieces: string[] | null = null;
		if (at >= 0) pieces = layoutText(texts[at].toString(), sizes, at === 0);
		else if (texts.length > 1) {
			at = texts.findIndex((t, i) => t.length < sizes.target / 8 && i + 1 < texts.length && t.length + texts[i + 1].length < sizes.target);
			if (at >= 0) {
				count = 2;
				pieces = [texts[at].toString() + texts[at + 1].toString()];
			}
		}
		if (at < 0 || !pieces || (count === 1 && pieces.length < 2)) return;
		// What the server compares against must be what it has: this note's edits go first.
		await this.sync(fileId);
		const now = await this.layoutOf(fileId);
		if (now.layout !== layout.layout) return;
		const replace = now.keys.slice(at, at + count);
		const before = replace.map((k) => textOf(this.docs.get(k)!).toString()).join('');
		if (before !== pieces.join('')) return;
		const docs = pieces.map((p) => {
			const d = new Y.Doc();
			textOf(d).insert(0, p);
			return d;
		});
		let result: Layout;
		try {
			result = await this.api.proposeLayout(fileId, {
				base: now.layout,
				replace,
				svs: replace.map((k) => toBase64(Y.encodeStateVector(this.docs.get(k)!))),
				segments: docs.map((d) => toBase64(Y.encodeStateAsUpdate(d)))
			});
		} catch (e) {
			docs.forEach((d) => d.destroy());
			// Refused (someone typed in those segments meanwhile) or out of reach: the next edit proposes again.
			if (e instanceof SyncError) return;
			throw e;
		}
		await this.inTurn(fileId, () => this.landProposal(fileId, now, { result, at, replace, docs, before }));
	}

	/**
	 * @description This device's own split or join, answered (in one of the note's turns, `inTurn`): the documents it
	 *   sent become the new segments, and anything typed here meanwhile moves onto them. Unless the note's layout is no
	 *   longer the one proposed from: the server announces the change on the socket too, often before the answer, and
	 *   `takeLayout` has taken it then, typing included.
	 * @param base - the layout proposed from, as `layoutOf` held it
	 */
	private async landProposal(
		fileId: string,
		base: Layout,
		proposal: { result: Layout; at: number; replace: string[]; docs: Y.Doc[]; before: string }
	): Promise<void> {
		const { result, at, replace, docs, before } = proposal;
		if ((await this.layoutOf(fileId)) !== base) {
			docs.forEach((d) => d.destroy());
			return;
		}

		// From here to the swap nothing waits (as in `takeLayout`).
		const typed = replace.map((k) => textOf(this.docs.get(k)!).toString()).join('');
		result.keys.slice(at, at + docs.length).forEach((k, i) => this.adopt(k, docs[i]));
		const stored = this.setLayout(fileId, result);
		for (const k of replace) {
			this.docs.get(k)?.destroy();
			this.docs.delete(k);
		}
		// The new segments are exactly the documents sent.
		if (typed !== before) writeMoved(docs.map((d) => textOf(d)), typed);
		this.layoutSwapped(fileId);

		await stored;
		await this.saving;
		for (const k of replace) await this.store.delete(`doc:${k}`);
	}

	/** The name and colour this device's cursors carry. */
	get presenceNow(): { name: string; color: string } {
		return this.presence;
	}

	/** The person's name or cursor colour changed: everyone with one of their notes open sees it at once. */
	setPresence(presence: { name: string; color: string }): void {
		this.presence = presence;
		for (const live of this.live.values()) live.awareness.setLocalStateField('user', presence);
	}

	/**
	 * The app is going, with no time for anything but what is sent right now: every open file's last edits, and that this
	 * person isn't in it any more. Nobody else tells the others: they would show the cursor until they stop hearing of it,
	 * 30 seconds later.
	 * → NOTE: said without changing anything here. If the app stays after all, the next move of the cursor shows it again.
	 */
	goingAway(): void {
		for (const [fileId, { awareness, opened }] of this.live) {
			this.sendNow(fileId);
			if (opened) this.conn.send(encodeFrame({ type: FRAME.awareness, file: fileId, payload: encodeAwarenessUpdate(awareness, [awareness.clientID], new Map()) }));
		}
	}

	isLive(fileId: string): boolean {
		return !!this.live.get(fileId)?.opened;
	}

	async open(fileId: string): Promise<LiveNote> {
		await this.texts(fileId);
		let live = this.live.get(fileId);
		if (!live) live = this.startLive(fileId);
		live.refs++;
		this.waitNoMore(fileId);
		// The level (read-only or not) comes with "opened"; the editor shouldn't bind before it knows.
		if (this.conn.connected) await live.ready;
		const entry = live;
		let closed = false;
		const first = () => this.docs.get((this.layouts.get(fileId) ?? singleLayout(fileId)).keys[0])!;
		// This opening's callbacks: taken off the note when it ends, since another opening may keep the note live
		// (a pane bound again, after a split or a switch to Reading and back, would otherwise leave its old ones).
		// → GOTCHA: a callback can end its opening (an editor let go), so the lists are run over copies.
		const offs: (() => void)[] = [];
		const listen = <F>(list: F[], fn: F) => {
			list.push(fn);
			offs.push(() => {
				const at = list.indexOf(fn);
				if (at >= 0) list.splice(at, 1);
			});
		};
		let isShown = false;
		const show = () => {
			if (isShown || closed) return;
			isShown = true;
			entry.views++;
			this.wasShown.add(fileId);
			this.forgetNotYetWritten(fileId);
		};
		const end = () => {
			if (closed) return;
			closed = true;
			if (isShown) entry.views--;
			for (const off of offs) off();
			// Its last edits go before the server is told it closed, and before anything of the awareness, which the opening
			// that let go may change next while another opening of the note keeps it (`ViewBindings.unbind` in the plugin).
			this.sendNow(fileId);
			if (--entry.refs > 0) return;
			removeAwarenessStates(entry.awareness, [entry.awareness.clientID], 'close');
			entry.awareness.destroy();
			entry.presence.destroy();
			this.live.delete(fileId);
			this.forgetOpenings(fileId);
			this.conn.send(JSON.stringify({ t: 'close', file: fileId }));
			this.dirty.add(fileId);
			this.scheduleFlush();
		};
		return {
			fileId,
			get doc() {
				return first();
			},
			get text() {
				return textOf(first());
			},
			segments: () => (this.layouts.get(fileId) ?? singleLayout(fileId)).keys.map((k) => textOf(this.docs.get(k)!)),
			ready: () => (this.layouts.get(fileId) ?? singleLayout(fileId)).keys.every((k) => this.docs.has(k)),
			keys: () => (this.layouts.get(fileId) ?? singleLayout(fileId)).keys,
			onLayout: (fn) => listen(entry.layoutChanged, fn),
			awareness: entry.awareness,
			get level() {
				return entry.level;
			},
			get answered() {
				return entry.opened;
			},
			onClosed: (fn) => (show(), listen(entry.closed, fn)),
			onLevel: (fn) => listen(entry.levelChanged, fn),
			// Both end the live session alike; what happens to the file is the engine's (`SyncEngine.openNote`). Neither
			// says the person left the note (a tab switched to another note hasn't): that's `left`.
			close: end,
			release: end
		} as LiveNote;
	}

	/**
	 * A note's (or, `presenceOnly`, any file's) live entry: its awareness, sent at most every `awarenessMs`, and its
	 * opening sent to the server.
	 */
	private startLive(fileId: string, presenceOnly = false): Live {
		const presence = new Y.Doc();
		const awareness = new Awareness(presence);
		awareness.setLocalStateField('user', this.presence);
		// The cursor moves with every keystroke: it goes out at most every `awarenessMs` (the latest position),
		// so typing doesn't cost a message per key. Leaving goes at once.
		let lastAware = -Infinity;
		let awareTimer: (() => void) | null = null;
		// A change goes out after the current task, with the others made in it, as one frame: a pane letting go
		// clears its part and another pane of the note says it again, and the others must never see the gap.
		let queued: Set<number> | null = null;
		const sendAware = (ids: number[]) => {
			lastAware = this.clock.now();
			const payload = encodeAwarenessUpdate(awareness, ids);
			if (this.live.get(fileId)?.opened) this.conn.send(encodeFrame({ type: FRAME.awareness, file: fileId, payload }));
		};
		awareness.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
			if (origin === REMOTE) {
				// Someone new in the note (or back after a gap): they can't see us until we say where we are,
				// since the server keeps no cursors. Answered at once; they already know us after that, so
				// this never goes back and forth.
				if (added.some((id) => id !== awareness.clientID) && awareness.getLocalState() !== null) sendAware([awareness.clientID]);
				return;
			}
			const changed = [...added, ...updated, ...removed];
			// (Leaving goes at once: the note's entry is gone right after, and nothing could send it then.)
			if (removed.length) {
				awareTimer?.();
				awareTimer = null;
				sendAware(changed);
				return;
			}
			if (queued) {
				for (const id of changed) queued.add(id);
				return;
			}
			const wait = lastAware + this.awarenessMs - this.clock.now();
			if (wait <= 0) {
				awareTimer?.();
				awareTimer = null;
				queued = new Set(changed);
				queueMicrotask(() => {
					const ids = [...queued!];
					queued = null;
					sendAware(ids);
				});
				return;
			}
			awareTimer ??= this.clock.after(wait, () => {
				awareTimer = null;
				if (awareness.getLocalState() !== null) sendAware([awareness.clientID]);
			});
		});
		let settle = () => {};
		const ready = new Promise<void>((resolve) => (settle = resolve));
		const live: Live = { awareness, presence, level: 'edit', opened: false, closed: [], layoutChanged: [], levelChanged: [], refs: 0, views: 0, ready, settle, ...(presenceOnly ? { presenceOnly: true as const, answered: [] } : {}) };
		this.live.set(fileId, live);
		this.sendOpen(fileId);
		const cancel = this.clock.after(3000, settle);
		void ready.then(cancel);
		return live;
	}

	/**
	 * Opens a file's presence alone (see `LivePresence`): a PDF's pointers and what's in hand, with or without its
	 * companion note. Never loads, syncs or writes the file, so sync's hold on a note an editor has open
	 * (`ctx.held`) has nothing to do with it.
	 */
	openPresence(fileId: string): LivePresence {
		let live = this.live.get(fileId);
		if (live && !live.presenceOnly) throw new Error(`${fileId} is open as a note`);
		if (!live) live = this.startLive(fileId, true);
		live.refs++;
		const entry = live;
		let closed = false;
		const offs: (() => void)[] = [];
		const listen = <F>(list: F[], fn: F) => {
			list.push(fn);
			offs.push(() => {
				const at = list.indexOf(fn);
				if (at >= 0) list.splice(at, 1);
			});
		};
		return {
			fileId,
			awareness: entry.awareness,
			get level() {
				return entry.level;
			},
			get answered() {
				return entry.opened;
			},
			onAnswer: (fn) => listen(entry.answered!, fn),
			onClosed: (fn) => listen(entry.closed, fn),
			close: () => {
				if (closed) return;
				closed = true;
				for (const off of offs) off();
				if (--entry.refs > 0) return;
				removeAwarenessStates(entry.awareness, [entry.awareness.clientID], 'close');
				entry.awareness.destroy();
				entry.presence.destroy();
				this.live.delete(fileId);
				this.forgetOpenings(fileId);
				this.conn.send(JSON.stringify({ t: 'close', file: fileId }));
			}
		};
	}

	/** After reconnecting, every open note says so again and exchanges what was missed. */
	reopenAll(): void {
		for (const [fileId, live] of this.live) {
			live.opened = false;
			this.sendOpen(fileId);
		}
		for (const fileId of [...this.openings.keys()]) this.forgetOpenings(fileId);
	}

	/**
	 * @description The person left the note: the editor tab that showed it closed, and none here has it open. The
	 *   server ends a new note's typing hold on it (when none of the person's other devices has it open either).
	 *   Not said while this device has the note open. While edits of it wait to be caught up over HTTP (a note just
	 *   closed is caught up once, `end`), it's said once they're in, so it never overtakes them.
	 * @param fileId - the note
	 */
	left(fileId: string): void {
		if (this.live.has(fileId)) return;
		this.leaving.add(fileId);
		this.sayLeft();
	}

	/** Notes left whose edits are still to be caught up: `left` is said once they are (`sayLeft`). */
	private readonly leaving = new Set<string>();

	/** Says `left` for each note in `leaving` with nothing of it still to send; the rest wait for the next flush. */
	private sayLeft(): void {
		for (const fileId of [...this.leaving]) {
			if (this.live.has(fileId)) {
				this.leaving.delete(fileId);
				continue;
			}
			if (this.dirty.has(fileId) || this.outgoing.has(fileId)) {
				if (!this.stalled) this.scheduleFlush();
				continue;
			}
			this.leaving.delete(fileId);
			this.conn.send(JSON.stringify({ t: 'close', file: fileId, left: true }));
		}
	}

	disconnected(): void {
		for (const live of this.live.values()) live.opened = false;
		// A mark that went into this socket may never have arrived: one owed (a new attachment waits for it, see
		// `markAfterCommit`) goes again after the next welcome, edit or not.
		if (this.markOnSocket) {
			this.markWanted = true;
			this.markAgain = true;
			this.markOnSocket = false;
		}
		// What went into the socket may not have arrived: those notes catch up over HTTP before any mark. (Not one refused already, which is
		// dealt with first: it would be refused and told of again.)
		for (const [id, n] of this.edited) if (n > this.markSent && !this.startingOver.has(id)) this.dirty.add(id);
		if (this.dirty.size) this.scheduleFlush();
	}

	handle(msg: ServerMessage): void {
		if (msg.t === 'layout') {
			// An open note's new segments, over the socket: not counted as a download (`SyncProgress.pull` counts what
			// reads of the log bring, and a note open here follows the server live, outside them).
			const live = this.live.get(msg.file);
			void this.adoptLayout(msg.file, { layout: msg.layout, keys: msg.keys }).then(
				() => {
					if (!this.live.get(msg.file)) return;
					live!.opened = false;
					this.sendOpen(msg.file);
				},
				(e: unknown) => this.layoutFailed(msg.file, e)
			);
			return;
		}
		if (msg.t === 'opened') {
			const live = this.live.get(msg.file);
			if (!live) return;
			if (live.presenceOnly) {
				// No document to exchange: the level, and this device's place said again (the others may not have it).
				live.level = msg.level;
				live.opened = true;
				live.settle();
				const local = live.awareness.getLocalState();
				if (local) live.awareness.setLocalState(local);
				for (const fn of [...live.answered!]) fn();
				return;
			}
			const known = this.layouts.get(msg.file) ?? singleLayout(msg.file);
			const keys = msg.keys ?? [msg.file];
			if ((msg.layout ?? 0) !== known.layout || keys.join() !== known.keys.join()) {
				// Its segments changed while it was closed here: take the new layout, then open again.
				void this.adoptLayout(msg.file, { layout: msg.layout ?? 0, keys }).then(
					() => this.live.get(msg.file) && this.sendOpen(msg.file),
					(e: unknown) => {
						// The catch-up that takes it instead opens the note live again.
						this.reopen.add(msg.file);
						this.layoutFailed(msg.file, e);
					}
				);
				return;
			}
			// Whether what is said below leaves out something of ours: a catch-up that waits then still goes.
			let leftOut = false;
			const answer = (key: string, ours: Uint8Array) => {
				if (ours.length <= LIMITS.segmentTarget) return void this.conn.send(encodeFrame({ type: FRAME.update, file: key, payload: ours }));
				// (As much as could make a segment too large: over the socket that is refused, in a catch-up the server may take it.)
				leftOut = true;
				this.dirty.add(msg.file);
				this.scheduleFlush();
			};
			if (keys.length === 1 && keys[0] === msg.file) {
				const doc = this.docs.get(msg.file);
				if (!doc) return;
				const theirs = fromBase64(msg.update);
				Y.applyUpdate(doc, theirs, REMOTE);
				const ours = lacking(doc, theirs, fromBase64(msg.sv));
				if (ours) answer(msg.file, ours);
			} else {
				// What the server lacks, per segment; what we lack arrives as frames.
				for (const key of keys) {
					const doc = this.docs.get(key);
					const sv = msg.svs?.[key];
					if (!doc || !sv) continue;
					const ours = Y.encodeStateAsUpdate(doc, fromBase64(sv));
					if (!hasContent(ours)) continue;
					// The deletions the server has come after this, so these may all be old ones. From someone who may edit that
					// does no harm; from anyone else they'd be refused, over and over. One made here is known by the catch-up it
					// waits for, which compares.
					if (msg.level === 'read' && !Y.decodeUpdate(ours).structs.length) leftOut = true;
					else answer(key, ours);
				}
			}
			const levelWas = live.level;
			live.level = msg.level;
			live.opened = true;
			if (msg.level !== levelWas) {
				this.waitNoMore(msg.file);
				for (const fn of [...live.levelChanged]) fn();
			}
			this.leveled(msg.file, msg.level);
			live.settle();
			if (!leftOut) this.sent(msg.file);
			const local = live.awareness.getLocalState();
			if (local) live.awareness.setLocalState(local);
			this.scheduleMark();
		} else if (msg.t === 'closed') {
			const live = this.live.get(msg.file);
			if (!live) return;
			live.opened = false;
			// It may stay, with what was written here: the log tells of the delete too, and that settles it (`syncNoteRemote`).
			if (msg.reason === 'deleted' && !live.presenceOnly && this.isUnanswered(msg.file)) return;
			for (const fn of [...live.closed]) fn(msg.reason);
		} else if (msg.t === 'error' && msg.file && this.live.has(msg.file)) {
			// The server refused an edit to an open note. Edits it can never take (no edit access, too large) are
			// kept aside and the note goes back to the server's text; anything else is sent again by catching up.
			if (msg.code === 'forbidden' || msg.code === 'not-found' || msg.code === 'too-large') this.turnedDown(msg.file, msg.code);
			else if (msg.code !== 'old-epoch') {
				if (!this.api.forAgent && this.isWrittenIn(msg.file)) this.stillHere(msg.file);
				this.dirty.add(msg.file);
				this.scheduleFlush();
			}
		}
	}

	frame(frame: Frame): void {
		if (frame.type === FRAME.update) {
			if (this.progress) this.progress.downloaded.bytes += frame.payload.length;
			let doc = this.docs.get(frame.file);
			// A segment of an open note this device hasn't got yet (it arrives with "opened").
			if (!doc && this.live.has(fileOfKey(frame.file))) {
				doc = new Y.Doc();
				this.adopt(frame.file, doc);
			}
			if (doc) Y.applyUpdate(doc, frame.payload, REMOTE);
		} else {
			const live = this.live.get(fileOfKey(frame.file));
			if (live) applyAwarenessUpdate(live.awareness, frame.payload, REMOTE);
		}
	}

	/**
	 * @description Throws away this device's unsent changes to a note and starts again from the server's copy.
	 * → KEY: not before that copy is here whole. Until then the note keeps its changes, listed as unsent, and the next catch-up meets the
	 *   refusal again. Given up first, they were gone when the line dropped right after it.
	 * → NOTE: an agent's machine gives them up all the same: it has their text in a file at once (`SyncEngine.refusedNote`).
	 * → NOTE: typing goes out in bursts, and each one refused asks for this. The first time gives up all of them, and the others find
	 *   nothing written here since: the note stays as it is, and `keep` gets the text the server gave.
	 * @param keep - gets this device's text of the note before the server's (`theirs`) replaces it, and once more if it changed as the
	 *   first was being kept: nothing typed meanwhile is lost. The note stays as it is until that is done, and if it can't be.
	 *   None: nobody wants the text any more, the note was deleted here, and its changes are given up in any case
	 * @throws when the server's copy can't be had, or the text not be kept
	 */
	async reset(fileId: string, keep?: (text: string, theirs: string | null) => void | Promise<void>): Promise<void> {
		const stays = keep && !this.api.forAgent;
		if (keep && this.asGiven.has(fileId)) {
			const text = this.textHere(fileId);
			if (text !== null) await keep(text, text);
			if (this.live.get(fileId)?.opened === false) this.openAgain(fileId);
			return;
		}
		if (stays) this.stillHere(fileId);
		this.hold(fileId);
		try {
			// (In the note's turns, as whatever else swaps its documents.)
			await this.inTurn(fileId, async () => {
				const { layout, docs } = await this.serversOwn(fileId);
				const theirs = joinTexts(docs.map((doc) => textOf(doc)));
				let kept: string | null = null;
				for (let text = this.textHere(fileId); keep && text !== null && text !== kept; text = this.textHere(fileId)) {
					await keep(text, theirs);
					kept = text;
				}
				// From here on nothing waits, so an open editor never sees a note without its documents.
				// → KEY: the store has the new documents before the lists say that nothing here waits to be sent. Ended in between the other
				//   way round, the next start had the refused words in the note, and took them for sent.
				this.startFrom(fileId, layout, docs);
				this.giveUp(fileId);
			});
		} catch (e) {
			if (stays) {
				this.dirty.add(fileId);
				this.stalled = true;
				throw e;
			}
			const text = this.textHere(fileId);
			this.giveUp(fileId);
			if (keep && text !== null) await keep(text, null);
			for (const key of (await this.layoutOf(fileId)).keys) {
				this.docs.get(key)?.destroy();
				this.docs.delete(key);
				await this.saving;
				await this.store.delete(`doc:${key}`);
			}
			await this.sync(fileId);
		} finally {
			this.settled(fileId);
		}
		// Open in an editor: it binds to the fresh documents, and the note is opened again on them.
		const live = this.live.get(fileId);
		if (live) {
			live.opened = false;
			this.openAgain(fileId);
			for (const fn of [...live.layoutChanged]) fn();
		}
	}

	/**
	 * @description The server's copy of a note, in documents apart from this device's, with the segments it has by now. One answer that
	 *   fails is asked for again at once.
	 * @throws when a request fails twice: nothing changed here then
	 */
	private async serversOwn(fileId: string): Promise<{ layout: Layout; docs: Y.Doc[] }> {
		let layout = await this.layoutOf(fileId);
		const again = { moved: 3, failed: 1 };
		for (;;) {
			const docs = layout.keys.map(() => new Y.Doc());
			try {
				await Promise.all(
					docs.map(async (doc, i) => {
						const state = await this.api.noteState(layout.keys[i], toBase64(Y.encodeStateVector(doc)));
						Y.applyUpdate(doc, fromBase64(state.update), REMOTE);
					})
				);
				return { layout, docs };
			} catch (e) {
				for (const doc of docs) doc.destroy();
				const why = e instanceof SyncError && e.code === 'old-epoch' ? 'moved' : 'failed';
				if (!again[why]--) throw e;
				if (why === 'moved') layout = await this.api.noteLayout(fileId);
			}
		}
	}

	/** What was written in a note here is given up, or is kept elsewhere: the next start has nothing of it to try and to tell of again. */
	giveUp(fileId: string): void {
		// (First, for Obsidian may end between the lists: on this one alone, the note would count as having her words still.)
		this.setOnlyHere(fileId, false);
		if (this.edited.delete(fileId)) this.saveEdited();
		this.setTurned(fileId, false);
		this.dirty.delete(fileId);
		this.parked.delete(fileId);
		this.outgoing.delete(fileId);
		this.sendTimers.get(fileId)?.();
		this.sendTimers.delete(fileId);
	}

	/** A note's text as its documents have it, when all of them are loaded. */
	private textHere(fileId: string): string | null {
		const docs = (this.layouts.get(fileId) ?? singleLayout(fileId)).keys.map((key) => this.docs.get(key));
		return docs.every((doc) => doc !== undefined) ? joinTexts(docs.map((doc) => textOf(doc))) : null;
	}

	/** Puts `docs`, the server's copy with `layout`'s segments, in the place of this device's documents of a note, all at once. */
	private startFrom(fileId: string, layout: Layout, docs: Y.Doc[]): void {
		const old = this.layouts.get(fileId) ?? singleLayout(fileId);
		for (const key of old.keys) {
			this.docs.get(key)?.destroy();
			this.docs.delete(key);
		}
		layout.keys.forEach((key, i) => {
			this.docs.get(key)?.destroy();
			this.adopt(key, docs[i]);
		});
		this.asGiven.add(fileId);
		// (The server's words, of which no file here has any yet.)
		if (!this.isShown(fileId)) for (const key of layout.keys) this.notYetWritten.set(key, NOTHING_SEEN);
		if (sameLayout(old, layout)) return;

		this.layouts.set(fileId, layout);
		// (Another note, as the server sees it: its opening waits for nothing that came before.)
		this.forgetOpenings(fileId);
		// (Through the queue, behind the new segments' documents: refused by the store, it's reported and tried again there.)
		this.keep(`layout:${fileId}`, () => this.layouts.get(fileId));
		const removed = old.keys.filter((key) => !layout.keys.includes(key));
		this.saving = this.saving
			.then(async () => {
				for (const key of removed) await this.store.delete(DOC + key);
			})
			// RECOVER: a document that no layout names any more is never read.
			.catch(() => undefined);
	}

	/**
	 * The server never takes what was written in a note here.
	 * → KEY: of one it has no more, that is remembered until the log says what became of the note. Often this comes first, and forgotten
	 *   here, the words would go with the file.
	 */
	private turnedDown(fileId: string, code: ErrorCode): void {
		this.dirty.delete(fileId);
		if (!this.api.forAgent) {
			if (code === 'not-found' && this.edited.has(fileId)) this.setTurned(fileId, true);
			// (Dealing with it may wait for minutes, behind a large pass, and Obsidian may end before.)
			// → GOTCHA: `not-found` is also the answer for a note nothing was written in: one that was only read is caught up with as its tab closes.
			if (code === 'not-found' ? this.isOnlyHere(fileId) : !this.asGiven.has(fileId)) this.stillHere(fileId);
			this.hold(fileId);
		}
		this.refused(fileId, code);
	}

	private hold(fileId: string): void {
		this.startingOver.set(fileId, (this.startingOver.get(fileId) ?? 0) + 1);
	}

	/** One refusal of a note (`refused`) is dealt with. @param isLeft - it couldn't be: the next pass meets it again */
	settled(fileId: string, isLeft = false): void {
		if (isLeft && this.edited.has(fileId)) {
			this.dirty.add(fileId);
			// (Not at once: it would only fail again.)
			this.stalled = true;
		}
		const waiting = (this.startingOver.get(fileId) ?? 0) - 1;
		if (waiting > 0) this.startingOver.set(fileId, waiting);
		else this.startingOver.delete(fileId);
		this.scheduleMark();
	}

	/** Counts a note's edits anew: a mark may have gone out that covers what was refused, and the next start would take it for sent. */
	private stillHere(fileId: string): void {
		this.edited.set(fileId, ++this.made);
		this.saveEdited();
		this.keep('edit-mark', () => this.made);
		this.setOnlyHere(fileId, true);
	}

	private setTurned(fileId: string, is: boolean): void {
		this.list(TURNED_DOWN, this.turned, fileId, is);
	}

	private setOnlyHere(fileId: string, is: boolean): void {
		this.list(ONLY_HERE, this.onlyHere, fileId, is);
	}

	/** Puts a note on one of the lists that are kept, or takes it off. */
	private list(key: string, notes: Set<string>, fileId: string, is: boolean): void {
		if (notes.has(fileId) === is) return;
		if (is) notes.add(fileId);
		else notes.delete(fileId);
		this.keep(key, () => [...notes]);
	}

	/**
	 * Whether a note has words of this device's that the server surely hasn't got: they never went out, or were turned down.
	 * → NOTE: not those that went into an open connection, for which there is no answer: it nearly always has them (`isUnanswered`). Nor those
	 *   that the last session left (`leftBefore`), nor those it answered for and turned down afterwards: the note was taken from this person.
	 * → GOTCHA: not `notSent`. That's true of each note a tab has just let go of, also where nobody wrote in it.
	 */
	isOnlyHere(fileId: string): boolean {
		if (this.onlyHere.has(fileId)) return true;
		return this.isWrittenIn(fileId) && (this.turned.has(fileId) || this.edited.get(fileId)! > (this.wentOut.get(fileId) ?? 0));
	}

	/** Whether something was written in a note since this start that the server hasn't answered for. */
	private isWrittenIn(fileId: string): boolean {
		return (this.edited.get(fileId) ?? 0) > Math.max(this.answered.get(fileId) ?? 0, this.leftBefore.get(fileId) ?? 0);
	}

	/**
	 * @description Whether the server had everything this device holds of a note that was deleted there. Asked only where it hasn't answered
	 *   for all that was written here: this device can't tell by itself.
	 * → NOTE: an older server answers as if it hadn't. What is here goes to `.oxidian/unsaved/` then (`mayComeBack`).
	 * @throws SyncError when it gives no answer now
	 */
	async hadAll(fileId: string): Promise<boolean> {
		if (!this.isUnanswered(fileId)) return true;
		try {
			for (const key of (await this.layoutOf(fileId)).keys) await this.api.noteUpdate(key, toBase64(Y.encodeStateAsUpdate(await this.doc(key))));
			return true;
		} catch (e) {
			if (e instanceof SyncError && (e.code === 'not-found' || e.code === 'old-epoch' || e.code === 'too-large' || e.code === 'bad-request')) return false;
			throw e;
		}
	}

	/**
	 * Whether something written in a note here was never answered for by the server.
	 * → GOTCHA: not `unsent`. That takes a count that went into the socket for told: words typed into one that had died unnoticed went
	 *   nowhere, and neither did the count after them. The next welcome sets that right, but the log may be read before it. And it's true of
	 *   each note a tab has just let go of, though nobody wrote in it.
	 */
	isUnanswered(fileId: string): boolean {
		return this.turned.has(fileId) || (this.edited.get(fileId) ?? 0) > (this.answered.get(fileId) ?? 0);
	}

	/** Has every view that shows a note let go of it. (Over a copy: each takes itself off the list.) */
	letGo(fileId: string, reason: string): void {
		for (const fn of [...(this.live.get(fileId)?.closed ?? [])]) fn(reason);
	}

	/** Forgets a note entirely: it was deleted, or this person lost access. */
	async drop(fileId: string, reason: 'hidden' | 'deleted' = 'deleted'): Promise<void> {
		this.letGo(fileId, reason);
		this.ahead.drop(fileId);
		this.live.delete(fileId);
		this.forgetOpenings(fileId);
		const layout = await this.layoutOf(fileId);
		for (const key of layout.keys) {
			this.docs.get(key)?.destroy();
			this.docs.delete(key);
		}
		this.dirty.delete(fileId);
		this.parked.delete(fileId);
		this.layouts.delete(fileId);
		this.answered.delete(fileId);
		this.wentOut.delete(fileId);
		this.leftBefore.delete(fileId);
		this.setTurned(fileId, false);
		this.setOnlyHere(fileId, false);
		this.asGiven.delete(fileId);
		this.wasShown.delete(fileId);
		this.forgetNotYetWritten(fileId);
		if (this.edited.delete(fileId)) this.saveEdited();
		await this.saving;
		for (const key of layout.keys) await this.store.delete(`doc:${key}`);
		await this.store.delete(`layout:${fileId}`);
	}

	/** Sends every pending change that couldn't go over the socket (nothing once stopped: see `stop`). */
	async flush(): Promise<void> {
		if (this.stopped) return;
		if (this.flushing) return this.flushing;
		this.flushError = null;
		this.stalled = false;
		this.flushing = (async () => {
			for (const fileId of [...this.dirty]) {
				// (A welcome meanwhile may have said the server has it.)
				if (!this.dirty.has(fileId)) continue;
				try {
					await this.sync(fileId);
				} catch (e) {
					if (e instanceof SyncError && (e.code === 'forbidden' || e.code === 'not-found' || e.code === 'too-large')) {
						this.turnedDown(fileId, e.code);
						continue;
					}
					if (e instanceof SyncError && e.code === 'claimed') {
						this.dirty.delete(fileId);
						this.parked.add(fileId);
						this.claimed(fileId, e.detail);
						continue;
					}
					// Otherwise it stays dirty and is tried again on the next flush; reported unless that's expected.
					if (e instanceof SyncError) this.flushError ??= e.code;
					// (An agent's machine meets the server's request limit as a matter of course, and `flush` says so.)
					const limited = this.api.forAgent && e instanceof SyncError && e.code === 'rate-limited';
					if (!limited && !expectedSyncError(e)) console.error(`[Oxidian] Sync: catching up note ${fileId} failed; trying again.`, e);
					this.stalled = true;
					// (For the next start, which can't tell by the counts: should the note be closed to this person meanwhile, nobody has these words.)
					if (this.isOnlyHere(fileId)) this.setOnlyHere(fileId, true);
					// Out of reach, or past the server's limits: so are the others. (Or its request alone is cut off, every time:
					// the others go before it in the next round.)
					if (e instanceof SyncError && (e.code === 'network' || e.code === 'rate-limited')) {
						if (this.dirty.delete(fileId)) this.dirty.add(fileId);
						break;
					}
				}
			}
		})().finally(() => {
			this.flushing = null;
			this.scheduleMark();
			if (!this.stopped) this.sayLeft();
		});
		return this.flushing;
	}

	/** Edits parked by a claimed folder go with the next catch-up again. */
	retryParked(): void {
		for (const fileId of this.parked) this.dirty.add(fileId);
		this.parked.clear();
	}

	/**
	 * Whether edits of a note made here still wait to be sent (`unsent` counts sent ones too that the server hasn't counted). What the
	 * last session left waits until a welcome, though the server may have it.
	 */
	notSent(fileId: string): boolean {
		return this.dirty.has(fileId) || this.parked.has(fileId) || !!this.outgoing.get(fileId)?.length;
	}

	/** The notes with edits made here that the server hasn't confirmed (as `unsent` tells for one). */
	unsentNotes(): string[] {
		const known = new Set([...this.dirty, ...this.parked, ...this.outgoing.keys(), ...this.edited.keys()]);
		return [...known].filter((fileId) => this.unsent(fileId));
	}

	/**
	 * @description Has the server answer for every edit made here so far. An edit sent over the socket is never answered, so
	 *   a note open here is compared with the server's copy over HTTP; once nothing is left the count is told, answered too.
	 * @returns `left`: the notes whose edits the server hasn't confirmed; `error`: what the first of them failed on
	 */
	async confirm(): Promise<{ left: string[]; error?: ErrorCode }> {
		const made = this.made;
		await this.flush();
		await this.markingHttp;
		const left = new Set([...this.dirty, ...this.parked, ...this.startingOver.keys()]);
		let error: ErrorCode | undefined = this.flushError ?? undefined;
		for (const fileId of [...this.edited.keys()]) {
			if (!this.live.get(fileId) || left.has(fileId)) continue;
			this.sendNow(fileId);
			try {
				await this.sync(fileId);
			} catch (e) {
				if (!(e instanceof SyncError)) throw e;
				error ??= e.code;
				left.add(fileId);
			}
		}
		if (left.size || !this.edited.size) return { left: [...left], error };
		this.tells(made);
		try {
			await this.markOverHttp(made);
		} catch (e) {
			if (!(e instanceof SyncError)) throw e;
			return { left: [...this.edited.keys()], error: e.code };
		}
		this.markSent = Math.max(this.markSent, made);
		for (const [fileId, n] of this.edited) if (n <= made) this.edited.delete(fileId);
		this.saveEdited();
		return { left: [] };
	}

	async idle(): Promise<void> {
		await this.flush();
		// RECOVER: what the store refuses still was reported, and is tried again.
		await this.saved().catch(() => undefined);
		// Everything sent: say so now rather than after the short delay, so held new files start their wait.
		this.markWanted = true;
		this.sendMark();
	}

	pending(): boolean {
		return this.dirty.size > 0;
	}

	/**
	 * Set by `stop` until the next `load`: nothing is scheduled or sent. What wasn't sent stays in its document, dirty
	 * and listed as not sent (`EDITED_NOTES`), for the next start to send, or for a start over to keep as a copy.
	 */
	private stopped = false;

	/**
	 * @description Ends this session's sending: cancels every timer the notes armed (edits gathered for the socket,
	 *   the HTTP catch-up, the mark, layout checks) and waits for a catch-up, mark or store write already under way.
	 *   Call after the last `idle` of the session. `load` (the next start) undoes it.
	 *   → GOTCHA: a timer left armed outlives its engine. Before this, the catch-up an offline edit armed fired 300 ms
	 *     later in the stopped engine and sent the edit, while the next engine, having started over, kept the same
	 *     edit as a conflict copy: the edit twice, once in the note and once in its copy.
	 */
	async stop(): Promise<void> {
		this.stopped = true;
		this.forgetAhead();
		for (const cancel of [this.cancelFlush, this.cancelMark, this.cancelRetry, ...this.sendTimers.values(), ...this.layoutChecks.values()]) cancel?.();
		this.cancelFlush = null;
		this.cancelMark = null;
		this.cancelRetry = null;
		this.sendTimers.clear();
		this.layoutChecks.clear();
		for (const fileId of [...this.openings.keys()]) this.forgetOpenings(fileId);
		// Gathered for a socket that is gone: the next start's catch-up sends them.
		for (const fileId of this.outgoing.keys()) this.dirty.add(fileId);
		this.outgoing.clear();
		await this.flushing;
		await this.markingHttp;
		await this.saving;
	}

	/**
	 * Whether this note has edits the server hasn't taken yet: waiting to go over HTTP, gathered for the socket,
	 * or sent but not yet counted by the server.
	 */
	unsent(fileId: string): boolean {
		return this.notSent(fileId) || (this.edited.get(fileId) ?? 0) > this.markSent;
	}

	/**
	 * Tells the server every edit made so far has been sent, once that's true: nothing waits to go over HTTP, and
	 * every open note has had its catch-up after (re)connecting, so the edits travelled on this socket, ahead of it.
	 */
	private scheduleMark(): void {
		if (this.stopped) return;
		// Each mark is a write on the server: while typing, one every `markEveryMs`, unless a new file waits for it.
		const wait = this.markWanted ? 200 : Math.max(200, this.markAt + this.markEveryMs - this.clock.now());
		const due = this.clock.now() + wait;
		// → GOTCHA: one planned while nothing waited for it can be half a minute off. A file made right after typing in a note and
		//   closing it wants it as soon as the note is caught up, and stayed hidden from everyone else until that one's time.
		if (this.cancelMark && this.markDue <= due) return;
		this.cancelMark?.();
		this.markDue = due;
		this.cancelMark = this.clock.after(wait, () => {
			this.cancelMark = null;
			this.sendMark();
		});
	}

	/** When the planned mark goes out (`cancelMark`). */
	private markDue = 0;
	/** When the last mark went out, and whether a new file's commit waits for the next one. */
	private markAt = -Infinity;
	private markWanted = false;
	/** How often the mark goes out at most while typing (`LIMITS.markEveryMs`). */
	markEveryMs: number = LIMITS.markEveryMs;

	private sendMark(): void {
		if (this.stopped) return;
		// A new file waits for the mark: gathered edits go now rather than at the end of their second.
		if (this.markWanted && this.made > this.markSent) for (const fileId of [...this.outgoing.keys()]) this.sendNow(fileId);
		if ((this.made <= this.markSent && !this.markAgain) || this.dirty.size || this.parked.size || this.startingOver.size || this.flushing || this.outgoing.size) return;
		if (!this.markWanted && this.clock.now() - this.markAt < this.markEveryMs) {
			this.scheduleMark();
			return;
		}
		if (!this.conn.connected) {
			// No socket: every edit went over HTTP and was answered (or was marked to, on disconnecting).
			const n = this.made;
			if (this.markingHttp) return;
			const { markWanted: wanted, markAgain: again } = this;
			this.markAt = this.clock.now();
			this.markWanted = false;
			this.markAgain = false;
			this.tells(n);
			this.markingHttp = this.markOverHttp(n)
				.then(() => {
					this.markSent = Math.max(this.markSent, n);
					// The server has every edit up to here: those notes have nothing left to send.
					for (const [id, made] of this.edited) if (made <= n) this.edited.delete(id);
					this.saveEdited();
				})
				.catch((e: unknown) => {
					// Still owed: a new attachment waits on the server for this mark (`markAfterCommit`), so the next
					// chance (a reconnect, a catch-up, the engine's next pass) sends it, edit or not.
					this.markWanted ||= wanted;
					this.markAgain ||= again;
					this.markFailed(e);
				})
				.finally(() => (this.markingHttp = null));
			return;
		}
		// (A presence alone carries no edits, and an older server never answers one: it holds up no mark. Nor does a note whose opening
		// waits: it was just started over from the server's copy, and what is written in it since goes over HTTP.)
		for (const [fileId, live] of this.live) if (!live.opened && !live.presenceOnly && !this.openings.get(fileId)?.cancel) return;
		if (this.conn.send(JSON.stringify({ t: 'mark', n: this.made, run: this.api.run, caughtUp: this.hasCaughtUp || undefined }))) {
			this.markOnSocket = true;
			this.markSent = this.made;
			this.tells(this.made);
			this.markAt = this.clock.now();
			this.markWanted = false;
			this.markAgain = false;
		}
	}

	private markingHttp: Promise<unknown> | null = null;

	/** With no socket no welcome says whether files wait: a mark from before this device has caught up is followed by one more. */
	private async markOverHttp(n: number): Promise<void> {
		this.isMarkOwed ||= !this.hasCaughtUp;
		await this.api.mark(n, this.hasCaughtUp || undefined);
	}

	/**
	 * @description A mark over HTTP that threw. A sync error (offline, refused) is RECOVERED: the count stays unsent,
	 *   and the next mark (after the next edit, catch-up or idle) says it again. Anything else is a bug: REPORTED.
	 */
	private markFailed(error: unknown): void {
		if (error instanceof SyncError) return;
		console.error('[Oxidian] Sync: telling the server which edits it has failed.', error);
	}

	/**
	 * Each note's openings after it was started over (`openAgain`): how many close after one another, when the last one went out, and, while
	 * the next one waits, what cancels it.
	 */
	private readonly openings = new Map<string, { n: number; at: number; cancel?: () => void }>();

	/**
	 * @description Opens a note that is open here once more, as it was started over from the server's copy (`reset`). At once, as a rule.
	 *   But that opening can be refused too, or what is written in the note right after it, as fast as the server answers: after a few in a
	 *   row each one waits, a second and then twice as long each time, up to a minute. Meanwhile the note is whole, and edits go over HTTP.
	 * → KEY: for nothing else. Whatever opens the note for another reason (a new connection, new segments, the person: `waitNoMore`) goes at
	 *   once, and takes the place of the one that waits.
	 */
	private openAgain(fileId: string): void {
		const last = this.openings.get(fileId);
		if (last?.cancel || this.stopped) return;
		const n = last && this.clock.now() - last.at < OPENINGS_APART_MS ? last.n + 1 : 1;
		const open = () => {
			this.openings.set(fileId, { n, at: this.clock.now() });
			this.sendOpen(fileId);
		};
		if (n <= OPENINGS_AT_ONCE) return open();
		const wait = Math.min(1000 * 2 ** (n - OPENINGS_AT_ONCE - 1), LONGEST_OPENING_WAIT_MS);
		this.openings.set(fileId, { n, at: this.clock.now(), cancel: this.clock.after(wait, open) });
	}

	/** The note is closed, another one to the server, or all are opened anew: no opening of it waits, and the next one begins a new row. */
	private forgetOpenings(fileId: string): void {
		this.openings.get(fileId)?.cancel?.();
		this.openings.delete(fileId);
	}

	/** The person opened the note, or may do something else with it now: an opening of it that waits goes out, and later ones begin a new row. */
	private waitNoMore(fileId: string): void {
		if (this.openings.get(fileId)?.cancel) this.sendOpen(fileId);
		this.openings.delete(fileId);
	}

	/** "Open", with this device's state vector of every segment it has. */
	private sendOpen(fileId: string): void {
		const waits = this.openings.get(fileId);
		if (waits?.cancel) {
			waits.cancel();
			this.openings.set(fileId, { n: waits.n, at: this.clock.now() });
		}
		if (this.live.get(fileId)?.presenceOnly) {
			this.conn.send(JSON.stringify({ t: 'open', file: fileId, sv: toBase64(Y.encodeStateVector(new Y.Doc())), presence: true }));
			return;
		}
		const layout = this.layouts.get(fileId) ?? singleLayout(fileId);
		const svs: Record<string, string> = {};
		for (const key of layout.keys) {
			const doc = this.docs.get(key);
			if (doc) svs[key] = toBase64(Y.encodeStateVector(doc));
		}
		const first = svs[layout.keys[0]] ?? toBase64(Y.encodeStateVector(new Y.Doc()));
		this.conn.send(JSON.stringify(layout.keys.length > 1 || layout.keys[0] !== fileId ? { t: 'open', file: fileId, sv: first, svs } : { t: 'open', file: fileId, sv: first }));
	}

	private scheduleFlush(): void {
		if (this.stopped || this.cancelFlush) return;
		this.cancelFlush = this.clock.after(300, () => {
			this.cancelFlush = null;
			void this.flush();
		});
	}

	private save(key: string, doc: Y.Doc): void {
		this.keep(DOC + key, () => (this.docs.get(key) === doc ? Y.encodeStateAsUpdate(doc) : undefined));
	}
}


/**
 * Whether a sync failure is one that comes and goes on its own and is tried again anyway: the network down, or the
 * note's layout moving on again while this device took it (`old-epoch`). Those aren't reported.
 */
const expectedSyncError = (error: unknown) => error instanceof SyncError && (error.code === 'network' || error.code === 'old-epoch');

/** Whether two layouts are the same one: its number and its segments. */
const sameLayout = (a: Layout, b: Layout) => a.layout === b.layout && a.keys.join() === b.keys.join();

/**
 * @description Each replaced segment's text as the server had it (`base`) and with this device's edits it never got
 *   (`ours`: the server's copy with this device's document applied over it, which Yjs merges as it merges live
 *   edits). Uses the copies up.
 * @param copies - the server's copies, by key (`NoteDocs.serverCopies`)
 * @param keys - the old layout's keys
 * @param mine - this device's document of each of them, in the same order
 */
function withOurs(copies: Map<string, Y.Doc>, keys: string[], mine: Y.Doc[]): Map<string, { base: string; ours: string }> {
	const texts = new Map<string, { base: string; ours: string }>();
	keys.forEach((key, i) => {
		const copy = copies.get(key);
		if (!copy) return;
		const base = textOf(copy).toString();
		Y.applyUpdate(copy, Y.encodeStateAsUpdate(mine[i], Y.encodeStateVector(copy)));
		texts.set(key, { base, ours: textOf(copy).toString() });
		copy.destroy();
	});
	return texts;
}

/**
 * @description The whole note as the server had it when its segments were replaced (`base`), and with this device's
 *   edits it never got (`ours`): kept segments as they are now, replaced ones as `replaced` has them. Lines up with
 *   the new layout's text: a layout change replaces runs of segments in place, so the kept ones keep their order
 *   and each replaced run lies between the same two kept segments in both layouts.
 * @param oldKeys - the old layout's keys; every one not in `newKeys` must be in `replaced`
 * @param newKeys - the new layout's keys
 * @param now - a kept segment's text as it is now
 * @returns null when this device's edits change nothing
 * @throws Error when the kept segments changed order, which no layout change does
 */
function editsOver(
	oldKeys: string[],
	newKeys: string[],
	now: (key: string) => string,
	replaced: Map<string, { base: string; ours: string }>
): { base: string; ours: string } | null {
	if (oldKeys.filter((k) => newKeys.includes(k)).join() !== newKeys.filter((k) => oldKeys.includes(k)).join()) {
		throw new Error('[Oxidian] Sync: a layout change reordered the segments it kept');
	}
	let base = '';
	let ours = '';
	for (const key of oldKeys) {
		const texts = replaced.get(key);
		const kept = texts ? '' : now(key);
		base += texts ? texts.base : kept;
		ours += texts ? texts.ours : kept;
	}
	return base === ours ? null : { base, ours };
}

/**
 * @description Writes edits moved onto a note's segments: a record line (a spreadsheet's cell, a drawing's shape:
 *   `recordLinesOf`) whole, everything else letter by letter. Their views write records whole, so another device
 *   changing the same record at the same moment keeps two whole lines, where letters would mix both into one broken
 *   line; prose keeps letters, so an edit someone else makes elsewhere in the same line merges into it.
 */
function writeMoved(texts: readonly Y.Text[], text: string): void {
	setSegmentsText(texts, text, 'rebase', recordLinesOf(joinTexts(texts)), recordOf);
}

function broughtOf({ layout, segments }: NoteStates, at: number): Brought {
	return { at, layout: { layout, keys: segments.map(({ key }) => key) }, states: new Map(segments.map(({ key, update, sv }) => [key, { update: fromBase64(update), sv: fromBase64(sv) }])) };
}

/** An update that carries nothing encodes as two zero bytes. */
const NO_UPDATE = new Uint8Array(2);
const hasContent = (update: Uint8Array) => !(update.length <= 2 && update.every((b) => b === 0));

/**
 * @description What the server lacks of a document, as an update; null when it has all of it.
 * → GOTCHA: an update Yjs makes against a state vector is no sign of that: it holds every deletion the document knows,
 *   whoever has them already. Sent all the same, it's refused to anyone who may only read the note, who then never got it.
 *   And a deletion alone leaves the state vectors equal, so those can't tell either: the deletions are compared too.
 * @param theirs - the server's answer for the document: whatever else is in it, it carries every deletion the server has
 * @param sv - the server's state vector in that answer
 */
function lacking(doc: Y.Doc, theirs: Uint8Array, sv: Uint8Array): Uint8Array | null {
	const ours = Y.encodeStateAsUpdate(doc, sv);
	const server = Y.createSnapshot(Y.mergeDeleteSets([Y.decodeUpdate(theirs).ds]), Y.decodeStateVector(sv));
	return Y.snapshotContainsUpdate(server, ours) ? null : ours;
}
