import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { LIVE_OPS_KEY, LiveText, type ArrivedOp, type LiveTextView } from './live-text';
import type { LiveNote } from './live-notes';

/** A view that records what it was handed and holds its text as is. */
function recordingView(text = ''): LiveTextView & { got: string[]; text_: string } {
	return {
		got: [],
		text_: text,
		text() {
			return this.text_;
		},
		incoming(t: string) {
			this.got.push(t);
			this.text_ = t;
			return false;
		},
		sent() {}
	};
}

/**
 * A note whose segment can be missing for a while, as while `reset` starts it again from the server: `swap`
 * takes it away, `whole` brings a new one with `text` and tells the layout listeners.
 */
function swappingNote(text: string) {
	let doc: Y.Doc | null = new Y.Doc();
	doc.getText('content').insert(0, text);
	const layout: (() => void)[] = [];
	const note = {
		fileId: 'f',
		get doc() {
			return doc!;
		},
		get text() {
			return doc!.getText('content');
		},
		segments: () => [doc!.getText('content')],
		keys: () => ['f'],
		ready: () => doc !== null,
		onLayout: (fn: () => void) => layout.push(fn),
		awareness: null as never,
		level: 'edit' as const,
		onClosed() {},
		close() {}
	};
	return {
		note: note as unknown as LiveNote,
		swap: () => (doc = null),
		/** The note whole again with `t`; `before` may add to the new document before anyone is told. */
		whole: (t: string, before?: (doc: Y.Doc) => void) => {
			doc = new Y.Doc();
			doc.getText('content').insert(0, t);
			before?.(doc);
			for (const fn of layout) fn();
		}
	};
}

test('a view bound while the note is being started again reads nothing until it is whole, then gets its text', async () => {
	const n = swappingNote('old\n');
	n.swap();
	const view = recordingView();
	// Reading the segments now would throw (or hand over a part of the note): it waits.
	const live = new LiveText(n.note, view);
	expect(view.got).toEqual([]);
	n.whole('from the server\n');
	await Bun.sleep(0);
	expect(view.got).toEqual(['from the server\n']);
	live.close();
});

test('a local change made while the note is mid-swap is sent once it is whole, not lost and not thrown', async () => {
	const n = swappingNote('a\n');
	const view = recordingView('a\n');
	const live = new LiveText(n.note, view);
	n.swap();
	view.text_ = 'a\nb\n';
	live.changed();
	await Bun.sleep(0);
	n.whole('a\n');
	await Bun.sleep(0);
	expect(n.note.segments()[0].toString()).toBe('a\nb\n');
	live.close();
});

/*
	Structural changes beside the text (`LiveTextView.ops`): two devices, each its own copy of the note's document,
	whose updates are passed on by hand (`deliver`), so what each had received when it made a change is exact.
*/

/** A view that carries structural changes: `made` queues them, `got` records each text and the changes that came with it. */
function carryingView(text = '') {
	const view = {
		text_: text,
		made: [] as Record<string, unknown>[],
		got: [] as { text: string; ops?: readonly ArrivedOp[] }[],
		text() {
			return view.text_;
		},
		incoming(t: string, ops?: readonly ArrivedOp[]) {
			view.got.push({ text: t, ops });
			view.text_ = t;
			return false;
		},
		sent(t: string) {
			view.sends.push(t);
		},
		/** Each `sent` the binding made. */
		sends: [] as string[],
		ops() {
			return view.made.splice(0);
		}
	};
	return view;
}

/** A note in the segments `docs` (one, unless several are given). */
function noteOf(...docs: Y.Doc[]): LiveNote {
	const texts = () => docs.map((d) => d.getText('content'));
	return { fileId: 'f', doc: docs[0], text: texts()[0], segments: texts, keys: () => docs.map((_, i) => (i ? `f~${i}` : 'f')), onLayout() {}, awareness: null as never, level: 'edit', onClosed() {}, close() {}, release() {} } as LiveNote;
}

