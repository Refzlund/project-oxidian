import { describe, expect, test } from 'bun:test';
import { applyAwarenessUpdate, Awareness } from 'y-protocols/awareness';
import { textOf, Y } from '@oxidian/notes';
import { decodeFrame, FRAME, fromBase64, LIMITS, toBase64 } from '@oxidian/protocol';
import type { Api } from './api';
import type { Connection } from './connection';
import { EDITED_NOTES, NoteDocs } from './live-notes';
import { MemoryStore } from './memory';
import { realClock } from './ports';

/** A note's documents with no network: `hasState` reads only what this device holds. */
function docs(store = new MemoryStore()) {
	return { store, notes: new NoteDocs(null as unknown as Api, store, null as unknown as Connection, realClock, () => {}, { name: 'd', color: '#000' }) };
}

describe('whether this device holds a note’s Yjs state', () => {
	test('nothing held, or only an empty document saved: no state', async () => {
		const { store, notes } = docs();
		expect(await notes.hasState('n1')).toBe(false);
		await store.set('doc:n1', Y.encodeStateAsUpdate(new Y.Doc()));
		expect(await notes.hasState('n1')).toBe(false);
	});

	test('a saved document with content counts without loading it; a loaded one counts once it has content', async () => {
		const saved = new Y.Doc();
		textOf(saved).insert(0, 'alpha');
		const { store, notes } = docs();
		await store.set('doc:n1', Y.encodeStateAsUpdate(saved));
		expect(await notes.hasState('n1')).toBe(true);

		const loaded = docs();
		const doc = await loaded.notes.doc('n2');
		expect(await loaded.notes.hasState('n2')).toBe(false);
		textOf(doc).insert(0, 'beta');
		expect(await loaded.notes.hasState('n2')).toBe(true);
	});

	test("a note in several segments has state when any of them does", async () => {
		const { store, notes } = docs();
		await notes.setLayout('n3', { layout: 1, keys: ['n3~1', 'n3~2'] });
		expect(await notes.hasState('n3')).toBe(false);
		const second = new Y.Doc();
		textOf(second).insert(0, 'two');
		await store.set('doc:n3~2', Y.encodeStateAsUpdate(second));
		expect(await notes.hasState('n3')).toBe(true);
	});
});

/**
 * Notes over a stand-in server (one Yjs document per segment key), with no socket, a clock run by hand, and
 * `noteUpdate` and `mark` that can be held until released.
 */
function overHttp() {
	const server = new Map<string, Y.Doc>();
	const serverDoc = (key: string) => server.get(key) ?? server.set(key, new Y.Doc()).get(key)!;
	const held = { update: null as Promise<void> | null, mark: null as Promise<void> | null };
	const marks: number[] = [];
	const api = {
		// A split is taken as proposed: the new layout's keys are the note's id with a number per new segment.
		proposeLayout: async (fileId: string, change: { base: number; segments: string[] }) => ({
			layout: change.base + 1,
			keys: change.segments.map((_, i) => `${fileId}~${i + 1}`)
		}),
		noteState: async (key: string, sv: string) => ({
			update: toBase64(Y.encodeStateAsUpdate(serverDoc(key), fromBase64(sv))),
			sv: toBase64(Y.encodeStateVector(serverDoc(key)))
		}),
		noteUpdate: async (key: string, update: string) => {
			if (held.update) await held.update;
			Y.applyUpdate(serverDoc(key), fromBase64(update));
		},
		mark: async (n: number) => {
			if (held.mark) await held.mark;
			marks.push(n);
		}
	};
	let timers: (() => void)[] = [];
	const clock = { now: () => 0, after: (_ms: number, fn: () => void) => (timers.push(fn), () => (timers = timers.filter((t) => t !== fn))) };
	const store = new MemoryStore();
	const notes = new NoteDocs(api as unknown as Api, store, { connected: false, send: () => false } as unknown as Connection, clock, () => {}, { name: 'd', color: '#000' });
	const hold = (what: 'update' | 'mark') => {
		let release = () => {};
		held[what] = new Promise((resolve) => (release = resolve));
		return () => {
			held[what] = null;
			release();
		};
	};
	const runTimers = () => {
		for (const fn of timers.splice(0)) fn();
	};
	return { notes, store, hold, runTimers, marks, text: (key: string) => textOf(serverDoc(key)).toString() };
}

