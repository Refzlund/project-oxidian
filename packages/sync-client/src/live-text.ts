/*
	──────────────────────────────
	      Live views of a note
	──────────────────────────────
	Binds a view that shows a note as something other than text (a spreadsheet, a drawing) to the note's live
	Yjs document, as the editor binding does for Markdown. The view keeps its own model and its own structural
	merge; this only moves whole texts between it and the document, at once in both directions.

	→ KEY: the view merges, never Yjs. Its local changes go into the document as whole-line replacements
	  (`setSegmentsText(…, wholeLines)`), and another device's text is handed to the view, which merges it into
	  its model against the text it last agreed (cell by cell, shape by shape). Two people editing one record at
	  the same moment get a deterministic winner, not letters of both mixed.
	→ GOTCHA: every incoming text is handed over synchronously, before anything else runs, so the view's base
	  is always the document's text when it next sends: its diff then can't undo an edit it never saw.
	→ KEY: a text counts as read only once the view has taken it in without an error. One that throws is handed the latest
	  text again, with the structural changes it missed, before it writes anything: so it never writes an old state over
	  what others wrote since.
	→ KEY: no error of a view leaves this binding. It is reported by its kind and place, and the view told of (`failing`).
	→ GOTCHA: Yjs calls its `update` listeners while it cleans up, and doesn't finish if one throws: that document then tells
	  of no change any more, so nothing of the note was stored or sent until the app was started again (up to 0.9.6).
	→ KEY: a view may also carry STRUCTURAL changes beside its text (`LiveTextView.ops`). Inserting a row in a
	  spreadsheet rewrites the address of every cell line below it, so an edit another device made at the same
	  moment, merged by Yjs, lands beside the wrong record. Each such change goes into the `live-ops` array of the
	  note's first segment document IN THE SAME TRANSACTION as the text it rewrote, so one update carries both,
	  with the document's state vector as the view's text had it when the change was made (`seen`). A device
	  receiving it learns how many of its own latest sends the author hadn't seen (`ArrivedOp.unseen`): the edits
	  in those were made at the same moment, against the text before the change, and the view, which knows
	  exactly which edits were its own, moves them.
	→ KEY: every send that put anything in the document is counted, a structural change alone included (a row
	  inserted below the last record leaves the text as it was). Counted only with the next text send, it would
	  be taken as part of it, and so would the edits that send carried.
	→ KEY: a view may HOLD what arrives (`held`), showing what it had until another device answers. It sends
	  nothing meanwhile, and a structural change it makes carries the state it last showed as `seen`: that is what
	  the change was made from, whatever texts arrived since.
	→ KEY: what a view sends only for those in the note at that moment (`LiveTextView.momentary`: a spreadsheet's
	  "asking" and "done") is numbered apart, under a name of its own, in the same array and the same transactions. Each
	  binding's last entries are kept for somebody who was away, and a change of rows with company is three entries: in
	  one numbering, four changes left the first out, and what somebody had typed offline went to the wrong record.
	  A device of an earlier version reads such entries as any other: it goes by what an entry says, never by its name.
	→ GOTCHA: carried only for a note in ONE segment. A later segment's document has its own client id and
	  clocks, which `seen` doesn't cover, so a note in several segments carries none and its view merges texts
	  alone, as before. A server rebuild from text (a split, a new epoch) starts documents without the array:
	  `onLayout` starts the bookkeeping afresh, and nothing older is handed over.
*/

import { joinTexts, setSegmentsText, Y, type RecordOf } from '@oxidian/notes';
import { kindAndPlace } from '@oxidian/protocol';
import type { LiveNote } from './live-notes';

/** The array, in a note's first segment document, that carries views' structural changes beside its text. */
export const LIVE_OPS_KEY = 'live-ops';

/** A view's structural change, as it goes into the document: plain JSON, opaque to the binding. */
export type LiveOp = Record<string, unknown>;

