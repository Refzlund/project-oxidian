import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { joinAgent, makeAgent, olderServer, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A file changed and moved in one step on an agent's machine (`sed -i … a.md && mv a.md b.md`) reaches the engine as the program tells
 * it: a file gone and a new one, of another name, size and time. Where the text says so it's the same file. Where that is in doubt the
 * new one stays there, named, as it may hold what not everyone may read. Nothing else waits for it.
 * With today's server the new one goes up all the same where the access has Private files, and waits there for its person: every test here
 * runs with it, too, and says where the two differ (`isHeldThere`).
 */
let world: World;
let isToday = false;
afterEach(() => {
	isToday = false;
	return world.stop();
});

/** With a server that says nothing of what it does itself, where only the machine sees to what may open; and with today's. */
function withBoth(name: string, run: () => Promise<unknown>, limit?: number): void {
	for (const server of ['an older server', 'today’s server'])
		test(`${name} (with ${server})`, async () => {
			isToday = server.startsWith('today');
			await run();
		}, limit);
}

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
	/** What its machine was joined with. */
	options: JoinOptions;
}

/** An owner's vault with these files beside a few open ones, one more person, and an agent's machine that keeps all of it. */
async function place(files: Record<string, string>, more: (laptop: TestDevice) => Promise<unknown> = async () => {}, given: JoinOptions = {}, includePrivate = true): Promise<Place> {
	const options = isToday ? given : { ...given, fetch: olderServer(given.fetch as typeof fetch | undefined) };
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	await laptop.engine.api.setPathSetting('folder', 'Work/Own', 'hidden');
	await more(laptop);
	for (const [path, text] of Object.entries({ 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', ...files })) laptop.fs.put(path, text);
	await world.settle(2);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate });
	const agent = await joined(made, options);
	return { laptop, basia, agent, made, inos: new Map(), options };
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
	at.agent = await joinAgent(world, at.made, ['Work', 'Read'], { ...at.options, fs: at.agent.fs, store: at.agent.store, agent: { deleteBrake: BRAKE, formerDevice: at.agent.info.deviceId } as JoinOptions['agent'] });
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

/**
 * With today's server: nothing waits here. What was made is in the vault as new files, and everybody but their person waits for those; what
 * they may be is as it was, but for what was deleted or changed into them.
 */
async function isHeldThere(at: Place, before: Record<string, string>, made: string[], gone: string[] = [], mayWait: string[] = []): Promise<void> {
	expect(await flushed(at)).toEqual(CLEAN);
	const after = await ids(at.laptop);
	expect(after).toEqual({ ...Object.fromEntries(Object.entries(before).filter(([path]) => !gone.includes(path))), ...Object.fromEntries(made.map((path) => [path, expect.any(String)])) });
	for (const path of made) expect(Object.values(before)).not.toContain(after[path]);
	await isKeptThere(at, made, mayWait);
}
/** @param mayWait - those that wait or not, by which of two things came first */
async function isKeptThere(at: Place, made: string[], mayWait: string[] = []): Promise<void> {
	// (A note that says Private itself is closed by that, and nobody has to share it.)
	const waits = made.filter((path) => !path.endsWith('.md') || !at.agent.fs.text(path)?.startsWith(PRIVATE));
	expect((await at.laptop.engine.api.heldFiles()).map((f) => f.path).filter((path) => !mayWait.includes(path)).sort()).toEqual(waits.sort());
	expect(await leaked(at)).toBe(false);
}
const WAYS = { 'while the program runs': does, 'while it doesn’t': restarts };

for (const [when, act] of Object.entries(WAYS)) {
	withBoth(`changed and moved in one step ${when}, a file stays the file it was, and as closed`, async () => {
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

	withBoth(`a Private note changed and made another kind of file ${when} stays on the machine, is named, and nobody gets it`, async () => {
		const at = await place({ 'Work/b.md': ZEBRA });
		const before = await ids(at.laptop);
		await act(at, async (sh) => {
			sh.add('Work/b.md', 'one more line\n');
			await sh.mv('Work/b.md', 'Work/plan.txt');
			sh.write('Work/new.md', '# Shopping\n\nBread, and something for the evening.\n');
		});
		if (isToday) return isHeldThere(at, before, ['Work/new.md', 'Work/plan.txt'], ['Work/b.md']);
		for (let i = 0; i < 2; i++) expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/plan.txt'] });
		const [{ why }] = (await at.agent.engine.flush()).waiting;
		expect(why).toContain('"Work/b.md"');
		expect(why).toContain('move it back there');
		expect(why).toContain('--allow-new');
		// Who may see that file is its owner's to know.
		expect(why).not.toMatch(/private|hidden|closed|not everyone|allowed/i);
		// What it may be isn't deleted meanwhile, and what is really new went up at once.
		expect(await ids(at.laptop)).toEqual({ ...before, 'Work/new.md': expect.any(String) });
		expect(await leaked(at)).toBe(false);
		// (It was given a Private file, so what it makes new waits for its person to share it.)
		expect(at.basia.fs.text('Work/new.md')).toBeUndefined();
		await at.laptop.engine.api.release((await ids(at.laptop))['Work/new.md']);
		expect(await leaked(at)).toBe(false);
		expect(at.basia.fs.text('Work/new.md')).toContain('Bread');

		// Told so, the agent puts it back, and it is that note again.
		await act(at, (sh) => sh.mv('Work/plan.txt', 'Work/b.md'));
		expect(await flushed(at)).toEqual(CLEAN);
		expect((await ids(at.laptop))['Work/b.md']).toBe(before['Work/b.md']);
		expect(await textOf(at.laptop, 'Work/b.md')).toContain('one more line');
		expect(await leaked(at)).toBe(false);
	}, 30_000);

	withBoth(`two Private notes changed and moved at once ${when} aren’t swapped`, async () => {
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

withBoth('a folder moved with every file in it changed is a move of each, not deletes that the brake asks about', async () => {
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
	withBoth(`gone first, and the changed file elsewhere only after its delete went up and ${between}: it waits`, async () => {
		const at = await place({ 'Work/letter.md': LETTER });
		const before = await ids(at.laptop);
		await does(at, (sh) => sh.rm('Work/letter.md'));
		await at.agent.engine.syncNow();
		expect(Object.keys(await ids(at.laptop))).not.toContain('Work/letter.md');
		if (between === 'a restart') await restarts(at);
		await does(at, (sh) => sh.write('Work/again.md', LETTER.replace(PRIVATE, '').replace('Tuesday', 'Friday')));
		if (isToday) return isHeldThere(at, before, ['Work/again.md'], ['Work/letter.md']);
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

	withBoth(`the changed file elsewhere first, and gone from its place only by ${between}: it’s that file, moved`, async () => {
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

withBoth('one made of two, and parts of one, wait and keep the deletes waiting; so they do once the old ones were asked for again', async () => {
	const other = LETTER.replace(PRIVATE, '').replace(/^#.*\n/m, '# Another\n').replaceAll(/\b(\w+)a(\w*)\b/g, '$1o$2');
	const at = await place({ 'Work/letter.md': LETTER, 'Work/other.md': PRIVATE + other });
	const before = await ids(at.laptop);
	const [, , meeting, , money] = LETTER.replace(PRIVATE, '').split('\n');
	await does(at, (sh) => {
		sh.write('Work/both.md', `${other}\n\n${LETTER.replace(PRIVATE, '')}`);
		sh.write('Work/money.md', `# Money\n\n${money}\n\nMy own words on that, which are a good deal more than what I took from there: ${'so it goes on and on '.repeat(12)}\n`);
		sh.rm('Work/letter.md');
		sh.rm('Work/other.md');
	});
	expect(meeting).toContain('Tuesday');
	if (isToday) return isHeldThere(at, before, ['Work/both.md', 'Work/money.md'], ['Work/letter.md', 'Work/other.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/both.md', 'Work/money.md'] });
	expect(await ids(at.laptop)).toEqual(before);
	expect((await at.agent.engine.unsent()).missing).toHaveLength(2);
	expect(await leaked(at)).toBe(false);

	const end = at.agent.engine.wantBack(['Work']);
	expect((await at.agent.engine.setDeviceMode('Work', 'keep')).downloaded.sort()).toEqual(['Work/letter.md', 'Work/other.md']);
	end();
	// They came from there all the same, and it's said what to do about it now.
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/both.md', 'Work/money.md'] });
	const { waiting } = await at.agent.engine.flush();
	for (const { why } of waiting) expect(why).toContain('into the one that is there');
	expect(await at.agent.engine.flush({ allowNew: ['Work/both.md', 'Work/money.md'] })).toEqual(DONE);
	expect(await ids(at.laptop)).toEqual({ ...before, 'Work/both.md': expect.any(String), 'Work/money.md': expect.any(String) });
}, 30_000);

withBoth('let go by whoever works there, by its name, it goes up as a new file, and then the delete goes', async () => {
	const at = await place({ 'Work/b.md': `${PRIVATE}the garden list and what is left to buy for it\n`, 'Work/c.md': `${PRIVATE}${LETTER}` });
	const before = await ids(at.laptop);
	await does(at, async (sh) => {
		sh.add('Work/b.md', 'one more line\n');
		await sh.mv('Work/b.md', 'Work/plan.txt');
		sh.add('Work/c.md', 'one more line\n');
		await sh.mv('Work/c.md', 'Work/other.txt');
	});
	if (isToday) return isHeldThere(at, before, ['Work/other.txt', 'Work/plan.txt'], ['Work/b.md', 'Work/c.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/other.txt', 'Work/plan.txt'] });
	for (const allowNew of [['Work'], ['plan.txt'], []]) expect((await at.agent.engine.flush({ allowNew })).waiting).toHaveLength(2);
	expect((await at.agent.engine.flush({ allowNew: ['Work/plan.txt'] })).waiting.map((f) => f.path)).toEqual(['Work/other.txt']);
	const after = await ids(at.laptop);
	expect(after['Work/plan.txt']).toBeDefined();
	expect(after['Work/plan.txt']).not.toBe(before['Work/b.md']);
	expect(after['Work/c.md']).toBe(before['Work/c.md']);
	expect(Object.keys(after)).not.toContain('Work/b.md');
}, 30_000);

withBoth('of two that may both be a missing file, the one let go by its name is a new file for good, and the other one is that file', async () => {
	const at = await place({ 'Work/letter.md': LETTER });
	const before = await ids(at.laptop);
	await does(at, (sh) => {
		sh.rm('Work/letter.md');
		for (const name of ['x', 'y']) sh.write(`Work/${name}.md`, `${LETTER}${name}\n`);
	});
	if (isToday) return isHeldThere(at, before, ['Work/x.md', 'Work/y.md'], ['Work/letter.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/x.md', 'Work/y.md'] });
	await at.agent.engine.flush({ allowNew: ['Work/x.md'] });
	for (let i = 0; i < 2; i++) expect(await flushed(at)).toEqual(CLEAN);
	const { 'Work/letter.md': letter, ...others } = before;
	const after = await ids(at.laptop);
	expect(after).toEqual({ ...others, 'Work/x.md': expect.any(String), 'Work/y.md': letter });
	expect(after['Work/x.md']).not.toBe(letter);
}, 30_000);

/** A server that says, while `said` does, with its lists of files, that nothing here can open by being taken for a new file. */
const saying = (said: () => boolean): JoinOptions => ({
	fetch: (async (url: string, init?: RequestInit) => {
		const answer = await fetch(url, init);
		return said() && answer.ok && /\/(changes\?[^/]*|snapshot)$/.test(url) ? Response.json({ ...((await answer.json()) as object), oneAudience: true }) : answer;
	}) as typeof fetch
});

withBoth('where the server says that nothing here can open by being taken for a new file, nothing waits, and a moved file is that one all the same', async () => {
	const at = await place({ 'Work/notes.md': LETTER, 'Work/plan.md': LETTER.replaceAll(/\b(\w+)a(\w*)\b/g, '$1o$2'), 'Work/old.md': `${LETTER}${'And more of it, on and on. '.repeat(9)}`, 'Work/Own/chart 1.png': '\u0000PNG one' }, undefined, saying(() => true));
	const before = await ids(at.laptop);
	await does(at, async (sh) => {
		sh.add('Work/plan.md', 'one more line\n');
		await sh.mv('Work/plan.md', 'Work/later.md');
		sh.add('Work/notes.md', 'one more line\n');
		await sh.mv('Work/notes.md', 'Work/notes.txt');
		sh.write('Work/short.md', LETTER.split('\n').slice(6).join('\n'));
		sh.rm('Work/old.md');
		sh.rm('Work/Own/chart 1.png');
		sh.write('Work/chart 2.png', '\u0000PNG two');
		sh.write('Work/one.md', 'Moved.\n');
		sh.write('Work/two 2.md', 'one\n');
	});
	expect(await flushed(at)).toEqual(CLEAN);
	const after = await ids(at.laptop);
	expect(Object.keys(after)).toEqual(['Work/chart 2.png', 'Work/later.md', 'Work/notes.txt', 'Work/one.md', 'Work/short.md', 'Work/three.md', 'Work/two 2.md', 'Work/two.md']);
	expect(after['Work/later.md']).toBe(before['Work/plan.md']);
	expect(await at.agent.engine.flush()).toEqual(DONE);
}, 30_000);

test('the last word counts: what may be a missing file waits once the server doesn’t say it any more, and goes when it does', async () => {
	let said = true;
	const at = await place({ 'Work/letter.md': LETTER, 'Work/list.md': ZEBRA }, undefined, saying(() => said));
	said = false;
	await does(at, async (sh) => (sh.add('Work/letter.md', 'one more line\n'), await sh.mv('Work/letter.md', 'Work/letter.txt')));
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/letter.txt'] });
	await restarts(at);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/letter.txt'] });
	expect(await leaked(at)).toBe(false);
	said = true;
	expect(await flushed(at)).toEqual(CLEAN);
	expect(Object.keys(await ids(at.laptop))).toContain('Work/letter.txt');
}, 30_000);

/** What was made of a file here, with the program off, before the vault took it from this workspace. */
const MADE_OF: Record<string, (sh: Shell) => Promise<void> | void> = {
	'moved as another kind of file': async (sh) => (sh.add('Work/letter.md', 'one more line\n'), await sh.mv('Work/letter.md', 'Work/new.txt')),
	'moved, another text in its place': async (sh) => (await sh.mv('Work/letter.md', 'Work/new.md'), sh.write('Work/letter.md', 'Moved.\n')),
	'copied': (sh) => sh.write('Work/new.md', LETTER),
	'split, and gone': (sh) => {
		const lines = LETTER.replace(PRIVATE, '').split('\n');
		sh.write('Work/new.md', lines.slice(0, 4).join('\n'));
		sh.write('Work/new 2.md', lines.slice(4).join('\n'));
		sh.rm('Work/letter.md');
	}
};
for (const [how, act] of Object.entries(MADE_OF))
	for (const goes of ['made Private', 'deleted'] as const)
		withBoth(`a file ${goes} by its owner stays away whatever the server says of the others: ${how} here before that was known`, async () => {
			const at = await place({ 'Work/letter.md': LETTER.replace(PRIVATE, '') }, undefined, saying(() => true), false);
			await restarts(at, async (sh) => {
				await act(sh);
				if (goes === 'deleted') at.laptop.fs.files.delete('Work/letter.md');
				else at.laptop.fs.put('Work/letter.md', LETTER);
				await at.laptop.engine.syncNow();
			});
			const { waiting, stopped } = await flushed(at);
			// Known as that file, it's put aside; else it waits. (A copy, with the original deleted, was a new file before that.)
			const there = Object.keys(await ids(at.laptop)).filter((path) => path.includes('new'));
			const kept = [...at.agent.fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/') && path.includes('new'));
			expect(stopped).toBeNull();
			if (how === 'copied' && goes === 'deleted') return expect(there).toEqual(['Work/new.md']);
			expect(there).toEqual([]);
			expect(waiting.filter((path) => path.includes('new')).length + kept.length).toBe(how.startsWith('split') ? 2 : 1);
			for (const { why } of (await at.agent.engine.flush()).waiting) expect(why).not.toMatch(/private|hidden|closed|not everyone|allowed/i);
		}, 30_000);

/** What is at a file's path once the file itself was moved away, in the same step. */
const INSTEAD = { 'a word on where it went': 'Moved to out.md\n', 'a page of its own': '# Index\n\nEverything else is one folder up, in the order in which it came.\n', nothing: '', 'its heading alone': `${PRIVATE}# The zebra letter\n` };
for (const [when, act] of Object.entries(WAYS))
	for (const [what, instead] of Object.entries(INSTEAD))
		withBoth(`moved away ${when}, with ${what} written in its place in the same step, a file is still that one`, async () => {
			const at = await place({ 'Work/Own/letter.md': LETTER, 'Work/Own/list.csv': 'zebra,1\nhorse,2\ncow,3\n', 'Work/Own/cow.png': '\u0000PNG a zebra' });
			const before = await ids(at.laptop);
			await act(at, async (sh) => {
				await sh.mv('Work/Own/letter.md', 'Work/out.md');
				sh.write('Work/Own/letter.md', instead);
				await sh.mv('Work/Own/list.csv', 'Work/list.txt');
				sh.write('Work/Own/list.csv', 'none\n');
				await sh.mv('Work/Own/cow.png', 'Work/cow.png');
				sh.write('Work/Own/cow.png', '\u0000PNG another one');
			});
			if (isToday) {
				await isHeldThere(at, before, ['Work/cow.png', 'Work/list.txt', 'Work/out.md']);
				return expect(await textOf(at.laptop, 'Work/Own/letter.md')).toBe(instead);
			}
			expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/cow.png', 'Work/list.txt', 'Work/out.md'] });
			expect(await leaked(at)).toBe(false);
			expect(await ids(at.laptop)).toEqual(before);
			expect(await textOf(at.laptop, 'Work/Own/letter.md')).toBe(instead);
		}, 30_000);

withBoth('moved away with another text in its place, as its owner writes to it too, a file is still that one', async () => {
	const at = await place({ 'Work/Own/letter.md': LETTER });
	const sh = shell(at);
	await sh.mv('Work/Own/letter.md', 'Work/out.md');
	sh.write('Work/Own/letter.md', 'Moved to out.md\n');
	at.laptop.fs.put('Work/Own/letter.md', `${LETTER}Water the garden.\n`);
	await at.laptop.engine.syncNow();
	await until(() => !!at.agent.fs.text('Work/Own/letter.md')?.includes('garden') || [...at.agent.fs.files.keys()].some((path) => path.includes('(conflict')));
	if (isToday) {
		expect(await flushed(at)).toEqual(CLEAN);
		expect(Object.keys(await ids(at.laptop))).toContain('Work/out.md');
		return expect(await leaked(at)).toBe(false);
	}
	expect((await flushed(at)).waiting).toContain('Work/out.md');
	expect(await leaked(at)).toBe(false);
}, 30_000);

withBoth('told of what was written in its place first, a file moved away is still that one', async () => {
	const at = await place({ 'Work/Own/letter.md': LETTER });
	const before = await ids(at.laptop);
	const sh = shell(at);
	await sh.mv('Work/Own/letter.md', 'Work/out.md');
	sh.write('Work/Own/letter.md', 'Moved to out.md\n');
	at.agent.engine.fileChanged('Work/Own/letter.md');
	await at.agent.engine.idle();
	at.agent.engine.fileChanged('Work/out.md');
	await at.agent.engine.idle();
	if (isToday) return isHeldThere(at, before, ['Work/out.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/out.md'] });
	expect(await leaked(at)).toBe(false);
	expect(await ids(at.laptop)).toEqual(before);
}, 30_000);

withBoth('files written to where they are hold nothing back but what was in them', async () => {
	const at = await place({ 'Work/letter.md': LETTER, 'Work/Own/cow.png': '\u0000PNG a zebra' });
	await does(at, (sh) => {
		// Most of it is there still, or it's another picture.
		sh.write('Work/letter.md', LETTER.replace('Tuesday', 'Friday').replace(/Anna.*/, ''));
		sh.write('Work/part.md', 'Anna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n');
		sh.write('Work/Own/cow.png', '\u0000PNG a zebra in the sun');
		sh.write('Work/horse.png', '\u0000PNG a horse');
	});
	expect(await flushed(at)).toEqual(CLEAN);
	await does(at, (sh) => {
		sh.write('Work/letter.md', '# Nothing\n\nThis page was written anew, from the first word to the last one.\n');
		sh.write('Work/new.md', '# Bread\n\nFlour, water, salt, and a night in the cold before it goes into the oven.\n');
	});
	expect(await flushed(at)).toEqual(CLEAN);
}, 30_000);

for (const [then, act, options] of [['sent as a new one', () => {}, { allowNew: ['Work/money.md'] }], ['thrown away', (at: Place) => void at.agent.fs.files.delete('Work/money.md'), {}]] as const)
	withBoth(`with names given, a file that isn’t named and that a new file may be is held too, also once that one is ${then}`, async () => {
		const at = await place({ 'Work/letter.md': LETTER, 'Work/bread.md': 'the bread is what this one is about\n' });
		const { 'Work/bread.md': _, ...rest } = await ids(at.laptop);
		await does(at, (sh) => {
			sh.write('Work/money.md', `My own words, a good deal more than what I took: ${'so it goes on and on '.repeat(12)}\n\n${LETTER.split('\n').at(-2)}\n`);
			for (const path of ['Work/letter.md', 'Work/bread.md']) sh.rm(path);
		});
		if (isToday) {
			// What wasn't named stays all the same, until it's allowed.
			expect(await at.agent.engine.flush({ allowDelete: ['Work/bread.md'] })).toMatchObject({ stopped: 'delete-brake', waiting: [] });
			expect(await ids(at.laptop)).toEqual({ ...rest, 'Work/money.md': expect.any(String) });
			expect((await at.agent.engine.unsent()).missing).toEqual(['Work/letter.md']);
			return isKeptThere(at, ['Work/money.md']);
		}
		expect(await at.agent.engine.flush({ allowDelete: ['Work/bread.md'] })).toMatchObject({ done: false, waiting: [{ path: 'Work/money.md' }] });
		expect(await ids(at.laptop)).toEqual(rest);
		act(at);
		for (const opts of [options, {}]) {
			expect(await at.agent.engine.flush(opts)).toMatchObject({ done: false, stopped: 'delete-brake', waiting: [] });
			expect(Object.keys(await ids(at.laptop))).toContain('Work/letter.md');
		}
		expect((await at.agent.engine.unsent()).missing).toEqual(['Work/letter.md']);
		expect((await at.agent.engine.flush({ allowDelete: ['Work/letter.md'] })).done).toBe(true);
		expect(Object.keys(await ids(at.laptop))).not.toContain('Work/letter.md');
	}, 30_000);

withBoth('a file named for deleting holds back no other that was changed and moved in the same step', async () => {
	const at = await place({ 'Work/letter.md': LETTER });
	const { 'Work/letter.md': letter, 'Work/one.md': _, ...rest } = await ids(at.laptop);
	at.agent.fs.put('Work/post.md', LETTER.replace('Tuesday', 'Friday'));
	for (const path of ['Work/letter.md', 'Work/one.md']) at.agent.fs.files.delete(path);
	expect(await at.agent.engine.flush({ allowDelete: ['Work/one.md'] })).toEqual(DONE);
	expect(await ids(at.laptop)).toEqual({ ...rest, 'Work/post.md': letter });
	expect(await leaked(at)).toBe(false);
}, 30_000);

withBoth('changed and moved while many are missing, a file is the one it was only when the deletes are allowed at once, all or each by its name', async () => {
	const many = Array.from({ length: 8 }, (_, i) => `Work/old/${i}.md`);
	for (const [allowed, options] of Object.entries({ none: {}, all: { allowDeletes: true }, named: { allowDelete: ['Work/letter.md', ...many] }, 'but for one': { allowDelete: ['Work/letter.md', ...many.slice(1)] } })) {
		const at = await place({ 'Work/letter.md': LETTER, ...Object.fromEntries(many.map((path, i) => [path, `number ${i}, and nothing else is in it\n`])) });
		const before = await ids(at.laptop);
		at.agent.fs.put('Work/post.md', LETTER.replace('Tuesday', 'Friday'));
		for (const path of ['Work/letter.md', ...many]) at.agent.fs.files.delete(path);
		const report = await at.agent.engine.flush(options);
		const { 'Work/letter.md': letter, ...rest } = before;
		const left = (kept: string[]) => Object.fromEntries(Object.entries(rest).filter(([path]) => !many.includes(path) || kept.includes(path)));
		if (allowed === 'all' || allowed === 'named') {
			expect([allowed, report.done, await ids(at.laptop)]).toEqual([allowed, true, { ...left([]), 'Work/post.md': letter }]);
		} else {
			// (With today's server it's in the vault beside the old one meanwhile.)
			const isThere = isToday ? { 'Work/post.md': expect.any(String) } : {};
			expect([allowed, report.stopped, await ids(at.laptop)]).toEqual([allowed, 'delete-brake', { ...left(allowed === 'none' ? many : [many[0]]), 'Work/letter.md': letter, ...isThere }]);
			expect(report.waiting.map((f) => f.path)).toEqual(isToday ? [] : ['Work/post.md']);
			if (isToday) await isKeptThere(at, ['Work/post.md']);
		}
		expect(await leaked(at)).toBe(false);
		await world.stop();
	}
}, 60_000);

withBoth('one named for deleting among many that are missing isn’t deleted while a new file may be it', async () => {
	const many = Array.from({ length: 8 }, (_, i) => `Work/old/${i}.md`);
	const at = await place({ 'Work/letter.md': LETTER, ...Object.fromEntries(many.map((path, i) => [path, `the ${['bread', 'lamp', 'tiles', 'fence', 'paint', 'piano', 'garden', 'cellar'][i]} is what this one is about\n`])) });
	const before = await ids(at.laptop);
	await does(at, (sh) => {
		sh.write('Work/money.md', `My own words, a good deal more than what I took: ${'so it goes on and on '.repeat(12)}\n\n${LETTER.split('\n').at(-2)}\n`);
		for (const path of ['Work/letter.md', ...many]) sh.rm(path);
	});
	if (isToday) {
		expect(await at.agent.engine.flush({ allowDelete: ['Work/letter.md', many[0]] })).toMatchObject({ stopped: 'delete-brake', waiting: [] });
		const { [many[0]]: _, 'Work/letter.md': _named, ...others } = before;
		expect(await ids(at.laptop)).toEqual({ ...others, 'Work/money.md': expect.any(String) });
		return isKeptThere(at, ['Work/money.md']);
	}
	expect(await at.agent.engine.flush({ allowDelete: ['Work/letter.md', many[0]] })).toMatchObject({ done: false, stopped: 'delete-brake', waiting: [{ path: 'Work/money.md' }] });
	const { [many[0]]: _, ...rest } = before;
	expect(await ids(at.laptop)).toEqual(rest);
	expect((await at.agent.engine.unsent()).missing).toEqual(['Work/letter.md', ...many.slice(1)]);
	expect(await leaked(at)).toBe(false);
}, 30_000);

withBoth('many files deleted and many new ones in one step cost as much as they are, not as many as they are times each other', async () => {
	const many = 150;
	const page = (n: number) => `# Page ${n}\n\n${Array.from({ length: 200 }, (_, i) => `w${((n + 1) * 7919 * (i + 1)) % 20011}`).join(' ')}\n`;
	const at = await place(Object.fromEntries(Array.from({ length: many }, (_, i) => [`Work/out/${i}.md`, page(i)])));
	const { fs, store } = at.agent;
	let [written, read] = [0, 0];
	const [set, readText] = [store.set.bind(store), fs.readText.bind(fs)];
	store.set = (key, value) => ((written += JSON.stringify(value)?.length ?? 0), set(key, value));
	fs.readText = (path) => (read++, readText(path));
	await does(at, (sh) => {
		for (let i = 0; i < many; i++) {
			sh.rm(`Work/out/${i}.md`);
			sh.write(`Work/new/${i}.md`, page(1000 + i));
		}
	});
	await at.agent.engine.flush({ allowDeletes: true });
	expect(Object.keys(await ids(at.laptop)).filter((path) => path.startsWith('Work/new/'))).toHaveLength(many);
	expect((await at.agent.engine.flush()).waiting.filter((f) => f.path.startsWith('Work/new/'))).toEqual([]);
	const size = 2 * many * page(1).length;
	expect(written).toBeLessThan(size * 10);
	expect(read).toBeLessThan(many * 20);
}, 60_000);

withBoth('parts of a file that went up a moment before it was deleted come out of the vault again, and wait', async () => {
	const at = await place({ 'Work/letter.md': LETTER });
	const before = await ids(at.laptop);
	const lines = LETTER.replace(PRIVATE, '').split('\n');
	await does(at, (sh) => {
		sh.write('Work/1.md', lines.slice(0, 3).join('\n'));
		sh.write('Work/2.md', lines.slice(4).join('\n'));
		sh.write('Work/3.md', 'Bread, cheese and two lamps for the hall.\n');
	});
	expect(await flushed(at)).toEqual(CLEAN);
	expect(Object.keys(await ids(at.laptop))).toEqual(expect.arrayContaining(['Work/1.md', 'Work/2.md', 'Work/3.md']));
	await does(at, (sh) => sh.rm('Work/letter.md'));
	if (isToday) return isHeldThere(at, before, ['Work/1.md', 'Work/2.md', 'Work/3.md'], ['Work/letter.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/1.md', 'Work/2.md'] });
	expect(await ids(at.laptop)).toEqual({ ...before, 'Work/3.md': expect.any(String) });
	expect(await leaked(at)).toBe(false);
}, 30_000);

/** Ways in which a file missing here comes down again before the program has looked, or once it had. */
const COMES_BACK: Record<string, (at: Place, act: (sh: Shell) => Promise<void>, change: () => Promise<void>) => Promise<void>> = {
	'as its owner writes to it while the program is off': (at, act, change) => restarts(at, async (sh) => (await act(sh), await change())),
	'as its owner writes to it just then': async (at, act, change) => {
		await act(shell(at));
		await change();
		await until(() => at.agent.fs.files.has('Work/letter.md') || !!at.agent.fs.text('Work/note.md')?.includes('garden'));
	},
	'as its owner writes to it later': async (at, act, change) => {
		await does(at, act);
		await at.agent.engine.flush();
		await change();
	},
	'as it’s asked for again': async (at, act, change) => {
		await act(shell(at));
		const end = at.agent.engine.wantBack(['Work']);
		await at.agent.engine.setDeviceMode('Work', 'keep');
		end();
		await change();
	}
};
for (const [how, comesBack] of Object.entries(COMES_BACK)) {
	const asked = how.includes('asked');
	const change = (at: Place) => async () => {
		await at.laptop.engine.syncNow();
		const path = at.laptop.fs.files.has('Work/note.md') ? 'Work/note.md' : 'Work/letter.md';
		at.laptop.fs.put(path, `${at.laptop.fs.text(path)}Water the garden.\n`);
		await at.laptop.engine.syncNow();
	};

	withBoth(`a file changed and moved here comes down again where it was, ${how}: the new one waits all the same`, async () => {
		const at = await place({ 'Work/letter.md': LETTER, 'Work/other.md': ZEBRA });
		const before = await ids(at.laptop);
		const act = async (sh: Shell) => (sh.add('Work/letter.md', 'one more line\n'), await sh.mv('Work/letter.md', 'Work/letter.txt'));
		if (isToday && how.endsWith('later')) {
			// (The old one is gone by then, as the vault has the new one.)
			await does(at, act);
			return isHeldThere(at, before, ['Work/letter.txt'], ['Work/letter.md']);
		}
		await comesBack(at, act, change(at));
		// (With a line more under another name it isn't known as that file: its own name had nothing any more, and has it again. Asked for, that's no news.)
		if (!how.endsWith('asked for again')) expect((await flushed(at)).refused).toEqual(['Work/letter.md']);
		if (isToday) {
			await isHeldThere(at, before, ['Work/letter.txt']);
			expect([at.agent.fs.text('Work/letter.md'), at.agent.fs.text('Work/letter.txt')]).toEqual([`${LETTER}Water the garden.\n`, `${LETTER}one more line\n`]);
			await restarts(at, async (sh) => (sh.add('Work/letter.md', 'and one more\n'), await sh.mv('Work/letter.md', 'Work/later.csv')));
			return isHeldThere(at, before, ['Work/later.csv', 'Work/letter.txt'], ['Work/letter.md']);
		}
		for (let i = 0; i < 3; i++) expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/letter.txt'] });
		expect(at.agent.fs.text('Work/letter.md')).toBe(`${LETTER}Water the garden.\n`);
		expect(at.agent.fs.text('Work/letter.txt')).toBe(`${LETTER}one more line\n`);
		expect((await at.agent.engine.flush()).waiting[0].why).toContain('into the one that is there');
		// So it does after a restart, and as the one that came back goes too, whatever it's called then.
		await restarts(at, async (sh) => (sh.add('Work/letter.md', 'and one more\n'), await sh.mv('Work/letter.md', 'Work/later.csv')));
		expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/later.csv', 'Work/letter.txt'] });
		expect(await leaked(at)).toBe(false);
		expect(await ids(at.laptop)).toEqual(before);
	}, 40_000);

	withBoth(`changed and moved to another name, ${asked ? 'it waits' : 'it stays that file, with both changes'}, ${how}`, async () => {
		const at = await place({ 'Work/letter.md': LETTER, 'Work/other.md': ZEBRA });
		const before = await ids(at.laptop);
		await comesBack(at, async (sh) => (sh.write('Work/letter.md', LETTER.replace('Tuesday', 'Friday')), await sh.mv('Work/letter.md', 'Work/note.md')), change(at));
		if (isToday && asked) return isHeldThere(at, before, ['Work/note.md']);
		const { 'Work/letter.md': letter, ...others } = before;
		expect(await flushed(at)).toEqual({ ...CLEAN, waiting: asked ? ['Work/note.md'] : [] });
		expect(await ids(at.laptop)).toEqual(asked ? before : { ...others, 'Work/note.md': letter });
		if (!asked) expect(await textOf(at.laptop, 'Work/note.md')).toBe(`${LETTER.replace('Tuesday', 'Friday')}Water the garden.\n`);
		expect(await leaked(at)).toBe(false);
	}, 40_000);
}

withBoth('a file that came down again with its owner’s change, and is deleted then, isn’t taken for the one made of what it was before', async () => {
	const at = await place({ 'Work/letter.md': LETTER });
	const before = await ids(at.laptop);
	const sh = shell(at);
	sh.add('Work/letter.md', 'one more line\n');
	await sh.mv('Work/letter.md', 'Work/note.md');
	const end = at.agent.engine.wantBack(['Work']);
	await at.agent.engine.setDeviceMode('Work', 'keep');
	end();
	at.laptop.fs.put('Work/letter.md', `${LETTER}Water the garden, and the roses behind the house.\n`);
	await at.laptop.engine.syncNow();
	await until(() => !!at.agent.fs.text('Work/letter.md')?.includes('garden'));
	await does(at, ({ rm }) => rm('Work/letter.md'));
	// (Deleted by whoever works there, it's under Recently deleted, with its owner's change.)
	if (isToday) return isHeldThere(at, before, ['Work/note.md'], ['Work/letter.md']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/note.md'] });
	expect(await ids(at.laptop)).toEqual(before);
	expect(await textOf(at.laptop, 'Work/letter.md')).toContain('garden');
	// The one it is now, moved with a change, is told from it.
	const back = at.agent.engine.wantBack(['Work']);
	await at.agent.engine.setDeviceMode('Work', 'keep');
	back();
	await does(at, async (to) => (to.add('Work/letter.md', 'the last line\n'), await to.mv('Work/letter.md', 'Work/later.md')));
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/note.md'] });
	const { 'Work/letter.md': letter, ...others } = before;
	expect(await ids(at.laptop)).toEqual({ ...others, 'Work/later.md': letter });
	expect(await leaked(at)).toBe(false);
}, 40_000);

withBoth('moved out of a folder that this machine then no longer keeps, a file is still that one, before anything looked too', async () => {
	const at = await place({ 'Work/Own/list.md': ZEBRA, 'Work/Own/plan.md': LETTER.replace(PRIVATE, '') });
	const before = await ids(at.laptop);
	const sh = shell(at);
	await sh.mv('Work/Own/list.md', 'Work/list.md');
	sh.add('Work/Own/plan.md', 'one more line\n');
	await sh.mv('Work/Own/plan.md', 'Work/plan.txt');
	await at.agent.engine.setDeviceMode('Work/Own', 'skip');
	if (isToday) return isHeldThere(at, before, ['Work/list.md', 'Work/plan.txt']);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/list.md', 'Work/plan.txt'] });
	expect(await leaked(at)).toBe(false);
	expect(await ids(at.laptop)).toEqual(before);
}, 30_000);

withBoth('a new file that holds a part of one that moved waits under the name it gets when the vault has another at its path', async () => {
	const at = await place({ 'Work/letter.md': LETTER });
	const before = await ids(at.laptop);
	const mine = 'Bread, cheese, two lamps for the hall, and a card for Ines, whose birthday is on the ninth. ';
	await does(at, async (sh) => {
		sh.write('Work/both.md', `${mine.repeat(3)}\n${LETTER.split('\n').slice(7).join('\n')}`);
		sh.add('Work/letter.md', 'one more line\n');
		await sh.mv('Work/letter.md', 'Work/moved.md');
	});
	if (isToday) {
		expect(await flushed(at)).toEqual(CLEAN);
		expect(await ids(at.laptop)).toMatchObject({ 'Work/moved.md': before['Work/letter.md'], 'Work/both.md': expect.any(String) });
		return isKeptThere(at, ['Work/both.md']);
	}
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/both.md'] });
	expect(Object.keys(await ids(at.laptop))).toContain('Work/moved.md');
	at.laptop.fs.put('Work/both.md', 'Hers.\n');
	await at.laptop.engine.syncNow();
	const { waiting } = await flushed(at);
	expect(waiting).toEqual([expect.stringContaining('Work/both (conflict')]);
	expect(at.agent.fs.text('Work/both.md')).toBe('Hers.\n');
	expect((await flushed(at)).waiting).toEqual(waiting);
}, 40_000);

for (const [how, instead] of [['', null], [', with another text in its place', 'Moved.\n']] as const)
	withBoth(`moved here${how} while the answer to its last change is on its way, which brings its owner’s, a note is still that one`, async () => {
		let meanwhile: (() => Promise<void>) | null = null;
		const at = await place({ 'Work/letter.md': LETTER, 'Work/list.md': ZEBRA }, undefined, {
			fetch: (async (url: string, init?: RequestInit) => {
				if (meanwhile && init?.method === 'POST' && /\/notes\//.test(url)) {
					const act = meanwhile;
					meanwhile = null;
					await act();
				}
				return fetch(url, init);
			}) as typeof fetch
		});
		const before = await ids(at.laptop);
		const sh = shell(at);
		meanwhile = async () => {
			at.laptop.fs.put('Work/letter.md', `${LETTER}Water the garden.\n`);
			await at.laptop.engine.syncNow();
			sh.add('Work/letter.md', 'and one more\n');
			await sh.mv('Work/letter.md', 'Work/note.md');
			if (instead) sh.write('Work/letter.md', instead);
		};
		await does(at, (sh) => sh.write('Work/letter.md', LETTER.replace('Tuesday', 'Friday')));
		expect(meanwhile).toBeNull();
		await at.agent.engine.syncNow();
		const { waiting } = await flushed(at);
		// (Which is looked at first, the move or the answer, isn't given: a move seen first is made, and nothing waits.)
		const after = await ids(at.laptop);
		const moved = !instead && after['Work/note.md'] === before['Work/letter.md'];
		const { 'Work/letter.md': letter, ...others } = before;
		if (isToday && !moved) {
			// (The two texts may clash: then there is a copy beside it.)
			const copies = Object.keys(after).filter((path) => path.includes('(conflict '));
			// (So does the letter, once the new text in its place took the line that made it Private: it stays as closed as it was.)
			return isHeldThere(at, before, ['Work/note.md', ...copies], [], instead ? ['Work/letter.md'] : []);
		}
		if (!moved) expect(waiting).toContain('Work/note.md');
		expect(after).toEqual(moved ? { ...others, 'Work/note.md': letter } : before);
		if (!instead) expect(await textOf(at.laptop, moved ? 'Work/note.md' : 'Work/letter.md')).toContain('garden');
		expect(await leaked(at)).toBe(false);
	}, 40_000);

withBoth('a file whose delete the vault refuses, as it changed there, is back here: a new one with its text waits all the same', async () => {
	let meanwhile: (() => Promise<void>) | null = null;
	const net = (async (url: string, init?: RequestInit) => {
		if (meanwhile && url.endsWith('/commit') && String(init?.body).includes('"delete"')) {
			const act = meanwhile;
			meanwhile = null;
			await act();
		}
		return fetch(url, init);
	}) as typeof fetch;
	const at = await place({ 'Work/letter.md': LETTER, 'Work/Own/list.csv': 'zebra,1\nhorse,2\ncow,3\n' }, undefined, { fetch: net });
	for (const [from, to, moved] of [
		['Work/letter.md', 'Work/letter.txt', 'Work/moved.md'],
		['Work/Own/list.csv', 'Work/list.txt', 'Work/Own/moved.csv']
	]) {
		const text = at.agent.fs.text(from)!;
		meanwhile = async () => {
			await at.laptop.fs.rename(from, moved);
			at.laptop.engine.fileRenamed(from, moved);
			await at.laptop.engine.idle();
			await at.laptop.engine.syncNow();
			at.agent.fs.put(to, `${text}one more line\n`);
		};
		await does(at, (sh) => sh.rm(from));
		await at.agent.engine.syncNow();
		expect(meanwhile).toBeNull();
		expect(at.agent.fs.text(moved)).toBe(text);
		if (isToday) expect([(await flushed(at)).waiting, Object.keys(await ids(at.laptop))]).toEqual([[], expect.arrayContaining([moved, to])]);
		else expect((await flushed(at)).waiting).toContain(to);
	}
	if (isToday) return isKeptThere(at, ['Work/letter.txt', 'Work/list.txt']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

withBoth('where two changes to one file clash, the copy that is made here waits, unless nothing can open by it', async () => {
	let said = false;
	const open = 'a list for the garden: seeds, soil, a spade\n';
	const at = await place({ 'Work/letter.md': 'the list\nwith the usual things on it\n', 'Work/list.md': open, 'Work/empty.md': '', 'Work/names.csv': 'horse,1\n', 'Work/cow.png': '\u0000PNG a cow' }, undefined, saying(() => said));
	const before = await ids(at.laptop);
	for (const path of ['Work/letter.md', 'Work/empty.md', 'Work/names.csv', 'Work/cow.png']) await at.laptop.engine.api.setPathSetting('file', before[path], 'hidden');
	await at.agent.engine.syncNow();
	const notes = new Set(['Work/letter.md', 'Work/list.md', 'Work/empty.md']);
	const write = ({ fs }: TestDevice, whose: string, path: string) => fs.put(path, path.endsWith('png') ? `\u0000PNG a cow ${whose}` : `${fs.text(path)}and ${whose}\n`);
	const { fs } = at.agent;
	const replace = fs.replaceText.bind(fs);
	// (A note only clashes written to in the moment before the program writes the owner's own change down.)
	fs.replaceText = (path, was, text) => {
		if (notes.delete(path)) write(at.agent, path.includes('list') ? 'mine' : 'the zebra', path);
		return replace(path, was, text);
	};
	for (const path of ['Work/names.csv', 'Work/cow.png']) write(at.agent, 'the zebra', path);
	for (const path of ['Work/names.csv', 'Work/cow.png', ...notes]) write(at.laptop, 'hers', path);
	await at.laptop.engine.syncNow();
	await until(() => !notes.size);
	await at.agent.engine.flush();
	const { waiting } = await at.agent.engine.flush();
	const copies = [...at.agent.fs.files.keys()].filter((path) => path.includes('(conflict ')).sort();
	expect(copies).toHaveLength(5);
	if (isToday) return isHeldThere(at, before, copies);
	expect(waiting.map((f) => f.path)).toEqual(copies);
	expect(waiting.find((f) => f.path.includes('letter'))!.why).toContain('It\'s a copy of "Work/letter.md"');
	for (const { why } of waiting) expect(why).not.toMatch(/private|hidden|closed|not everyone|allowed/i);
	expect(await ids(at.laptop)).toEqual(before);
	// It waits on, moved, written to and after a restart. Its text put into the file it's from, and deleted, nothing waits.
	const [copy] = waiting.map((f) => f.path).filter((path) => path.includes('letter'));
	await restarts(at);
	await does(at, (sh) => sh.mv(copy, 'Work/mine.md'));
	expect((await flushed(at)).waiting).toContain('Work/mine.md');
	await does(at, (sh) => sh.write('Work/mine.md', 'something else altogether\n'));
	expect((await flushed(at)).waiting).toContain('Work/mine.md');
	expect(await leaked(at)).toBe(false);
	await does(at, (sh) => sh.rm('Work/mine.md'));
	const others = copies.filter((path) => path !== copy);
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: others });
	said = true;
	expect(await flushed(at)).toEqual(CLEAN);
	expect(Object.keys(await ids(at.laptop)).filter((path) => !(path in before))).toEqual(others);
}, 40_000);

withBoth('what can’t be compared with a missing file of its kind waits: unreadable, too long, or no text', async () => {
	const at = await place({ 'Work/letter.md': LETTER, 'Work/Own/cow.png': '\u0000PNG a cow' });
	const { fs } = at.agent;
	const before = await ids(at.laptop);
	const read = fs.readText.bind(fs);
	fs.readText = (path) => (path === 'Work/locked.md' ? Promise.reject(new Error('EBUSY: resource busy or locked')) : read(path));
	await does(at, (sh) => {
		sh.rm('Work/letter.md');
		sh.rm('Work/Own/cow.png');
		sh.write('Work/locked.md', LETTER);
		sh.write('Work/long.txt', `${LETTER}${'something of my own. '.repeat(30_000)}`);
		sh.write('Work/horse.png', '\u0000PNG another one');
		// Of another kind than either, or a text like neither.
		sh.write('Work/horse.jpg', '\u0000JPG another one');
		sh.write('Work/notes.md', '# Notes\n\nNothing about any of that here.\n');
	});
	if (isToday) {
		// (What can't be read can't be sent either.)
		await at.agent.engine.flush({ waitMs: 0 });
		// Read at last, it's that letter.
		fs.readText = read;
		expect(await flushed(at)).toEqual(CLEAN);
		const { 'Work/letter.md': letter, 'Work/Own/cow.png': _, ...others } = before;
		const made = ['Work/horse.jpg', 'Work/horse.png', 'Work/long.txt', 'Work/notes.md'];
		expect(await ids(at.laptop)).toEqual({ ...others, 'Work/locked.md': letter, ...Object.fromEntries(made.map((path) => [path, expect.any(String)])) });
		return isKeptThere(at, made);
	}
	expect(await flushed(at)).toEqual({ ...CLEAN, waiting: ['Work/horse.png', 'Work/locked.md', 'Work/long.txt'] });
	expect(Object.keys(await ids(at.laptop))).toEqual(expect.arrayContaining(['Work/horse.jpg', 'Work/notes.md']));
	// Read at last, it's that letter, which is deleted by then.
	fs.readText = read;
	expect((await flushed(at)).waiting).toEqual(['Work/horse.png', 'Work/locked.md', 'Work/long.txt']);
	await does(at, (sh) => sh.write('Work/locked.md', '# Mine\n\nNothing of it is left in here.\n'));
	expect((await flushed(at)).waiting).toEqual(['Work/horse.png', 'Work/long.txt']);
	expect(await leaked(at)).toBe(false);
}, 30_000);

withBoth('in a folder kept exactly the texts are compared too, though this machine keeps none of them', async () => {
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

withBoth('a copy made while the original is there, and stays, goes up like any new file', async () => {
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
