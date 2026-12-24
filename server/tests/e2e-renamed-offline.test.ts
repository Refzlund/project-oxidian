import { afterEach, describe, expect, test } from 'bun:test';
import { offline, online, World, type TestDevice } from './harness';

/**
 * A folder renamed, or moved, on a device without a connection. Afterwards every file is where it was moved to, once, for everybody,
 * and is still the file it was (its id, so its history and sharing), whatever happened to it elsewhere meanwhile.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
/** The phone reaches no server. */
let cut = false;
/** What becomes of a request of the phone's instead of being sent, by its body (undefined: sent as ever). */
let meddle: ((body: string, send: () => Promise<Response>) => Promise<Response> | undefined) | null = null;

async function start(): Promise<void> {
	cut = false;
	meddle = null;
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		fetch: ((...request: Parameters<typeof fetch>) => {
			if (cut) return Promise.reject(new TypeError('no connection'));
			const body = request[1]?.body;
			return (typeof body === 'string' && meddle?.(body, () => fetch(...request))) || fetch(...request);
		}) as typeof fetch
	});
	await online(phone);
}
afterEach(() => world.stop());

const texts = (d: TestDevice, part = 'P/') => Object.fromEntries([...d.fs.files.keys()].filter((p) => p.startsWith(part)).sort().map((p) => [p, d.fs.text(p)]));
/** The server's files: where each is, by its id. */
const listed = async () => new Map((await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => [f.fileId, f.path]));

/** Renames a folder in the phone's vault, as Obsidian tells of it: the folder, then each file in it. */
async function rename(from: string, to: string): Promise<void> {
	const here = [...phone.fs.files.keys()].filter((p) => p.startsWith(`${from}/`));
	for (const p of here) await phone.fs.rename(p, to + p.slice(from.length));
	phone.engine.folderRenamed(from, to);
	for (const p of here) phone.engine.fileRenamed(p, to + p.slice(from.length));
	await phone.engine.idle();
}

/** The connection is back: everything both sides have to say is said, and passes look at everything twice. */
async function back(): Promise<void> {
	cut = false;
	for (let i = 0; i < 2; i++) {
		await phone.engine.syncNow();
		await world.settle();
	}
}

const FILES = { 'P/A/n.md': 'note\n', 'P/A/y.txt': 'text\n', 'P/A/deep/z.png': 'PNG z' } as const;
const at = (to: string, files: Record<string, string> = FILES) => Object.fromEntries(Object.entries(files).map(([p, text]) => [p.replace('P/A', to), text]).sort());

/** The files are there, on both devices as `expected` says, and each the file it was. */
async function once(before: Map<string, string>, expected: Record<string, string>): Promise<void> {
	expect(texts(laptop)).toEqual(expected);
	expect(texts(phone)).toEqual(expected);
	const now = await listed();
	expect([...now.keys()].sort()).toEqual([...before.keys()].sort());
	expect([...now.values()].filter((p) => p.startsWith('P/')).sort()).toEqual(Object.keys(expected).sort());
	expect(phone.engine.progress.state).not.toBe('paused');
}