/** Another device's structural change, as handed to the view (`LiveTextView.incoming`). */
export interface ArrivedOp {
	/** The change, as its author's view made it. */
	op: LiveOp;
	/**
	 * How many of this binding's latest sends (`LiveTextView.sent`) its author had NOT received when making it:
	 * the edits in those were made at the same moment as it, against the text before it.
	 */
	unseen: number;
	/**
	 * Some of its author's earlier changes never reached this binding (pruned before they could), or which of this
	 * binding's sends its author had can't be told (`seen` cut short): what it raced is unknown.
	 */
	gap: boolean;
	/** The binding that made it: its changes come in the order it made them. */
	author: string;
}

/** What a view that shows a note (not as text) gives the binding. */
export interface LiveTextView {
	/** The note's whole text as the view has it now, with every local change written in. */
	text(): string;
	/**
	 * Another device's text of the note arrived (or the document's text at binding). The view merges it into
	 * what it shows, keeping its own changes not yet sent, and takes `text` as its new base.
	 * @param ops - other devices' structural changes that arrived with it, oldest first (only for a view with `ops`)
	 * @returns whether the view still holds changes `text` lacks (they are then sent at once)
	 */
	incoming(text: string, ops?: readonly ArrivedOp[]): boolean;
	/** The document now holds `text`, this view's own changes included: its new base. */
	sent(text: string): void;
	/**
	 * Whether the view still shows this note. Once it doesn't (it moved on to another note before being let
	 * go), nothing more goes either way: its text would be the other note's.
	 */
	valid?(): boolean;
	/**
	 * The structural changes the view made since it was last asked, each to go into the document beside the text
	 * it rewrote (see the section note). Asked before every text is taken in and before every send. A view
	 * without it never touches the array, and is never handed changes.
	 */
	ops?(): LiveOp[];
	/**
	 * Whether the view is holding what arrived without showing it (a spreadsheet waiting for the answer to a race
	 * its change won). Meanwhile nothing is sent, and changes it makes are taken as made from what it last showed,
	 * not from the texts handed to it since. Texts still arrive; when it stops holding it says so (`changed`).
	 */
	held?(): boolean;
	/**
	 * Whether `op` (one of `ops`) is only for the devices in the note at this moment: nobody who comes back later needs
	 * it, so it takes none of the places kept for changes (see the section note). A view without it sends only changes.
	 */
	momentary?(op: LiveOp): boolean;
	/**
	 * Which record a line of the text is (a shape, a cell), for a view that writes one line for each though the text can hold two: people
	 * changed it at the same moment. A write that takes one out then always puts one in, so the record stays (`changesBetween`).
	 */
	recordOf?: RecordOf;
	/** The view threw, so nothing of it is written now (true); or it is read and written again (false). */
	failing?(failing: boolean): void;
	/**
	 * Whether the view keeps changes it made out of `text` for now (a spreadsheet that answered another device's
	 * change of rows, until that change arrives), so what it shows isn't all in the document: `mark` promises nothing
	 * meanwhile. A view without it never does.
	 */
	withholds?(): boolean;
}

/** One entry of the array. */
interface OpEntry {
	/** The binding that made it (a random name per `LiveText`; `momentaryName` of it), and its count there: 1, 2, 3… */
	author: string;
	seq: number;
	/** The view's change. */
	op: LiveOp;
	/** The first segment document's state vector as the view's text had it when the change was made. */
	seen: Uint8Array;
	/** `seen` holds only the clients seen sending while its binding was bound (see `SEEN_CLIENTS`). */
	partial?: true;
}

/**
 * Each binding keeps its own last this many changes, and of its momentary entries those among its last this many of
 * both kinds; the array keeps at most `KEPT_ALL`, the oldest going first.
 * → KEY: so a momentary entry stays exactly as long as in 0.8.3, where the last ten of both kinds were kept, however long
 *   a device lagged behind, and what is kept beyond that is changes alone. A change that would still be there in
 *   0.8.3 with every later one of anybody's is there now as well: more of them fit in the `KEPT_ALL`, not fewer.
 */