/** Two devices with the same document; each one's view and binding. */
function twoDevices(text: string) {
	const a = new Y.Doc();
	a.getText('content').insert(0, text);
	const b = new Y.Doc();
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	const viewA = carryingView(text);
	const viewB = carryingView(text);
	return { a, b, viewA, viewB, liveA: new LiveText(noteOf(a), viewA), liveB: new LiveText(noteOf(b), viewB) };
}

/** Passes on to `to` everything `from` has that it lacks. */
const deliver = (from: Y.Doc, to: Y.Doc) => Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

/** The structural changes handed to a view so far (without their author's random name). */
const handed = (view: ReturnType<typeof carryingView>) => view.got.flatMap((g) => g.ops ?? []).map(({ author: _author, ...rest }) => rest);

test('a structural change goes into the document in the same update as the text it rewrote', () => {
	const { a, viewA, liveA } = twoDevices('x\n');
	const updates: Uint8Array[] = [];
	a.on('update', (update: Uint8Array) => updates.push(update));
	viewA.text_ = 'y\n';
	viewA.made.push({ id: 'op1' });
	liveA.sync();
	expect(updates).toHaveLength(1);
	// Another device that gets that one update has both.
	const fresh = new Y.Doc();
	Y.applyUpdate(fresh, Y.encodeStateAsUpdate(a));
	expect(fresh.getText('content').toString()).toBe('y\n');
	expect((fresh.getArray(LIVE_OPS_KEY).toArray() as { op: unknown }[]).map((e) => e.op)).toEqual([{ id: 'op1' }]);
});

test("a change is handed over with how many of this device's latest sends its author hadn't received", () => {
	const { a, b, viewA, viewB, liveA, liveB } = twoDevices('x\n');
	viewA.text_ = 'x\nfirst\n';
	liveA.sync();
	deliver(a, b);
	viewA.text_ = 'x\nfirst\nsecond\n';
	liveA.sync();
	// Basia's change: made having received Arthur's first send, not his second.
	viewB.made.push({ id: 'b1' });
	viewB.text_ = `${viewB.text_}b\n`;
	liveB.sync();
	deliver(b, a);
	expect(handed(viewA)).toEqual([{ op: { id: 'b1' }, unseen: 1, gap: false }]);
	// One made after receiving both raced neither.
	deliver(a, b);
	viewB.made.push({ id: 'b2' });
	liveB.sync();
	deliver(b, a);
	expect(handed(viewA).at(-1)).toEqual({ op: { id: 'b2' }, unseen: 0, gap: false });
});

test('a view holding what arrived sends nothing, and a change it makes meanwhile is taken as made from what it last showed', () => {
	const a = new Y.Doc();
	a.getText('content').insert(0, 'x\n');
	const b = new Y.Doc();
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	const viewA = carryingView('x\n');
	const viewB = carryingView('x\n');
	let holding = false;
	const liveA = new LiveText(noteOf(a), viewA);
	const liveB = new LiveText(noteOf(b), Object.assign(viewB, { held: () => holding }));
	viewA.text_ = 'x\nfirst\n';
	liveA.sync();
	holding = true;
	deliver(a, b);
	const updates: Uint8Array[] = [];
	b.on('update', (update: Uint8Array) => updates.push(update));
	viewB.made.push({ id: 'b1' });
	viewB.text_ = `${viewB.text_}b\n`;
	liveB.sync();
	expect(updates).toEqual([]);
	holding = false;
	liveB.sync();
	expect(updates).toHaveLength(1);
	deliver(b, a);
	// (Arthur's first send had arrived, but what Basia showed when she made it didn't have it.)
	expect(handed(viewA)).toEqual([{ op: { id: 'b1' }, unseen: 1, gap: false }]);
});

