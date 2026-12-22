import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { contentHash, hashChunk } from '@oxidian/content';
import { utf8 } from '@oxidian/protocol';
import { joinAgent, makeAgent, rawAs } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/** Exact folders: no live note is made in one, over any route, and what a device writes there is what others get. */
let world: World;
afterEach(() => world.stop());

async function start(): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	return laptop;
}

const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const exactFor = async (d: TestDevice) => (await new AgentApi(d.engine.api).folders()).exact;
const commitAs = async (d: TestDevice, op: object) => (await rawAs(world, d, 'POST', 'commit', { ops: [op] })).body.results[0];
const newNote = (d: TestDevice, path: string) => commitAs(d, { op: 'note', path, update: 'AAA=', mtime: 1 });
const pathsOn = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => `${f.path} ${f.kind}`).sort();

/** Sends a text as a whole file, as a device that knows the folder is exact does. */
async function putWhole(d: TestDevice, path: string, text: string): Promise<{ ok: boolean; code?: string; fileId?: string }> {
	const { bytes, hash, size } = await hashChunk(utf8.encode(text));
	await d.engine.api.putChunk(hash, bytes);
	return commitAs(d, { op: 'put', path, base: null, hash: await contentHash([{ hash, size }]), size, mtime: 1, chunks: [{ hash, size }] });
}

test('an older device’s note in an exact folder is refused, and stays on that device', async () => {
	const laptop = await start();
	laptop.fs.put('Logs/before.md', 'live\n');
	await laptop.engine.syncNow();
	await new AgentApi(laptop.engine.api).setExact('Logs', true);
	expect(await exactFor(laptop)).toEqual(['Logs']);

	// The raw commit is what a device from before exact folders sends, whatever the engine here does with it.
	expect(await newNote(laptop, 'logs/Deep/new.md')).toMatchObject({ ok: false, code: 'bad-request' });
	expect(await newNote(laptop, 'Logs beside/new.md')).toMatchObject({ ok: true });
	laptop.fs.put('Logs/mine.md', 'kept here\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Logs/mine.md')).toBe('kept here\n');
	expect(await pathsOn(laptop)).not.toContain('Logs/mine.md note');

	// The note from before goes on live, and the folder takes notes again once it's no longer exact.
	laptop.fs.put('Logs/before.md', 'live, changed\n');
	await laptop.engine.syncNow();
	const before = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Logs/before.md')!;
	expect(world.server.core(world.vault).segments.text(before.fileId)).toBe('live, changed\n');
	await new AgentApi(laptop.engine.api).setExact('LOGS', false);
	expect(await exactFor(laptop)).toEqual([]);
	expect(await newNote(laptop, 'Logs/new.md')).toMatchObject({ ok: true });
});

test('a whole .md in an exact folder reaches others byte for byte, and Private still holds', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await new AgentApi(laptop.engine.api).setExact('Logs', true);
	const text = '---\r\nkind: log\r\n---\r\nline one\r\nno end';
	expect(await putWhole(laptop, 'Logs/day.md', text)).toMatchObject({ ok: true });
	expect(await putWhole(laptop, 'Logs/mine.md', '---\nPrivate: true\n---\nx')).toMatchObject({ ok: true });
	await world.settle();
	expect(basia.fs.text('Logs/day.md')).toBe(text);
	expect(basia.fs.text('Logs/mine.md')).toBeUndefined();
	expect(await pathsOn(laptop)).toEqual(['Logs/day.md blob', 'Logs/mine.md blob']);
});

test('a note someone moves into an exact folder on their device goes there as a whole file, and is nowhere twice', async () => {
	const laptop = await start();
	laptop.fs.put('Notes/a.md', 'words of a\n');
	laptop.fs.put('Notes/b.md', 'words of b\n');
	await laptop.engine.syncNow();
	await new AgentApi(laptop.engine.api).setExact('Logs', true);
	await laptop.engine.syncNow();
	for (const name of ['a.md', 'b.md']) {
		laptop.fs.put(`Logs/${name}`, laptop.fs.text(`Notes/${name}`)!);
		laptop.fs.files.delete(`Notes/${name}`);
	}
	// One Obsidian reports, and one found afterwards.
	laptop.engine.fileRenamed('Notes/a.md', 'Logs/a.md');
	await laptop.engine.syncNow();
	await laptop.engine.syncNow();
	expect(await pathsOn(laptop)).toEqual(['Logs/a.md blob', 'Logs/b.md blob']);
	expect([...laptop.fs.files.keys()].filter((path) => path.endsWith('.md')).sort()).toEqual(['Logs/a.md', 'Logs/b.md']);
	expect(laptop.fs.text('Logs/a.md')).toBe('words of a\n');
	expect((await laptop.engine.api.deletedFiles()).map((f) => f.path).sort()).toEqual(['Notes/a.md', 'Notes/b.md']);
});

