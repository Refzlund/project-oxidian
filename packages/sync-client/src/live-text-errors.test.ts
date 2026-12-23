/*
	A view that throws (`LiveText`, "a text counts as read only once the view has taken it in without an error" and "no error of
	a view leaves this binding"). Two devices with a real Yjs document each; `Lines` is a view with its own three-way merge,
	as a spreadsheet, a drawing and a PDF's note have, that can be told to throw wherever the binding calls it.
*/
import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test';
import * as Y from 'yjs';
import { LIVE_OPS_KEY, LiveText, type ArrivedOp, type LiveOp, type LiveTextView } from './live-text';
import type { LiveNote } from './live-notes';

let said: Mock<typeof console.error>;
beforeEach(() => void (said = spyOn(console, 'error').mockImplementation(() => {})));
afterEach(() => said.mockRestore());

/** What of a view can throw. */
type Part = 'incoming' | 'text' | 'sent' | 'ops' | 'held' | 'valid' | 'failing';

/** A view of lines `key=value`: it merges line by line against the text it last agreed, its own unsent change winning. */
class Lines implements LiveTextView {
	base = new Map<string, string>();
	now = new Map<string, string>();
	/** What throws, as it is called. */
	throws = new Set<Part>();
	calls: Part[] = [];
	/** The structural changes handed over as a text was taken in. */
	arrived: ArrivedOp[] = [];
	own: LiveOp[] = [];
	told: boolean[] = [];
	private asked(part: Part): void {
		this.calls.push(part);
		if (this.throws.has(part)) throw new RangeError(`secret in ${part}`);
	}
	static read = (text: string) => new Map(text.split('\n').filter(Boolean).map((line) => line.split('=') as [string, string]));
	static write = (lines: Map<string, string>) => [...lines].sort().map(([key, value]) => `${key}=${value}\n`).join('');
	text = () => (this.asked('text'), Lines.write(this.now));
	incoming = (text: string, ops?: readonly ArrivedOp[]) => {
		this.asked('incoming');
		this.arrived.push(...(ops ?? []));
		const theirs = Lines.read(text);
		const mine = [...this.now].filter(([key, value]) => this.base.get(key) !== value);
		const gone = [...this.base.keys()].filter((key) => !this.now.has(key));
		this.base = theirs;
		this.now = new Map([...theirs, ...mine]);
		for (const key of gone) this.now.delete(key);
		return mine.length + gone.length > 0;
	};
	sent = (text: string) => (this.asked('sent'), void (this.base = Lines.read(text)));
	ops = () => (this.asked('ops'), this.own.splice(0));
	held = () => (this.asked('held'), false);
	valid = () => (this.asked('valid'), true);
	failing = (failing: boolean) => {
		this.told.push(failing);
		if (this.throws.has('failing')) throw new TypeError('secret in failing');
	};
}

/** One device's note: its document, and what its sync stored and sent of it (as `NoteDocs` hears of every change). */
function device(start?: Y.Doc) {
	const doc = new Y.Doc();
	const heard: Uint8Array[] = [];
	doc.on('update', (update: Uint8Array) => heard.push(update));
	if (start) Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
	const text = doc.getText('content');
	const note = { fileId: 'f', doc, text, segments: () => [text], keys: () => ['f'], onLayout() {}, awareness: null as never, level: 'edit' as const, onClosed() {}, close() {} } as unknown as LiveNote;
	return { doc, heard, note, text: () => text.toString(), bind: (view = new Lines()) => ({ view, live: new LiveText(note, view) }) };
}

/** Two devices with the same note, `start`; `meet` brings each what the other has. */
function pair(start = 'a=1\nb=2\n') {
	const first = new Y.Doc();
	first.getText('content').insert(0, start);
	const [she, he] = [device(first), device(first)];
	const meet = () => {
		for (const [from, to] of [[he, she], [she, he]]) Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), 'net');
	};
	return { she, he, meet };
}
/** She types `key=value`, and the binding's turn comes. */
async function types(bound: { view: Lines; live: LiveText }, key: string, value: string | null) {
	if (value === null) bound.view.now.delete(key);
	else bound.view.now.set(key, value);
	bound.live.changed();
	await Bun.sleep(0);
}

