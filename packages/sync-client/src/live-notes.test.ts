import { describe, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { fromBase64, toBase64 } from '@oxidian/protocol';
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
