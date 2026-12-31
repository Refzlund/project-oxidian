import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { applyAwarenessUpdate, Awareness } from 'y-protocols/awareness';
import { joinTexts, textOf, Y } from '@oxidian/notes';
import { decodeFrame, FRAME, fromBase64, LIMITS, SyncError, toBase64, type ErrorCode, type FileMeta, type NoteStatesAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import type { Connection } from './connection';
import { EDITED_NOTES, NoteDocs, REMOTE, TOLD_MARK, type LiveNote } from './live-notes';
import { MemoryStore } from './memory';
/**
 * A note's documents with no network: `hasState` reads only what this device holds.
 * → GOTCHA: its clock never fires. On the real one, an edit's catch-up and layout check ran later against the
 *   missing network, and their reported failures landed in whichever test was running then.
 */
function docs(store = new MemoryStore(), api: Partial<Api> | null = null) {
	const never = { now: () => 0, after: () => () => {} };
	return { store, notes: new NoteDocs(api as Api, store, { connected: false, send: () => false } as unknown as Connection, never, () => {}, { name: 'd', color: '#000' }) };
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

describe('what of a note was seen here, for its delete', () => {
	/** A note with the text `mine`, and what somebody else then put before it, as an update. */
	async function note(mine = 'mine') {
		const { store, notes } = docs();
		const doc = await notes.doc('n1');
		textOf(doc).insert(0, mine);
		const theirs = new Y.Doc();
		Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
		textOf(theirs).insert(0, 'theirs ');
		return { store, notes, doc, mine: { n1: toBase64(Y.encodeStateVector(doc)) }, both: { n1: toBase64(Y.encodeStateVector(theirs)) }, comes: () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs), REMOTE) };
	}
	const had = (text: string) => (now: string) => now === text;
	/** A view has the note on the screen from here on, as the plugin's do: it hears when it's closed under it. */
	const show = (opened: LiveNote) => (opened.onClosed(() => {}), opened);
	const NONE = toBase64(Y.encodeStateVector(new Y.Doc()));

	test('nothing is said of one whose text was never here', async () => {
		expect(await docs().notes.seen('n1', had(''))).toBeUndefined();
	});

	test('what came from others counts once it is in the file, and not before', async () => {
		const { notes, mine, both, comes } = await note();
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		comes();
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		// (Written there, with more come meanwhile: that isn't in the file yet.)
		await notes.written('n1', 'mine');
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		await notes.written('n1', 'theirs mine');
		expect(await notes.seen('n1', had('theirs mine'))).toEqual(both);
		// (What is typed here from then on is no news from others.)
		expect(await notes.seen('n1', had('mine'))).toEqual({});
	});

	test('where the file has all of it, all of it was seen, however it came there', async () => {
		const { notes, both, comes } = await note();
		comes();
		expect(await notes.seen('n1', had('theirs mine'))).toEqual(both);
	});

	test('nothing is said of one that was only opened: no view has it, and no word that came is in the file', async () => {
		const { notes } = await note();
		(await notes.open('n1')).release();
		expect(await notes.seen('n1', had(''))).toEqual({});
	});

	test('of what came in several goes, nothing counts', async () => {
		const { notes, doc, mine, comes } = await note();
		comes();
		const more = new Y.Doc();
		Y.applyUpdate(more, Y.encodeStateAsUpdate(doc));
		textOf(more).insert(0, 'more of ');
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(more), REMOTE);
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
	});

	test('what came into it while a view had it was on the screen, saved or not', async () => {
		const { notes, both, comes } = await note();
		const open = show(await notes.open('n1'));
		comes();
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
		open.close();
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
		// (But not once it was forgotten.)
		await notes.drop('n1');
		textOf(await notes.doc('n1')).insert(0, 'again');
		expect(await notes.seen('n1', had('mine'))).toEqual({});
	});

	test('what came while it was only being opened wasn’t on any screen, and is once a view has it', async () => {
		const { notes, mine, both, comes } = await note();
		const open = await notes.open('n1');
		comes();
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		// (Let go of without a view: its tab was closed by then, or had been typed in.)
		(await notes.open('n1')).release();
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		show(open);
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
		open.release();
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
		// (An opening that has ended is no view.)
		open.onClosed(() => {});
		const more = new Y.Doc();
		Y.applyUpdate(more, Y.encodeStateAsUpdate(await notes.doc('n1')));
		textOf(more).insert(0, 'more of ');
		Y.applyUpdate(await notes.doc('n1'), Y.encodeStateAsUpdate(more), REMOTE);
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
	});

	test('what came before it was opened is read with the rest of it', async () => {
		const { notes, both, comes } = await note();
		comes();
		const open = show(await notes.open('n1'));
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
		open.close();
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
	});

	test('with its only view closed, what comes isn’t on the screen, though another pane is still opening it', async () => {
		const { notes, mine, both, comes } = await note();
		const first = show(show(await notes.open('n1')));
		const second = await notes.open('n1');
		const third = await notes.open('n1');
		first.close();
		third.close();
		show(third);
		comes();
		expect(await notes.seen('n1', had('mine'))).toEqual(mine);
		show(second);
		expect(await notes.seen('n1', had('mine'))).toEqual(both);
	});

	test('what comes while its text is being compared isn’t counted', async () => {
		const { notes, mine, comes } = await note();
		const isAll = async (text: string) => {
			await Promise.resolve();
			comes();
			return text === 'mine';
		};
		expect(await notes.seen('n1', isAll)).toEqual(mine);
	});

	test('of the server’s copy, taken in the place of what was written here, nothing counts until it is in the file or on the screen', async () => {
		const theirs = new Y.Doc();
		textOf(theirs).insert(0, 'theirs');
		const all = toBase64(Y.encodeStateVector(theirs));
		for (const isRead of [false, true]) {
			const { notes } = docs(undefined, { noteState: async () => ({ update: toBase64(Y.encodeStateAsUpdate(theirs)), sv: all }) });
			textOf(await notes.doc('n1')).insert(0, 'mine');
			show(await notes.open('n1')).close();
			const open = isRead ? show(await notes.open('n1')) : null;
			await notes.reset('n1');
			expect(await notes.seen('n1', had('mine'))).toEqual({ n1: isRead ? all : NONE });
			expect(await notes.seen('n1', had('theirs'))).toEqual({ n1: all });
			open?.close();
		}
	});

	test('cut into other parts while a view has it, all of it stays seen', async () => {
		const { notes, comes } = await note();
		const open = show(await notes.open('n1'));
		comes();
		await notes.setLayout('n1', { layout: 1, keys: ['n1~1', 'n1~2'] });
		for (const [key, text] of [['n1~1', 'theirs '], ['n1~2', 'mine']]) {
			const part = new Y.Doc();
			textOf(part).insert(0, text);
			Y.applyUpdate(await notes.doc(key), Y.encodeStateAsUpdate(part), REMOTE);
		}
		(notes as unknown as { layoutSwapped(fileId: string): void }).layoutSwapped('n1');
		open.close();
		const all = await Promise.all(['n1~1', 'n1~2'].map(async (key) => [key, toBase64(Y.encodeStateVector(await notes.doc(key)))]));
		expect(await notes.seen('n1', had('mine'))).toEqual(Object.fromEntries(all));
	});

	test('with an end of Oxidian in between nothing counts as seen, unless the file has it', async () => {
		const { store, notes, both, comes } = await note();
		comes();
		await notes.saved();
		const next = docs(store).notes;
		expect(await next.seen('n1', had('mine'))).toEqual({});
		expect(await next.seen('n1', had('theirs mine'))).toEqual(both);
	});

	test('cut into other parts before that was written, none of them counts as seen', async () => {
		const { notes, comes } = await note();
		comes();
		await notes.setLayout('n1', { layout: 1, keys: ['n1~1', 'n1~2'] });
		textOf(await notes.doc('n1~1')).insert(0, 'theirs ');
		textOf(await notes.doc('n1~2')).insert(0, 'mine');
		(notes as unknown as { layoutSwapped(fileId: string): void }).layoutSwapped('n1');
		expect(await notes.seen('n1', had('mine'))).toEqual({ 'n1~1': NONE, 'n1~2': NONE });
	});

	test('a note that was forgotten starts anew', async () => {
		const { notes, comes } = await note();
		comes();
		await notes.drop('n1');
		textOf(await notes.doc('n1')).insert(0, 'again');
		expect(await notes.seen('n1', had('mine'))).toEqual({});
	});
});

/** The state vector of a device that has nothing of a note. */
const NOTHING = toBase64(Y.encodeStateVector(new Y.Doc()));

/**
 * Notes over a stand-in server (one Yjs document per segment key), with no socket, a clock run by hand, and
 * `noteUpdate` and `mark` that can be held until released. A note the server rebuilt (`relayout`) refuses its old
 * segments (`old-epoch`) and keeps them to read (`noteRetired`), as the real server does.
 */
