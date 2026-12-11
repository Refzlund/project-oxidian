import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import { online, World, type TestDevice } from './harness';

/**
 * Plugin files that hold one device's state (cursor positions, recently opened files, and any the person lists)
 * stay on each device; a plugin's code never does, and goes out in one commit so no device gets half of it.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
const commits: string[][] = [];

beforeAll(async () => {
	world = new World();
	world.deviceFiles = ['.obsidian/plugins/my-plugin/local', 'Scratch', '.obsidian/plugins/my-plugin/main.js'];
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	const commit = laptop.engine.api.commit.bind(laptop.engine.api);
	laptop.engine.api.commit = (ops: CommitOp[], ...rest: unknown[]) => {
		commits.push(ops.map((o) => (o.op === 'put' ? o.path : o.op)));
		return (commit as (...a: unknown[]) => ReturnType<typeof commit>)(ops, ...rest);
	};
});
afterAll(() => world.stop());

const serverPaths = async (d: TestDevice) => (await d.engine.api.changes(0)).entries.flatMap((e) => (e.action === 'hidden' ? [] : [e.file.path]));

test("the built-in plugin files of one device's state stay on each device", async () => {
	laptop.fs.put('.obsidian/plugins/remember-cursor-position/cursor-positions.json', '{"a.md":1}');
	laptop.fs.put('.obsidian/plugins/recent-files-obsidian/data.json', '{"recentFiles":["a.md"]}');
	laptop.fs.put('.obsidian/plugins/remember-cursor-position/data.json', '{"saveTimer":5000}');
	phone.fs.put('.obsidian/plugins/remember-cursor-position/cursor-positions.json', '{"b.md":9}');
	await world.settle();
	expect(phone.fs.text('.obsidian/plugins/remember-cursor-position/cursor-positions.json')).toBe('{"b.md":9}');
	expect(laptop.fs.text('.obsidian/plugins/remember-cursor-position/cursor-positions.json')).toBe('{"a.md":1}');
	expect(phone.fs.files.has('.obsidian/plugins/recent-files-obsidian/data.json')).toBe(false);
	// The plugin's settings still sync.
	expect(phone.fs.text('.obsidian/plugins/remember-cursor-position/data.json')).toBe('{"saveTimer":5000}');
	const paths = await serverPaths(laptop);
	expect(paths).not.toContain('.obsidian/plugins/remember-cursor-position/cursor-positions.json');
	expect(paths).not.toContain('.obsidian/plugins/recent-files-obsidian/data.json');
});

test("the person's own list: files and folders stay per device, but plugin code always syncs", async () => {
	laptop.fs.put('.obsidian/plugins/my-plugin/local/state.json', '{"laptop":true}');
	laptop.fs.put('Scratch/todo.md', 'laptop only');
	laptop.fs.put('.obsidian/plugins/my-plugin/main.js', 'code');
	laptop.fs.put('Scratchpad.md', 'synced');
	await world.settle();
	expect(phone.fs.files.has('.obsidian/plugins/my-plugin/local/state.json')).toBe(false);
	expect(phone.fs.files.has('Scratch/todo.md')).toBe(false);
	expect(phone.fs.text('.obsidian/plugins/my-plugin/main.js')).toBe('code');
	expect(phone.fs.text('Scratchpad.md')).toBe('synced');
});

test("a plugin's code files go to the server in one commit, when installed and when updated", async () => {
	commits.length = 0;
	laptop.fs.put('.obsidian/plugins/tasks/manifest.json', '{"id":"tasks","version":"1.0.0"}');
	laptop.fs.put('.obsidian/plugins/tasks/main.js', 'tasks v1');
	laptop.fs.put('.obsidian/plugins/tasks/styles.css', '.a{}');
	await world.settle();
	const tasks = (c: string[]) => c.filter((p) => p.startsWith('.obsidian/plugins/tasks/')).sort();
	const all = ['.obsidian/plugins/tasks/main.js', '.obsidian/plugins/tasks/manifest.json', '.obsidian/plugins/tasks/styles.css'];
	expect(commits.map(tasks).filter((c) => c.length)).toEqual([all]);
	expect(phone.fs.text('.obsidian/plugins/tasks/main.js')).toBe('tasks v1');
	commits.length = 0;
	laptop.fs.put('.obsidian/plugins/tasks/manifest.json', '{"id":"tasks","version":"1.1.0"}');
	laptop.fs.put('.obsidian/plugins/tasks/main.js', 'tasks v1.1');
	await world.settle();
	expect(commits.map(tasks).filter((c) => c.length)).toEqual([all.slice(0, 2)]);
	expect(phone.fs.text('.obsidian/plugins/tasks/main.js')).toBe('tasks v1.1');
	expect(phone.fs.text('.obsidian/plugins/tasks/manifest.json')).toBe('{"id":"tasks","version":"1.1.0"}');
	// The server's log has them side by side, so another device reads them in one go.
	const log = (await laptop.engine.api.changes(0)).entries.filter((e) => e.action !== 'hidden' && e.file.path.startsWith('.obsidian/plugins/tasks/'));
	const seqs = log.map((e) => e.seq).sort((a, b) => a - b);
	expect(seqs[seqs.length - 1] - seqs[0]).toBe(seqs.length - 1);
});

test('a plugin file changed on both devices still ends as one version plus a copy, not lost in the batch', async () => {
	phone.fs.put('.obsidian/plugins/tasks/main.js', 'phone edit');
	phone.fs.put('.obsidian/plugins/tasks/styles.css', '.phone{}');
	await phone.engine.syncNow();
	laptop.fs.put('.obsidian/plugins/tasks/main.js', 'laptop edit');
	laptop.fs.put('.obsidian/plugins/tasks/styles.css', '.laptop{}');
	await world.settle();
	expect(laptop.fs.text('.obsidian/plugins/tasks/main.js')).toBe(phone.fs.text('.obsidian/plugins/tasks/main.js'));
	expect(laptop.fs.text('.obsidian/plugins/tasks/styles.css')).toBe(phone.fs.text('.obsidian/plugins/tasks/styles.css'));
	expect(laptop.events.filter((e) => e.type === 'error')).toEqual([]);
});

test("only a plugin's code holds it back: a file in its folder that can't be written here doesn't", async () => {
	const P = '.obsidian/plugins/foo';
	laptop.fs.put(`${P}/manifest.json`, '{"id":"foo","version":"1.0.0"}');
	laptop.fs.put(`${P}/main.js`, 'v1');
	await world.settle();
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	let bad = 'cache/a:b.json';
	fs.set = (p, b) => {
		if (p.endsWith(bad)) throw new Error('EINVAL: invalid file name');
		return set(p, b);
	};
	const code = (p: string) => /\/(main\.js|manifest\.json|styles\.css)$/.test(p);
	laptop.fs.put(`${P}/cache/a:b.json`, '{}');
	laptop.fs.put(`${P}/main.js`, 'v2');
	await world.settle(3);
	expect(phone.engine.waitingUnder(P)).toBe(true);
	expect(phone.engine.waitingUnder(P, code)).toBe(false);
	// Its code failing does hold it.
	bad = 'foo/main.js';
	laptop.fs.put(`${P}/main.js`, 'v3');
	await world.settle(3);
	expect(phone.engine.waitingUnder(P, code)).toBe(true);
	fs.set = set;
	await world.settle(3);
	expect(phone.fs.text(`${P}/main.js`)).toBe('v3');
	expect(phone.engine.waitingUnder(P, code)).toBe(false);
});