const KEPT_OWN = 10;
const KEPT_ALL = 50;
/** Sends remembered for `ArrivedOp.unseen`: past this, an edit is taken as seen by everyone. */
const KEPT_SENDS = 200;
/**
 * A state vector of more clients than this (a note edited in that many sessions) goes into an entry cut to the
 * clients seen sending while this binding was bound, so an entry stays small: about 8 bytes a client, 0.5 KB at 70,
 * 8 KB at this many. A device whose client isn't in a cut one can't tell what the author had of its sends: it takes
 * the change as a `gap`.
 * → GOTCHA: at 64, a note edited often went past it. What somebody typed right after opening it, before the
 *   author of a change of rows had heard of them, was then left where it was, beside another record, unsaid.
 */
const SEEN_CLIENTS = 1000;

/**
 * A state vector of `clients`, written as `Y.encodeStateVector` writes one (a count, then each client and clock as
 * unsigned varints, clients descending), which Yjs exports no writer for.
 */
function encodeStateVector(clients: Map<number, number>): Uint8Array {
	const bytes: number[] = [];
	const varUint = (n: number) => {
		for (; n > 0x7f; n = Math.floor(n / 128)) bytes.push(0x80 | (n % 128));
		bytes.push(n);
	};
	varUint(clients.size);
	for (const [client, clock] of [...clients].sort((a, b) => b[0] - a[0])) {
		varUint(client);
		varUint(clock);
	}
	return new Uint8Array(bytes);
}

const isEntry = (value: unknown): value is OpEntry => {
	const entry = value as Partial<OpEntry> | null;
	return typeof entry?.author === 'string' && typeof entry.seq === 'number' && entry.seen instanceof Uint8Array && typeof entry.op === 'object' && entry.op !== null;
};

/** The name a binding called `author` numbers its momentary entries under (`LiveTextView.momentary`). */
const momentaryName = (author: string): string => `${author}~`;

/** An entry's identity: its author and count. */
const entryKey = (entry: OpEntry): string => `${entry.author}:${entry.seq}`;

/** This device's clock in the document a segment is in. */
const ownClock = (segment: Y.Text): number => Y.getState(segment.doc!.store, segment.doc!.clientID);

/**
 * One view bound to one open note. Call `changed()` on every local change; `close()` when the view leaves the
 * note, or `release()` when it lets the note go but stays on it (each also ends the `LiveNote` the same way).
 */
export class LiveText {
	/** The origin of this binding's own writes to the document: everything else is someone else's. */
	private readonly origin = { name: 'oxidian.live-text' };
	/** The document's text the view last agreed with (got or sent); null where it threw as it took one in. */
	private base: string | null = null;
	/** Structural changes handed to the view as it threw: handed over again with the next text. */
	private missed: ArrivedOp[] = [];
	/** Whether the view threw last, and the errors it threw so far, by kind and place: each is reported once. */
	private failing = false;
	private readonly reported = new Set<string>();
	private stops: (() => void)[] = [];
	private queued = false;
	private closed = false;
	/** This binding's name in the array, and how many changes and momentary entries it has made. */
	private readonly author = Math.random().toString(36).slice(2, 12);
	private seq = 0;
	private momentarySeq = 0;
	/** Structural changes taken from the view, with what it had seen, waiting for the next send. */
	private outbox: OpEntry[] = [];
	/** The first segment document's state vector when `base` was last its text; null while not known. */
	private baseState: Uint8Array | null = null;
	/** The last send that changed the text only took text out of a segment, which moves no clock there (`mark`). */
	private tookOut = false;
	/** This binding's latest sends: the first segment's client id, and its clock before and after each. */
	private sends: { client: number; start: number; end: number }[] = [];
	/** Entries already handed over (or there when bound), by `entryKey`. */
	private readonly known = new Set<string>();
	/** The last count seen from each author. */
	private readonly lastSeq = new Map<string, number>();
	/** The first segment's clients seen sending while bound (and this one's): what a cut `seen` keeps. */
	private readonly active = new Set<number>();