function overHttp() {
	const server = new Map<string, Y.Doc>();
	const serverDoc = (key: string) => server.get(key) ?? server.set(key, new Y.Doc()).get(key)!;
	const layouts = new Map<string, { layout: number; keys: string[] }>();
	const retired = new Map<string, Y.Doc>();
	const layoutOf = (fileId: string) => layouts.get(fileId) ?? { layout: 0, keys: [fileId] };
	const held = { update: null as Promise<void> | null, mark: null as Promise<void> | null };
	const marks: number[] = [];
	const stateOf = (doc: Y.Doc, sv: string) => ({ update: toBase64(Y.encodeStateAsUpdate(doc, fromBase64(sv))), sv: toBase64(Y.encodeStateVector(doc)) });
	const api = {
		// A split is taken as proposed: the new layout's keys are the note's id with a number per new segment.
		proposeLayout: async (fileId: string, change: { base: number; segments: string[] }) => ({
			layout: change.base + 1,
			keys: change.segments.map((_, i) => `${fileId}~${i + 1}`)
		}),
		noteState: async (key: string, sv: string) => {
			// (Only a note `relayout` rebuilt refuses keys: other tests take layouts this stand-in never made.)
			const rebuilt = layouts.get(key.split('~')[0]);
			if (rebuilt && !rebuilt.keys.includes(key)) throw new SyncError('old-epoch', 409);
			return stateOf(serverDoc(key), sv);
		},
		noteLayout: async (fileId: string) => layoutOf(fileId),
		news: 0,
		noteStates: async (ids: string[]): Promise<NoteStatesAnswer> => ({
			notes: ids.map((fileId) => ({ fileId, layout: layoutOf(fileId).layout, segments: layoutOf(fileId).keys.map((key) => ({ key, ...stateOf(serverDoc(key), NOTHING) })) })),
			missing: [],
			large: [],
			later: []
		}),
		noteRetired: async (key: string, sv: string) => {
			const doc = retired.get(key);
			if (!doc) throw new SyncError('not-found', 404);
			return stateOf(doc, sv);
		},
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
	/** Each wait asked of the clock. */
	const waits: number[] = [];
	const clock = { now: () => 0, after: (ms: number, fn: () => void) => (waits.push(ms), timers.push(fn), () => (timers = timers.filter((t) => t !== fn))) };
	/** The notes whose files it asked to be written. */
	const changed: string[] = [];
	const store = new MemoryStore();
	// No socket: what would go on it is kept (control messages, as text), and nothing is sent.
	const sent: string[] = [];
	const conn = { connected: false, send: (data: unknown) => (typeof data === 'string' && sent.push(data), false) };
	const notes = new NoteDocs(api as unknown as Api, store, conn as unknown as Connection, clock, (fileId) => void changed.push(fileId), { name: 'd', color: '#000' });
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
	/** The server rebuilds a note's segments from its text, as `pieces` new ones cut at line starts; returns the layout. */
	const relayout = (fileId: string, pieces: number) => {
		const was = layoutOf(fileId);
		const lines = was.keys.map((k) => textOf(serverDoc(k)).toString()).join('').split(/(?<=\n)/);
		const per = Math.ceil(lines.length / pieces);
		const keys = Array.from({ length: pieces }, (_, i) => `${fileId}~${was.layout * 10 + i + 1}`);
		keys.forEach((k, i) => {
			const doc = new Y.Doc();
			textOf(doc).insert(0, lines.slice(i * per, (i + 1) * per).join(''));
			server.set(k, doc);
		});
		for (const k of was.keys) {
			retired.set(k, serverDoc(k));
			server.delete(k);
		}
		const layout = { layout: was.layout + 1, keys };
		layouts.set(fileId, layout);
		return layout;
	};
	/** The note's whole text on the server, in its layout. */
	const noteText = (fileId: string) => layoutOf(fileId).keys.map((k) => textOf(serverDoc(k)).toString()).join('');
	return { notes, store, conn, waits, changed, hold, runTimers, marks, api, relayout, noteText, sent, text: (key: string) => textOf(serverDoc(key)).toString() };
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

describe('the count `confirm` tells the server itself', () => {
	test('taken, with the answer lost: the next welcome says so, and the note isn\'t asked about again', async () => {
		const { notes, api, runTimers } = overHttp();
		const doc = await notes.doc('n1');
		textOf(doc).insert(0, 'one');
		expect(await notes.confirm()).toEqual({ left: [] });
		// The next count is due only a while after the last, so `confirm` tells this one itself.
		textOf(doc).insert(3, ' two');
		const told: number[] = [];
		api.mark = async (n: number) => {
			told.push(n);
			throw new SyncError('network', 0);
		};
		expect(await notes.confirm()).toEqual({ left: ['n1'], error: 'network' });
		expect(told).toEqual([2]);

		const asked: string[] = [];
		const state = api.noteState;
		api.noteState = (key: string, sv: string) => (asked.push(key), state(key, sv));
		notes.welcomed(2);
		expect(notes.unsentNotes()).toEqual([]);
		runTimers();
		await notes.idle();
		expect(asked).toEqual([]);
	});
});

describe('the count the server was told, kept by itself', () => {
	/** A device's next start, on what `s` has in its store. */
	async function startedOn(s: ReturnType<typeof overHttp>): Promise<ReturnType<typeof overHttp>> {
		const next = overHttp();
		for (const [key, value] of s.store.data) next.store.data.set(key, value);
		await next.notes.load();
		return next;
	}
	/** Has the store say what it's given to keep, and refuse a key while `full` has it. */
	function watched(s: ReturnType<typeof overHttp>) {
		const [writes, full] = [[] as string[], new Set<string>()];
		const set = s.store.set.bind(s.store);
		s.store.set = async (key, value) => {
			writes.push(key);
			if (full.has(key)) throw new Error('no room');
			return set(key, value);
		};
		return { writes, full };
	}

	test("edits made offline aren't among it: a server that counted more than it says so, however many there are", async () => {
		const s = overHttp();
		await s.notes.load();
		const doc = await s.notes.doc('n1');
		textOf(doc).insert(0, 'a');
		await s.notes.idle();
		await s.notes.stop();
		expect(await s.store.get<number>(TOLD_MARK)).toBe(1);
		// Offline: two notes, the first of them within what the server has counted since, the second beyond.
		const later = await startedOn(s);
		textOf(await later.notes.doc('n2')).insert(0, 'hers');
		for (let i = 0; i < 9; i++) textOf(await later.notes.doc('n3')).insert(0, 'x');
		await later.notes.saved();

		const online = await startedOn(later);
		online.notes.welcomed(6);
		await online.notes.flush();
		expect([online.text('n2'), online.text('n3')]).toEqual(['hers', 'xxxxxxxxx']);
	});

	test('it is kept when the count goes out over the socket, and when the server says that it has more', async () => {
		const s = overHttp();
		await s.notes.load();
		Object.assign(s.conn, { connected: true, send: () => true });
		textOf(await s.notes.doc('n1')).insert(0, 'hers');
		await s.notes.flush();
		s.runTimers();
		await s.notes.saved();
		expect(await s.store.get<number>(TOLD_MARK)).toBe(1);
		s.notes.welcomed(9);
		await s.notes.saved();
		expect(await s.store.get<number>(TOLD_MARK)).toBe(9);
	});

	test("a store from before it was kept: what was made up to then counts as told, what is made offline from then on doesn't", async () => {
		const s = overHttp();
		await s.store.set('edit-mark', 3);
		await s.notes.load();
		textOf(await s.notes.doc('n1')).insert(0, 'hers');
		await s.notes.saved();
		const next = await startedOn(s);
		next.notes.welcomed(4);
		await next.notes.flush();
		expect(next.text('n1')).toBe('hers');
	});

	test('a server that has fewer by now, put back from a copy of its own, makes it no lower', async () => {
		const s = overHttp();
		await s.store.set(TOLD_MARK, 7);
		await s.notes.load();
		s.notes.welcomed(3);
		await s.notes.saved();
		expect(await s.store.get<number>(TOLD_MARK)).toBe(7);
	});

	test("the count of edits made wasn't kept, this one was: what is made from here on is counted beyond it", async () => {
		const s = overHttp();
		await s.store.set('edit-mark', 2);
		await s.store.set(TOLD_MARK, 7);
		await s.notes.load();
		textOf(await s.notes.doc('n1')).insert(0, 'hers');
		await s.notes.saved();
		const next = await startedOn(s);
		next.notes.welcomed(7);
		await next.notes.flush();
		expect(next.text('n1')).toBe('hers');
	});

	test('it is kept once a mark, not once an edit; no room for it is nothing to tell of, and loses nothing', async () => {
		const s = overHttp();
		await s.notes.load();
		const { writes, full } = watched(s);
		const said: unknown[] = [];
		s.notes.unkept = (fileId) => said.push(fileId);
		const doc = await s.notes.doc('n1');
		for (let i = 0; i < 20; i++) textOf(doc).insert(0, 'x');
		await s.notes.saved();
		expect(writes).not.toContain(TOLD_MARK);
		full.add(TOLD_MARK);
		await s.notes.idle();
		await s.notes.stop();
		expect(s.marks).toEqual([20]);
		expect(writes.filter((key) => key === TOLD_MARK)).toHaveLength(1);
		expect(said).toEqual([]);

		// The next start remembers less than it told: what is on its list then is compared once more.
		const next = await startedOn(s);
		textOf(await next.notes.doc('n1')).insert(0, 'y');
		next.notes.welcomed(20);
		await next.notes.flush();
		expect(next.text('n1')).toBe(`y${'x'.repeat(20)}`);
	});

	test('never ahead of a list of edited notes that the store refuses', async () => {
		const s = overHttp();
		await s.store.set(EDITED_NOTES, [['n1', 1], ['n2', 9]]);
		await s.store.set(TOLD_MARK, 0);
		await s.notes.load();
		watched(s).full.add(EDITED_NOTES);
		s.notes.welcomed(5);
		await s.notes.saved().catch(() => {});
		expect(await s.store.get<number>(TOLD_MARK)).toBe(0);
	});
});

describe('a store that refuses a write', () => {
	/** Has the store refuse what `refuses` says; returns the keys it refused so far, and what the note documents told of it. */
	function refusing(s: ReturnType<typeof overHttp>, refuses: (key: string) => boolean) {
		const refused: string[] = [];
		const told: (string | null)[] = [];
		const set = s.store.set.bind(s.store);
		s.store.set = async (key, value) => {
			if (!refuses(key)) return set(key, value);
			refused.push(key);
			throw new Error('no room');
		};
		s.notes.unkept = (fileId, error) => told.push(error === undefined ? 'all in' : fileId);
		return { refused, told };
	}
	/** Edits a note, and gives the store its turn. */
	async function edit(s: ReturnType<typeof overHttp>, fileId: string, text: string): Promise<void> {
		textOf(await s.notes.doc(fileId)).insert(0, text);
		await Bun.sleep(1);
	}
	/** The note's text as the store has it. */
	async function kept(s: ReturnType<typeof overHttp>, fileId: string): Promise<string> {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, (await s.store.get<Uint8Array>(`doc:${fileId}`)) ?? new Uint8Array(2));
		return textOf(doc).toString();
	}

	test('once: what is written after it is kept, and so is the note a moment later, told once', async () => {
		const s = overHttp();
		let left = 0;
		await s.notes.doc('n1');
		const { told } = refusing(s, (key) => key === 'doc:n1' && left-- > 0);
		left = 1;
		await edit(s, 'n1', 'one');
		await edit(s, 'n2', 'two');
		expect([await kept(s, 'n1'), await kept(s, 'n2')]).toEqual(['', 'two']);
		expect((await s.store.get<[string, number][]>(EDITED_NOTES))?.map(([id]) => id)).toEqual(['n1', 'n2']);
		s.runTimers();
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toBe('one');
		expect(told).toEqual(['n1', 'all in']);
	});

	test('a note it refuses is never said to be in it, until it is; other notes are', async () => {
		const s = overHttp();
		let full = true;
		const { refused, told } = refusing(s, (key) => full && key === 'doc:n1');
		await edit(s, 'n1', 'one');
		await edit(s, 'n2', 'two');
		await s.notes.saved('n2');
		const before = refused.length;
		for (let i = 0; i < 2; i++) expect(await s.notes.saved('n1').then(() => 'in it', (e: Error) => e.message)).toBe('no room');
		// Each time it was asked for, it was tried again.
		expect(refused.length).toBe(before + 2);
		expect(s.notes.refusedNotes.fileIds).toEqual(['n1']);
		full = false;
		await s.notes.saved('n1');
		expect(await kept(s, 'n1')).toBe('one');
		expect(s.notes.refusedNotes.fileIds).toEqual([]);
		expect(told).toEqual(['n1', 'all in']);
	});

	test('the list of notes with edits not sent yet counts for every note', async () => {
		const s = overHttp();
		let full = true;
		const { told } = refusing(s, (key) => full && key === EDITED_NOTES);
		await edit(s, 'n1', 'one');
		await expect(s.notes.saved('n1')).rejects.toThrow('no room');
		full = false;
		await s.notes.saved('n1');
		expect((await s.store.get<[string, number][]>(EDITED_NOTES))?.map(([id]) => id)).toEqual(['n1']);
		expect(told).toEqual([null, 'all in']);
	});

	/** Somebody else's change to a note comes in, and the store gets its turn. */
	async function theirs(s: ReturnType<typeof overHttp>, fileId: string, text: string): Promise<void> {
		const his = new Y.Doc();
		textOf(his).insert(0, text);
		Y.applyUpdate(await s.notes.doc(fileId), Y.encodeStateAsUpdate(his), REMOTE);
		await Bun.sleep(1);
	}

	test("nothing at all for a moment, his change first: at the next try all of it goes in, and each note is told of once", async () => {
		const s = overHttp();
		let full = false;
		const { told } = refusing(s, () => full);
		for (const id of ['n1', 'n2']) await s.notes.doc(id);
		await Bun.sleep(1);
		full = true;
		await theirs(s, 'n1', 'his');
		await edit(s, 'n2', 'hers');
		expect(told).toEqual(['n1', null]);
		full = false;
		s.runTimers();
		await Bun.sleep(1);
		expect([await kept(s, 'n1'), await kept(s, 'n2')]).toEqual(['his', 'hers']);
		expect(s.notes.refusedNotes.fileIds).toEqual([]);
		expect(told).toEqual(['n1', null, 'all in']);
	});

	test('the list alone: a change of somebody else goes in, one made here waits for the list, and goes in with it', async () => {
		const s = overHttp();
		let full = true;
		const { told } = refusing(s, (key) => full && key === EDITED_NOTES);
		await edit(s, 'n1', 'hers');
		await theirs(s, 'n2', 'his');
		expect([await kept(s, 'n1'), await kept(s, 'n2')]).toEqual(['', 'his']);
		// (The list goes in with the next edit, before its next try.)
		full = false;
		await edit(s, 'n3', 'more');
		expect([await kept(s, 'n1'), await kept(s, 'n3')]).toEqual(['hers', 'more']);
		expect(told).toEqual([null, 'all in']);
	});

	test('the list alone, for one write: it goes in before the document, which nothing had to wait for', async () => {
		const s = overHttp();
		let left = 1;
		const { told } = refusing(s, (key) => key === EDITED_NOTES && left-- > 0);
		await edit(s, 'n1', 'hers');
		// (No timer has run: whoever ends now has both.)
		expect([await kept(s, 'n1'), (await s.store.get<[string, number][]>(EDITED_NOTES))?.map(([id]) => id)]).toEqual(['hers', ['n1']]);
		expect(told).toEqual([null, 'all in']);
	});

	test("the same on a line that died unnoticed, where what is typed counts as sent", async () => {
		const s = overHttp();
		const live = await s.notes.open('n1');
		const empty = new Y.Doc();
		s.notes.handle({ t: 'opened', file: 'n1', keys: ['n1'], layout: 0, level: 'edit', update: toBase64(Y.encodeStateAsUpdate(empty)), sv: toBase64(Y.encodeStateVector(empty)) });
		// (A socket takes what it's given, though nobody is at the other end.)
		s.conn.send = () => true;
		await Bun.sleep(1);
		let left = 1;
		refusing(s, (key) => key === EDITED_NOTES && left-- > 0);
		live.text.insert(0, 'hers');
		await Bun.sleep(1);
		expect([await kept(s, 'n1'), (await s.store.get<[string, number][]>(EDITED_NOTES))?.map(([id]) => id)]).toEqual(['hers', ['n1']]);
	});

	test("the list alone, and the server doesn't take the edit, as another machine holds the folder: the document waits all the same", async () => {
		const s = overHttp();
		let full = true;
		refusing(s, (key) => full && key === EDITED_NOTES);
		s.api.noteState = () => Promise.reject(new SyncError('claimed'));
		await edit(s, 'n1', 'hers');
		await s.notes.flush();
		expect(s.notes.notSent('n1')).toBe(true);
		await theirs(s, 'n1', 'his');
		expect(await kept(s, 'n1')).toBe('');
		full = false;
		s.runTimers();
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toContain('hers');
	});

	test('the list alone, on and on: a document that waited for it goes in as soon as the server has its edits', async () => {
		const s = overHttp();
		const { told } = refusing(s, (key) => key === EDITED_NOTES);
		for (const id of ['n1', 'n2']) await edit(s, id, 'hers');
		expect([await kept(s, 'n1'), await kept(s, 'n2')]).toEqual(['', '']);
		// (The line is back.)
		await s.notes.sync('n1');
		await Bun.sleep(1);
		expect([await kept(s, 'n1'), await kept(s, 'n2')]).toEqual(['hers', '']);
		expect(told).toEqual([null]);
	});

	test('the list alone, after a restart: the server says it had the edits listed, and the document waits no more', async () => {
		const s = overHttp();
		const doc = new Y.Doc();
		textOf(doc).insert(0, 'hers');
		await s.store.set('doc:n1', Y.encodeStateAsUpdate(doc));
		await s.store.set('edit-mark', 3);
		await s.store.set(EDITED_NOTES, [['n1', 3]]);
		await s.notes.load();
		refusing(s, (key) => key === EDITED_NOTES);
		// (An edit elsewhere has the list written, and refused.)
		await edit(s, 'n2', 'more');
		await theirs(s, 'n1', 'his ');
		expect(await kept(s, 'n1')).toBe('hers');
		s.notes.welcomed(3);
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toContain('his ');
	});

	test('the list, and then a document that waited for it: that note is told of then, once', async () => {
		const s = overHttp();
		await s.notes.doc('n1');
		await Bun.sleep(1);
		let list = true;
		let doc = true;
		const { told } = refusing(s, (key) => (key === EDITED_NOTES ? list : doc && key === 'doc:n1'));
		await edit(s, 'n1', 'hers');
		expect(told).toEqual([null]);
		list = false;
		for (let i = 0; i < 3; i++) {
			s.runTimers();
			await Bun.sleep(1);
		}
		expect(told).toEqual([null, 'n1']);
		doc = false;
		s.runTimers();
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toBe('hers');
		expect(told).toEqual([null, 'n1', 'all in']);
	});

	test('a document, and then the list: neither is told of twice', async () => {
		const s = overHttp();
		let full: string[] = ['doc:n1'];
		const { told } = refusing(s, (key) => full.includes(key));
		await edit(s, 'n1', 'a');
		full = ['doc:n1', EDITED_NOTES];
		await edit(s, 'n1', 'b');
		full = ['doc:n1'];
		await edit(s, 'n1', 'c');
		expect(told).toEqual(['n1', null]);
		full = [];
		s.runTimers();
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toBe('cba');
		expect(told).toEqual(['n1', null, 'all in']);
	});

	test('who waited for a note hears of it once it is in the store, and only then', async () => {
		const s = overHttp();
		let full = true;
		refusing(s, (key) => full && key === 'doc:n1');
		await edit(s, 'n1', 'one');
		await s.notes.saved('n1').catch(() => {});
		await edit(s, 'n2', 'two');
		s.runTimers();
		await Bun.sleep(1);
		expect(s.changed).toEqual([]);
		full = false;
		s.runTimers();
		await Bun.sleep(1);
		expect(s.changed).toEqual(['n1']);
	});

	test('however long it goes on: tried again after 1, 2, 4 seconds and so on up to a minute, and never once stopped', async () => {
		const s = overHttp();
		let full = true;
		refusing(s, (key) => full && key === 'doc:n1');
		// (Somebody else's change: one made here waits for its own sending too.)
		const his = new Y.Doc();
		textOf(his).insert(0, 'one');
		Y.applyUpdate(await s.notes.doc('n1'), Y.encodeStateAsUpdate(his), REMOTE);
		await Bun.sleep(1);
		for (let i = 0; i < 8; i++) {
			s.runTimers();
			await Bun.sleep(1);
		}
		expect(s.waits).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);
		await s.notes.idle();
		await s.notes.stop();
		s.runTimers();
		full = false;
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toBe('');
		// Started again: it's still in memory.
		await s.notes.load();
		s.runTimers();
		await Bun.sleep(1);
		expect(await kept(s, 'n1')).toBe('one');
	});
});