describe('edits over HTTP, with no socket', () => {
	test('an edit made while a sync is sending stays to be sent, and the next catch-up sends it', async () => {
		const s = overHttp();
		const doc = await s.notes.doc('n1');
		textOf(doc).insert(0, 'first ');
		const release = s.hold('update');
		const flush = s.notes.flush();
		await Bun.sleep(1);
		textOf(doc).insert(6, 'second');
		// The edit's own catch-up comes due while this one is still out: it joins it, and sends nothing new.
		s.runTimers();
		release();
		await flush;
		expect(s.text('n1')).toBe('first ');
		expect(s.notes.pending()).toBe(true);
		// A catch-up was asked for again, so the edit goes up with no other edit needed.
		s.runTimers();
		await Bun.sleep(5);
		expect(s.text('n1')).toBe('first second');
		expect(s.notes.pending()).toBe(false);
	});

	test("a mark the server took lists as sent only the edits it counted, not one made while it was out", async () => {
		const s = overHttp();
		const one = await s.notes.doc('n1');
		textOf(one).insert(0, 'one');
		await s.notes.flush();
		const release = s.hold('mark');
		s.runTimers();
		await Bun.sleep(1);
		// While the mark (counting the first edit) is out, another note is edited.
		const two = await s.notes.doc('n2');
		textOf(two).insert(0, 'two');
		release();
		await Bun.sleep(1);
		await s.notes.saved();
		expect(s.marks).toEqual([1]);
		expect((await s.store.get<[string, number][]>(EDITED_NOTES))?.map(([id]) => id)).toEqual(['n2']);
	});
});

describe("an opening's callbacks", () => {
	/** The server's answer to opening `fileId` in one segment, with the person's `level`. */
	const opened = (fileId: string, level: 'read' | 'edit') =>
		({ t: 'opened', file: fileId, keys: [fileId], layout: 0, level, update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) }) as never

	test('go with it when it ends: another opening of the note still gets them, the ended one never again', async () => {
		const { notes } = overHttp();
		const first = await notes.open('n1');
		const second = await notes.open('n1');
		const heard: string[] = [];
		first.onLevel?.(() => heard.push('first level'));
		first.onLayout(() => heard.push('first layout'));
		first.onClosed(() => heard.push('first closed'));
		second.onLevel?.(() => heard.push('second level'));
		second.onClosed(() => heard.push('second closed'));
		first.release();
		notes.handle(opened('n1', 'read'));
		notes.handle({ t: 'closed', file: 'n1', reason: 'deleted' } as never);
		expect(heard).toEqual(['second level', 'second closed']);
	});

	test('a note started again from the server calls only the openings still open', async () => {
		const { notes } = overHttp();
		const first = await notes.open('n1');
		const second = await notes.open('n1');
		const heard: string[] = [];
		first.onLayout(() => heard.push('first'));
		second.onLayout(() => heard.push('second'));
		first.release();
		await notes.reset('n1');
		expect(heard).toEqual(['second']);
	});

	test('a callback that ends its own opening leaves the next one still called (closed, dropped, a new level, new segments)', async () => {
		const events = ['closed', 'dropped', 'level', 'started again', 'segments from the server', 'split here'] as const;
		for (const event of events) {
			const { notes } = overHttp();
			const first = await notes.open('n1');
			const second = await notes.open('n1');
			const heard: string[] = [];
			for (const [name, opening] of [['first', first], ['second', second]] as const) {
				const letGo = () => {
					heard.push(name);
					opening.release();
				};
				if (event === 'level') opening.onLevel?.(letGo);
				else if (event === 'closed' || event === 'dropped') opening.onClosed(letGo);
				else opening.onLayout(letGo);
			}
			if (event === 'closed') notes.handle({ t: 'closed', file: 'n1', reason: 'deleted' } as never);
			if (event === 'dropped') await notes.drop('n1');
			if (event === 'level') notes.handle(opened('n1', 'read'));
			if (event === 'started again') await notes.reset('n1');
			if (event === 'segments from the server') await notes.adoptLayout('n1', { layout: 1, keys: ['n1', 'n1~2'] });
			if (event === 'split here') {
				// Past the size a segment is split at.
				first.text.insert(0, 'x'.repeat(LIMITS.segmentSplitAt + 1));
				await notes.checkLayout('n1');
			}
			expect({ event, heard }).toEqual({ event, heard: ['first', 'second'] });
		}
	});
});