test.each<Part>(['incoming', 'text', 'ops', 'held', 'valid', 'sent'])('a view that throws in %s loses nobody\'s value, and its note goes on being stored and sent', async (part) => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	hers.view.throws.add(part);
	await types(hers, 'hers', 'x');
	await types(his, 'his', 'y');
	const before = she.heard.length;
	meet();
	// His change reached her note, which tells of it, whatever her view does.
	expect(Lines.read(she.text()).get('his')).toBe('y');
	expect(she.heard.length).toBeGreaterThan(before);
	await types(his, 'b', '3');
	meet();
	expect(Lines.read(he.text())).toEqual(Lines.read(she.text()));
	expect(Lines.read(he.text()).get('his')).toBe('y');

	// It works again: hers and his stand, once each, on both.
	hers.view.throws.clear();
	await types(hers, 'more', 'z');
	meet();
	await Bun.sleep(0);
	const all = { a: '1', b: '3', hers: 'x', his: 'y', more: 'z' };
	expect(Object.fromEntries(Lines.read(she.text()))).toEqual(all);
	expect(Object.fromEntries(Lines.read(he.text()))).toEqual(all);
	expect(Object.fromEntries(hers.view.now)).toEqual(all);
	expect(hers.view.told).toEqual([true, false]);
	expect(said).toHaveBeenCalledTimes(1);
	expect(String(said.mock.calls[0][0])).toContain('RangeError');
	expect(String(said.mock.calls[0][0])).not.toContain('secret');
});

test('a view that throws even as it is told of it: the note goes on, and it is read again once it works', async () => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	for (const part of ['incoming', 'failing'] as const) hers.view.throws.add(part);
	await types(his, 'his', 'y');
	meet();
	expect(hers.view.told).toEqual([true]);
	hers.view.throws.clear();
	await types(hers, 'hers', 'x');
	meet();
	expect(Object.fromEntries(Lines.read(he.text()))).toEqual({ a: '1', b: '2', his: 'y', hers: 'x' });
	expect(hers.view.told).toEqual([true, false]);
});

test('a view that throws as it is bound is handed the text again before it writes anything', async () => {
	const { she } = pair();
	const view = new Lines();
	view.throws.add('incoming');
	const hers = she.bind(view);
	await types(hers, 'hers', 'x');
	expect(she.text()).toBe('a=1\nb=2\n');
	view.throws.clear();
	await types(hers, 'hers', 'xx');
	expect(she.text()).toBe('a=1\nb=2\nhers=xx\n');
});

test('a text that moved on and came back while the view threw is handed over all the same', async () => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	hers.view.throws.add('incoming');
	await types(his, 'a', '9');
	meet();
	await types(his, 'a', '1');
	meet();
	hers.view.throws.clear();
	hers.view.calls = [];
	hers.live.sync();
	expect(hers.view.calls).toContain('incoming');
});

test('a view that throws every time writes nothing, is asked once for each change, and the console is told once', async () => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	for (const part of ['incoming', 'text'] as const) hers.view.throws.add(part);
	hers.view.calls = [];
	for (let i = 0; i < 20; i++) {
		await types(his, 'n', String(i));
		meet();
		await types(hers, 'hers', String(i));
	}
	await Bun.sleep(5);
	expect(hers.view.calls.filter((part) => part === 'incoming')).toHaveLength(40);
	expect(said).toHaveBeenCalledTimes(1);
	expect(hers.view.told).toEqual([true]);
	expect(she.text()).toBe('a=1\nb=2\nn=19\n');
	expect(she.heard.length).toBeGreaterThanOrEqual(20);
});