describe('a new layout from the server, with an edit here it never got', () => {
	/** What the code under test reported on the console, by message. */
	let reported: string[] = [];
	const error = console.error;
	beforeEach(() => {
		reported = [];
		console.error = (...args: unknown[]) => void reported.push(args.map(String).join(' '));
	});
	afterEach(() => {
		console.error = error;
	});

	/** A note `n1` the server has as `text`, with `edit` made here since and not sent (no timer has run). */
	async function noteWithUnsentEdit(text: string, edit: (text: string) => string) {
		const s = overHttp();
		const doc = await s.notes.doc('n1');
		textOf(doc).insert(0, text);
		await s.notes.flush();
		expect(s.noteText('n1')).toBe(text);
		const t = textOf(doc);
		t.delete(0, t.length);
		t.insert(0, edit(text));
		return s;
	}
	const TEXT = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join('');
	const EDITED = (t: string) => t.replace('line 7\n', 'line 7, edited here\n');
	const notesText = async (s: ReturnType<typeof overHttp>) => joinTexts(await s.notes.texts('n1'));

	test('announced over the socket but not taken (a request failed): reported with the note, and the next catch-up takes it', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		// Sent, as into a socket, and lost on the way: nothing here is waiting to go any more.
		const update = s.api.noteUpdate;
		s.api.noteUpdate = async () => {};
		s.runTimers();
		await s.notes.flush();
		s.api.noteUpdate = update;
		expect(s.notes.pending()).toBe(false);
		expect(s.noteText('n1')).toBe(TEXT);
		const layout = s.relayout('n1', 2);
		const read = s.api.noteRetired;
		s.api.noteRetired = async () => {
			s.api.noteRetired = read;
			throw new TypeError('a bug on the way');
		};
		s.notes.handle({ t: 'layout', file: 'n1', layout: layout.layout, keys: layout.keys });
		await Bun.sleep(5);
		expect(reported.length).toBe(1);
		expect(reported[0]).toContain('n1');
		// Nothing changed here: the old layout, and the edit in it.
		expect((await s.notes.layoutOf('n1')).layout).toBe(0);
		s.runTimers();
		await s.notes.flush();
		expect(await s.notes.layoutOf('n1')).toEqual(layout);
		expect(s.noteText('n1')).toBe(EDITED(TEXT));
	});

	test('two changes in a row are taken in the order they came, whichever one is slower', async () => {
		for (const slower of ['first', 'second'] as const) {
			const s = await noteWithUnsentEdit(TEXT, EDITED);
			const first = s.relayout('n1', 2);
			const empty = toBase64(Y.encodeStateVector(new Y.Doc()));
			// The server's answers about the first layout's segments, made before it moved on and arriving after. Taken
			// out of turn, a slower first change lands last and puts the note back on the layout the server left; a
			// slower second one finds the first already taken under it, and gives up on the newest layout.
			const early = new Map(await Promise.all(first.keys.map(async (k) => [k, await s.api.noteState(k, empty)] as const)));
			const second = s.relayout('n1', 3);
			const state = s.api.noteState;
			s.api.noteState = async (key: string, sv: string) => {
				const answer = early.get(key);
				if ((slower === 'first') === !!answer) await Bun.sleep(20);
				return answer ?? state(key, sv);
			};
			await Promise.all([s.notes.adoptLayout('n1', first), s.notes.adoptLayout('n1', second)]);
			expect({ slower, layout: await s.notes.layoutOf('n1') }).toEqual({ slower, layout: second });
			expect(await notesText(s)).toBe(EDITED(TEXT));
			s.runTimers();
			await s.notes.flush();
			expect(s.noteText('n1')).toBe(EDITED(TEXT));
		}
		expect(reported).toEqual([]);
	});

	test('a layout check that throws is reported with the note, unless the server was out of reach or refused', async () => {
		const s = overHttp();
		const doc = await s.notes.doc('n1');
		const propose = (fails: Error) => {
			s.api.proposeLayout = async () => {
				throw fails;
			};
		};
		propose(new SyncError('network', 0));
		textOf(doc).insert(0, 'x\n'.repeat(LIMITS.segmentSplitAt / 2 + 1));
		s.runTimers();
		await Bun.sleep(20);
		expect(reported).toEqual([]);
		propose(new TypeError('a bug on the way'));
		textOf(doc).insert(0, 'y\n');
		s.runTimers();
		await Bun.sleep(20);
		expect(reported.length).toBe(1);
		expect(reported[0]).toContain('n1');
		expect(reported[0]).toContain('a bug on the way');
	});

	test('the same layout announced again and again while its take fails: taken once, reported once', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		const layout = s.relayout('n1', 2);
		let reads = 0;
		const read = s.api.noteRetired;
		s.api.noteRetired = async () => {
			reads++;
			await Bun.sleep(5);
			throw new TypeError('a bug on the way');
		};
		// As every frame the server refuses brings the layout again.
		for (let i = 0; i < 5; i++) s.notes.handle({ t: 'layout', file: 'n1', layout: layout.layout, keys: layout.keys });
		await Bun.sleep(30);
		expect(reads).toBe(1);
		expect(reported.length).toBe(1);
		s.api.noteRetired = read;
	});

	test('the layout moving on again while it is taken (old-epoch) is expected: not reported, and taken again', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		const layout = s.relayout('n1', 2);
		const read = s.api.noteRetired;
		s.api.noteRetired = async () => {
			s.api.noteRetired = read;
			throw new SyncError('old-epoch', 409);
		};
		s.notes.handle({ t: 'layout', file: 'n1', layout: layout.layout, keys: layout.keys });
		await Bun.sleep(5);
		s.runTimers();
		await s.notes.flush();
		expect(reported).toEqual([]);
		expect(s.noteText('n1')).toBe(EDITED(TEXT));
	});

	test('met on opening but not taken: the catch-up that takes it opens the note live again', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		await s.notes.open('n1');
		const opens = () => s.sent.filter((m) => JSON.parse(m).t === 'open').length;
		const before = opens();
		const layout = s.relayout('n1', 2);
		const read = s.api.noteRetired;
		s.api.noteRetired = async () => {
			s.api.noteRetired = read;
			throw new TypeError('a bug on the way');
		};
		const empty = toBase64(Y.encodeStateVector(new Y.Doc()));
		s.notes.handle({ t: 'opened', file: 'n1', layout: layout.layout, keys: layout.keys, level: 'edit', update: '', sv: empty, svs: {} } as never);
		await Bun.sleep(5);
		expect(opens()).toBe(before);
		s.runTimers();
		await s.notes.flush();
		expect(await s.notes.layoutOf('n1')).toEqual(layout);
		expect(opens()).toBe(before + 1);
	});

	test('a note dropped while its new layout is fetched: the take gives up and leaves nothing of it behind', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		const layout = s.relayout('n1', 2);
		const state = s.api.noteState;
		s.api.noteState = async (key: string, sv: string) => {
			if (key === layout.keys[0]) await s.notes.drop('n1');
			return state(key, sv);
		};
		await s.notes.adoptLayout('n1', layout);
		await s.notes.saved();
		expect(await s.store.get('layout:n1')).toBeUndefined();
		for (const key of layout.keys) expect(await s.store.get(`doc:${key}`)).toBeUndefined();
	});

	test('an opening is told of the new segments right after the swap, before anything waits', async () => {
		const s = await noteWithUnsentEdit(TEXT, EDITED);
		const opening = await s.notes.open('n1');
		let told = 0;
		opening.onLayout(() => told++);
		// What the opening had been told when a replaced segment's document left the store (after the swap's waits).
		const toldAtRemoval: number[] = [];
		const remove = s.store.delete.bind(s.store);
		s.store.delete = async (key: string) => {
			if (key.startsWith('doc:n1')) toldAtRemoval.push(told);
			return remove(key);
		};
		// Taken from the server.
		await s.notes.adoptLayout('n1', s.relayout('n1', 2));
		expect(toldAtRemoval).toEqual([1]);
		// This device's own split.
		toldAtRemoval.length = 0;
		opening.segments()[0].insert(0, 'x\n'.repeat(LIMITS.segmentSplitAt / 2 + 1));
		await s.notes.checkLayout('n1');
		expect(toldAtRemoval.length).toBeGreaterThan(0);
		expect(toldAtRemoval.every((n) => n === 2)).toBe(true);
	});
});