describe('closing an opening', () => {
	/** Notes over a socket that keeps what goes out, by kind, in order; the clock moves only by `later`. */
	function overSocket() {
		const sent: string[] = [];
		/** The awareness frames, as sent. */
		const awareness: Uint8Array[] = [];
		let timers: (() => void)[] = [];
		let now = 0;
		const clock = { now: () => now, after: (_ms: number, fn: () => void) => (timers.push(fn), () => (timers = timers.filter((t) => t !== fn))) };
		const kind = (data: string | Uint8Array) => (typeof data === 'string' ? (JSON.parse(data) as { t: string }).t : decodeFrame(data)?.type === FRAME.awareness ? 'awareness' : 'update');
		const conn = {
			connected: true,
			send: (data: string | Uint8Array) => {
				sent.push(kind(data));
				if (kind(data) === 'awareness') awareness.push(decodeFrame(data as Uint8Array)!.payload);
				return true;
			}
		};
		const api = { noteState: async () => ({ update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) }) };
		const notes = new NoteDocs(api as unknown as Api, new MemoryStore(), conn as unknown as Connection, clock, () => {}, { name: 'd', color: '#000' });
		const opened = { t: 'opened', file: 'n1', keys: ['n1'], layout: 0, level: 'edit', update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) } as never;
		return { notes, sent, awareness, opened, runTimers: () => timers.splice(0).forEach((fn) => fn()), later: () => void (now += 60_000) };
	}

	/**
	 * An edit waiting for its batch (one went out a moment ago), then the opening closes and the device's awareness
	 * changes: as \`ViewBindings.unbind\` lets a sheet go. What others receive, from the edit on.
	 */
	async function closeWithEditWaiting(openings: number) {
		const { notes, sent, opened, runTimers, later } = overSocket();
		const opening = Array.from({ length: openings }, () => notes.open('n1'));
		await Bun.sleep(0);
		notes.handle(opened);
		const handles = await Promise.all(opening);
		const [first] = handles;
		// (A while after opening: the awareness goes out at once when it changes, as it does after a quiet spell.)
		later();
		first.text.insert(0, 'a');
		await Bun.sleep(0);
		first.text.insert(1, 'b');
		const from = sent.length;
		first.close();
		first.awareness.setLocalStateField('sheetLive', null);
		// (The task's own sends first, then the batch's timer, as in time: a timer never fires before them.)
		await Bun.sleep(0);
		runTimers();
		await Bun.sleep(0);
		return sent.slice(from);
	}

	test("the last edits go before anything of the device's awareness: the note open once", async () => {
		const after = await closeWithEditWaiting(1);
		expect(after[0]).toBe('update');
	});

	test("the last edits go before anything of the device's awareness: the note open twice here (another pane), the other staying", async () => {
		const after = await closeWithEditWaiting(2);
		expect(after.filter((k) => k !== 'close')[0]).toBe('update');
		expect(after).toContain('awareness');
	});

	test("changes of the device's awareness made in one task go out as one frame: a part cleared and said again is never seen gone", async () => {
		const { notes, awareness: frames, opened, later } = overSocket();
		const opening = [notes.open('n1'), notes.open('n1')];
		await Bun.sleep(0);
		notes.handle(opened);
		const [first] = await Promise.all(opening);
		later();
		const from = frames.length;
		first.awareness.setLocalStateField('sheetLive', null);
		first.awareness.setLocalStateField('sheetLive', { barrier: 1, writes: true });
		await Bun.sleep(0);
		const sent = frames.slice(from);
		expect(sent).toHaveLength(1);
		const seen = new Awareness(new Y.Doc());
		applyAwarenessUpdate(seen, sent[0], 'test');
		expect(seen.getStates().get(first.awareness.clientID)?.sheetLive).toEqual({ barrier: 1, writes: true });
	});
});