test('a send that only removed text counts as not received until something sent after it was', () => {
	const { a, b, viewA, viewB, liveA, liveB } = twoDevices('x\ngone\n');
	viewA.text_ = 'x\n';
	liveA.sync();
	deliver(a, b);
	// Received, but the clock can't say so: taken as raced (harmless, see `LiveText.unseen`).
	viewB.made.push({ id: 'b1' });
	liveB.sync();
	deliver(b, a);
	expect(handed(viewA).at(-1)?.unseen).toBe(1);
	viewA.text_ = 'x\nnew\n';
	liveA.sync();
	deliver(a, b);
	viewB.made.push({ id: 'b2' });
	liveB.sync();
	deliver(b, a);
	expect(handed(viewA).at(-1)).toEqual({ op: { id: 'b2' }, unseen: 0, gap: false });
});

test("an author's change whose earlier ones were pruned before they arrived says so", () => {
	const { a, b, viewA, viewB, liveB } = twoDevices('x\n');
	for (let i = 1; i <= 12; i++) {
		viewB.made.push({ id: `b${i}` });
		liveB.sync();
	}
	// (Each binding keeps its own last 10: the first two never reach Arthur.)
	expect(b.getArray(LIVE_OPS_KEY).length).toBe(10);
	deliver(b, a);
	const got = handed(viewA);
	expect(got.map((g) => g.op.id)).toEqual(['b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11', 'b12']);
	expect(got.map((g) => g.gap)).toEqual([true, false, false, false, false, false, false, false, false, false]);
});

/** A view as `carryingView`'s, whose changes with `now` are only for those in the note at that moment. */
const agreeingView = (text: string) => Object.assign(carryingView(text), { momentary: (op: Record<string, unknown>) => 'now' in op });

/** One send of `view`'s with `ops` in it. */
function sends(view: ReturnType<typeof carryingView>, live: LiveText, ...ops: Record<string, unknown>[]) {
	view.made.push(...ops);
	live.sync();
}

/** A change agreed with the others first, as a spreadsheet makes it: asked in one send, made with its "done" in the next. */
function agreed(view: ReturnType<typeof carryingView>, live: LiveText, id: string) {
	sends(view, live, { now: `asks ${id}` });
	sends(view, live, { id }, { now: `done ${id}` });
}

for (const [changes, missing] of [[4, 0], [10, 0], [11, 1]]) {
	test(`${changes} changes agreed with others first are ${missing ? `the last ten for somebody who was away, who is told that ${missing} is missing` : 'all there for somebody who was away'}`, () => {
		const { a, b, viewA, viewB } = twoDevices('x\n');
		const agreeing = agreeingView('x\n');
		const live = new LiveText(noteOf(b), agreeing);
		for (let i = 1; i <= changes; i++) agreed(agreeing, live, `b${i}`);
		deliver(b, a);
		const got = handed(viewA).filter(({ op }) => 'id' in op);
		expect(got.map(({ op }) => op.id)).toEqual(Array.from({ length: changes - missing }, (_, i) => `b${i + 1 + missing}`));
		expect(got.map(({ gap }) => gap)).toEqual(got.map((_, i) => i < missing));
		expect(viewB.got.at(-1)?.text).toBe('x\n');
	});
}

test('attempts the others refused take no change out of the array', () => {
	const { a, b, viewA } = twoDevices('x\n');
	const viewB = agreeingView('x\n');
	const live = new LiveText(noteOf(b), viewB);
	agreed(viewB, live, 'b1');
	for (let i = 0; i < 12; i++) {
		sends(viewB, live, { now: `asks r${i}` });
		sends(viewB, live, { now: `withdraws r${i}` });
	}
	deliver(b, a);
	expect(handed(viewA).filter(({ op }) => 'id' in op)).toEqual([{ op: { id: 'b1' }, unseen: 0, gap: false }]);
});