describe('a catch-up over HTTP that fails', () => {
	test('is reported with the note unless the network is down, and stays to be sent', async () => {
		const reported: string[] = [];
		const error = console.error;
		console.error = (...args: unknown[]) => void reported.push(args.map(String).join(' '));
		try {
			for (const [fails, count] of [
				[new SyncError('network', 0), 0],
				[new TypeError('a bug on the way'), 1]
			] as const) {
				const s = overHttp();
				s.api.noteUpdate = async () => {
					throw fails;
				};
				textOf(await s.notes.doc('n1')).insert(0, 'one');
				await s.notes.flush();
				expect(reported.length).toBe(count);
				expect(s.notes.pending()).toBe(true);
			}
			expect(reported[0]).toContain('n1');
		} finally {
			console.error = error;
		}
	});
});

describe('a mark over HTTP that fails', () => {
	test('is reported when it is a bug, not when the server was out of reach', async () => {
		const reported: string[] = [];
		const error = console.error;
		console.error = (...args: unknown[]) => void reported.push(args.map(String).join(' '));
		try {
			for (const [fails, count] of [
				[new SyncError('network', 0), 0],
				[new TypeError('a bug on the way'), 1]
			] as const) {
				const s = overHttp();
				s.api.mark = async () => {
					throw fails;
				};
				textOf(await s.notes.doc('n1')).insert(0, 'one');
				await s.notes.flush();
				s.runTimers();
				await Bun.sleep(5);
				expect(reported.length).toBe(count);
			}
			expect(reported[0]).toContain('a bug on the way');
		} finally {
			console.error = error;
		}
	});
});

