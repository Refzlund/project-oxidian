import { afterAll, beforeAll, expect, test } from 'bun:test';
import { applyChange, joinTexts, textOf, Y } from '@oxidian/notes';
import { toBase64 } from '@oxidian/protocol';
import { NoteHistory } from '../src/core/note-history';
import type { Sql } from '../src/core/sql';
import { online, readSince, until, World, type TestDevice } from './harness';

/**
 * Note version history: the text from before each stretch of editing is kept (at most one per ten minutes) for
 * 30 days. The owner lists, reads and restores them; a restore is an ordinary live edit, so every device and every
 * open editor gets it, and the text it replaced is kept too.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
const core = () => world.server.core(world.vault);
const idOf = async (d: TestDevice, path: string) => (await d.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? String(e));
const MIN = 60_000;
const textDoc = (text: string) => {
	const doc = new Y.Doc();
	textOf(doc).insert(0, text);
	return doc;
};

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
});
afterAll(() => world.stop());

test('a change after a quiet while keeps the text from before it; quick changes in a row keep one', async () => {
	laptop.fs.put('Plan.md', '# Plan\nfirst\n');
	await world.settle();
	const id = await idOf(laptop, 'Plan.md');
	expect((await laptop.engine.api.noteVersions(id)).versions).toEqual([]);
	laptop.fs.put('Plan.md', '# Plan\nsecond\n');
	await world.settle();
	laptop.fs.put('Plan.md', '# Plan\nthird\n');
	await world.settle();
	let versions = (await laptop.engine.api.noteVersions(id)).versions;
	expect(versions).toHaveLength(1);
	expect((await laptop.engine.api.noteVersion(id, versions[0].n)).text).toBe('# Plan\nfirst\n');
	expect(versions[0].by).toBe(laptop.info.personId);
	// Ten quiet minutes later, the next change keeps "third".
	world.server.advance(11 * MIN);
	laptop.fs.put('Plan.md', '# Plan\nfourth\n');
	await world.settle();
	versions = (await laptop.engine.api.noteVersions(id)).versions;
	expect(versions).toHaveLength(2);
	expect((await laptop.engine.api.noteVersion(id, versions[0].n)).text).toBe('# Plan\nthird\n');
});

test('restoring brings the old text back on every device, keeps the replaced text, and reaches an open editor live', async () => {
	const id = await idOf(laptop, 'Plan.md');
	const b = (await phone.engine.openNote('Plan.md'))!;
	await until(() => (phone.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id));
	const first = (await laptop.engine.api.noteVersions(id)).versions.at(-1)!;
	const { kept } = await laptop.engine.api.restoreNote(id, first.n);
	expect(kept).not.toBeNull();
	await until(() => joinTexts(b.segments()) === '# Plan\nfirst\n');
	b.close();
	await world.settle();
	expect(laptop.fs.text('Plan.md')).toBe('# Plan\nfirst\n');
	expect(phone.fs.text('Plan.md')).toBe('# Plan\nfirst\n');
	const versions = (await laptop.engine.api.noteVersions(id)).versions;
	expect((await laptop.engine.api.noteVersion(id, kept!)).text).toBe('# Plan\nfourth\n');
	expect(versions[0].n).toBe(kept!);
	expect(versions[0].by).toBeNull();
	// Restoring the text it already has changes nothing.
	expect((await laptop.engine.api.restoreNote(id, first.n)).kept).toBeNull();
});

test('live typing leaves a version too, from before the typing', async () => {
	world.server.advance(11 * MIN);
	const id = await idOf(laptop, 'Plan.md');
	const a = (await laptop.engine.openNote('Plan.md'))!;
	await until(() => (laptop.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id));
	applyChange(a.segments(), 0, 0, 'LIVE ', 'editor');
	await until(() => core().segments.text(id).startsWith('LIVE '));
	const [newest] = (await laptop.engine.api.noteVersions(id)).versions;
	expect((await laptop.engine.api.noteVersion(id, newest.n)).text).toBe('# Plan\nfirst\n');
	a.close();
	await world.settle();
});

test("only the note's owner sees or restores its history", async () => {
	const id = await idOf(laptop, 'Plan.md');
	await until(async () => (await basia.engine.api.snapshot()).files.some((f) => f.fileId === id), 5000);
	expect(await code(basia.engine.api.noteVersions(id))).toBe('forbidden');
	expect(await code(basia.engine.api.noteVersion(id, 1))).toBe('forbidden');
	expect(await code(basia.engine.api.restoreNote(id, 1))).toBe('forbidden');
	// Her own note is hers.
	basia.fs.put('Mine.md', 'a\n');
	await world.settle();
	basia.fs.put('Mine.md', 'b\n');
	await world.settle();
	const mine = await idOf(basia, 'Mine.md');
	expect((await basia.engine.api.noteVersions(mine)).versions).toHaveLength(1);
	expect(await code(laptop.engine.api.noteVersions(mine))).toBe('forbidden');
	expect(await code(laptop.engine.api.noteVersion(id, 9999))).toBe('not-found');
});

test('a large note in segments: its history is the whole text, exactly, and restores across segments', async () => {
	const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
	const big = Array.from({ length: 9000 }, (_, i) => line(i)).join('') + 'emoji 😀 end\n';
	laptop.fs.put('Big.md', big);
	await world.settle();
	const id = await idOf(laptop, 'Big.md');
	expect(core().segments.layout(id).keys.length).toBeGreaterThan(1);
	world.server.advance(11 * MIN);
	const changed = big.replace(line(10), 'CHANGED EARLY\n').replace(line(8500), 'CHANGED LATE\n');
	laptop.fs.put('Big.md', changed);
	await world.settle();
	const [v] = (await laptop.engine.api.noteVersions(id)).versions;
	expect((await laptop.engine.api.noteVersion(id, v.n)).text).toBe(big);
	await laptop.engine.api.restoreNote(id, v.n);
	await world.settle();
	expect(core().segments.text(id)).toBe(big);
	expect(laptop.fs.text('Big.md')).toBe(big);
	expect(phone.fs.text('Big.md')).toBe(big);
});

test('versions go after 30 days, and a note keeps at most 100', async () => {
	const id = await idOf(laptop, 'Plan.md');
	for (let i = 0; i < 105; i++) core().history.keep(id, `filler ${i}\n`, null);
	expect((await laptop.engine.api.noteVersions(id)).versions).toHaveLength(100);
	world.server.advance(31 * 24 * 60 * MIN);
	core().collectGarbage();
	expect((await laptop.engine.api.noteVersions(id)).versions).toEqual([]);
	expect(core()['sql'].all('SELECT 1 FROM note_version_parts WHERE file_id = ?', id)).toEqual([]);
});

test('a large note wiped by another program comes back whole from its history', async () => {
	const row = (i: number) => `row ${i} ${'wiped by an agent '.repeat(4)}\n`;
	const big = Array.from({ length: 16_000 }, (_, i) => row(i)).join('');
	expect(big.length).toBeGreaterThan(1_100_000);
	laptop.fs.put('Huge.md', big);
	await world.settle();
	const id = await idOf(laptop, 'Huge.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Huge.md', 'oops\n');
	await world.settle();
	const [v] = (await laptop.engine.api.noteVersions(id)).versions;
	expect((await laptop.engine.api.noteVersion(id, v.n)).text).toBe(big);
	const { kept } = await laptop.engine.api.restoreNote(id, v.n);
	await world.settle();
	expect(core().segments.text(id)).toBe(big);
	expect(laptop.fs.text('Huge.md')).toBe(big);
	expect(phone.fs.text('Huge.md')).toBe(big);
	expect((await laptop.engine.api.noteVersion(id, kept!)).text).toBe('oops\n');
});

test("another device's rewrite soon after keeps the writing it replaced", async () => {
	laptop.fs.put('Essay.md', 'v1\n');
	await world.settle();
	const id = await idOf(laptop, 'Essay.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Essay.md', 'v1\nan hour of careful writing\n');
	await world.settle();
	// A few minutes later (well within ten), a program on the phone rewrites it.
	world.server.advance(3 * MIN);
	phone.fs.put('Essay.md', 'AGENT REWROTE EVERYTHING\n');
	await world.settle();
	expect(laptop.fs.text('Essay.md')).toBe('AGENT REWROTE EVERYTHING\n');
	const texts = await Promise.all((await laptop.engine.api.noteVersions(id)).versions.map(async (v) => (await laptop.engine.api.noteVersion(id, v.n)).text));
	expect(texts).toContain('v1\nan hour of careful writing\n');
});

test('a program on the same computer rewriting a note soon after keeps the writing it replaced', async () => {
	const writing = 'v1\n' + 'an hour of careful writing, sentence after sentence. '.repeat(20) + '\n';
	laptop.fs.put('Essay2.md', 'v1\n');
	await world.settle();
	const id = await idOf(laptop, 'Essay2.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Essay2.md', writing);
	await world.settle();
	world.server.advance(2 * MIN);
	laptop.fs.put('Essay2.md', 'AGENT REWROTE EVERYTHING\n');
	await world.settle();
	const texts = await Promise.all((await laptop.engine.api.noteVersions(id)).versions.map(async (v) => (await laptop.engine.api.noteVersion(id, v.n)).text));
	expect(texts).toContain(writing);
});

test('two devices typing together in a note keep the text from before, not a version per keystroke', async () => {
	const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
	for (const [path, start] of [['Together.md', 'before we started\n'], ['TogetherBig.md', Array.from({ length: 9000 }, (_, i) => line(i)).join('')]] as const) {
		laptop.fs.put(path, start);
		await world.settle();
		const id = await idOf(laptop, path);
		world.server.advance(11 * MIN);
		const a = (await laptop.engine.openNote(path))!;
		const b = (await phone.engine.openNote(path))!;
		const live = (d: TestDevice) => (d.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id);
		await until(() => live(laptop) && live(phone));
		const rounds = path === 'Together.md' ? 160 : 30;
		for (let i = 0; i < rounds; i++) {
			const ed = i % 2 ? b : a;
			applyChange(ed.segments(), 0, 0, i % 2 ? 'p' : 'l', 'editor');
			await until(() => core().segments.text(id).length === start.length + i + 1);
		}
		const versions = (await laptop.engine.api.noteVersions(id)).versions;
		const bytes = versions.reduce((s, v) => s + v.size, 0);
		expect(versions.length).toBeLessThanOrEqual(2);
		expect(bytes).toBeLessThanOrEqual(2 * start.length + 1000);
		const texts = await Promise.all(versions.map(async (v) => (await laptop.engine.api.noteVersion(id, v.n)).text));
		expect(texts).toContain(start);
		a.close();
		b.close();
		await world.settle();
	}
});

test('who changed a note last is remembered across a restart of the server', async () => {
	laptop.fs.put('Restart.md', 'v1\n');
	await world.settle();
	const id = await idOf(laptop, 'Restart.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Restart.md', 'v1\nmy writing\n');
	await world.settle();
	expect(core()['sql'].all<{ source: string }>('SELECT source FROM note_sources WHERE file_id = ?', id)[0].source).toContain(':sync');
});

test("another device's edit seconds after mine is still remembered if the server is evicted", async () => {
	const path = 'Evicted.md';
	laptop.fs.put(path, 'v1\n');
	await world.settle();
	const id = await idOf(laptop, path);
	world.server.advance(11 * MIN);
	// Without moving the server's clock (world.settle does): the phone's edit comes seconds after the laptop's.
	laptop.fs.put(path, 'v1\nlaptop line\n');
	await laptop.engine.syncNow();
	await phone.engine.syncNow();
	await until(() => phone.fs.text(path) === 'v1\nlaptop line\n');
	phone.fs.put(path, 'v1\nlaptop line\nphone sentence\n');
	await phone.engine.syncNow();
	await until(() => core().segments.text(id) === 'v1\nlaptop line\nphone sentence\n');
	// An eviction loses what's only in memory.
	const history = (core() as unknown as { history: { recent: Map<string, unknown>; switchedAt: Map<string, unknown> } }).history;
	history.recent.clear();
	history.switchedAt.clear();
	await laptop.engine.syncNow();
	await until(() => laptop.fs.text(path) === 'v1\nlaptop line\nphone sentence\n');
	world.server.advance(3 * MIN);
	readSince(laptop);
	laptop.fs.put(path, 'v1\nlaptop line\n');
	await world.settle();
	await until(() => core().segments.text(id) === 'v1\nlaptop line\n');
	const versions = (await laptop.engine.api.noteVersions(id)).versions;
	const texts = await Promise.all(versions.map(async (v) => (await laptop.engine.api.noteVersion(id, v.n)).text));
	expect(texts).toContain('v1\nlaptop line\nphone sentence\n');
});

test('an agent replacing a whole section (a small share of a long note) keeps the section', async () => {
	const section = 'A section written just now. '.repeat(40) + '\n';
	const rest = 'Older text that stays. '.repeat(130) + '\n';
	laptop.fs.put('Long.md', rest);
	await world.settle();
	const id = await idOf(laptop, 'Long.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Long.md', rest + section);
	await world.settle();
	world.server.advance(5 * MIN);
	laptop.fs.put('Long.md', rest + 'agent summary\n');
	await world.settle();
	const texts = await Promise.all((await laptop.engine.api.noteVersions(id)).versions.map(async (v) => (await laptop.engine.api.noteVersion(id, v.n)).text));
	expect(section.length).toBeGreaterThan(1000);
	expect(texts).toContain(rest + section);
});
test('a deleted note is listed under Recently deleted and comes back with its text', async () => {
	laptop.fs.put('Gone.md', 'keep me\n');
	await world.settle();
	const id = await idOf(laptop, 'Gone.md');
	await laptop.fs.remove('Gone.md', true);
	await world.settle();
	expect(phone.fs.text('Gone.md')).toBeUndefined();
	const listed = (await laptop.engine.api.deletedFiles()).find((f) => f.fileId === id);
	expect(listed?.kind).toBe('note');
	const path = await laptop.engine.restoreDeletedNote(id);
	expect(path).toBe('Gone.md');
	await world.settle();
	expect(laptop.fs.text('Gone.md')).toBe('keep me\n');
	expect(phone.fs.text('Gone.md')).toBe('keep me\n');
});

test('of a deleted note, an earlier text can be read and comes back as it was asked for, beside what has its name by then', async () => {
	laptop.fs.put('Twice.md', 'the first text\n');
	await world.settle();
	const id = await idOf(laptop, 'Twice.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Twice.md', 'the second text\n');
	await world.settle();
	await laptop.fs.remove('Twice.md', true);
	await world.settle();
	laptop.fs.put('Twice.md', 'another note\n');
	await world.settle();
	const { versions } = await laptop.engine.api.noteVersions(id);
	const texts = await Promise.all(versions.map(async ({ n }) => (await laptop.engine.api.noteVersion(id, n)).text));
	expect(texts).toEqual(['the second text\n', 'the first text\n']);
	expect(await laptop.engine.restoreDeletedNote(id, versions[1].n)).toBe('Twice 2.md');
	await world.settle();
	for (const d of [laptop, phone]) expect([d.fs.text('Twice.md'), d.fs.text('Twice 2.md')]).toEqual(['another note\n', 'the first text\n']);
});

test('version numbers are never used again after the old ones expire', async () => {
	laptop.fs.put('Count.md', 'a\n');
	await world.settle();
	const id = await idOf(laptop, 'Count.md');
	world.server.advance(11 * MIN);
	laptop.fs.put('Count.md', 'b\n');
	await world.settle();
	const before = (await laptop.engine.api.noteVersions(id)).versions.map((v) => v.n);
	world.server.advance(31 * 24 * 60 * MIN);
	core().collectGarbage();
	laptop.fs.put('Count.md', 'c\n');
	await world.settle();
	const after = (await laptop.engine.api.noteVersions(id)).versions.map((v) => v.n);
	expect(after).toHaveLength(1);
	expect(before).not.toContain(after[0]);
});

test("after a person is removed, their notes' history from before is not shown to the admin who gets them", async () => {
	await basia.engine.api.setRules([{ id: 'r1', filter: 'file.hasTag("secret")', who: [laptop.info.personId], level: 'hidden' }]);
	basia.fs.put('Plans.md', '#secret\nthe password is kiwi-4711\n');
	await world.settle();
	expect(laptop.fs.text('Plans.md')).toBeUndefined();
	world.server.advance(11 * MIN);
	basia.fs.put('Plans.md', 'nothing to see\n');
	await world.settle();
	const id = await idOf(basia, 'Plans.md');
	expect((await basia.engine.api.noteVersions(id)).versions.length).toBeGreaterThan(0);
	await laptop.engine.api.removePerson(basia.info.personId);
	await world.settle();
	expect((await laptop.engine.api.noteVersions(id)).versions).toEqual([]);
	expect(await code(laptop.engine.api.noteVersion(id, 1))).toBe('not-found');
	expect(JSON.stringify(core()['sql'].all('SELECT * FROM note_version_parts WHERE file_id = ?', id))).not.toContain('kiwi');
});

/** The notes under Recently deleted, once the daily clean-up has run. */
const recentlyDeleted = async () => {
	core().collectGarbage();
	return (await laptop.engine.api.deletedFiles()).filter((f) => f.kind === 'note').map((f) => f.path);
};
const DAY = 24 * 60 * MIN;

