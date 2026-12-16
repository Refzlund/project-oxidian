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
*/

import { joinTexts, setSegmentsText } from '@oxidian/notes';
import type { LiveNote } from './live-notes';

/** What a view that shows a note (not as text) gives the binding. */
export interface LiveTextView {
	/** The note's whole text as the view has it now, with every local change written in. */
	text(): string;
	/**
	 * Another device's text of the note arrived (or the document's text at binding). The view merges it into
	 * what it shows, keeping its own changes not yet sent, and takes `text` as its new base.
	 * @returns whether the view still holds changes `text` lacks (they are then sent at once)
	 */
	incoming(text: string): boolean;
	/** The document now holds `text`, this view's own changes included: its new base. */
	sent(text: string): void;
	/**
	 * Whether the view still shows this note. Once it doesn't (it moved on to another note before being let
	 * go), nothing more goes either way: its text would be the other note's.
	 */
	valid?(): boolean;
}

/**
 * One view bound to one open note. Call `changed()` on every local change; `close()` when the view leaves the
 * note, or `release()` when it lets the note go but stays on it (each also ends the `LiveNote` the same way).
 */
export class LiveText {
	/** The origin of this binding's own writes to the document: everything else is someone else's. */
	private readonly origin = { name: 'oxidian.live-text' };
	/** The document's text the view last agreed with (got or sent). */
	private base: string;
	private stops: (() => void)[] = [];
	private queued = false;
	private closed = false;

	constructor(
		readonly note: LiveNote,
		private readonly view: LiveTextView
	) {
		// (Bound mid-swap, the base is empty until the note is whole again: `onLayout` then hands its text over.)
		const whole = note.ready?.() !== false;
		this.base = whole ? joinTexts(note.segments()) : '';
		this.watch();
		note.onLayout(() => {
			if (this.closed) return;
			this.watch();
			this.schedule();
		});
		// The document may hold what the view hasn't seen (another device's edits, the disk merged in on
		// opening), and the view may hold what the document hasn't (typed while the note was being opened).
		if (whole && view.valid?.() !== false && view.incoming(this.base)) this.push();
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
		if (this.closed || this.view.valid?.() === false) return;
		this.take();
		this.push();
	}

	/**
	 * Hands the document's text to the view when it moved on since the view's base.
	 * @returns whether the view then holds changes the document lacks
	 */
	private take(): boolean {
		// Mid-swap (the note started again from the server): nothing to read yet; `onLayout` brings us back.
		if (this.note.ready?.() === false) return false;
		const now = joinTexts(this.note.segments());
		if (now === this.base) return false;
		this.base = now;
		return this.view.incoming(now);
	}

	/** The view left the note (it shows another, or closed): the note is closed, its document written over the file. */
	close(): void {
		if (this.end()) this.note.close();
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

	/** Writes the view's text into the document (its base is the document's text: see the GOTCHA above). */
	private push(): void {
		if (this.note.ready?.() === false) return;
		const text = this.view.text();
		if (this.readOnly || text === this.base) return;
		setSegmentsText(this.note.segments(), text, this.origin, true);
		this.base = joinTexts(this.note.segments());
		this.view.sent(this.base);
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
				if (origin === this.origin || this.view.valid?.() === false) return;
				// Taken in right away, not later in the task: the view must never send from an old base. What the
				// view still has to send goes after the document's own update is done (no write inside it).
				if (this.take()) this.schedule();
			};
			doc.on('update', fn);
			this.stops.push(() => doc.off('update', fn));
		}
	}
}