	constructor(
		readonly note: LiveNote,
		private readonly view: LiveTextView
	) {
		// (Bound mid-swap, the base is empty until the note is whole again: `onLayout` then hands its text over.)
		const whole = note.ready?.() !== false;
		this.watch();
		note.onLayout(() => {
			if (this.closed) return;
			// Other documents: what the old ones' clocks said means nothing in them.
			this.guarded(() => this.startOps());
			this.watch();
			this.schedule();
		});
		this.guarded(() => {
			this.startOps();
			const text = whole ? joinTexts(note.segments()) : '';
			// The document may hold what the view hasn't seen (another device's edits, the disk merged in on
			// opening), and the view may hold what the document hasn't (typed while the note was being opened).
			const more = whole && view.valid?.() !== false && view.incoming(text);
			this.base = text;
			if (whole) this.baseState = this.stateNow();
			if (more) this.push();
		});
	}

	/** Whether this device may only read the note: the view's changes then stay local. */
	get readOnly(): boolean {
		return this.note.level === 'read';
	}

	/** The view changed: its text goes into the document at once (the note's own batching sends it). */
	changed(): void {
		this.schedule();
	}

	/** Takes in whatever the document has that the view hasn't, then sends what the view has, now. */
	sync(): void {
		this.queued = false;
		if (this.closed) return;
		this.guarded(() => {
			if (this.view.valid?.() === false) return;
			this.take();
			this.push();
			if (!this.failing) return;
			// (Apart from telling the view: one that isn't told of it works again all the same.)
			this.failing = false;
			this.view.failing?.(false);
		});
	}

	/** Runs what calls the view: an error it throws is reported, and goes no further (see the section note). */
	private guarded(act: () => void): void {
		try {
			act();
		} catch (error) {
			const kind = kindAndPlace(error);
			// (The same place, whichever way it was reached.)
			const place = kind.split('\n', 2).join();
			if (!this.reported.has(place)) console.error(`[Oxidian] Live note: the view showing it failed. Nothing it holds is sent until that works again. ${kind}`);
			this.reported.add(place);
			if (this.failing) return;
			this.failing = true;
			this.guarded(() => this.view.failing?.(true));
		}
	}

	/**
	 * Hands the document's text to the view when it moved on since the view's base, with any structural
	 * changes that arrived.
	 * @returns whether the view then holds changes the document lacks
	 */
	private take(): boolean {
		// Mid-swap (the note started again from the server): nothing to read yet; `onLayout` brings us back.
		if (this.note.ready?.() === false) return false;
		// The view's own changes so far were made against the base this replaces.
		this.collect();
		const now = joinTexts(this.note.segments());
		const arrived = [...this.missed, ...this.arrivals()];
		let more = false;
		if (now !== this.base || arrived.length) {
			// (Not read before the view has it: it may throw.)
			this.base = null;
			this.missed = arrived;
			more = this.view.incoming(now, arrived.length ? arrived : undefined);
			this.base = now;
			this.missed = [];
		}
		// The view's base is the document's text either way: what the document holds now is what it has seen (and
		// after a layout change, the first state it is known to have).
		const shown = this.baseState;
		this.noteActive(shown, (this.baseState = this.stateNow()));
		// Holding (see `LiveTextView.held`), the view still shows what it had: its changes are made from that.
		if (this.view.held?.()) this.baseState = shown;
		return more;
	}

	/**
	 * The view left the note (it shows another, or closed): the note is closed, its document written over the file.
	 * @param saved - what Obsidian last saved from the view (see `LiveNote.close`)
	 */
	close(saved?: () => string | undefined, own?: (text: string) => boolean): void {
		if (this.end()) this.note.close(saved, own);
	}

