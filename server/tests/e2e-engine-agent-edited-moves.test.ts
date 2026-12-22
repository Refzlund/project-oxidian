import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { joinAgent, makeAgent, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A file changed and moved in one step on an agent's machine (`sed -i … a.md && mv a.md b.md`) reaches the engine as the program tells
 * it: a file gone and a new one, of another name, size and time. Where the text says so it's the same file. Where that is in doubt the
 * new one stays there, named, as it may hold what not everyone may read. Nothing else waits for it.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS = [
	{ path: 'Read', level: 'read' as const },
	{ path: 'Work', level: 'edit' as const }
];
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const DONE = { done: true, waiting: [], refused: [], moves: [], stopped: null };
const PRIVATE = '---\nPrivate: true\n---\n';
const ZEBRA = `${PRIVATE}the zebra list\n`;
const LETTER = `${PRIVATE}# The zebra letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n\nAnna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n`;

interface Place {
	laptop: TestDevice;
	/** Someone else in the vault. */
	basia: TestDevice;
	agent: AgentDevice;
	made: MadeAgent;
	/** The disk's number of each file, which a move keeps. */
	inos: Map<string, number>;
}

/** An owner's vault with these files beside a few open ones, one more person, and an agent's machine that keeps all of it. */
async function place(files: Record<string, string>, more: (laptop: TestDevice) => Promise<unknown> = async () => {}, options: JoinOptions = {}): Promise<Place> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	await more(laptop);
	for (const [path, text] of Object.entries({ 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', ...files })) laptop.fs.put(path, text);
	await world.settle(2);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true });
	const agent = await joined(made, options);
	return { laptop, basia, agent, made, inos: new Map() };
}

async function joined(made: MadeAgent, options: JoinOptions = {}): Promise<AgentDevice> {
	const agent = await joinAgent(world, made, ['Work', 'Read'], { ...options, agent: { deleteBrake: BRAKE, ...options.agent } });
	await agent.engine.syncNow();
	return agent;
}

let numbers = 0;
/** The shell on the agent's machine. */
const shell = ({ agent, inos }: Place) => ({
	/** `>`, `>>` and an editor's save; `sed -i` makes the file anew (another number). */
	write: (path: string, text: string) => void (inos.set(path, ++numbers), agent.fs.put(path, text)),
	add: (path: string, text: string) => void agent.fs.put(path, agent.fs.text(path)! + text),
	mv: async (from: string, to: string) => {
		inos.set(to, inos.get(from) ?? ++numbers);
		await agent.fs.rename(from, to);
	},
	rm: (path: string) => void agent.fs.files.delete(path)
});
type Shell = ReturnType<typeof shell>;

const look = ({ agent, inos }: Place): Look => ({
	files: new Map([...agent.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, f]) => [path, { path, size: f.bytes.length, mtime: f.mtime, ino: inos.get(path) ?? inos.set(path, ++numbers).get(path)! }])),
	folders: new Map()
});

/** Something is done on the agent's machine between two looks of the program, which then tells the engine what it told apart. */
async function does(at: Place, act: (sh: Shell) => void | Promise<void>): Promise<void> {
	const before = look(at);
	await act(shell(at));
	const { files, changed, deleted } = changesBetween(before, look(at));
	for (const { from, to } of files) at.agent.engine.fileRenamed(from, to);
	for (const path of changed) at.agent.engine.fileChanged(path);
	for (const path of deleted) at.agent.engine.fileDeleted(path);
	await at.agent.engine.idle();
}

/** The same with the program not running, which then starts again. */
async function restarts(at: Place, act: (sh: Shell) => void | Promise<void> = () => {}): Promise<void> {
	await offline(at.agent);
	await act(shell(at));
	at.agent = await joinAgent(world, at.made, ['Work', 'Read'], { fs: at.agent.fs, store: at.agent.store, agent: { deleteBrake: BRAKE, formerDevice: at.agent.info.deviceId } as JoinOptions['agent'] });
	await at.agent.engine.idle();
}

const ids = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]).sort());
const textOf = async (laptop: TestDevice, path: string) => {
	await laptop.engine.syncNow();
	return laptop.fs.text(path);
};
/** Whether the text nobody but its owner may read reached the other person. */
async function leaked({ basia }: Place): Promise<boolean> {
	world.server.advance(31_000);
	await world.settle(3);
	return sentTo(world, basia).includes('zebra');
}
const flushed = async ({ agent }: Place) => {
	const { stopped, waiting, refused } = await agent.engine.flush();
	return { stopped, waiting: waiting.map((f) => f.path), refused: refused.map((f) => f.path) };
};
const CLEAN = { stopped: null, waiting: [], refused: [] };
const WAYS = { 'while the program runs': does, 'while it doesn’t': restarts };