test('a deleted note can be brought back for 30 days from then, whatever its last kept text is from', async () => {
	// Changed, and changed back: its last kept text is the one it has.
	laptop.fs.put('Same.md', 'as it was\n');
	await world.settle();
	world.server.advance(DAY);
	laptop.fs.put('Same.md', 'changed\n');
	await world.settle();
	laptop.fs.put('Same.md', 'as it was\n');
	await world.settle();
	const id = await idOf(laptop, 'Same.md');
	expect((await laptop.engine.api.noteVersions(id)).versions).toHaveLength(1);
	world.server.advance(29 * DAY);
	await laptop.fs.remove('Same.md', true);
	await world.settle();
	expect((await laptop.engine.api.noteVersions(id)).versions).toHaveLength(1);
	world.server.advance(29 * DAY);
	expect(await recentlyDeleted()).toEqual(['Same.md']);

	// Brought back and deleted again: from the second time.
	expect(await laptop.engine.restoreDeletedNote(id)).toBe('Same.md');
	await world.settle();
	await laptop.fs.remove('Same.md', true);
	await world.settle();
	world.server.advance(2 * DAY);
	expect(await recentlyDeleted()).toEqual(['Same.md']);
	world.server.advance(27 * DAY);
	const [again] = await laptop.engine.api.deletedFiles();
	expect((await laptop.engine.api.noteVersion(again.fileId, (await laptop.engine.api.noteVersions(again.fileId)).versions[0].n)).text).toBe('as it was\n');
	world.server.advance(2 * DAY);
	expect(await recentlyDeleted()).toEqual([]);
});