test('a device that lags behind and gets ten entries at once still finds each: a change done, attempts refused, the next change', () => {
	const { a, b, viewA } = twoDevices('x\n');
	const viewB = agreeingView('x\n');
	const live = new LiveText(noteOf(b), viewB);
	for (let i = 0; i < 5; i++) agreed(viewB, live, `before${i}`);
	deliver(b, a);
	const had = handed(viewA).length;
	sends(viewB, live, { now: 'asks 1' });
	sends(viewB, live, { id: '1' }, { now: 'done 1' });
	for (const n of [2, 3]) {
		sends(viewB, live, { now: `asks ${n}` });
		sends(viewB, live, { now: `withdraws ${n}` });
	}
	agreed(viewB, live, '4');
	deliver(b, a);
	expect(handed(viewA).slice(had).map(({ op }) => op.now ?? op.id)).toEqual(['asks 1', '1', 'done 1', 'asks 2', 'withdraws 2', 'asks 3', 'withdraws 3', 'asks 4', '4', 'done 4']);
	expect(handed(viewA).slice(had).every(({ gap }) => !gap)).toBe(true);
});

test('a change still there in 0.8.3 with every later one, whoever made them, is there now: many openings, some alone, some with others, some refused', () => {
	/** How many of the latest `made` changes `there` holds, none missing between them. */
	const unbroken = (there: Set<unknown>, made: number) => {
		let n = 0;
		while (there.has(made - n)) n++;
		return n;
	};
	const sooner: string[] = [];
	let longer = 0;
	for (let seed = 1; seed <= 20; seed++) {
		let state = seed * 7919;
		/** A number below `n`, the same row of them for the same `seed`. */
		const pick = (n: number) => (state = (state * 48271) % 0x7fffffff) % n;
		const doc = new Y.Doc();
		doc.getText('content').insert(0, 'x\n');
		const openings = Array.from({ length: 2 + pick(9) }, () => agreeingView('x\n')).map((view) => ({ view, live: new LiveText(noteOf(doc), view) }));
		/** The array as 0.8.3 leaves it: each opening's last ten entries of both kinds, and fifty in all. */
		let before: { by: number; id: unknown }[] = [];
		let made = 0;
		for (let step = 0; step < 90; step++) {
			// (Mostly one opening after another, as in a day; now and then another in between.)
			const by = pick(4) ? Math.floor((step * openings.length) / 90) : pick(openings.length);
			const kind = pick(5);
			const change = kind < 2 ? [{ id: ++made }] : [];
			const send = [...change, ...(kind ? [{ now: 'asks, answers, done or withdraws' }] : [])];
			sends(openings[by].view, openings[by].live, ...send);
			before.push(...send.map((op) => ({ by, id: (op as { id?: number }).id })));
			const own = before.filter((entry) => entry.by === by).slice(-10);
			before = before.filter((entry) => entry.by !== by || own.includes(entry)).slice(-50);
			const now = unbroken(new Set((doc.getArray(LIVE_OPS_KEY).toArray() as { op: { id?: number } }[]).map(({ op }) => op.id)), made);
			const then = unbroken(new Set(before.map(({ id }) => id)), made);
			if (now < then) sooner.push(`seed ${seed}, step ${step}: ${now}, not ${then}`);
			longer += now - then;
		}
	}
	expect(sooner).toEqual([]);
	// (The steps do reach what 0.8.3 loses, or the comparison would say nothing.)
	expect(longer).toBeGreaterThan(1000);
});

test('the array keeps at most 50 entries, the oldest going first', () => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'x\n');
	const lives = Array.from({ length: 6 }, () => carryingView('x\n')).map((view) => ({ view, live: new LiveText(noteOf(doc), view) }));
	for (const { view, live } of lives) {
		for (let i = 0; i < 10; i++) {
			view.made.push({ id: `op${i}` });
			live.sync();
		}
	}
	expect(doc.getArray(LIVE_OPS_KEY).length).toBe(50);
});

test('a note in several segments carries no structural changes, and is handed none', () => {
	const first = new Y.Doc();
	first.getText('content').insert(0, 'x\n');
	const second = new Y.Doc();
	second.getText('content').insert(0, 'y\n');
	// Another device's entry, as if written while the note was in one segment.
	first.getArray(LIVE_OPS_KEY).push([{ author: 'other', seq: 1, op: { id: 'o1' }, seen: Y.encodeStateVector(first) }]);
	const view = carryingView('x\ny\n');
	const live = new LiveText(noteOf(first, second), view);
	first.getArray(LIVE_OPS_KEY).push([{ author: 'other', seq: 2, op: { id: 'o2' }, seen: Y.encodeStateVector(first) }]);
	view.made.push({ id: 'mine' });
	view.text_ = 'x\ny\nz\n';
	live.sync();
	expect(first.getArray(LIVE_OPS_KEY).length).toBe(2);
	expect(handed(view)).toEqual([]);
	expect(first.getText('content').toString() + second.getText('content').toString()).toBe('x\ny\nz\n');
});