test('who may set it: an admin, or whoever owns every file there; never an agent, never settings', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	basia.fs.put('Hers/a.md', 'a\n');
	basia.fs.put('Both/hers.md', 'a\n');
	laptop.fs.put('Both/his.md', 'a\n');
	await world.settle(2);
	const his = new AgentApi(laptop.engine.api);
	const hers = new AgentApi(basia.engine.api);
	expect(await codeOf(hers.setExact('Both', true))).toBe('forbidden');
	expect(await codeOf(hers.setExact('Hers', true))).toBe('ok');
	expect(await codeOf(his.setExact('Both', true))).toBe('ok');
	expect(await codeOf(hers.setExact('Both', false))).toBe('forbidden');
	expect(await exactFor(basia)).toEqual(['Both', 'Hers']);
	for (const path of ['.obsidian', '.obsidian/plugins/x', '.trash', '.oxidian', '.git']) expect([path, await codeOf(his.setExact(path, true))]).toEqual([path, 'bad-request']);

	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Both', level: 'edit' }]));
	expect(await codeOf(agent.calls.setExact('Both', false))).toBe('forbidden');
	expect(await newNote(agent, 'Both/new.md')).toMatchObject({ ok: false, code: 'bad-request' });
	expect(await exactFor(agent)).toEqual(['Both']);
});

test('who may turn it off, and what refusing says of a hidden file', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	basia.fs.put('Hers/a.md', 'a\n');
	basia.fs.put('Free/a.md', 'a\n');
	laptop.fs.put('Hers/his.md', '---\nPrivate: true\n---\n');
	laptop.fs.put('Diary/his.md', '---\nPrivate: true\n---\n');
	await world.settle(2);
	const his = new AgentApi(laptop.engine.api);
	const hers = new AgentApi(basia.engine.api);
	// Whether his file is in it or not, she is answered alike.
	expect([await codeOf(hers.setExact('Hers', true)), await codeOf(hers.setExact('Free', true))]).toEqual(['ok', 'ok']);
	// One he set, that she doesn't know of: as one that isn't exact, and it stays.
	await his.setExact('Diary', true);
	expect([await codeOf(hers.setExact('Diary', false)), await codeOf(hers.setExact('Nothing', false))]).toEqual(['ok', 'ok']);
	expect(await exactFor(laptop)).toEqual(['Diary', 'Free', 'Hers']);

	// Hers to turn off, or an admin's; one he set isn't, though every file in it is hers, and setting it again doesn't make it so.
	expect(await codeOf(hers.setExact('Hers', false))).toBe('ok');
	expect(await codeOf(his.setExact('Free', false))).toBe('ok');
	await his.setExact('Free', true);
	expect([await codeOf(hers.setExact('Free', true)), await codeOf(hers.setExact('Free', false))]).toEqual(['ok', 'forbidden']);
	expect(await exactFor(laptop)).toEqual(['Diary', 'Free']);
});

test('an exact folder’s name is told only to someone who knows of it', async () => {
	const laptop = await start();
	laptop.fs.put('Site/Secret plan/a.md', '---\nPrivate: true\n---\nmine\n');
	laptop.fs.put('Site/readme.md', 'hello\n');
	await world.settle(2);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'edit' }]));
	const within = await joinAgent(world, await makeAgent(laptop, 'Inner', [{ path: 'Empty/Inner', level: 'edit' }]));
	const calls = new AgentApi(laptop.engine.api);
	await calls.setExact('Site/Secret plan', true);
	await calls.setExact('Empty', true);

	expect(await exactFor(laptop)).toEqual(['Empty', 'Site/Secret plan']);
	expect(await exactFor(basia)).toEqual([]);
	expect(await exactFor(agent)).toEqual([]);
	// The folder above its own is no news to an agent, and says how to send a note there.
	expect(await exactFor(within)).toEqual(['Empty']);

	// Naming the folder oneself is told why the note was refused, in the words one used, and nobody else is.
	expect(await newNote(basia, 'site/secret PLAN/x.md')).toMatchObject({ ok: false, code: 'bad-request' });
	expect(await exactFor(basia)).toEqual(['site/secret PLAN']);
	expect(await exactFor(agent)).toEqual([]);
	const heard = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(agent.info.deviceId)));
	expect(heard).not.toContain('Secret plan');
});

test('a renamed folder stays exact, and so does what’s left at the old place', async () => {
	const laptop = await start();
	laptop.fs.put('Logs/a.csv', 'a\n');
	laptop.fs.put('Logs/b.csv', 'b\n');
	await laptop.engine.syncNow();
	await new AgentApi(laptop.engine.api).setExact('Logs', true);
	const files = (await laptop.engine.api.snapshot()).files;
	const rename = (path: string) => {
		const f = files.find((x) => x.path === `Logs/${path}`)!;
		return { op: 'rename' as const, fileId: f.fileId, to: `Journal/2026/${path}`, base: f.version };
	};
	await laptop.engine.api.commit([{ op: 'folder', from: 'Logs', to: 'Journal/2026' }, rename('a.csv')]);
	// Another file of the rename is still to come: neither place takes a live note.
	expect(await exactFor(laptop)).toEqual(['Journal/2026', 'Logs']);
	expect(await newNote(laptop, 'Logs/n.md')).toMatchObject({ ok: false, code: 'bad-request' });
	expect(await newNote(laptop, 'Journal/2026/n.md')).toMatchObject({ ok: false, code: 'bad-request' });
	expect(await newNote(laptop, 'Journal/n.md')).toMatchObject({ ok: true });

	await laptop.engine.api.commit([rename('b.csv')]);
	expect(await exactFor(laptop)).toEqual(['Journal/2026']);
	// Only the letter case.
	await laptop.engine.api.commit([{ op: 'folder', from: 'Journal', to: 'journal' }]);
	expect(await exactFor(laptop)).toEqual(['journal/2026']);
	// A rename into the settings leaves nothing exact there.
	world.server.core(world.vault).folderState.folderMoved('journal', '.obsidian/x', laptop.info.personId);
	expect(await exactFor(laptop)).toEqual(['journal/2026']);
});