	/**
	 * @description The view stays on the note but lets it go (sync stopped, the server closed it): the note is
	 *   released, so the file is merged as a save and a save the view makes later is never overwritten.
	 * @param base - what the file is merged against instead of the text agreed before it opened (see `LiveNote.release`)
	 */
	release(base?: string): void {
		if (this.end()) this.note.release(base);
	}

	/** Stops listening, once: whether this was the first time. */
	private end(): boolean {
		if (this.closed) return false;
		this.closed = true;
		for (const stop of this.stops) stop();
		this.stops = [];
		return true;
	}

	/**
	 * Writes the view's text into the document (its base is the document's text: see the GOTCHA above), with its
	 * structural changes beside it in the same transaction.
	 */
	private push(): void {
		if (this.note.ready?.() === false) return;
		this.collect();
		// (Its changes wait, the structural ones too, until it shows what arrived.)
		if (this.view.held?.()) return;
		const text = this.view.text();
		if (this.readOnly) this.outbox = [];
		if (this.readOnly || (text === this.base && !this.outbox.length)) return;
		const segments = this.note.segments();
		const first = segments[0].doc!;
		const client = first.clientID;
		const start = Y.getState(first.store, client);
		const before = segments.map((segment) => ({ segment, clock: ownClock(segment), length: segment.length }));
		// One transaction: the text the changes rewrote and the changes themselves reach everyone in one update.
		first.transact(() => {
			setSegmentsText(segments, text, this.origin, true, this.view.recordOf);
			this.send();
		}, this.origin);
		const end = Y.getState(first.store, client);
		const textChanged = text !== this.base;
		this.base = joinTexts(segments);
		this.baseState = this.stateNow();
		this.active.add(client);
		// (A structural change alone moved the clock: a send of its own, see the section note.)
		if (textChanged) this.tookOut = before.some(({ segment, clock, length }) => segment.length !== length && ownClock(segment) === clock);
		if (!textChanged && end === start) return;
		this.sends.push({ client, start, end });
		if (this.sends.length > KEPT_SENDS) this.sends.shift();
		this.view.sent(this.base);
	}

	/**
	 * @description Where this device's document is once everything the view holds has been sent: per segment, this
	 *   device's Yjs client id and its clock there. Another device whose document `covers` it has every change made
	 *   here up to now, so a preview of a gesture just committed can give way to the change itself, whichever
	 *   arrives first. Sends what's waiting first (`sync`), at once.
	 * @returns null when the view's changes can't all be in the document yet (it threw, or it's holding what arrived, or its
	 *   own sends, or may only read), so nothing can be promised. A mark naming nothing when they are in it but the last only
	 *   took text out: that moves no clock, so a mark would read as covered by a device that doesn't have it yet
	 */
	mark(): Record<string, [number, number]> | null {
		if (this.closed || this.readOnly || this.note.ready?.() === false) return null;
		this.sync();
		if (this.failing || this.view.held?.() || this.view.withholds?.() || this.view.text() !== this.base) return null;
		if (this.tookOut) return {};
		const keys = this.note.keys();
		const out: Record<string, [number, number]> = {};
		this.note.segments().forEach((text, i) => {
			const doc = text.doc!;
			const clock = Y.getState(doc.store, doc.clientID);
			if (clock > 0) out[keys[i]] = [doc.clientID, clock];
		});
		return out;
	}