test('a view that carries no structural changes never touches the array', () => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'x\n');
	const view = recordingView('x\n');
	const live = new LiveText(noteOf(doc), view);
	view.text_ = 'x\ny\n';
	live.sync();
	expect(doc.share.has(LIVE_OPS_KEY)).toBe(false);
});

test("after the note's documents are started again from text, what the new ones hold is history, never handed over", async () => {
	const n = swappingNote('a\n');
	const view = carryingView('a\n');
	const live = new LiveText(n.note, view);
	n.swap();
	// (The server's new document holds an entry from before: not a change made now.)
	n.whole('a\n', (doc) => doc.getArray(LIVE_OPS_KEY).push([{ author: 'other', seq: 5, op: { id: 'old' }, seen: new Uint8Array([0]) }]));
	await Bun.sleep(0);
	n.note.segments()[0].insert(0, 'b\n');
	await Bun.sleep(0);
	expect(handed(view)).toEqual([]);
	live.close();
});

test("a structural change made after the note's documents were started again with the same text is still carried", async () => {
	const n = swappingNote('a\n');
	const view = carryingView('a\n');
	const live = new LiveText(n.note, view);
	n.swap();
	n.whole('a\n');
	await Bun.sleep(0);
	view.made.push({ id: 'after' });
	view.text_ = 'a\nb\n';
	live.sync();
	expect((n.note.segments()[0].doc!.getArray(LIVE_OPS_KEY).toArray() as { op: unknown }[]).map((e) => e.op)).toEqual([{ id: 'after' }]);
	live.close();
});

test('a structural change that leaves the text as it was is a send of its own, not part of the next one', () => {
	const { a, b, viewA, viewB, liveA, liveB } = twoDevices('x\n');
	// (A row inserted below the last record: the change goes, the text stays.)
	viewA.made.push({ id: 'below' });
	liveA.sync();
	expect(viewA.sends).toEqual(['x\n']);
	deliver(a, b);
	viewA.text_ = 'x\ny\n';
	liveA.sync();
	// Basia had the change, not the text after it: one send raced, not both.
	viewB.made.push({ id: 'b1' });
	liveB.sync();
	deliver(b, a);
	expect(handed(viewA).at(-1)).toEqual({ op: { id: 'b1' }, unseen: 1, gap: false });
});

test("each change is handed over with its author's name, the same for all of one binding's", () => {
	const { a, b, viewA, viewB, liveB } = twoDevices('x\n');
	viewB.made.push({ id: 'b1' }, { id: 'b2' });
	liveB.sync();
	deliver(b, a);
	const authors = viewA.got.flatMap((g) => g.ops ?? []).map((g) => g.author);
	expect(authors).toHaveLength(2);
	expect(new Set(authors).size).toBe(1);
});

/** A document edited in `sessions` past sessions, each its own client. */
function editedIn(sessions: number): Y.Doc {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'x\n');
	// (Each without the ones before it: only their number counts here, and a thousand copies of the note took 12 s.)
	const past = Array.from({ length: sessions }, (_, i) => {
		const session = new Y.Doc();
		session.getText('content').insert(0, `s${i}\n`);
		return Y.encodeStateAsUpdate(session);
	});
	if (past.length) Y.applyUpdate(doc, Y.mergeUpdates(past));
	return doc;
}