describe('a note started again from the server (`reset`)', () => {
	/** `n1` as the server has it, with an edit here that the server refused and that a mark of this device covers all the same. */
	async function refused(text = 'alpha\nbeta\n') {
		const s = overHttp();
		const base = new Y.Doc();
		textOf(base).insert(0, text);
		await s.api.noteUpdate('n1', toBase64(Y.encodeStateAsUpdate(base)));
		await s.notes.sync('n1');
		textOf(await s.notes.doc('n1')).insert(0, 'hers ');
		return s;
	}
	const unsent = async (s: Awaited<ReturnType<typeof refused>>) => ((await s.store.get<[string, number][]>(EDITED_NOTES)) ?? []).map(([fileId]) => fileId);

	test("its copy can't be had: nothing is given up, and a later start still has it to send, whatever count the server was told", async () => {
		const s = await refused();
		const { noteState } = s.api;
		s.api.noteState = async () => {
			throw new SyncError('network');
		};
		const kept: string[] = [];
		await expect(s.notes.reset('n1', (text) => void kept.push(text))).rejects.toThrow(SyncError);
		await s.notes.saved();
		expect(kept).toEqual([]);
		expect(await s.notes.text('n1')).toBe('hers alpha\nbeta\n');
		expect(s.notes.pending()).toBe(true);
		expect(s.notes.isOnlyHere('n1')).toBe(true);
		expect(await unsent(s)).toEqual(['n1']);

		// (Everything up to the refused edit was counted by the server.)
		const next = overHttp();
		for (const [key, value] of s.store.data) next.store.data.set(key, value);
		await next.notes.load();
		next.notes.welcomed(1);
		expect(next.notes.pending()).toBe(true);

		s.api.noteState = noteState;
		await s.notes.reset('n1', (text) => void kept.push(text));
		await s.notes.saved();
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(await s.notes.text('n1')).toBe('alpha\nbeta\n');
		expect([s.notes.pending(), s.notes.isOnlyHere('n1'), s.notes.isUnanswered('n1')]).toEqual([false, false, false]);
		expect(await unsent(s)).toEqual([]);
	});

	test('of a note that the server had no more, and has again: nothing says any longer that words of hers were turned down', async () => {
		const s = await refused();
		const { noteUpdate } = s.api;
		s.api.noteUpdate = async () => {
			throw new SyncError('not-found', 404);
		};
		await s.notes.flush();
		s.api.noteUpdate = noteUpdate;
		expect(s.notes.isUnanswered('n1')).toBe(true);
		await s.notes.reset('n1', () => {});
		expect(s.notes.isUnanswered('n1')).toBe(false);
	});

	test('what was gathered to go out over the socket is given up with the rest', async () => {
		const s = await refused();
		const note = await s.notes.open('n1');
		const frames: unknown[] = [];
		Object.assign(s.conn, { connected: true, send: (data: unknown) => (typeof data !== 'string' && frames.push(data), true) });
		s.notes.handle({ t: 'opened', file: 'n1', keys: ['n1'], layout: 0, level: 'edit', ...(await s.api.noteState('n1', 'AA==')) } as never);
		note.text.insert(0, 'one ');
		await Bun.sleep(1);
		note.text.insert(0, 'two ');
		frames.length = 0;
		await s.notes.reset('n1', () => {});
		s.runTimers();
		await Bun.sleep(1);
		expect([frames, s.notes.pending()]).toEqual([[], false]);
	});

	test('segments that are never the ones the server has: it is asked a few times, not for ever', async () => {
		const s = await refused();
		const asked = failing(s, 'old-epoch');
		await expect(s.notes.reset('n1', () => {})).rejects.toThrow(SyncError);
		expect(asked.times).toBe(4);
	});

	test('its segments are others by now: those are taken, all at once, and what it was before is gone from the store', async () => {
		const s = await refused();
		const note = await s.notes.open('n1');
		const seen: [boolean | undefined, string][] = [];
		note.onLayout(() => seen.push([note.ready?.(), joinTexts(note.segments())]));
		const { keys } = s.relayout('n1', 2);
		const kept: string[] = [];
		await s.notes.reset('n1', (text) => void kept.push(text));
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(seen).toEqual([[true, 'alpha\nbeta\n']]);
		await s.notes.saved();
		expect([...s.store.data.keys()].filter((key) => key.startsWith('doc:'))).toEqual(keys.map((key) => `doc:${key}`));

		const next = overHttp();
		for (const [key, value] of s.store.data) next.store.data.set(key, value);
		await next.notes.load();
		expect(await next.notes.text('n1')).toBe('alpha\nbeta\n');
	});

	test('one of its new segments fails: the note stays whole, as it was here', async () => {
		const s = await refused();
		const { keys } = s.relayout('n1', 2);
		const { noteState } = s.api;
		s.api.noteState = async (key, sv) => {
			if (key === keys[1]) throw new SyncError('network');
			return noteState(key, sv);
		};
		await expect(s.notes.reset('n1', () => {})).rejects.toThrow(SyncError);
		expect((await s.notes.layoutOf('n1')).keys).toEqual(['n1']);
		expect(await s.notes.text('n1')).toBe('hers alpha\nbeta\n');
		expect(s.notes.pending()).toBe(true);
	});

	test('new segments are being taken as it begins: nothing of what was given up comes back with them', async () => {
		const s = await refused();
		const layout = s.relayout('n1', 2);
		// (The old segments' copy, against which what is new here is told, is slow to come.)
		const { noteRetired } = s.api;
		let answer = () => {};
		const slow = new Promise<void>((resolve) => (answer = resolve));
		s.api.noteRetired = async (key, sv) => {
			await slow;
			return noteRetired(key, sv);
		};
		const taken = s.notes.adoptLayout('n1', layout);
		await Bun.sleep(1);
		const kept: string[] = [];
		const reset = s.notes.reset('n1', (text) => void kept.push(text));
		await Bun.sleep(5);
		answer();
		await Promise.all([taken, reset]);
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(await s.notes.text('n1')).toBe('alpha\nbeta\n');
		await s.notes.flush();
		expect(s.noteText('n1')).toBe('alpha\nbeta\n');
	});

	test('new segments are announced while its copy is on the way: it ends on them, with nothing of what was given up', async () => {
		const s = await refused();
		const { noteState } = s.api;
		let answer = () => {};
		const slow = new Promise<void>((resolve) => (answer = resolve));
		s.api.noteState = async (key, sv) => {
			const state = await noteState(key, sv);
			if (key === 'n1') await slow;
			return state;
		};
		const kept: string[] = [];
		const reset = s.notes.reset('n1', (text) => void kept.push(text));
		await Bun.sleep(1);
		const layout = s.relayout('n1', 2);
		const taken = s.notes.adoptLayout('n1', layout);
		await Bun.sleep(5);
		answer();
		await Promise.all([reset, taken]);
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(await s.notes.layoutOf('n1')).toEqual(layout);
		expect([await s.notes.text('n1'), s.notes.pending()]).toEqual(['alpha\nbeta\n', false]);
	});

	/** From now on the server's copy fails with `code`, the first `times` it is asked for (default: always). @returns how often it was asked for */
	function failing(s: Awaited<ReturnType<typeof refused>>, code: ErrorCode, times = Infinity) {
		const { noteState } = s.api;
		const asked = { times: 0 };
		s.api.noteState = async (key, sv) => {
			if (asked.times++ < times) throw new SyncError(code);
			return noteState(key, sv);
		};
		return asked;
	}

	test('it is refused twice, and the second time the copy fails: with nothing written since the first, there is nothing of hers to keep', async () => {
		const s = await refused();
		await s.notes.reset('n1', () => {});
		failing(s, 'network');
		const kept: string[] = [];
		await s.notes.reset('n1', (text) => void kept.push(text)).catch(() => {});
		await s.notes.saved();
		expect([s.notes.isOnlyHere('n1'), s.notes.unsentNotes(), await unsent(s), s.notes.pending()]).toEqual([false, [], [], false]);
		expect(kept.filter((text) => text.includes('hers'))).toEqual([]);

		// What she writes from then on is hers again.
		textOf(await s.notes.doc('n1')).insert(0, 'more ');
		await expect(s.notes.reset('n1', (text) => void kept.push(text))).rejects.toThrow(SyncError);
		expect([s.notes.isOnlyHere('n1'), s.notes.unsentNotes()]).toEqual([true, ['n1']]);
		expect(await s.notes.text('n1')).toBe('more alpha\nbeta\n');
	});

	test('the opening after it is refused too, with nothing written here: the note is opened again all the same', async () => {
		const s = await refused();
		await s.notes.open('n1');
		await s.notes.reset('n1', () => {});
		s.sent.length = 0;
		await s.notes.reset('n1', () => {});
		expect(s.sent.map((said) => JSON.parse(said).t)).toEqual(['open']);
	});

	test('one answer that fails is asked for again at once; when that fails too, the note waits for the next pass', async () => {
		const once = await refused();
		failing(once, 'server-error', 1);
		const kept: string[] = [];
		await once.notes.reset('n1', (text) => void kept.push(text));
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(once.notes.pending()).toBe(false);

		const s = await refused();
		const asked = failing(s, 'server-error');
		await expect(s.notes.reset('n1', () => {})).rejects.toThrow(SyncError);
		expect([asked.times, s.notes.pending(), s.notes.stalled]).toEqual([2, true, true]);
	});

	test('while that copy is on its way, this device says nothing of what it has sent; ended then, the next start still has it to send', async () => {
		const s = await refused();
		const { noteState } = s.api;
		s.api.noteUpdate = async () => {
			throw new SyncError('forbidden', 403);
		};
		await s.notes.flush();
		let answer = () => {};
		s.api.noteState = async (key, sv) => {
			await new Promise<void>((resolve) => (answer = resolve));
			return noteState(key, sv);
		};
		const kept: string[] = [];
		const reset = s.notes.reset('n1', (text) => void kept.push(text));
		s.notes.markAfterCommit();
		expect((await s.notes.confirm()).left).toEqual(['n1']);
		for (let i = 0; i < 3; i++) {
			s.runTimers();
			await s.notes.saved();
		}
		expect(s.marks).toEqual([]);

		// (Everything up to the refused edit was counted by the server before.)
		const next = overHttp();
		for (const [key, value] of s.store.data) next.store.data.set(key, value);
		await next.notes.load();
		next.notes.welcomed(1);
		expect(next.notes.pending()).toBe(true);

		await Bun.sleep(1);
		answer();
		await reset;
		// (As the engine says once it has dealt with the refusal.)
		s.notes.settled('n1');
		s.runTimers();
		await s.notes.saved();
		expect(kept).toEqual(['hers alpha\nbeta\n']);
		expect(s.marks).toHaveLength(1);
	});

	test("refused, and that is dealt with much later: until then this device says nothing of what it has sent, and the next start still has it to send", async () => {
		const s = await refused();
		s.api.noteUpdate = async () => {
			throw new SyncError('forbidden', 403);
		};
		await s.notes.flush();
		s.notes.markAfterCommit();
		expect((await s.notes.confirm()).left).toEqual(['n1']);
		for (let i = 0; i < 3; i++) {
			s.runTimers();
			await s.notes.saved();
		}
		expect([s.marks, s.notes.isOnlyHere('n1')]).toEqual([[], true]);
		const next = overHttp();
		for (const [key, value] of s.store.data) next.store.data.set(key, value);
		await next.notes.load();
		next.notes.welcomed(1);
		expect(next.notes.pending()).toBe(true);

		s.notes.settled('n1');
		s.runTimers();
		await s.notes.saved();
		expect(s.marks).toHaveLength(1);
	});

	test("refused, and that couldn't be dealt with: the next pass meets it again, and until then this device says nothing of what it has sent", async () => {
		const s = await refused();
		const { noteUpdate } = s.api;
		const told: string[] = [];
		s.notes.refused = (fileId) => void told.push(fileId);
		s.api.noteUpdate = async () => {
			throw new SyncError('forbidden', 403);
		};
		await s.notes.flush();
		// (The catch-up of the typing itself, over by then.)
		s.runTimers();
		await s.notes.saved();
		s.notes.settled('n1', true);
		s.runTimers();
		await s.notes.saved();
		expect([s.marks, s.notes.pending(), told]).toEqual([[], true, ['n1']]);
		await s.notes.flush();
		expect(told).toEqual(['n1', 'n1']);

		// (She may write in it again by the pass after: it goes, and is counted.)
		s.notes.settled('n1', true);
		s.api.noteUpdate = noteUpdate;
		await s.notes.flush();
		s.runTimers();
		await s.notes.saved();
		expect([s.text('n1'), s.marks.length]).toEqual(['hers alpha\nbeta\n', 1]);
	});

	test('it is started over for what was refused before she typed on: this device says nothing of what it has sent until that is done', async () => {
		const s = await refused();
		const { noteState } = s.api;
		let answer = () => {};
		s.api.noteState = async (key, sv) => {
			await new Promise<void>((resolve) => (answer = resolve));
			return noteState(key, sv);
		};
		const reset = s.notes.reset('n1', () => {});
		await Bun.sleep(1);
		// (What she typed went into the open connection: nothing here waits to be sent.)
		(s.notes as unknown as { dirty: Set<string> }).dirty.clear();
		s.runTimers();
		await s.notes.saved();
		expect(s.marks).toEqual([]);
		answer();
		await reset;
		s.runTimers();
		await s.notes.saved();
		expect(s.marks).toHaveLength(1);
	});

	test('Obsidian ends at any moment as it is given up: a note listed as having words that are only here is listed as edited too', async () => {
		const s = await refused();
		await s.notes.saved();
		const listed: string[] = [];
		const set = s.store.set.bind(s.store);
		const now = async () => [(await unsent(s)).length, ((await s.store.get<string[]>('only-here')) ?? []).length].join();
		s.store.set = async (key, value) => {
			await set(key, value);
			listed.push(await now());
		};
		await s.notes.reset('n1', () => {});
		await s.notes.saved();
		expect(listed.at(-1)).toBe('0,0');
		expect(listed).not.toContain('0,1');
	});

	test('refused, and the connection goes and is there again before that is dealt with: it is not sent a second time', async () => {
		const s = await refused();
		let times = 0;
		s.api.noteUpdate = async () => {
			times++;
			throw new SyncError('forbidden', 403);
		};
		await s.notes.flush();
		s.notes.disconnected();
		await s.notes.flush();
		s.notes.welcomed(0);
		await s.notes.flush();
		expect(times).toBe(1);
	});

	test('refused twice, and the first of them dealt with: this device says nothing of what it has sent until the second is too', async () => {
		const s = await refused();
		await s.notes.open('n1');
		for (let i = 0; i < 2; i++) s.notes.handle({ t: 'error', file: 'n1', code: 'forbidden' } as never);
		const marks = async () => {
			(s.notes as unknown as { dirty: Set<string> }).dirty.clear();
			s.runTimers();
			await s.notes.saved();
			return s.marks.length;
		};
		s.notes.settled('n1');
		expect(await marks()).toBe(0);
		s.notes.settled('n1');
		expect(await marks()).toBe(1);
	});

	for (const starts of [false, true])
		test(`refused for now, in a note that nothing was written in since ${starts ? 'the start' : 'the server answered for it'}: nothing is listed as only here`, async () => {
			let s = await refused();
			await s.notes.flush();
			if (starts) {
				const next = overHttp();
				for (const [key, value] of s.store.data) next.store.data.set(key, value);
				await next.notes.load();
				s = { ...s, ...next };
			}
			await s.notes.open('n1');
			s.notes.handle({ t: 'error', file: 'n1', code: 'bad-request' } as never);
			await s.notes.saved();
			expect([s.notes.isOnlyHere('n1'), (await s.store.get<string[]>('only-here')) ?? []]).toEqual([false, []]);
		});

	for (const [what, code] of [['refused for now', 'bad-request'], ['refused as the server has the note no more', 'not-found']] as const)
		test(`${what}, after the count of it had gone out: it is counted anew, and the next start knows that the words are only here`, async () => {
			const s = overHttp();
			await s.notes.open('n1');
			Object.assign(s.conn, { connected: true, send: () => true });
			s.notes.handle({ t: 'opened', file: 'n1', keys: ['n1'], layout: 0, level: 'edit', ...(await s.api.noteState('n1', 'AA==')) } as never);
			textOf(await s.notes.doc('n1')).insert(0, 'hers');
			await s.notes.flush();
			s.runTimers();
			await s.notes.saved();
			expect(await s.store.get<number>(TOLD_MARK)).toBe(1);
			s.notes.handle({ t: 'error', file: 'n1', code } as never);
			await s.notes.saved();
			const next = overHttp();
			for (const [key, value] of s.store.data) next.store.data.set(key, value);
			await next.notes.load();
			next.notes.welcomed(1);
			expect([next.notes.pending(), next.notes.isOnlyHere('n1')]).toEqual([true, true]);
		});

	for (const [what, wrote, listed] of [['nothing was written in it', '', []], ['the server answered for all that was written in it', 'hers ', []], ['something was written in it since', 'more ', ['n1']]] as const)
		test(`a note is closed that the server has no more, and ${what}: ${listed.length ? 'it' : 'nothing'} is listed as only here`, async () => {
			const s = await refused();
			await s.notes.flush();
			if (!wrote) await s.notes.drop('n1');
			await s.notes.sync('n1');
			const note = await s.notes.open('n1');
			if (listed.length) note.text.insert(0, wrote);
			s.api.noteState = s.api.noteUpdate = async () => {
				throw new SyncError('not-found', 404);
			};
			note.release();
			await s.notes.flush();
			await s.notes.saved();
			expect([s.notes.isOnlyHere('n1'), (await s.store.get<string[]>('only-here')) ?? []]).toEqual([listed.length > 0, [...listed]]);
		});

	test('two bursts of typing refused, the second answer coming once the note is started over: nothing is listed as hers any more', async () => {
		const s = await refused();
		await s.notes.open('n1');
		const no = { t: 'error', file: 'n1', code: 'forbidden' } as never;
		s.notes.handle(no);
		const kept: string[] = [];
		await s.notes.reset('n1', (text) => void kept.push(text));
		s.notes.settled('n1');
		s.notes.handle(no);
		await s.notes.saved();
		expect([kept, s.notes.isOnlyHere('n1'), await unsent(s)]).toEqual([['hers alpha\nbeta\n'], false, []]);
	});

	for (const [what, forAgent] of [["on an agent's machine", true], ['deleted here, its text wanted by nobody', false]] as const)
		test(`${what}: it is given up without that copy too`, async () => {
			const s = await refused();
			Object.assign(s.api, { forAgent });
			s.api.noteState = async () => {
				throw new SyncError('network');
			};
			const kept: string[] = [];
			await expect(s.notes.reset('n1', forAgent ? (text) => void kept.push(text) : undefined)).rejects.toThrow(SyncError);
			expect(kept).toEqual(forAgent ? ['hers alpha\nbeta\n'] : []);
			expect(s.notes.pending()).toBe(false);
			expect(await s.notes.hasState('n1')).toBe(false);
		});
});