	/**
	 * @description Whether this device's document has everything another device's `mark` names, and the view has been
	 *   shown it: not while it holds what arrived (`LiveTextView.held`), nor once it threw. Null when that can't be told: a segment it
	 *   names isn't one of this note's now (split or joined since).
	 */
	covers(mark: Readonly<Record<string, readonly [number, number]>>): boolean | null {
		if (this.closed || this.note.ready?.() === false) return null;
		const keys = this.note.keys();
		const segments = this.note.segments();
		for (const [key, [client, clock]] of Object.entries(mark)) {
			const i = keys.indexOf(key);
			if (i < 0) return null;
			if (Y.getState(segments[i].doc!.store, client) < clock) return false;
		}
		// (In the document is not yet in the view: it's handed over after the current task.)
		return !this.queued && !this.failing && !this.view.held?.();
	}

	/** Runs `sync` once after the current task, however many changes arrive meanwhile. */
	private schedule(): void {
		if (this.queued || this.closed) return;
		this.queued = true;
		queueMicrotask(() => this.sync());
	}

	/** Listens to every segment's document for other people's changes (again after a layout change). */
	private watch(): void {
		for (const stop of this.stops) stop();
		this.stops = [];
		if (this.note.ready?.() === false) return;
		const docs = new Set(this.note.segments().map((t) => t.doc!));
		for (const doc of docs) {
			const fn = (_update: Uint8Array, origin: unknown) => {
				if (origin === this.origin) return;
				// Taken in right away, not later in the task: the view must never send from an old base. What the
				// view still has to send goes after the document's own update is done (no write inside it).
				this.guarded(() => {
					if (this.view.valid?.() !== false && (this.take() || this.failing)) this.schedule();
				});
			};
			doc.on('update', fn);
			this.stops.push(() => doc.off('update', fn));
		}
	}

	// ── Structural changes beside the text (see the section note) ──

	/** The array, when the view carries changes and the note is whole and in one segment; else null. */
	private opsArray(): Y.Array<unknown> | null {
		if (!this.view.ops || this.note.ready?.() === false) return null;
		const segments = this.note.segments();
		return segments.length === 1 ? segments[0].doc!.getArray(LIVE_OPS_KEY) : null;
	}

	/** The first segment document's state vector now, when the view carries changes (else null: nothing reads it). */
	private stateNow(): Uint8Array | null {
		return this.opsArray() ? Y.encodeStateVector(this.note.segments()[0].doc!) : null;
	}

	/**
	 * Starts the bookkeeping afresh (bound, or other documents after a layout change): what the array holds now is
	 * history, never handed over, and the view's changes made before were made against a text this binding never had.
	 */
	private startOps(): void {
		this.sends = [];
		this.outbox = [];
		this.missed = [];
		this.known.clear();
		this.lastSeq.clear();
		this.active.clear();
		this.baseState = null;
		const array = this.opsArray();
		if (array) for (const entry of array.toArray()) if (isEntry(entry)) this.remember(entry);
		this.view.ops?.();
	}

	/** Takes the view's new structural changes for the next send, each with the state its text had when it was made. */
	private collect(): void {
		const ops = this.view.ops?.();
		// Not carried (a reader's, a note in several segments, or made before the base was known): merged as text only.
		if (!ops?.length || this.readOnly || !this.baseState || !this.opsArray()) return;
		const seen = this.seenToSend(this.baseState);
		for (const op of ops) this.outbox.push({ ...this.numbered(op), op, ...seen });
	}

	/** The name and count the next entry goes under, a change's or a momentary one's. */
	private numbered(op: LiveOp): Pick<OpEntry, 'author' | 'seq'> {
		if (this.view.momentary?.(op)) return { author: momentaryName(this.author), seq: ++this.momentarySeq };
		return { author: this.author, seq: ++this.seq };
	}

	/** `state` as an entry carries it: whole, or cut to the clients seen sending while bound (see `SEEN_CLIENTS`). */
	private seenToSend(state: Uint8Array): Pick<OpEntry, 'seen' | 'partial'> {
		const clients = Y.decodeStateVector(state);
		if (clients.size <= SEEN_CLIENTS) return { seen: state };
		const kept = [...clients].filter(([client]) => this.active.has(client)).slice(-SEEN_CLIENTS);
		return { seen: encodeStateVector(new Map(kept)), partial: true };
	}