for (const others of [0, 40])
	describe(others ? `among ${others} other files` : 'all that the device has', () => {
		async function filled(more: Record<string, string> = {}): Promise<Map<string, string>> {
			await start();
			for (let i = 0; i < others; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
			for (const [path, text] of Object.entries({ ...FILES, ...more })) laptop.fs.put(path, text);
			await world.settle();
			return listed();
		}

		test('renamed', async () => {
			const before = await filled();
			cut = true;
			await rename('P/A', 'P/B');
			await back();
			await once(before, at('P/B'));
		});

		test('renamed twice, and once more back', async () => {
			const before = await filled();
			cut = true;
			await rename('P/A', 'P/B');
			await rename('P/B', 'P/C');
			await back();
			await once(before, at('P/C'));
			cut = true;
			await rename('P/C', 'P/D');
			await rename('P/D', 'P/C');
			await back();
			await once(before, at('P/C'));
		});

		test('moved into another folder', async () => {
			const before = await filled({ 'P/Q/there.md': 'there\n' });
			cut = true;
			await rename('P/A', 'P/Q/A');
			await back();
			await once(before, { ...at('P/Q/A'), 'P/Q/there.md': 'there\n' });
		});

		test('edited elsewhere meanwhile, each kind of file', async () => {
			const before = await filled();
			cut = true;
			await rename('P/A', 'P/B');
			const edited = { 'P/A/n.md': 'note\nand more\n', 'P/A/y.txt': 'text\nand more\n', 'P/A/deep/z.png': 'PNG another' };
			for (const [path, text] of Object.entries(edited)) laptop.fs.put(path, text);
			await laptop.engine.syncNow();
			await back();
			await once(before, at('P/B', edited));
		});

		test('edited here after the rename, and a file made there', async () => {
			const before = await filled();
			cut = true;
			await rename('P/A', 'P/B');
			phone.fs.put('P/B/y.txt', 'text\nwritten here\n');
			phone.fs.put('P/B/n.md', 'note\nwritten here\n');
			await back();
			await once(before, at('P/B', { ...FILES, 'P/A/y.txt': 'text\nwritten here\n', 'P/A/n.md': 'note\nwritten here\n' }));
		});

		test('a file added to it elsewhere meanwhile comes to where the folder is, or stays, but once', async () => {
			await filled();
			cut = true;
			await rename('P/A', 'P/B');
			laptop.fs.put('P/A/new.txt', 'new\n');
			await laptop.engine.syncNow();
			await back();
			expect(Object.values(texts(laptop)).filter((t) => t === 'new\n')).toHaveLength(1);
			expect(texts(phone)).toEqual(texts(laptop));
		});

		// (Whether the rename or the delete was meant last can't be told: it's kept.)
		test('a file of it deleted elsewhere meanwhile is kept, once', async () => {
			await filled();
			cut = true;
			await rename('P/A', 'P/B');
			laptop.fs.files.delete('P/A/y.txt');
			await laptop.engine.syncNow();
			await back();
			expect(texts(laptop)).toEqual(at('P/B'));
			expect(texts(phone)).toEqual(at('P/B'));
		});

		test('Obsidian closed before the connection is back', async () => {
			const before = await filled();
			cut = true;
			await rename('P/A', 'P/B');
			await phone.engine.stop();
			cut = false;
			await phone.engine.start();
			await back();
			await once(before, at('P/B'));
		});
	});

test('a large folder is not held by the brake for deletes', async () => {
	await start();
	const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`P/A/${i}.txt`, `${i}\n`]));
	for (const [path, text] of Object.entries(many)) laptop.fs.put(path, text);
	for (let i = 0; i < 20; i++) laptop.fs.put(`Other/${i}.txt`, `other ${i}\n`);
	await world.settle();
	const before = await listed();
	cut = true;
	await rename('P/A', 'P/B');
	await back();
	await once(before, at('P/B', many));
});

test('with a folder in it that this device does not keep', async () => {
	await start();
	for (const [path, text] of Object.entries({ ...FILES, 'P/A/.scratch/x.txt': 'x\n' })) laptop.fs.put(path, text);
	await world.settle();
	const before = await listed();
	await phone.engine.setDeviceMode('P/A/.scratch', 'skip');
	cut = true;
	await rename('P/A', 'P/B');
	await rename('P/B', 'P/C');
	await back();
	expect(texts(laptop)).toEqual({ ...at('P/C'), 'P/C/.scratch/x.txt': 'x\n' });
	expect(texts(phone)).toEqual(at('P/C'));
	expect([...(await listed()).keys()].sort()).toEqual([...before.keys()].sort());
});

/** Every text that anybody wrote is somewhere, for both, and the two devices agree. */
function nothingLost(...written: string[]): void {
	const there = texts(laptop);
	expect(texts(phone)).toEqual(there);
	for (const text of written) expect(Object.values(there)).toContain(text);
}