test('the server says when it was deleted, not the clock of a device', async () => {
	const update = toBase64(Y.encodeStateAsUpdate(textDoc('from a device whose clock is wrong\n')));
	for (const [path, mtime] of [['Early.md', Date.UTC(2001, 0, 1)], ['Late.md', Date.UTC(2090, 0, 1)]] as const) {
		const [made] = await laptop.engine.api.commit([{ op: 'note', path, update, mtime }]);
		await laptop.engine.api.commit([{ op: 'delete', fileId: (made as { fileId: string }).fileId, base: 1 }]);
	}
	world.server.advance(29 * DAY);
	expect((await recentlyDeleted()).sort()).toEqual(['Early.md', 'Late.md']);
	world.server.advance(2 * DAY);
	expect(await recentlyDeleted()).toEqual([]);
});

test('what a person deletes stays theirs to bring back when an agent had written it', async () => {
	const history = new NoteHistory((core() as unknown as { sql: Sql }).sql, () => Date.now(), { vault: 1e9, agent: 20, agents: 1e9 });
	history.changedBy('note', 'machine:sync', 'agent:a');
	history.keep('note', 'by the agent\n', 'agent:a');
	history.keepDeleted('note', 'by the agent\n', 'someone');
	history.changedBy('other', 'machine:sync', 'agent:a');
	history.keep('other', 'more by the agent\n', 'agent:a');
	expect(history.text('note', 1)).toBe('by the agent\n');
});