test("an entry's state vector is whole up to 1000 clients, and cut to those seen sending while bound past that", () => {
	const measure = (sessions: number) => {
		const doc = editedIn(sessions);
		const view = carryingView(doc.getText('content').toString());
		const live = new LiveText(noteOf(doc), view);
		const updates: Uint8Array[] = [];
		doc.on('update', (u: Uint8Array) => updates.push(u));
		view.made.push({ id: 'op', kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: 1, before: 'h' });
		live.sync();
		const entry = doc.getArray(LIVE_OPS_KEY).get(0) as { seen: Uint8Array; partial?: true };
		return { clients: Y.decodeStateVector(entry.seen).size, partial: entry.partial ?? false, bytes: updates[0].length };
	};
	const twenty = measure(20);
	expect(twenty).toMatchObject({ clients: 21, partial: false });
	// (About 220 bytes on the wire with 20 past sessions; see the report in the commit.)
	expect(twenty.bytes).toBeLessThan(400);
	const most = measure(999);
	expect(most).toMatchObject({ clients: 1000, partial: false });
	// (About 8 bytes a client.)
	expect(most.bytes).toBeLessThan(10_000);
	const past = measure(1000);
	expect(past).toMatchObject({ partial: true });
	expect(past.clients).toBeLessThanOrEqual(1000);
	expect(past.bytes).toBeLessThan(400);
});

test("a device left out of a cut state vector is handed the change as unknown (a gap), never as raced by nothing", () => {
	const doc = editedIn(1000);
	const other = new Y.Doc();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	const text = doc.getText('content').toString();
	const viewA = carryingView(text);
	const viewB = carryingView(text);
	const liveA = new LiveText(noteOf(doc), viewA);
	const liveB = new LiveText(noteOf(other), viewB);
	// Basia sends (her client isn't among those Arthur sees sending), then Arthur's change, made without it.
	viewB.text_ = `${text}b\n`;
	liveB.sync();
	viewA.made.push({ id: 'a1' });
	liveA.sync();
	deliver(doc, other);
	expect(handed(viewB)).toEqual([{ op: { id: 'a1' }, unseen: 0, gap: true }]);
});

test('released, the note is let go without its document written over the file; nothing more goes either way', async () => {
	const doc = new Y.Doc();
	doc.getText('content').insert(0, 'a\n');
	const calls: string[] = [];
	const note = {
		fileId: 'f',
		doc,
		segments: () => [doc.getText('content')],
		keys: () => ['f'],
		onLayout() {},
		awareness: null as never,
		level: 'edit' as const,
		onClosed() {},
		close: () => calls.push('close'),
		release: (base?: string) => calls.push(`release ${base ?? '(agreed)'}`)
	};
	const view = recordingView('a\n');
	const live = new LiveText(note as unknown as LiveNote, view);
	const handed = view.got.length;
	live.release();
	expect(calls).toEqual(['release (agreed)']);
	// Let go: someone else's change doesn't reach the view, and a change of the view's isn't sent.
	doc.getText('content').insert(0, 'theirs ');
	view.text_ = 'a\nmine\n';
	live.changed();
	live.sync();
	await Bun.sleep(0);
	expect(view.got.length).toBe(handed);
	expect(doc.getText('content').toString()).toBe('theirs a\n');
	// Once only, whichever way it's let go again.
	live.release('x');
	live.close();
	expect(calls).toEqual(['release (agreed)']);
	// A base, when given, is what the file is merged against.
	const again = new LiveText(note as unknown as LiveNote, recordingView('theirs a\n'));
	again.release('saved\n');
	expect(calls).toEqual(['release (agreed)', 'release saved\n']);
});

/** A note of one segment over `doc`, for two devices exchanging updates by hand. */
function noteOver(doc: Y.Doc, key = 'f') {
	const note = {
		fileId: key,
		doc,
		text: doc.getText('content'),
		segments: () => [doc.getText('content')],
		keys: () => [key],
		ready: () => true,
		onLayout() {},
		awareness: null as never,
		level: 'edit' as const,
		onClosed() {},
		close() {}
	};
	return note as unknown as LiveNote;
}