test('two panes of one note, one throwing: the other goes on, and is never written over', async () => {
	const { she, he, meet } = pair();
	const [sick, well, his] = [she.bind(), she.bind(), he.bind()];
	sick.view.throws.add('incoming');
	await types(his, 'his', 'y');
	meet();
	await types(well, 'well', 'w');
	await types(sick, 'sick', 's');
	expect(Object.fromEntries(Lines.read(she.text()))).toEqual({ a: '1', b: '2', his: 'y', well: 'w' });
	sick.view.throws.clear();
	await types(sick, 'sick', 'ss');
	expect(Object.fromEntries(Lines.read(she.text()))).toEqual({ a: '1', b: '2', his: 'y', well: 'w', sick: 'ss' });
	expect(Object.fromEntries(well.view.now)).toEqual({ a: '1', b: '2', his: 'y', well: 'w', sick: 'ss' });
});

test('the structural changes it missed come with the next text, once each, in their order, raced as they were', async () => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	// Hers, sent, which he hasn't when he makes his two.
	await types(hers, 'hers', 'x');
	hers.view.throws.add('incoming');
	for (const name of ['first', 'second']) {
		his.view.own.push({ name });
		await types(his, name, '1');
		Y.applyUpdate(she.doc, Y.encodeStateAsUpdate(he.doc, Y.encodeStateVector(she.doc)), 'net');
	}
	expect(hers.view.arrived).toEqual([]);
	hers.view.throws.clear();
	hers.live.sync();
	expect(hers.view.arrived.map(({ op, unseen, gap }) => ({ op, unseen, gap }))).toEqual([{ op: { name: 'first' }, unseen: 1, gap: false }, { op: { name: 'second' }, unseen: 1, gap: false }]);
	await types(hers, 'more', 'z');
	meet();
	expect(hers.view.arrived).toHaveLength(2);
	expect(she.doc.getArray(LIVE_OPS_KEY)).toHaveLength(2);
});

test('it works again as soon as it takes in what arrives, without a change of its own', async () => {
	const { she, he, meet } = pair();
	const [hers, his] = [she.bind(), he.bind()];
	hers.view.throws.add('incoming');
	await types(his, 'his', 'y');
	meet();
	hers.view.throws.clear();
	await types(his, 'his', 'yy');
	meet();
	await Bun.sleep(0);
	expect(hers.view.now.get('his')).toBe('yy');
	expect(hers.view.told).toEqual([true, false]);
});

test('changes missed in documents that were replaced are not handed over with the new ones', async () => {
	const { she, he } = pair();
	const listeners: (() => void)[] = [];
	(she.note as { onLayout: (fn: () => void) => void }).onLayout = (fn) => void listeners.push(fn);
	const [hers, his] = [she.bind(), he.bind()];
	hers.view.throws.add('incoming');
	his.view.own.push({ name: 'old' });
	await types(his, 'his', 'y');
	Y.applyUpdate(she.doc, Y.encodeStateAsUpdate(he.doc, Y.encodeStateVector(she.doc)), 'net');
	// (Started again from the server: another document, with the text alone.)
	const fresh = new Y.Doc().getText('content');
	fresh.insert(0, 'a=1\nhis=y\n');
	(she.note as { segments: () => Y.Text[] }).segments = () => [fresh];
	hers.view.throws.clear();
	for (const heard of listeners) heard();
	await Bun.sleep(0);
	expect(Object.fromEntries(hers.view.now)).toEqual({ a: '1', his: 'y' });
	expect(hers.view.arrived).toEqual([]);
});

test('let go while it throws, the note is closed all the same', () => {
	const { she } = pair();
	let closed = 0;
	(she.note as { close: () => void }).close = () => void closed++;
	const { view, live } = she.bind();
	for (const part of ['incoming', 'text', 'ops', 'held', 'valid'] as const) view.throws.add(part);
	live.sync();
	live.close();
	expect(closed).toBe(1);
});