describe('a name taken by somebody else meanwhile', () => {
	for (const others of [0, 40])
		// (All that a device has, deleted there at once, is fetched back instead: no such case.)
		for (const how of others ? (['deleted', 'renamed'] as const) : (['renamed'] as const))
			test(`the old one: ${how} there, and made anew, ${others ? 'among other files' : 'all that the device has'}`, async () => {
				await start();
				for (let i = 0; i < others; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
				for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
				await world.settle();
				cut = true;
				await rename('P/A', 'P/B');
				phone.fs.put('P/B/y.txt', 'text\nwritten on the phone\n');
				for (const path of Object.keys(FILES))
					if (how === 'deleted') laptop.fs.files.delete(path);
					else {
						const to = path.replace('P/A', 'P/Z');
						await laptop.fs.rename(path, to);
						laptop.engine.fileRenamed(path, to);
					}
				await laptop.engine.syncNow();
				laptop.fs.put('P/A/y.txt', 'another text\n');
				laptop.fs.put('P/A/n.md', 'another note\n');
				await laptop.engine.syncNow();
				await back();
				nothingLost('another text\n', 'another note\n', 'text\nwritten on the phone\n');
				expect(laptop.fs.text('P/A/y.txt')).toBe('another text\n');
				expect(laptop.fs.text('P/A/n.md')).toBe('another note\n');
			});

	for (const others of [0, 40])
		test(`the new one, ${others ? 'among other files' : 'all that the device has'}: both files are kept`, async () => {
			await start();
			for (let i = 0; i < others; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
			for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
			await world.settle();
			cut = true;
			await rename('P/A', 'P/B');
			phone.fs.put('P/B/y.txt', 'text\nwritten on the phone\n');
			laptop.fs.put('P/B/y.txt', 'another text\n');
			laptop.fs.put('P/B/deep/z.png', 'PNG another');
			await laptop.engine.syncNow();
			await back();
			nothingLost('another text\n', 'PNG another', 'text\nwritten on the phone\n', 'PNG z', 'note\n');
			expect(laptop.fs.text('P/B/y.txt')).toBe('another text\n');
		});
});

describe('one file, moved into another folder without a connection', () => {
	for (const [kind, name, edit] of [['a note', 'n.md', 'note\nand more\n'], ['another file', 'y.txt', 'text\nand more\n']] as const)
		for (const edited of [false, true])
			test(`${kind}${edited ? ', edited elsewhere meanwhile' : ''}`, async () => {
				await start();
				for (const [path, text] of Object.entries({ ...FILES, 'P/Q/there.md': 'there\n' })) laptop.fs.put(path, text);
				await world.settle();
				cut = true;
				await phone.fs.rename(`P/A/${name}`, `P/Q/${name}`);
				phone.engine.fileRenamed(`P/A/${name}`, `P/Q/${name}`);
				await phone.engine.idle();
				if (edited) laptop.fs.put(`P/A/${name}`, edit);
				await laptop.engine.syncNow();
				await back();
				const same = Object.entries(texts(laptop)).filter(([path]) => path.endsWith(`/${name}`));
				expect(same).toEqual([[`P/Q/${name}`, edited ? edit : FILES[`P/A/${name}`]]]);
				expect(texts(phone)).toEqual(texts(laptop));
			});
});

describe('several moves before the connection is back', () => {
	/** One file moved on the phone, as Obsidian tells of it. */
	async function move(from: string, to: string): Promise<void> {
		await phone.fs.rename(from, to);
		phone.engine.fileRenamed(from, to);
		await phone.engine.idle();
	}
	const EDITED = { 'P/A/n.md': 'note\nand more\n', 'P/A/y.txt': 'text\nand more\n' };
	async function filled(): Promise<Map<string, string>> {
		await start();
		for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
		await world.settle();
		const before = await listed();
		cut = true;
		return before;
	}
	async function editedElsewhere(): Promise<void> {
		for (const [path, text] of Object.entries(EDITED)) laptop.fs.put(path, text);
		await laptop.engine.syncNow();
	}

	test('files moved twice, and one of them back', async () => {
		const before = await filled();
		await move('P/A/n.md', 'P/Q/n.md');
		await move('P/Q/n.md', 'P/R/note.md');
		await move('P/A/y.txt', 'P/Q/y.txt');
		await move('P/Q/y.txt', 'P/A/y.txt');
		await editedElsewhere();
		await back();
		await once(before, { 'P/A/deep/z.png': 'PNG z', 'P/A/y.txt': 'text\nand more\n', 'P/R/note.md': 'note\nand more\n' });
	});

	test('a file moved out of a folder just renamed, and the folder renamed again', async () => {
		const before = await filled();
		await rename('P/A', 'P/B');
		await move('P/B/n.md', 'P/n.md');
		await rename('P/B', 'P/C');
		await editedElsewhere();
		await back();
		await once(before, { 'P/C/deep/z.png': 'PNG z', 'P/C/y.txt': 'text\nand more\n', 'P/n.md': 'note\nand more\n' });
	});

	test('the connection comes back between two renames, before a pass', async () => {
		const before = await filled();
		await rename('P/A', 'P/B');
		await editedElsewhere();
		cut = false;
		await rename('P/B', 'P/C');
		await move('P/C/n.md', 'P/n.md');
		await back();
		await once(before, { 'P/C/deep/z.png': 'PNG z', 'P/C/y.txt': 'text\nand more\n', 'P/n.md': 'note\nand more\n' });
	});

	test('a file moved, and another made under its old name', async () => {
		await filled();
		await move('P/A/y.txt', 'P/Q/y.txt');
		phone.fs.put('P/A/y.txt', 'a new one\n');
		await back();
		expect(texts(laptop)).toEqual({ 'P/A/deep/z.png': 'PNG z', 'P/A/n.md': 'note\n', 'P/A/y.txt': 'a new one\n', 'P/Q/y.txt': 'text\n' });
		expect(texts(phone)).toEqual(texts(laptop));
	});
});

describe('a bad connection, or a server that fails', () => {
	test('a server that fails over the move alone does not keep the rest from syncing', async () => {
		await start();
		for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
		for (let i = 0; i < 40; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
		await world.settle();
		cut = true;
		await rename('P/A', 'P/B');
		cut = false;
		let failed = 0;
		meddle = (body) => (body.includes('"op":"folder"') ? (failed++, Promise.resolve(new Response('{}', { status: 500 }))) : undefined);
		laptop.fs.put('Other/from the laptop.txt', 'laptop\n');
		phone.fs.put('Other/from the phone.txt', 'phone\n');
		await laptop.engine.syncNow();
		for (let i = 0; i < 4; i++) {
			await phone.engine.syncNow().catch(() => {});
			await world.settle();
		}
		expect(failed).toBeGreaterThanOrEqual(3);
		expect(phone.fs.text('Other/from the laptop.txt')).toBe('laptop\n');
		expect(laptop.fs.text('Other/from the phone.txt')).toBe('phone\n');
		expect(phone.events.filter((e) => e.type === 'error' && JSON.stringify(e.value).includes('was moved to'))).toHaveLength(1);
		meddle = null;
		await back();
		expect(texts(laptop)).toEqual(at('P/B'));
		expect(texts(phone)).toEqual(at('P/B'));
	});

	// The server takes a rename, and the phone never hears of it: any of the answers, with the file edited elsewhere or not.
	for (const edited of [false, true])
		for (const lost of [1, 2, 3])
			test(`renamed twice, and answer ${lost} is lost${edited ? ', edited elsewhere' : ''}`, async () => {
				await start();
				for (const [path, text] of Object.entries(FILES)) laptop.fs.put(path, text);
				await world.settle();
				const before = await listed();
				cut = true;
				await rename('P/A', 'P/B');
				await rename('P/B', 'P/C');
				const more = edited ? { 'P/A/n.md': 'note\nand more\n', 'P/A/y.txt': 'text\nand more\n' } : {};
				for (const [path, text] of Object.entries(more)) laptop.fs.put(path, text);
				await laptop.engine.syncNow();
				let nth = 0;
				meddle = (body, send) =>
					body.includes('"op":"rename"') && ++nth === lost
						? send().then(() => {
								throw new TypeError('the connection went');
							})
						: undefined;
				await back();
				if (lost <= 2) expect(nth).toBeGreaterThan(lost);
				await once(before, at('P/C', { ...FILES, ...more }));
			});
});

describe("folders that end on each other's old names", () => {
	/** Two folders with a note and a file each, told apart by their texts, and the phone without a connection. */
	async function two(): Promise<Map<string, string>> {
		await start();
		for (const folder of ['A', 'B']) {
			laptop.fs.put(`P/${folder}/n.md`, `note of ${folder}\n`);
			laptop.fs.put(`P/${folder}/y.txt`, `text of ${folder}\n`);
		}
		await world.settle();
		cut = true;
		return listed();
	}
	async function editedInA(): Promise<void> {
		laptop.fs.put('P/A/n.md', 'note of A\nand more\n');
		laptop.fs.put('P/A/y.txt', 'text of A\nand more\n');
		await laptop.engine.syncNow();
	}

	test('one goes round and comes back, and another takes the name it had: the edit made elsewhere is there', async () => {
		const before = await two();
		await rename('P/B', 'P/D');
		await rename('P/D', 'P/C');
		await rename('P/C', 'P/B');
		await rename('P/A', 'P/D');
		await editedInA();
		await back();
		await once(before, { 'P/B/n.md': 'note of B\n', 'P/B/y.txt': 'text of B\n', 'P/D/n.md': 'note of A\nand more\n', 'P/D/y.txt': 'text of A\nand more\n' });
	});

	test('two swap their names: the edit made elsewhere is in the right one', async () => {
		const before = await two();
		await rename('P/A', 'P/X');
		await rename('P/B', 'P/A');
		await rename('P/X', 'P/B');
		await editedInA();
		await back();
		await once(before, { 'P/A/n.md': 'note of B\n', 'P/A/y.txt': 'text of B\n', 'P/B/n.md': 'note of A\nand more\n', 'P/B/y.txt': 'text of A\nand more\n' });
	});
});

for (const ext of ['md', 'txt'])
	for (const what of ['a file', 'a folder'])
		for (const closed of [false, true])
			test(`${what} (.${ext}) renamed, another made at its old name and renamed too, and the first deleted${closed ? ', Obsidian closed before the connection is back' : ''}: the other is a file of its own`, async () => {
				await start();
				const path = (name: string) => (what === 'a file' ? `P/${name}.${ext}` : `P/${name}/f.${ext}`);
				for (let i = 0; i < 40; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
				laptop.fs.put(path('Untitled'), 'the first\n');
				await world.settle();
				const before = await listed();
				const first = [...before].find(([, p]) => p === path('Untitled'))![0];
				const go = async (from: string, to: string) => {
					if (what === 'a folder') return rename(`P/${from}`, `P/${to}`);
					await phone.fs.rename(path(from), path(to));
					phone.engine.fileRenamed(path(from), path(to));
					await phone.engine.idle();
				};
				cut = true;
				await go('Untitled', 'A');
				phone.fs.put(path('Untitled'), 'the second\n');
				phone.engine.fileCreated(path('Untitled'), 11);
				await phone.engine.idle();
				await go('Untitled', 'B');
				phone.fs.files.delete(path('A'));
				phone.engine.fileDeleted(path('A'));
				await phone.engine.idle();
				if (closed) {
					await offline(phone);
					cut = false;
					await online(phone);
				}
				await back();
				expect([texts(laptop), texts(phone)]).toEqual([{ [path('B')]: 'the second\n' }, { [path('B')]: 'the second\n' }]);
				const now = await listed();
				expect(now.has(first)).toBe(false);
				expect(now.size).toBe(before.size);
			}, 60_000);