	/** Notes the clients whose clocks moved from `before` to `after` (two state vectors) as seen sending. */
	private noteActive(before: Uint8Array | null, after: Uint8Array | null): void {
		if (!before || !after) return;
		const was = Y.decodeStateVector(before);
		for (const [client, clock] of Y.decodeStateVector(after)) if (clock !== was.get(client)) this.active.add(client);
	}

	/** Adds the waiting entries to the array and prunes it: inside the send's transaction. */
	private send(): void {
		const entries = this.outbox;
		this.outbox = [];
		const array = this.opsArray();
		if (!array || !entries.length) return;
		array.push(entries);
		for (const entry of entries) this.remember(entry);
		const all = array.toArray();
		const at = (names: string[]) => all.flatMap((entry, i) => (isEntry(entry) && names.includes(entry.author) ? [i] : []));
		const own = at([this.author, momentaryName(this.author)]);
		const kept = new Set([...own.slice(-KEPT_OWN), ...at([this.author]).slice(-KEPT_OWN)]);
		const drop = new Set(own.filter((i) => !kept.has(i)));
		for (let i = 0; i < all.length && all.length - drop.size > KEPT_ALL; i++) drop.add(i);
		for (const i of [...drop].sort((a, b) => b - a)) array.delete(i, 1);
	}

	/** Entries of other bindings not handed over yet, oldest first, each with what its author had seen. */
	private arrivals(): ArrivedOp[] {
		const array = this.opsArray();
		if (!array) return [];
		const present = new Set<string>();
		const arrived: ArrivedOp[] = [];
		for (const entry of array.toArray()) {
			if (!isEntry(entry)) continue;
			const key = entryKey(entry);
			present.add(key);
			if (this.known.has(key)) continue;
			const gap = entry.seq !== (this.lastSeq.get(entry.author) ?? 0) + 1;
			this.remember(entry);
			// (This binding's own entries are known from the moment it sends them.)
			const unseen = this.unseen(entry);
			// A state vector that doesn't read: which edits it raced can't be told, so the view merges it as text alone.
			if (unseen === null) console.warn(`[Oxidian] Live note: ignored another device's structural change whose state can't be read (${key})`);
			else if (unseen === 'unknown') arrived.push({ op: entry.op, unseen: 0, gap: true, author: entry.author });
			else arrived.push({ op: entry.op, unseen, gap, author: entry.author });
		}
		// (Pruned entries never come back: forgetting them keeps this as small as the array.)
		for (const key of this.known) if (!present.has(key)) this.known.delete(key);
		return arrived;
	}

	/** Notes an entry as handed over (or history), and its author's count. */
	private remember(entry: OpEntry): void {
		this.known.add(entryKey(entry));
		this.lastSeq.set(entry.author, Math.max(this.lastSeq.get(entry.author) ?? 0, entry.seq));
	}

	/**
	 * How many of this binding's latest sends an entry's author had not received; 'unknown' when its `seen` is cut
	 * and leaves out a client they were sent from; null when `seen` isn't a state vector.
	 */
	private unseen(entry: OpEntry): number | 'unknown' | null {
		let state: Map<number, number>;
		try {
			state = Y.decodeStateVector(entry.seen);
		} catch (error) {
			if (error instanceof Error) return null;
			throw error;
		}
		if (entry.partial && this.sends.some((send) => !state.has(send.client))) return 'unknown';
		let count = 0;
		for (let i = this.sends.length - 1; i >= 0; i--) {
			const { client, start, end } = this.sends[i];
			const had = state.get(client) ?? 0;
			// → GOTCHA: a send that only deleted text adds nothing to the clock. It counts as received once something
			//   sent after it was; until then, as not (a removal moved again harmlessly beats one left behind).
			if (end > start ? had >= end : had > start) break;
			count++;
		}
		return count;
	}
}