test('a mark is where the document is once the view’s change is in; another device covers it once that change arrived', async () => {
	const a = new Y.Doc();
	const b = new Y.Doc();
	const va = recordingView('one\n');
	const vb = recordingView('');
	const la = new LiveText(noteOver(a), va);
	const lb = new LiveText(noteOver(b), vb);
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	await Promise.resolve();
	va.text_ = 'one\ntwo\n';
	la.changed();
	// (Sent at once by the mark itself, not a task later.)
	const mark = la.mark()!;
	expect(a.getText('content').toString()).toBe('one\ntwo\n');
	expect(lb.covers(mark)).toBe(false);
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	// (What arrives is handed to the view as it arrives: covered means the view has it.)
	expect(vb.text()).toBe('one\ntwo\n');
	expect(lb.covers(mark)).toBe(true);
	la.close();
	lb.close();
});

test('no mark while the view holds its sends (a sort being agreed), and none can be covered through a segment that isn’t there', () => {
	const doc = new Y.Doc();
	let withheld = true;
	const view = { ...recordingView('x\n'), withholds: () => withheld };
	const live = new LiveText(noteOver(doc), view);
	expect(live.mark()).toBeNull();
	withheld = false;
	expect(live.mark()).not.toBeNull();
	const other = new LiveText(noteOver(new Y.Doc(), 'g'), recordingView(''));
	expect(other.covers({ f: [1, 1] })).toBeNull();
	live.close();
	other.close();
});

test('a change that only takes text out moves no clock: it is said to be in the document, by a mark that names nothing', async () => {
	const a = new Y.Doc();
	const va = recordingView();
	const la = new LiveText(noteOver(a), va);
	va.text_ = 'one\ntwo\n';
	la.changed();
	expect(Object.keys(la.mark()!)).toEqual(['f']);
	va.text_ = 'one\n';
	la.changed();
	expect(la.mark()).toEqual({});
	expect(a.getText('content').toString()).toBe('one\n');
	// (And once more is written, the clock says it all again: updates of one device arrive in order.)
	va.text_ = 'one\nthree\n';
	la.changed();
	expect(Object.keys(la.mark()!)).toEqual(['f']);
	la.close();
});

test('nothing is covered while the view holds back what arrived: it shows none of it yet', () => {
	const doc = new Y.Doc();
	let held = false;
	const live = new LiveText(noteOver(doc), { ...recordingView('x\n'), held: () => held });
	const mark = live.mark()!;
	expect(live.covers(mark)).toBe(true);
	held = true;
	expect(live.covers(mark)).toBe(false);
	live.close();
});

test('a view that threw at what arrived covers nothing and marks nothing, until it is written again', async () => {
	const a = new Y.Doc();
	const b = new Y.Doc();
	a.getText('content').insert(0, 'one\n');
	const va = recordingView();
	const vb = recordingView();
	const la = new LiveText(noteOver(a), va);
	let broken = false;
	let unreadable = false;
	const incoming = vb.incoming.bind(vb);
	const lb = new LiveText(noteOver(b), {
		...vb,
		text() {
			if (unreadable) throw new Error('not to be read');
			return vb.text();
		},
		sent: () => {},
		incoming(text) {
			if (broken) throw new Error('drawn wrong');
			return incoming(text);
		}
	});
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	expect(lb.mark()).not.toBeNull();

	const said = console.error;
	console.error = () => {};
	try {
		broken = true;
		va.text_ = 'one\ntwo\n';
		la.changed();
		const mark = la.mark()!;
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		await Promise.resolve();
		// (Its document has the change; what it shows doesn't.)
		expect(b.getText('content').toString()).toBe('one\ntwo\n');
		expect([vb.text(), lb.covers(mark), lb.mark()]).toEqual(['one\n', false, null]);

		broken = false;
		lb.sync();
		expect([vb.text(), lb.covers(mark)]).toEqual(['one\ntwo\n', true]);

		// (One that can't even be read: asked, it answers, and throws at nobody.)
		unreadable = true;
		expect(lb.mark()).toBeNull();
	} finally {
		console.error = said;
	}
	la.close();
	lb.close();
});