for (const [when, act] of Object.entries(WAYS)) {
	test(`changed and moved in one step ${when}, a file stays the file it was, and as closed`, async () => {
		const at = await place({ 'Work/letter.md': LETTER, 'Work/plan.md': LETTER.replace(PRIVATE, '').replaceAll('zebra', 'garden'), 'Work/data.csv': 'name,age\nanna,41\nbo,39\ncarl,12\ndora,7\n' });
		const before = await ids(at.laptop);
		await act(at, async (sh) => {
			sh.write('Work/letter.md', LETTER.replace('Tuesday', 'Friday'));
			await sh.mv('Work/letter.md', 'Work/Sent/to anna.md');
			sh.add('Work/plan.md', 'And a line more.\n');
			await sh.mv('Work/plan.md', 'Work/garden.md');
			sh.write('Work/data.csv', 'name,age\nanna,42\nbo,39\ncarl,12\ndora,7\n');
			await sh.mv('Work/data.csv', 'Work/people.txt');
		});
		expect(await flushed(at)).toEqual(CLEAN);
		const after = await ids(at.laptop);
		expect([after['Work/Sent/to anna.md'], after['Work/garden.md'], after['Work/people.txt']]).toEqual([before['Work/letter.md'], before['Work/plan.md'], before['Work/data.csv']]);
		expect(Object.keys(after)).toHaveLength(Object.keys(before).length);
		expect(await textOf(at.laptop, 'Work/Sent/to anna.md')).toBe(LETTER.replace('Tuesday', 'Friday'));
		expect(await leaked(at)).toBe(false);
		expect([at.basia.fs.text('Work/garden.md')?.endsWith('And a line more.\n'), at.basia.fs.text('Work/people.txt')?.includes('anna,42')]).toEqual([true, true]);
	}, 30_000);

	test(`a Private note changed and made another kind of file ${when} stays on the machine, is named, and nobody gets it`, async () => {
		const at = await place({ 'Work/b.md': ZEBRA });
		const before = await ids(at.laptop);
		await act(at, async (sh) => {
			sh.add('Work/b.md', 'one more line\n');
			await sh.mv('Work/b.md', 'Work/plan.txt');
			sh.write('Work/new.md', '# Shopping\n\nBread, and something for the evening.\n');
		});
		for (let i = 0; i < 2; i++) expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/plan.txt'] });
		const [{ why }] = (await at.agent.engine.flush()).waiting;
		expect(why).toContain('"Work/b.md"');
		expect(why).toContain('move it back there');
		expect(why).toContain('--allow-new');
		// What it may be isn't deleted meanwhile, and what is really new went up at once.
		expect(await ids(at.laptop)).toEqual({ ...before, 'Work/new.md': expect.any(String) });
		expect(await leaked(at)).toBe(false);
		expect(at.basia.fs.text('Work/new.md')).toContain('Bread');

		// Told so, the agent puts it back, and it is that note again.
		await act(at, (sh) => sh.mv('Work/plan.txt', 'Work/b.md'));
		expect(await flushed(at)).toEqual(CLEAN);
		expect((await ids(at.laptop))['Work/b.md']).toBe(before['Work/b.md']);
		expect(await textOf(at.laptop, 'Work/b.md')).toContain('one more line');
		expect(await leaked(at)).toBe(false);
	}, 30_000);

	test(`two Private notes changed and moved at once ${when} aren’t swapped`, async () => {
		const other = `${PRIVATE}# The zebra trip\n\nThe train leaves at six from the west station, and the tickets are in the blue tin on the shelf.\n`;
		const at = await place({ 'Work/letter.md': LETTER, 'Work/trip.md': other });
		const before = await ids(at.laptop);
		await act(at, async (sh) => {
			for (const [from, to] of [['Work/letter.md', 'Work/x/1.md'], ['Work/trip.md', 'Work/x/2.md']]) {
				sh.add(from, 'Seen.\n');
				await sh.mv(from, to);
			}
		});
		expect(await flushed(at)).toEqual(CLEAN);
		const after = await ids(at.laptop);
		expect([after['Work/x/1.md'], after['Work/x/2.md']]).toEqual([before['Work/letter.md'], before['Work/trip.md']]);
		expect(await leaked(at)).toBe(false);
	}, 30_000);
}