describe('a note that the server refuses again and again', () => {
	/** `n1` open over a socket, on a clock moved by hand, where the server refuses what this device has, or the opening itself. */
	async function refusedAtEachOpening() {
		let now = 0;
		let timers: { at: number; fn: () => void }[] = [];
		const clock = {
			now: () => now,
			after: (ms: number, fn: () => void) => {
				const timer = { at: now + ms, fn };
				timers.push(timer);
				return () => void (timers = timers.filter((t) => t !== timer));
			}
		};
		const state = () => ({ update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) });
		const server = { layout: { layout: 0, keys: ['n1'] }, isGone: false, answers: Promise.resolve() };
		const api = {
			noteState: async (key: string) => {
				if (server.isGone) throw new SyncError('network');
				await server.answers;
				if (key.startsWith('n1') && !server.layout.keys.includes(key)) throw new SyncError('old-epoch', 409);
				return state();
			},
			noteLayout: async () => server.layout,
			proposeLayout: async () => Promise.reject(new SyncError('conflict', 409)),
			noteUpdate: async () => {}
		};
		const sent: { t: string }[] = [];
		const conn = { connected: true, send: (data: string | Uint8Array) => (typeof data === 'string' && sent.push(JSON.parse(data)), true) };
		const notes = new NoteDocs(api as unknown as Api, new MemoryStore(), conn as unknown as Connection, clock, () => {}, { name: 'd', color: '#000' });
		notes.refused = (fileId) =>
			void notes
				.reset(fileId, () => {})
				.catch(() => {})
				.finally(() => notes.settled(fileId));
		const count = (t: string) => sent.filter((m) => m.t === t).length;
		let isAnswered = false;
		const answer = (level: 'read' | 'edit' = 'read') => {
			const { layout, keys } = server.layout;
			isAnswered = true;
			notes.handle({ t: 'opened', file: 'n1', keys, layout, level, ...state(), ...(keys.length > 1 ? { svs: Object.fromEntries(keys.map((key) => [key, state().sv])) } : {}) } as never);
		};
		const write = async () => textOf(await notes.doc(server.layout.keys[0])).insert(0, 'x');
		/** What was written since the note was opened is refused; and with no answer to its last opening yet, that is. */
		const refuse = async () => {
			if (isAnswered) await write();
			isAnswered = false;
			notes.handle({ t: 'error', file: 'n1', code: 'forbidden' } as never);
			await Bun.sleep(1);
		};
		/** Lets `ms` pass, with what is due in it. */
		const pass = async (ms: number) => {
			for (const end = now + ms; ; ) {
				const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
				now = next?.at ?? end;
				if (!next) break;
				timers = timers.filter((t) => t !== next);
				next.fn();
			}
			await Bun.sleep(1);
		};
		const opening = notes.open('n1');
		await Bun.sleep(1);
		answer();
		const note = await opening;
		return { notes, note, server, count, opens: () => count('open'), answer, write, refuse, pass };
	}
	/** The same, up to where its next opening waits: for a second. */
	async function waiting() {
		const s = await refusedAtEachOpening();
		for (let i = 0; i < 6; i++) {
			await s.refuse();
			// (Written in at each of the first, and the openings themselves refused after that.)
			if (i < 3) s.answer();
		}
		// (Refused once more meanwhile, over HTTP: it waits already.)
		await s.refuse();
		expect(s.opens()).toBe(1 + 5);
		return { ...s, before: s.opens() };
	}

	test('after a few in a row each opening waits, longer each time, up to a minute; the note is whole meanwhile', async () => {
		const s = await waiting();
		for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
			const before = s.opens();
			expect(s.note.ready?.()).toBe(true);
			await s.pass(seconds * 1000 - 1);
			expect([seconds, s.opens() - before]).toEqual([seconds, 0]);
			await s.pass(1);
			expect([seconds, s.opens() - before]).toEqual([seconds, 1]);
			await s.refuse();
		}
	});

	test('refused now and then: opened at once each time', async () => {
		const s = await refusedAtEachOpening();
		for (let i = 0; i < 20; i++) {
			await s.pass(10_000);
			const before = s.opens();
			await s.refuse();
			expect(s.opens() - before).toBe(1);
			if (i % 2) s.answer();
		}
	});

	for (const [what, act] of [
		['a new connection', (s) => s.notes.reopenAll()],
		['the person opens it, in another pane', (s) => void s.notes.open('n1')],
		['the person closes it and opens it again', (s) => (s.note.close(), void s.notes.open('n1'))],
		[
			'new segments',
			(s) => {
				s.server.layout = { layout: 1, keys: ['n1~1', 'n1~2'] };
				s.notes.handle({ t: 'layout', file: 'n1', ...s.server.layout } as never);
			}
		],
		// (The answer to an opening that went out before the note was started over.)
		['the person may edit it now', (s) => s.answer('edit')]
	] as [string, (s: Awaited<ReturnType<typeof waiting>>) => void][])
		test(`${what}: opened at once, once, and what waited is over`, async () => {
			const s = await waiting();
			act(s);
			await Bun.sleep(1);
			expect(s.opens() - s.before).toBe(1);
			s.answer('edit');
			await s.pass(120_000);
			expect(s.opens() - s.before).toBe(1);
			expect(s.note.level === 'edit' || what.includes('closes')).toBe(true);

			// And those before it count no more. (New segments are the server's doing: refused on them too, it is the same row.)
			if (what === 'new segments') return;
			const again = await waiting();
			act(again);
			await Bun.sleep(1);
			for (let i = 1; i <= 5; i++) {
				await again.refuse();
				expect(again.opens() - again.before).toBe(1 + i);
			}
		});

	test('started over with new segments while it waits: opened at once, once', async () => {
		const s = await waiting();
		await s.write();
		s.server.layout = { layout: 1, keys: ['n1~1', 'n1~2'] };
		await s.refuse();
		expect(s.opens() - s.before).toBe(1);
		await s.pass(120_000);
		expect(s.opens() - s.before).toBe(1);
	});

	test('an opening that went out and has no answer yet holds up what this device tells of its edits', async () => {
		const s = await refusedAtEachOpening();
		await s.refuse();
		expect(s.opens()).toBe(2);
		s.notes.markAfterCommit();
		await s.pass(5000);
		expect(s.count('mark')).toBe(0);
		s.answer();
		await s.pass(5000);
		expect(s.count('mark')).toBe(1);
	});

	test("the server's copy can't be had: nothing is opened or waits, and once it can, the note is opened at once", async () => {
		const s = await refusedAtEachOpening();
		await s.write();
		s.server.isGone = true;
		for (let i = 0; i < 20; i++) await s.refuse();
		expect(s.opens()).toBe(1);
		s.server.isGone = false;
		await s.refuse();
		expect(s.opens()).toBe(2);
	});

	test('while it waits, what is written in other notes is told of, and what is written in it goes over HTTP', async () => {
		const s = await waiting();
		textOf(await s.notes.doc('n2')).insert(0, 'words');
		s.note.text.insert(0, 'more');
		expect(s.notes.notSent('n1')).toBe(true);
		await s.pass(300);
		await s.pass(300);
		expect([s.opens() - s.before, s.notes.notSent('n1'), s.count('mark')]).toEqual([0, false, 1]);
	});

	for (const [what, end] of [
		['sync stops', (s) => s.notes.stop()],
		['the note is closed', (s) => s.note.close()],
		['the note goes', (s) => s.notes.drop('n1')]
	] as [string, (s: Awaited<ReturnType<typeof waiting>>) => unknown][])
		test(`${what} while it waits: nothing waits any more, and nothing of it is opened`, async () => {
			const s = await waiting();
			await end(s);
			expect((Reflect.get(s.notes, 'openings') as Map<string, unknown>).size).toBe(0);
			await s.pass(120_000);
			expect(s.opens()).toBe(s.before);
		});

	test('sync stops while the server is asked for its copy: the note is not opened again after that', async () => {
		const s = await refusedAtEachOpening();
		let answer = () => {};
		s.server.answers = new Promise((resolve) => (answer = resolve));
		await s.refuse();
		await s.notes.stop();
		answer();
		await Bun.sleep(1);
		expect(s.opens()).toBe(1);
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
		// (A catch-up over HTTP is taken and kept nowhere: these tests are about the socket.)
		const api = {
			noteState: async () => ({ update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) }),
			noteUpdate: async () => {}
		};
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

	test('the app going: the last edits go out first, then that this person is gone; nothing waits for a timer', async () => {
		const { notes, sent, awareness: frames, opened, later } = overSocket();
		const opening = notes.open('n1');
		await Bun.sleep(0);
		notes.handle(opened);
		const note = await opening;
		later();
		note.text.insert(0, 'a');
		await Bun.sleep(0);
		note.text.insert(1, 'b');
		const from = sent.length;
		notes.goingAway();
		expect(sent.slice(from)).toEqual(['update', 'awareness']);
		const seen = new Awareness(new Y.Doc());
		applyAwarenessUpdate(seen, frames.at(-1)!, 'test');
		expect(seen.getStates().has(note.awareness.clientID)).toBe(false);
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

describe('a presence alone', () => {
	/** Notes over a socket that keeps what goes out (control messages parsed); timers run by hand. */
	function overSocket() {
		const sent: { t: string; presence?: true; file?: string }[] = [];
		let timers: (() => void)[] = [];
		const clock = { now: () => 0, after: (_ms: number, fn: () => void) => (timers.push(fn), () => (timers = timers.filter((t) => t !== fn))) };
		const conn = {
			connected: true,
			send: (data: string | Uint8Array) => {
				sent.push(typeof data === 'string' ? JSON.parse(data) : { t: decodeFrame(data)?.type === FRAME.awareness ? 'awareness' : 'update', file: decodeFrame(data)?.file });
				return true;
			}
		};
		let reads = 0;
		const api = {
			noteState: async () => {
				reads++;
				return { update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) };
			},
			noteUpdate: async () => {}
		};
		const notes = new NoteDocs(api as unknown as Api, new MemoryStore(), conn as unknown as Connection, clock, () => {}, { name: 'd', color: '#000' });
		return { notes, sent, reads: () => reads, runTimers: () => timers.splice(0).forEach((fn) => fn()) };
	}

	test('opens with no document: nothing is read, and its awareness goes once the server answers', async () => {
		const s = overSocket();
		const presence = s.notes.openPresence('pdf1');
		expect(s.sent).toEqual([{ t: 'open', file: 'pdf1', sv: expect.any(String), presence: true } as never]);
		expect(presence.answered).toBe(false);
		let answers = 0;
		presence.onAnswer(() => answers++);
		presence.awareness.setLocalStateField('place', { kind: 'pdf', at: [1, 2, 3], selected: [] });
		await Bun.sleep(0);
		// (Not answered yet: nothing of the awareness goes.)
		expect(s.sent.filter((m) => m.t === 'awareness')).toEqual([]);
		s.notes.handle({ t: 'opened', file: 'pdf1', update: '', sv: '', level: 'read', layout: 0, keys: ['pdf1'], presence: true });
		await Bun.sleep(0);
		expect(presence.answered).toBe(true);
		expect(presence.level).toBe('read');
		expect(answers).toBe(1);
		// (Said again once answered, at most every `awarenessMs` as always.)
		s.runTimers();
		expect(s.sent.filter((m) => m.t === 'awareness')).toEqual([{ t: 'awareness', file: 'pdf1' }]);
		expect(s.reads()).toBe(0);
		// Reconnecting opens it again the same way.
		s.notes.reopenAll();
		expect(s.sent.at(-1)).toMatchObject({ t: 'open', file: 'pdf1', presence: true });
		presence.close();
		expect(s.sent.at(-1)).toEqual({ t: 'close', file: 'pdf1' });
	});

	test("one an older server never answers doesn't hold up the notes' edit mark", async () => {
		const s = overSocket();
		s.notes.openPresence('pdf1');
		const opening = s.notes.open('n1');
		await Bun.sleep(0);
		s.notes.handle({ t: 'opened', file: 'n1', keys: ['n1'], layout: 0, level: 'edit', update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), sv: toBase64(Y.encodeStateVector(new Y.Doc())) });
		const note = await opening;
		note.text.insert(0, 'a');
		for (let i = 0; i < 5; i++) {
			await Bun.sleep(0);
			s.runTimers();
		}
		expect(s.sent.some((m) => m.t === 'mark')).toBe(true);
		note.close();
	});
});

describe('which start of sync a mark is from, and whether it has caught up', () => {
	/** Notes over a server that keeps what each mark says; `online`: over a socket. */
	function start({ online = false, forAgent = false, store = new MemoryStore() } = {}) {
		const marks: { n: number; run?: string; caughtUp?: true }[] = [];
		const api: { run?: string; forAgent: boolean; mark: (n: number, caughtUp?: true) => Promise<void> } = {
			forAgent,
			mark: async (n, caughtUp) => void marks.push({ n, run: api.run, caughtUp })
		};
		const conn = {
			connected: online,
			send: (data: string | Uint8Array) => {
				const { t, ...mark } = JSON.parse(data as string) as { t: string; n: number };
				if (t === 'mark') marks.push(mark);
				return true;
			}
		};
		let timers: (() => void)[] = [];
		const clock = { now: () => 0, after: (_: number, fn: () => void) => (timers.push(fn), () => (timers = timers.filter((t) => t !== fn))) };
		const notes = new NoteDocs(api as unknown as Api, store, conn as unknown as Connection, clock, () => {}, { name: 'd', color: '#000' });
		/** Whatever is due goes out. */
		const pass = async () => {
			for (let i = 0; i < 3; i++) {
				for (const fn of timers.splice(0)) fn();
				await notes.saved();
				await Bun.sleep(1);
			}
		};
		return { api, marks, notes, pass, store };
	}

	test('each start has a word of its own, and goes on with it through a new connection', async () => {
		const s = start({ online: true });
		await s.notes.load();
		const { run } = s.api;
		expect(run).toMatch(/^[\w-]{8,}$/);
		s.notes.welcomed(0);
		s.notes.disconnected();
		s.notes.welcomed(0);
		s.notes.markAfterCommit();
		await s.pass();
		expect([s.marks, s.api.run]).toEqual([[{ n: 0, run }], run]);
		await s.notes.load();
		expect(s.api.run).not.toBe(run);
		const next = start({ store: s.store });
		await next.notes.load();
		expect(new Set([run, s.api.run, next.api.run]).size).toBe(3);
		// It is written down nowhere.
		expect(JSON.stringify([...s.store.data])).not.toContain(run!);
	});

	test("an agent's machine has none", async () => {
		const s = start({ forAgent: true });
		await s.notes.load();
		s.notes.markAfterCommit();
		expect(s.marks).toEqual([{ n: 0, run: undefined, caughtUp: undefined }]);
	});

	test('files wait on the server for a mark: one goes once the folder was looked through, and one alone', async () => {
		for (const first of ['welcome', 'pass']) {
			const s = start({ online: true });
			await s.notes.load();
			if (first === 'pass') s.notes.caughtUp();
			else s.notes.welcomed(0, true);
			await s.pass();
			expect(s.marks).toEqual([]);
			if (first === 'pass') s.notes.welcomed(0, true);
			else s.notes.caughtUp();
			await s.pass();
			expect(s.marks).toEqual([{ n: 0, run: s.api.run, caughtUp: true }]);
			s.notes.caughtUp();
			await s.pass();
			expect(s.marks).toHaveLength(1);
		}
	});

	test('none wait, or the server is one that does not say: no mark goes', async () => {
		const s = start({ online: true });
		await s.notes.load();
		s.notes.welcomed(0);
		s.notes.caughtUp();
		await s.pass();
		expect(s.marks).toEqual([]);
	});

	test('a new start has not caught up, whatever the last one had', async () => {
		const s = start({ online: true });
		await s.notes.load();
		s.notes.caughtUp();
		await s.notes.load();
		s.notes.welcomed(0, true);
		s.notes.markAfterCommit();
		await s.pass();
		expect(s.marks).toEqual([{ n: 0, run: s.api.run }]);
	});

	test('with no socket: a mark from before it has caught up is followed by one that says so', async () => {
		const s = start();
		await s.notes.load();
		s.notes.caughtUp();
		await s.pass();
		expect(s.marks).toEqual([]);

		const next = start();
		await next.notes.load();
		next.notes.markAfterCommit();
		await next.pass();
		next.notes.caughtUp();
		await next.pass();
		expect(next.marks).toEqual([
			{ n: 0, run: next.api.run, caughtUp: undefined },
			{ n: 0, run: next.api.run, caughtUp: true }
		]);
		next.notes.markAfterCommit();
		await next.pass();
		expect(next.marks).toHaveLength(3);
	});

	test('the count `confirm` tells the server itself says so too', async () => {
		const { notes, api } = overHttp();
		const said: { n: number; caughtUp?: true }[] = [];
		api.mark = async (n: number, caughtUp?: true) => void said.push({ n, caughtUp });
		await notes.load();
		const doc = await notes.doc('n1');
		textOf(doc).insert(0, 'one');
		await notes.confirm();
		notes.caughtUp();
		textOf(doc).insert(3, ' two');
		await notes.confirm();
		expect(said).toEqual([{ n: 1, caughtUp: undefined }, { n: 2, caughtUp: true }]);
	});
});

describe('notes fetched before their turn', () => {
	const of = (...ids: string[]) => ids.map((fileId) => ({ fileId, kind: 'note', path: `${fileId}.md`, size: 1, deleted: false }) as FileMeta);
	/** A device with nothing on it, and a server with some notes that counts how each is asked for. */
	function joining(texts: Record<string, string>) {
		const s = overHttp();
		const asked = { alone: [] as string[], layouts: 0, many: [] as string[][] };
		const { noteState, noteLayout, noteStates } = s.api;
		s.api.noteState = (key, sv) => (asked.alone.push(key), noteState(key, sv));
		s.api.noteLayout = (fileId) => (asked.layouts++, noteLayout(fileId));
		s.api.noteStates = (ids) => (asked.many.push(ids), noteStates(ids));
		let others = 0;
		/** Somebody else writes at the start of a note. */
		const writes = (key: string, text: string) => {
			const doc = new Y.Doc();
			// (Those that come by chance take a byte more now and then, and what is received is counted here.)
			doc.clientID = ++others;
			textOf(doc).insert(0, text);
			return s.api.noteUpdate(key, toBase64(Y.encodeStateAsUpdate(doc)));
		};
		const held = () => (s.notes as unknown as { ahead: { bytes: number } }).ahead.bytes;
		const text = async (id: string) => (await s.notes.sync(id), s.notes.text(id));
		return { ...s, asked, writes, held, text, ready: Promise.all(Object.entries(texts).map(([id, words]) => writes(id, words))) };
	}

	test('each `sync` finds its note, once, with what it counts as received; after that it asks as ever', async () => {
		const s = joining({ n1: 'one', n2: 'two', empty: '' });
		await s.ready;
		await s.notes.bringAhead(of('n1', 'n2', 'empty'));
		const alone = joining({ n1: 'one' });
		await alone.ready;
		expect(await s.notes.sync('n1')).toEqual({ ...(await alone.notes.sync('n1')), changed: true, sent: 0 });
		expect([await s.notes.text('n1'), await s.text('n2'), await s.text('empty')]).toEqual(['one', 'two', '']);
		expect(s.asked).toEqual({ alone: [], layouts: 0, many: [['n1', 'n2', 'empty']] });
		expect([s.held(), s.notes.pending(), await s.store.get(EDITED_NOTES)]).toEqual([0, false, undefined]);
		await s.writes('n1', 'more ');
		expect([...(await s.text('n1'))].sort()).toEqual([...'more one'].sort());
		expect(s.asked.alone).toEqual(['n1']);
	});

	test('a note in several segments counts as received once', async () => {
		const s = joining({ big: 'a\nb\nc\nd\n' });
		await s.ready;
		s.relayout('big', 2);
		const { notes: given } = await s.api.noteStates(['big']);
		await s.notes.bringAhead(of('big'));
		const { received } = await s.notes.sync('big');
		expect([await s.notes.text('big'), received]).toEqual(['a\nb\nc\nd\n', given[0].segments.reduce((n, { update }) => n + fromBase64(update).length, 0)]);
	});

	test('a note in several segments comes with them, and so does one whose segments aren’t those it had at first', async () => {
		const s = joining({ big: 'a\nb\nc\nd\n', once: 'x\n' });
		await s.ready;
		s.relayout('big', 3);
		s.relayout('once', 1);
		await s.notes.bringAhead(of('big', 'once'));
		expect([await s.text('big'), await s.text('once')]).toEqual(['a\nb\nc\nd\n', 'x\n']);
		expect(s.asked).toEqual({ alone: [], layouts: 0, many: [['big', 'once']] });
		expect((await s.notes.layoutOf('big')).keys).toHaveLength(3);
	});

	test('with the log read since, what was brought is let go of: that read may have told of a change it hasn’t got', async () => {
		const s = joining({ n1: 'one' });
		await s.ready;
		await s.notes.bringAhead(of('n1'));
		await s.writes('n1', 'more ');
		s.api.news++;
		expect((await s.text('n1')).length).toBe('more one'.length);
		// Asked for before that read, and answered after it: the same.
		const t = joining({ n1: 'one' });
		await t.ready;
		const { noteStates } = t.api;
		t.api.noteStates = async (ids) => {
			const answer = await noteStates(ids);
			await t.writes('n1', 'more ');
			t.api.news++;
			return answer;
		};
		await t.notes.bringAhead(of('n1'));
		expect((await t.text('n1')).length).toBe('more one'.length);
	});

	test('edited since, it is taken as what it was: the next catch-up, which the log asks for, brings the edit, and nothing is sent for it', async () => {
		const s = joining({ n1: 'one' });
		await s.ready;
		await s.notes.bringAhead(of('n1'));
		await s.writes('n1', 'more ');
		expect(await s.text('n1')).toBe('one');
		expect(s.notes.unsentNotes()).toEqual([]);
		s.api.news++;
		expect((await s.text('n1')).length).toBe('more one'.length);
		// What is written here on top of it goes up as ever.
		const t = joining({ n1: 'one' });
		await t.ready;
		await t.notes.bringAhead(of('n1'));
		await t.writes('n1', 'more ');
		await t.notes.sync('n1');
		textOf(await t.notes.doc('n1')).insert(3, ' here');
		await t.notes.flush();
		expect([t.noteText('n1').length, await t.notes.text('n1')]).toEqual(['more one here'.length, t.noteText('n1')]);
	});

	test('split since, it is taken in the segment it had, and the next catch-up takes the new ones with no copy made', async () => {
		const s = joining({ n1: 'a\nb\n' });
		await s.ready;
		const conflicts: string[] = [];
		s.notes.layoutConflict = (_, text) => void conflicts.push(text);
		await s.notes.bringAhead(of('n1'));
		s.relayout('n1', 2);
		expect(await s.text('n1')).toBe('a\nb\n');
		s.api.news++;
		expect(await s.text('n1')).toBe('a\nb\n');
		expect([(await s.notes.layoutOf('n1')).keys.length, conflicts]).toEqual([2, []]);
		// And with new segments that are known here by then, the older ones that were brought aren't gone back to.
		const t = joining({ n1: 'a\nb\n' });
		await t.ready;
		await t.notes.bringAhead(of('n1'));
		await t.notes.setLayout('n1', t.relayout('n1', 2));
		expect(await t.text('n1')).toBe('a\nb\n');
		expect([(await t.notes.layoutOf('n1')).keys.length, t.asked.layouts, t.asked.alone.includes('n1')]).toEqual([2, 0, false]);
	});

	test('not asked for: what this device has something of, has open, or has words of that weren’t sent; nor files, or deleted notes', async () => {
		const s = joining({ known: 'k', open: 'o', written: 'w', fresh: 'f', empty: '' });
		await s.ready;
		await s.notes.sync('known');
		await s.notes.open('open');
		textOf(await s.notes.doc('written')).insert(0, 'here ');
		const others = [{ ...of('blob')[0], kind: 'blob' as const }, { ...of('gone')[0], deleted: true }];
		await s.notes.bringAhead([...of('known', 'open', 'written', 'fresh'), ...others]);
		expect(s.asked.many).toEqual([['fresh']]);
		await s.notes.bringAhead(of('fresh'));
		expect(s.asked.many).toHaveLength(1);
	});

	test('opened, or written in, between the two: what was brought isn’t used', async () => {
		for (const event of ['opened', 'opened and closed', 'written in']) {
			const s = joining({ n1: 'one' });
			await s.ready;
			await s.notes.bringAhead(of('n1'));
			if (event === 'written in') textOf(await s.notes.doc('n1')).insert(0, 'here ');
			else {
				const note = await s.notes.open('n1');
				if (event === 'opened and closed') note.close();
			}
			await s.writes('n1', 'more ');
			await s.notes.sync('n1');
			expect([event, s.asked.alone, (await s.notes.text('n1')).length]).toEqual([event, ['n1'], (event === 'written in' ? 'here more one' : 'more one').length]);
			expect(s.noteText('n1')).toBe(await s.notes.text('n1'));
			expect([event, s.held()]).toEqual([event, 0]);
		}
	});

	test('dropped, stopped, or a minute later there is nothing of it left, nor of what was still on its way', async () => {
		const ends: Record<string, (s: ReturnType<typeof joining>) => unknown> = {
			dropped: (s) => s.notes.drop('n1'),
			stopped: (s) => s.notes.stop(),
			'let go of': (s) => s.notes.forgetAhead(),
			'a minute later': (s) => {
				expect(s.waits.at(-1)).toBe(60_000);
				s.runTimers();
			}
		};
		for (const [how, end] of Object.entries(ends)) {
			const s = joining({ n1: 'one' });
			await s.ready;
			await s.notes.bringAhead(of('n1'));
			expect(s.held()).toBeGreaterThan(0);
			await end(s);
			expect([how, s.held()]).toEqual([how, 0]);
			if (how === 'dropped') continue;
			const coming = s.notes.bringAhead(of('n1'));
			await Bun.sleep(0);
			s.notes.forgetAhead();
			await coming;
			expect([how, s.held()]).toEqual([how, 0]);
		}
	});

	test('one that is older than a minute isn’t used, though another was brought since', async () => {
		const s = joining({ n1: 'one', n2: 'two' });
		await s.ready;
		const { clock } = s.notes as unknown as { clock: { now: () => number } };
		await s.notes.bringAhead(of('n1'));
		clock.now = () => 40_000;
		await s.notes.bringAhead(of('n2'));
		clock.now = () => 60_000;
		expect(s.notes.isHere('n1')).toBe(true);
		clock.now = () => 60_001;
		expect(['n1', 'n2'].map((id) => s.notes.isHere(id))).toEqual([false, true]);
		expect([await s.text('n1'), await s.text('n2'), s.asked.alone]).toEqual(['one', 'two', ['n1']]);
	});

	test('one that has become too old is asked for with others again', async () => {
		const s = joining({ n1: 'one', n2: 'two' });
		await s.ready;
		const { clock } = s.notes as unknown as { clock: { now: () => number } };
		await s.notes.bringAhead(of('n1'));
		clock.now = () => 60_001;
		await s.notes.bringAhead(of('n1', 'n2'));
		expect([await s.text('n1'), await s.text('n2'), s.asked.many, s.asked.alone]).toEqual(['one', 'two', [['n1'], ['n1', 'n2']], []]);
	});

	test('those that come as the minute of the ones before them is over are here all the same', async () => {
		const s = joining({ n1: 'one', n2: 'two' });
		await s.ready;
		await s.notes.bringAhead(of('n1'));
		const { noteStates } = s.api;
		s.api.noteStates = async (ids) => {
			const answer = await noteStates(ids);
			s.runTimers();
			return answer;
		};
		await s.notes.bringAhead(of('n2'));
		expect([s.notes.isHere('n2'), await s.text('n2'), s.asked.alone]).toEqual([true, 'two', []]);
	});

	test('over a line that has become slow no further answer is waited for: the notes of the first would be too old by then', async () => {
		// (By the time since the first was asked for, not by that of each.)
		for (const [ms, answers] of [[5000, 3], [7500, 3], [7501, 2], [15_000, 2], [15_001, 1], [40_000, 1]]) {
			const s = joining({ n1: 'one', n2: 'two', n3: 'three' });
			await s.ready;
			const { clock } = s.notes as unknown as { clock: { now: () => number } };
			let now = 0;
			clock.now = () => now;
			const { noteStates } = s.api;
			s.api.noteStates = async (ids) => ((now += ms), { ...(await noteStates(ids.slice(0, 1))), later: ids.slice(1) });
			const { putOff } = await s.notes.bringAhead(of('n1', 'n2', 'n3'));
			expect([ms, s.asked.many.length, putOff]).toEqual([ms, answers, ['n2', 'n3'][answers - 1]]);
			expect([await s.text('n1'), s.asked.alone]).toEqual(['one', []]);
		}
	});

	test('it holds no more than there is room for, and asks for no more; what doesn’t fit an answer is asked for again', async () => {
		const each = 700_000;
		const ids = Array.from({ length: 16 }, (_, i) => `n${i}`);
		const s = joining(Object.fromEntries(ids.map((id) => [id, id.padEnd(each, '.')])));
		await s.ready;
		const { noteStates } = s.api;
		s.api.noteStates = async (asked) => ({ ...(await noteStates(asked.slice(0, 2))), later: asked.slice(2) });
		const { putOff } = await s.notes.bringAhead(of(...ids));
		// As many answers as leave no room for a whole one.
		const answers = Math.ceil((LIMITS.aheadBytes - LIMITS.noteStatesBytes) / (2 * each));
		expect([s.asked.many.length, putOff]).toEqual([answers, ids[2 * answers]]);
		expect(s.held()).toBeWithin(2 * answers * each, LIMITS.aheadBytes);
		for (const id of ids) expect((await s.text(id)).startsWith(id)).toBe(true);
		expect(s.asked.alone).toEqual(ids.slice(2 * answers));

		// Of a server that sends more than was asked for the first ones stay: their turns come first.
		const more = joining(Object.fromEntries(ids.map((id) => [id, id.padEnd(each, '.')])));
		await more.ready;
		await more.notes.bringAhead(of(...ids));
		for (const id of ids) await more.text(id);
		expect(more.asked.alone).toEqual(ids.slice(Math.floor(LIMITS.aheadBytes / each)));
	});

	test('it says which notes were too large, and which has to be asked for again: for want of room, or since the first ones were all large', async () => {
		const ids = ['n1', 'n2', 'n3'];
		const s = joining({ n1: 'one', n2: 'two', n3: 'three' });
		await s.ready;
		const asked: { ids: string[]; most?: number; held: number }[] = [];
		const { noteStates } = s.api;
		let inOne = 1;
		let large = 0;
		s.api.noteStates = async (ids: string[], most?: number) => {
			asked.push({ ids, most, held: s.held() });
			return { ...(await noteStates(ids.slice(large, inOne))), large: ids.slice(0, large), later: ids.slice(inOne) };
		};
		/** What it said, and the requests it took. */
		const brings = async (most?: number) => {
			s.notes.forgetAhead();
			asked.length = 0;
			return { ...(await s.notes.bringAhead(of(...ids), most)), requests: asked.length };
		};
		// As long as there is room for a whole answer it goes on, with what is left.
		expect(await brings()).toEqual({ large: [], requests: 3 });
		expect(asked.map(({ ids }) => ids)).toEqual([ids, ids.slice(1), ids.slice(2)]);
		expect(asked.map(({ most }) => most)).toEqual(asked.map(({ held }) => LIMITS.aheadBytes - held));
		expect(asked[2].held).toBeGreaterThan(asked[1].held);

		expect(await brings(LIMITS.noteStatesBytes)).toEqual({ large: [], putOff: 'n2', requests: 1 });
		inOne = 3;
		expect(await brings(1)).toEqual({ large: [], requests: 1 });
		[inOne, large] = [2, 1];
		expect(await brings(1)).toEqual({ large: ['n1'], putOff: 'n3', requests: 1 });
		large = 2;
		expect([await brings(), s.held()]).toEqual([{ large: ['n1', 'n2'], putOff: 'n3', requests: 1 }, 0]);
	});

	test('more notes than one request may name take several; a server that puts all of them off isn’t asked for ever', async () => {
		const ids = Array.from({ length: LIMITS.noteStatesBatch + 5 }, (_, i) => `n${i}`);
		const s = joining({});
		await s.notes.bringAhead(of(...ids));
		expect(s.asked.many.map((asked) => asked.length)).toEqual([LIMITS.noteStatesBatch, 5]);
		let times = 0;
		s.api.noteStates = async (asked) => (times++, { notes: [], missing: [], large: [], later: asked });
		await s.notes.bringAhead(of('m1', 'm2'));
		expect(times).toBe(1);
	});

	test('a server that doesn’t know the question is asked once, and otherwise twice in vain, until all is let go of. It isn’t told of, and the notes come', async () => {
		for (const [refusal, again] of [[new SyncError('bad-request', 400), false], [new SyncError('not-found', 404), false], [new SyncError('forbidden', 403), false], [new SyncError('network', 0), true], [new SyncError('rate-limited', 429), true], [new TypeError('cut off'), true]] as const) {
			const s = joining({ n1: 'one' });
			await s.ready;
			const { noteStates } = s.api;
			let refused = 0;
			s.api.noteStates = async () => {
				refused++;
				throw refusal;
			};
			for (let i = 0; i < 3; i++) await s.notes.bringAhead(of('n1'));
			expect([refusal.message, refused]).toEqual([refusal.message, again ? 2 : 1]);
			s.api.noteStates = noteStates;
			await s.notes.bringAhead(of('n1'));
			expect([s.asked.many.length, s.notes.isHere('n1')]).toEqual([0, false]);
			s.notes.forgetAhead();
			await s.notes.bringAhead(of('n1'));
			expect([s.asked.many.length, s.notes.isHere('n1')]).toEqual([1, true]);
			expect(await s.text('n1')).toBe('one');
			expect(s.asked.alone).toEqual([]);
		}
	});

	test('an answer in between makes the count of those in vain begin anew', async () => {
		const ids = ['n1', 'n2', 'n3'];
		const s = joining({ n1: 'one', n2: 'two', n3: 'three' });
		await s.ready;
		const { noteStates } = s.api;
		for (const id of ids) {
			s.api.noteStates = async () => Promise.reject(new SyncError('network', 0));
			await s.notes.bringAhead(of(id));
			s.api.noteStates = noteStates;
			await s.notes.bringAhead(of(id));
		}
		expect([ids.map((id) => s.notes.isHere(id)), s.asked.many]).toEqual([[true, true, true], [['n1'], ['n2'], ['n3']]]);
	});

	test('a page that something on the way answers with, as if it were the answer, counts as one in vain', async () => {
		const s = joining({ n1: 'one' });
		await s.ready;
		let times = 0;
		s.api.noteStates = async () => (times++, { sign: 'in' } as never);
		for (let i = 0; i < 3; i++) await s.notes.bringAhead(of('n1'));
		expect([times, await s.text('n1')]).toEqual([2, 'one']);
	});

	test('a note that is started over is the server’s as it is then, not as it was brought', async () => {
		const s = joining({ n1: 'one' });
		await s.ready;
		await s.notes.bringAhead(of('n1'));
		await s.writes('n1', 'more ');
		await s.notes.reset('n1');
		expect((await s.notes.text('n1')).length).toBe('more one'.length);
	});
});