test('a folder moved with every file in it changed is a move of each, not deletes that the brake asks about', async () => {
	const page = (i: number) => `# Chapter ${i}\n\n${['The harbour', 'A winter', 'Old maps', 'The clerk', 'Salt and iron', 'Letters home', 'The bridge', 'A quiet year'][i]} was the first thing Marta wrote about in book ${i}, and the last one she kept.\n`;
	const pages = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Work/draft/${i}.md`, page(i)]));
	const at = await place(pages);
	const before = await ids(at.laptop);
	await does(at, async (sh) => {
		for (let i = 0; i < 8; i++) {
			sh.write(`Work/draft/${i}.md`, page(i).replace('Marta', 'Magda'));
			await sh.mv(`Work/draft/${i}.md`, `Work/book/chapter ${i}.md`);
		}
	});
	expect(await flushed(at)).toEqual(CLEAN);
	const after = await ids(at.laptop);
	for (let i = 0; i < 8; i++) expect(after[`Work/book/chapter ${i}.md`]).toBe(before[`Work/draft/${i}.md`]);
	expect(await textOf(at.laptop, 'Work/book/chapter 3.md')).toContain('Magda');
}, 30_000);

for (const between of ['the next look', 'a restart'] as const) {
	test(`gone first, and the changed file elsewhere only after its delete went up and ${between}: it waits`, async () => {
		const at = await place({ 'Work/letter.md': LETTER });
		await does(at, (sh) => sh.rm('Work/letter.md'));
		await at.agent.engine.syncNow();
		expect(Object.keys(await ids(at.laptop))).not.toContain('Work/letter.md');
		if (between === 'a restart') await restarts(at);
		await does(at, (sh) => sh.write('Work/again.md', LETTER.replace(PRIVATE, '').replace('Tuesday', 'Friday')));
		expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/again.md'] });
		// (It can't be put back where it was.)
		expect((await at.agent.engine.flush()).waiting[0].why).not.toContain('move it back');
		expect(await leaked(at)).toBe(false);
		// Still so once the note is long gone, and in another process.
		world.server.advance(20 * 60_000);
		await restarts(at);
		expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/again.md'] });
		expect(await leaked(at)).toBe(false);
	}, 30_000);

	test(`the changed file elsewhere first, and gone from its place only by ${between}: it’s that file, moved`, async () => {
		const at = await place({ 'Work/letter.md': LETTER });
		const before = await ids(at.laptop);
		const changed = LETTER.replace(PRIVATE, '').replace('Tuesday', 'Friday');
		await does(at, (sh) => sh.write('Work/again.md', changed));
		expect((await ids(at.laptop))['Work/again.md']).toBeDefined();
		if (between === 'a restart') await restarts(at, (sh) => sh.rm('Work/letter.md'));
		else await does(at, (sh) => sh.rm('Work/letter.md'));
		expect(await flushed(at)).toEqual(CLEAN);
		expect((await ids(at.laptop))['Work/again.md']).toBe(before['Work/letter.md']);
		expect(Object.keys(await ids(at.laptop))).not.toContain('Work/letter.md');
		expect(await textOf(at.laptop, 'Work/again.md')).toBe(changed);
	}, 30_000);
}

test('one made of two, and parts of one, wait and keep the deletes waiting; with the old ones back they are new files', async () => {
	const other = LETTER.replace(PRIVATE, '').replace(/^#.*\n/m, '# Another\n').replaceAll(/\b(\w+)a(\w*)\b/g, '$1o$2');
	const at = await place({ 'Work/letter.md': LETTER, 'Work/other.md': other });
	const before = await ids(at.laptop);
	const [, , meeting, , money] = LETTER.replace(PRIVATE, '').split('\n');
	await does(at, (sh) => {
		sh.write('Work/both.md', `${other}\n\n${LETTER.replace(PRIVATE, '')}`);
		sh.write('Work/money.md', `# Money\n\n${money}\n\nMy own words on that, which are a good deal more than what I took from there: ${'so it goes on and on '.repeat(12)}\n`);
		sh.rm('Work/letter.md');
		sh.rm('Work/other.md');
	});
	expect(meeting).toContain('Tuesday');
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/both.md', 'Work/money.md'] });
	expect(await ids(at.laptop)).toEqual(before);
	expect((await at.agent.engine.unsent()).deletes).toBe(2);
	expect(await leaked(at)).toBe(false);

	const end = at.agent.engine.wantBack(['Work']);
	expect((await at.agent.engine.setDeviceMode('Work', 'keep')).downloaded.sort()).toEqual(['Work/letter.md', 'Work/other.md']);
	end();
	expect(await flushed(at)).toEqual(CLEAN);
	expect(await ids(at.laptop)).toEqual({ ...before, 'Work/both.md': expect.any(String), 'Work/money.md': expect.any(String) });
}, 30_000);

test('let go by whoever works there, it goes up as a new file, and then the delete goes', async () => {
	const at = await place({ 'Work/b.md': 'the garden list and what is left to buy for it\n' });
	const before = await ids(at.laptop);
	await does(at, async (sh) => {
		sh.add('Work/b.md', 'one more line\n');
		await sh.mv('Work/b.md', 'Work/plan.txt');
	});
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/plan.txt'] });
	expect(await at.agent.engine.flush({ allowNew: true })).toEqual(DONE);
	const after = await ids(at.laptop);
	expect(after['Work/plan.txt']).not.toBe(before['Work/b.md']);
	expect(Object.keys(after)).not.toContain('Work/b.md');
	// That time alone.
	await does(at, async (sh) => {
		sh.add('Work/plan.txt', 'and another\n');
		await sh.mv('Work/plan.txt', 'Work/plan.md');
	});
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/plan.md'] });
}, 30_000);

test('what can’t be compared with a missing file of its kind waits: unreadable, too long, or no text', async () => {
	const at = await place({ 'Work/letter.md': LETTER, 'Work/cow.png': '\u0000PNG a cow' });
	const { fs } = at.agent;
	const read = fs.readText.bind(fs);
	fs.readText = (path) => (path === 'Work/locked.md' ? Promise.reject(new Error('EBUSY: resource busy or locked')) : read(path));
	await does(at, (sh) => {
		sh.rm('Work/letter.md');
		sh.rm('Work/cow.png');
		sh.write('Work/locked.md', LETTER);
		sh.write('Work/long.txt', `${LETTER}${'something of my own. '.repeat(30_000)}`);
		sh.write('Work/horse.png', '\u0000PNG another one');
		// Of another kind than either, or a text like neither.
		sh.write('Work/horse.jpg', '\u0000JPG another one');
		sh.write('Work/notes.md', '# Notes\n\nNothing about any of that here.\n');
	});
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/horse.png', 'Work/locked.md', 'Work/long.txt'] });
	expect(Object.keys(await ids(at.laptop))).toEqual(expect.arrayContaining(['Work/horse.jpg', 'Work/notes.md']));
	// Read at last, it's that letter, which is deleted by then.
	fs.readText = read;
	expect((await flushed(at)).waiting).toEqual(['Work/horse.png', 'Work/locked.md', 'Work/long.txt']);
	await does(at, (sh) => sh.write('Work/locked.md', '# Mine\n\nNothing of it is left in here.\n'));
	expect((await flushed(at)).waiting).toEqual(['Work/horse.png', 'Work/long.txt']);
	expect(await leaked(at)).toBe(false);
}, 30_000);

test('in a folder kept exactly the texts are compared too, though this machine keeps none of them', async () => {
	const code = (name: string) => `export function ${name}(rows: Row[]): number {\n\treturn rows.filter((row) => row.kind === '${name}').length;\n}\n`;
	const at = await place({ 'Work/app/zebra.ts': `// zebra: the owner's own\n${code('zebra')}${code('horse')}`, 'Work/app/old.ts': code('donkey') }, (laptop) => laptop.engine.api.call('folders/exact', { method: 'POST', body: JSON.stringify({ path: 'Work/app', on: true }) }));
	const before = await ids(at.laptop);
	await does(at, async (sh) => {
		sh.add('Work/app/zebra.ts', code('mule'));
		await sh.mv('Work/app/zebra.ts', 'Work/app/animals.ts');
		sh.rm('Work/app/old.ts');
		sh.write('Work/app/config.json', '{ "port": 8080, "host": "localhost" }\n');
	});
	expect(await flushed(at)).toEqual(CLEAN);
	const after = await ids(at.laptop);
	expect(after['Work/app/animals.ts']).toBe(before['Work/app/zebra.ts']);
	expect(Object.keys(after)).toContain('Work/app/config.json');
	expect(Object.keys(after)).not.toContain('Work/app/old.ts');
}, 30_000);

test('a copy made while the original is there, and stays, goes up like any new file', async () => {
	const at = await place({ 'Work/plan.md': LETTER.replace(PRIVATE, '') });
	await does(at, (sh) => {
		sh.rm('Work/one.md');
		sh.write('Work/plan 2.md', `${at.agent.fs.text('Work/plan.md')}Changed.\n`);
	});
	expect(await flushed(at)).toEqual(CLEAN);
	expect(Object.keys(await ids(at.laptop))).toEqual(expect.arrayContaining(['Work/plan 2.md', 'Work/plan.md']));
});

test('on a person’s device nothing of it is asked or kept: a file changed and moved outside Obsidian is a new one there, as ever', async () => {
	const { laptop } = await place({ 'Work/plan.md': LETTER.replace(PRIVATE, '') });
	const before = await ids(laptop);
	laptop.fs.put('Work/plan.md', `${laptop.fs.text('Work/plan.md')}Changed.\n`);
	await laptop.fs.rename('Work/plan.md', 'Work/garden.md');
	await laptop.engine.syncNow();
	const after = await ids(laptop);
	expect(after['Work/garden.md']).toBeDefined();
	expect(after['Work/garden.md']).not.toBe(before['Work/plan.md']);
	expect(Object.keys(after)).not.toContain('Work/plan.md');
	expect([...laptop.store.data.keys()].filter((key) => key === 'lately-gone' || key === 'new-in-doubt')).toEqual([]);
});
