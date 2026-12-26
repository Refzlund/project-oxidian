import { afterEach, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { joinAgent, makeAgent, olderServer, sentTo, type AgentDevice } from './agent-harness';
import { textHash } from '../src/core/text-hash';
import { offline, online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A file changed and renamed on an agent's machine, where it can't stay the same file: the vault has the old one until it has the new
 * one. Where the server keeps from others what the access makes, the new one goes up at once. Elsewhere it does when everybody who would
 * get it has the old one; if not, it waits, and so does the delete of the old one.
 */
let world: World;
afterEach(() => world.stop());

const LETTER = '# The zebra letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n\nAnna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n';
const PLAN = '# Garden\n\nBeans along the wall, then the two apple trees, and a bench where the evening sun comes in over the hedge.\n\nThe shed is painted in spring, and the gate gets a new hinge before the first frost.\n';
const LONG = 40_000;

interface Place {
	ada: TestDevice;
	guest: TestDevice;
	agent: AgentDevice;
	/** The program ends and starts again. */
	restart(): Promise<void>;
}

/** The machine's own time runs on. */
let later = 0;
const clock = { now: () => Date.now() + later, after: (ms: number, run: () => void) => ((timer) => () => clearTimeout(timer))(setTimeout(run, ms)) };

/** @param quiet - a rule keeps the guest from `Work/Quiet`; `Mine` is Private as a whole */
async function place({ includePrivate = false, folders = ['Work'], fetch: net, files = {}, outgoing }: { includePrivate?: boolean; folders?: string[]; fetch?: typeof fetch; files?: Record<string, string>; outgoing?: NonNullable<JoinOptions['agent']>['outgoing'] } = {}): Promise<Place> {
	world = new World();
	later = 0;
	const ada = await world.setup('Ada');
	await online(ada);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await ada.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Work/Quiet")', who: [guest.info.personId], level: 'hidden' }]);
	await ada.engine.api.setPathSetting('folder', 'Mine', 'hidden');
	const all = { 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', 'Work/plan.md': PLAN, 'Work/cow.png': '\u0000PNG a cow', 'Work/Quiet/letter.md': LETTER, 'Work/Quiet/horse.png': '\u0000PNG a zebra', 'Mine/diary.md': 'diary words\n', ...files };
	for (const [path, text] of Object.entries(all)) ada.fs.put(path, text);
	await world.settle(2);
	const made = await makeAgent(ada, 'Claude', folders.map((path): AgentFolder => ({ path, level: 'edit' })), { includePrivate });
	const how = { outgoing, deleteBrake: { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax } };
	const agent = await joinAgent(world, made, folders, { fetch: net, clock, agent: how });
	await agent.engine.syncNow();
	const at: Place = {
		ada,
		guest,
		agent,
		restart: async () => {
			const { fs, store, info } = at.agent;
			await offline(at.agent);
			at.agent = await joinAgent(world, made, folders, { fetch: net, clock, fs, store, agent: { ...how, formerDevice: info.deviceId } as JoinOptions['agent'] });
			await at.agent.engine.idle();
		}
	};
	return at;
}

/** Something is done on the agent's machine between two looks of the program, which then tells the engine what it told apart. */
async function does({ agent }: Place, act: (fs: AgentDevice['fs']) => unknown): Promise<void> {
	const look = (): Look => ({ files: new Map([...agent.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, f], ino) => [path, { path, size: f.bytes.length, mtime: f.mtime, ino }])), folders: new Map() });
	const before = look();
	await act(agent.fs);
	const { changed, deleted } = changesBetween(before, look());
	for (const path of deleted) agent.engine.fileDeleted(path);
	for (const path of changed) agent.engine.fileChanged(path);
	await agent.engine.idle();
}
/** `echo … >> from && mv from to`. */
const changedAndMoved = (from: string, to: string) => (fs: AgentDevice['fs']) => {
	fs.put(to, `${fs.text(from)}One line more.\n`);
	fs.files.delete(from);
};
const vault = async ({ ada }: Place) => (await ada.engine.api.snapshot()).files.map((f) => f.path).filter((path) => !/\/(one|two|three)\.md$/.test(path)).sort();
const flush = async ({ agent }: Place, allowNew: string[] = []) => (await agent.engine.flush({ waitMs: 0, allowNew })).waiting;
const held = async ({ ada }: Place) => (await ada.engine.api.heldFiles()).map((f) => f.path).sort();
/** Whether the guest ever got any of what is closed to them. */
async function leaked({ guest }: Place): Promise<boolean> {
	world.server.advance(31_000);
	await world.settle(3);
	return /zebra|diary/.test(sentTo(world, guest));
}
const ALL = ['Mine/diary.md', 'Work/Quiet/horse.png', 'Work/Quiet/letter.md', 'Work/cow.png', 'Work/plan.md'];
const instead = (was: string, is: string) => ALL.map((path) => (path === was ? is : path)).sort();

// ── An access with its person's Private files ──

for (const [from, to] of [['Work/plan.md', 'Work/plan.txt'], ['Work/Quiet/letter.md', 'Work/letter.txt'], ['Mine/diary.md', 'Work/diary.txt'], ['Mine/diary.md', 'Mine/diary.txt']])
	test(`with Private files, ${from} changed and renamed to ${to} is in the vault under its new name, and waits for its person where others would get it`, async () => {
		const at = await place({ includePrivate: true, folders: ['Work', 'Mine'] });
		await does(at, changedAndMoved(from, to));
		expect(await flush(at)).toEqual([]);
		expect(await vault(at)).toEqual(instead(from, to));
		expect(await held(at)).toEqual(to.startsWith('Mine/') ? [] : [to]);
		expect(await leaked(at)).toBe(false);
	}, LONG);

test('with Private files, a picture drawn anew under another name goes up too, and so does a file written after the old one went', async () => {
	const at = await place({ includePrivate: true, folders: ['Work', 'Mine'] });
	await does(at, (fs) => (fs.files.delete('Work/Quiet/horse.png'), fs.put('Work/pony.png', '\u0000PNG a zebra, smaller')));
	await does(at, (fs) => fs.files.delete('Work/Quiet/letter.md'));
	await at.agent.engine.syncNow();
	expect(await vault(at)).not.toContain('Work/Quiet/letter.md');
	await does(at, (fs) => fs.put('Work/again.md', LETTER.replace('Tuesday', 'Friday')));
	expect(await flush(at)).toEqual([]);
	expect(await vault(at)).toEqual(['Mine/diary.md', 'Work/again.md', 'Work/cow.png', 'Work/plan.md', 'Work/pony.png']);
	expect(await held(at)).toEqual(['Work/again.md', 'Work/pony.png']);
	expect(await leaked(at)).toBe(false);
}, LONG);

test('with Private files, an open file put together with a part of a closed one isn’t taken for the open one: it’s a new one, and waits', async () => {
	const at = await place({ includePrivate: true, folders: ['Work', 'Mine'] });
	await does(at, (fs) => {
		fs.put('Work/both.md', `${PLAN}\n${LETTER.split('\n').slice(4).join('\n')}and the zebra\n`);
		for (const path of ['Work/plan.md', 'Work/Quiet/letter.md']) fs.files.delete(path);
	});
	expect(await flush(at)).toEqual([]);
	expect(await vault(at)).toEqual(['Mine/diary.md', 'Work/Quiet/horse.png', 'Work/both.md', 'Work/cow.png']);
	expect(await held(at)).toEqual(['Work/both.md']);
	expect(await leaked(at)).toBe(false);
}, LONG);

for (const [from, to] of [['Work/Quiet/letter.md', 'Work/letter.txt'], ['Work/Quiet/horse.png', 'Work/pony.png']])
	test(`with Private files and an older server, ${to} waits as before, and ${from} stays in the vault until that is settled`, async () => {
		const at = await place({ includePrivate: true, folders: ['Work', 'Mine'], fetch: olderServer() });
		await does(at, changedAndMoved(from, to));
		for (let i = 0; i < 2; i++) {
			const waiting = await flush(at);
			expect(waiting.map((f) => f.path)).toEqual([to]);
			expect(waiting[0].why).toContain(`The vault keeps "${from}" until you settle it: \`oxidian flush --allow-new "${to}"\``);
			expect(await vault(at)).toEqual(ALL);
		}
		expect((await at.agent.engine.unsent()).missing).toEqual([from]);
		expect(await flush(at, [to])).toEqual([]);
		expect(await vault(at)).toEqual(instead(from, to));
		expect(await leaked(at)).toBe(false);
	}, LONG);

const ids = async ({ ada }: Place) => Object.fromEntries((await ada.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));

for (const includePrivate of [true, false])
	test(`written under a new name first, and the old one deleted a moment later, a file is still that one, ${includePrivate ? 'with' : 'without'} Private files`, async () => {
		const at = await place({ includePrivate, folders: ['Work', 'Mine'], files: { 'Work/data.csv': 'name,age\nanna,41\nbo,39\ncarl,12\n' } });
		const { 'Work/plan.md': plan, 'Work/data.csv': data } = await ids(at);
		await does(at, (fs) => (fs.put('Work/plan v2.md', `${PLAN}One line more.\n`), fs.put('Work/Sub/data.csv', fs.text('Work/data.csv')!)));
		await at.agent.engine.syncNow();
		expect(await vault(at)).toContain('Work/plan v2.md');
		await does(at, (fs) => ['Work/plan.md', 'Work/data.csv'].forEach((path) => fs.files.delete(path)));
		expect(await flush(at)).toEqual([]);
		expect(await ids(at)).toMatchObject({ 'Work/plan v2.md': plan, 'Work/Sub/data.csv': data });
		expect(await held(at)).toEqual([]);
		expect(await leaked(at)).toBe(false);
		// Everybody else has it under its new name, with what is new in it.
		expect([at.guest.fs.text('Work/plan v2.md'), at.guest.fs.files.has('Work/plan.md')]).toEqual([`${PLAN}One line more.\n`, false]);
	}, LONG);

for (const [how, then] of Object.entries<(at: Place) => Promise<unknown>>({ 'at once': async () => {}, 'long after': async () => (later += 60 * 60_000), 'long after, and after a restart': async (at) => ((later += 60 * 60_000), await at.restart()) }))
	test(`changed and moved while many files are missing, one is still that file when the deletes are allowed ${how}`, async () => {
		const many = Array.from({ length: 8 }, (_, i) => `Work/old/${i}.md`);
		const at = await place({ includePrivate: true, folders: ['Work', 'Mine'], files: Object.fromEntries(many.map((path, i) => [path, `number ${i}, and nothing else is in it\n`])) });
		const { 'Work/plan.md': plan } = await ids(at);
		await does(at, (fs) => (changedAndMoved('Work/plan.md', 'Work/later.md')(fs), many.forEach((path) => fs.files.delete(path))));
		expect((await at.agent.engine.flush({ waitMs: 0 })).stopped).toBe('delete-brake');
		// Named alone it isn't deleted either, as the new one is it.
		expect((await at.agent.engine.flush({ waitMs: 0, allowDelete: ['Work/plan.md'] })).stopped).toBe('delete-brake');
		expect(await ids(at)).toMatchObject({ 'Work/plan.md': plan, 'Work/old/0.md': expect.any(String) });
		await then(at);
		await at.agent.engine.syncNow();
		expect((await at.agent.engine.flush({ waitMs: 0, allowDeletes: true })).done).toBe(true);
		expect((await ids(at))['Work/later.md']).toBe(plan);
		expect(await vault(at)).not.toContain('Work/plan.md');
		expect(await leaked(at)).toBe(false);
		expect(at.guest.fs.text('Work/later.md')).toBe(`${PLAN}One line more.\n`);
	}, LONG);

for (const includePrivate of [true, false])
	test(`a deleted picture doesn’t stay for a file that is never sent and can’t be compared with it, ${includePrivate ? 'with' : 'without'} Private files`, async () => {
		const at = await place({ includePrivate, folders: ['Work', 'Mine'], outgoing: async (path) => (path.includes('keys') ? { refuse: 'It holds a login.' } : 'send') });
		await does(at, (fs) => (fs.put('Work/keys.png', '\u0000PNG another'), fs.files.delete('Work/cow.png')));
		const { waiting, refused } = await at.agent.engine.flush({ waitMs: 0 });
		expect([waiting, refused.map((f) => f.path)]).toEqual([[], ['Work/keys.png']]);
		expect(await vault(at)).toEqual(ALL.filter((path) => path !== 'Work/cow.png'));
	}, LONG);

test('a question that got no answer is asked again at the next look; the server’s own word is kept', async () => {
	let [fails, asked] = [1, 0];
	const net = ((url: string, init?: RequestInit) => {
		if (!url.endsWith('/files/new')) return fetch(url, init);
		if (String(init?.body).includes('Work/letter.txt')) asked++;
		return fails-- > 0 ? Promise.reject(new Error('network')) : fetch(url, init);
	}) as typeof fetch;
	const at = await place({ fetch: net });
	await does(at, changedAndMoved('Work/plan.md', 'Work/plan.txt'));
	for (let i = 0; i < 3; i++) await at.agent.engine.syncNow();
	expect(await vault(at)).toEqual(instead('Work/plan.md', 'Work/plan.txt'));

	await does(at, changedAndMoved('Work/Quiet/letter.md', 'Work/letter.txt'));
	await at.agent.engine.syncNow();
	const before = asked;
	for (let i = 0; i < 3; i++) await at.agent.engine.syncNow();
	expect([before > 0, asked]).toEqual([true, before]);
	expect((await flush(at)).map((f) => f.path)).toEqual(['Work/letter.txt']);
	expect(await leaked(at)).toBe(false);
}, LONG);

// ── An access without them ──

for (const [from, to] of [['Work/plan.md', 'Work/plan.txt'], ['Work/plan.md', 'Work/Quiet/plan.txt'], ['Work/Quiet/letter.md', 'Work/Quiet/Old/letter.txt'], ['Work/cow.png', 'Work/calf.png']])
	test(`without Private files, ${from} changed and renamed to ${to} goes up at once: whoever gets the new one has the old one`, async () => {
		const at = await place();
		expect(at.agent.engine.api.oneAudience).toBe(false);
		await does(at, changedAndMoved(from, to));
		expect(await flush(at)).toEqual([]);
		expect(await vault(at)).toEqual(instead(from, to));
		expect(await leaked(at)).toBe(false);
	}, LONG);

for (const [from, to] of [['Work/Quiet/letter.md', 'Work/letter.txt'], ['Work/Quiet/horse.png', 'Work/pony.png']])
	test(`without Private files, ${from} changed and renamed to ${to} waits, as somebody would get it who hasn’t the old one, which stays in the vault`, async () => {
		const at = await place();
		await does(at, changedAndMoved(from, to));
		for (let i = 0; i < 2; i++) {
			const [{ path, why }] = await flush(at);
			expect(path).toBe(to);
			expect(why).toContain(`The vault keeps "${from}" until you settle it: \`oxidian flush --allow-new "${to}"\``);
			// Who may see that file is its owner's to know.
			expect(why).not.toMatch(/private|hidden|closed|not everyone|allowed/i);
			expect(await vault(at)).toEqual(ALL);
		}
		expect(await leaked(at)).toBe(false);
		// Thrown away, nothing waits for it any more: the old one was deleted here.
		await does(at, (fs) => fs.files.delete(to));
		expect(await flush(at)).toEqual([]);
		expect(await vault(at)).toEqual(ALL.filter((path) => path !== from));
	}, LONG);

test('without Private files, what was deleted first is judged by who had it then', async () => {
	const at = await place();
	await does(at, (fs) => ['Work/plan.md', 'Work/Quiet/letter.md'].forEach((path) => fs.files.delete(path)));
	await at.agent.engine.syncNow();
	expect(await vault(at)).toEqual(ALL.filter((path) => !/plan|letter/.test(path)));
	await does(at, (fs) => {
		fs.put('Work/garden.txt', `${PLAN}One line more.\n`);
		fs.put('Work/letter.txt', `${LETTER}One line more.\n`);
		fs.put('Work/Quiet/letter.txt', `${LETTER}One line more.\n`);
	});
	const waiting = await flush(at);
	expect(waiting.map((f) => f.path)).toEqual(['Work/letter.txt']);
	// (It's deleted there already.)
	expect(waiting[0].why).not.toContain('The vault keeps');
	expect(await vault(at)).toEqual(['Mine/diary.md', 'Work/Quiet/horse.png', 'Work/Quiet/letter.txt', 'Work/cow.png', 'Work/garden.txt']);
	expect(await leaked(at)).toBe(false);
}, LONG);

test('without Private files, a file that is open by now says nothing of what it held before', async () => {
	const at = await place();
	await at.agent.engine.stop();
	at.agent.fs.put('Work/letter.txt', `${LETTER}One line more.\n`);
	at.agent.fs.files.delete('Work/Quiet/letter.md');
	at.ada.fs.put('Work/Quiet/letter.md', '# A letter\n\nNothing of it is left in here.\n');
	await at.ada.engine.syncNow();
	await at.ada.engine.api.setRules([]);
	world.server.advance(31_000);
	await world.settle(2);
	expect(at.guest.fs.text('Work/Quiet/letter.md')).toContain('Nothing of it is left');
	const { fileId } = (await at.ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/Quiet/letter.md')!;
	const shows = (text: string) => at.agent.engine.api.newFile('Work/letter.txt', [{ fileId, hash: textHash(text) }]);
	expect([await shows(LETTER), await shows('# A letter\n\nNothing of it is left in here.\n')]).toEqual([[fileId], []]);
}, LONG);

// ── What the server says of one new file ──

/** Of some files, by their names, those that a new one at a path could show to somebody, by the server's word to an agent's machine. */
async function shows({ ada, agent }: Place, path: string, texts: Record<string, string>): Promise<string[]> {
	const { files } = await ada.engine.api.snapshot();
	const asked = Object.entries(texts).map(([at, text]) => ({ at, fileId: files.find((f) => f.path === at)!.fileId, hash: textHash(text) }));
	const said = await agent.engine.api.newFile(path, asked.map(({ fileId, hash }) => ({ fileId, hash })));
	return asked.filter(({ fileId }) => said.includes(fileId)).map(({ at }) => at);
}
const KNOWN = { 'Work/plan.md': PLAN, 'Work/Quiet/letter.md': LETTER };

test('a new file shows a missing one to whoever gets a file there and hasn’t that one, by the folder alone', async () => {
	const at = await place({ files: { 'Work/Tagged/a.md': 'words of a\n' } });
	const tagged = { ...KNOWN, 'Work/Tagged/a.md': 'words of a\n' };
	expect(await shows(at, 'Work/new.md', tagged)).toEqual(['Work/Quiet/letter.md']);
	expect(await shows(at, 'Work/Quiet/Deep/new.md', tagged)).toEqual([]);
	// One it may not have itself is never said to be anything else, wherever the new one is.
	expect(await shows(at, 'Work/Quiet/new.md', { 'Mine/diary.md': 'diary words\n' })).toEqual(['Mine/diary.md']);

	// A folder that is kept from somebody unless a file says something of itself: a new one may say it.
	await at.ada.engine.api.setRules([{ id: 'tag', filter: { and: ['file.inFolder("Work/Tagged")', '!file.hasTag("out")'] }, who: [at.guest.info.personId], level: 'hidden' }]);
	expect(await shows(at, 'Work/Tagged/new.md', { 'Work/Tagged/a.md': 'words of a\n' })).toEqual(['Work/Tagged/a.md']);
}, LONG);

test('two folders that are kept from somebody apart from each other stay two: either may be opened alone', async () => {
	const at = await place();
	const rule = (id: string, folder: string, who: 'everyone' | string[] = [at.guest.info.personId]) => ({ id, filter: `file.inFolder("${folder}")`, who, level: 'hidden' as const });
	const letter = { 'Work/Quiet/letter.md': LETTER };
	await at.ada.engine.api.setRules([rule('quiet', 'Work/Quiet'), rule('other', 'Work/Other')]);
	expect(await shows(at, 'Work/Other/new.md', letter)).toEqual(['Work/Quiet/letter.md']);
	await at.ada.engine.api.setPathSetting('folder', 'Work/Other', 'hidden');
	expect(await shows(at, 'Work/Other/new.md', letter)).toEqual(['Work/Quiet/letter.md']);
	expect(await shows(at, 'Work/Other/new.md', { 'Work/plan.md': PLAN })).toEqual([]);
	// One that is kept by all that keeps the other, and by more, opens no sooner than that.
	await at.ada.engine.api.setRules([rule('quiet', 'Work/Quiet'), rule('deep', 'Work/Quiet/Deep')]);
	expect(await shows(at, 'Work/Quiet/Deep/new.md', letter)).toEqual([]);
}, LONG);

test('a new file in a lane is judged by where it would go in the base, too', async () => {
	const at = await place();
	const { folder } = await at.agent.calls.openLane({ name: 'try', base: 'Work' });
	await at.ada.engine.api.setRules(['Work/Quiet', folder].map((path, i) => ({ id: `r${i}`, filter: { or: ['Work/Quiet', folder].map((one) => `file.inFolder("${one}")`) }, who: [at.guest.info.personId], level: 'hidden' as const })));
	const letter = { 'Work/Quiet/letter.md': LETTER };
	expect(await shows(at, `${folder}/new.md`, letter)).toEqual(['Work/Quiet/letter.md']);
	expect(await shows(at, `${folder}/Quiet/new.md`, letter)).toEqual([]);
	expect(await shows(at, `${folder}/new.md`, { 'Work/plan.md': PLAN })).toEqual([]);
}, LONG);

test('one that somebody else deleted isn’t to come back by a new file, wherever that is; one the agent deleted itself is judged by who had it', async () => {
	const at = await place();
	const { files } = await at.ada.engine.api.snapshot();
	const asked = Object.entries({ ...KNOWN, 'Work/one.md': 'one\n' }).map(([path, text]) => ({ path, fileId: files.find((f) => f.path === path)!.fileId, hash: textHash(text) }));
	const says = async (path: string) => {
		const shown = await at.agent.engine.api.newFile(path, asked.map(({ fileId, hash }) => ({ fileId, hash })));
		return asked.filter(({ fileId }) => shown.includes(fileId)).map((f) => f.path);
	};
	at.ada.fs.files.delete('Work/one.md');
	await at.ada.engine.syncNow();
	await does(at, (fs) => ['Work/plan.md', 'Work/Quiet/letter.md'].forEach((path) => fs.files.delete(path)));
	await at.agent.engine.syncNow();
	expect(await vault(at)).toEqual(['Mine/diary.md', 'Work/Quiet/horse.png', 'Work/cow.png']);
	expect([await says('Work/new.md'), await says('Work/Quiet/new.md')]).toEqual([['Work/Quiet/letter.md', 'Work/one.md'], ['Work/one.md']]);
}, LONG);

test('a file that its owner opened just now counts as one that somebody hasn’t got, until they have', async () => {
	const at = await place();
	await at.ada.engine.api.setRules([]);
	expect(await shows(at, 'Work/new.md', KNOWN)).toEqual(['Work/Quiet/letter.md']);
	world.server.advance(31_000);
	expect(await shows(at, 'Work/new.md', KNOWN)).toEqual([]);
}, LONG);

test('whoever is invited next counts, where a rule is for everyone', async () => {
	const at = await place();
	await at.ada.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Work/Quiet")', who: 'everyone', level: 'hidden' }]);
	await at.ada.engine.api.removePerson(at.guest.info.personId);
	expect(await shows(at, 'Work/new.md', KNOWN)).toEqual(['Work/Quiet/letter.md']);
	expect(await shows(at, 'Work/Quiet/new.md', KNOWN)).toEqual([]);
}, LONG);

test('that an access’s new files wait for its person is said once it was given a file that somebody can’t see, and as long as it may be given such', async () => {
	const at = await place({ includePrivate: true });
	expect(at.agent.engine.api.newWaits).toBe(true);
	const { agentId } = at.agent.session.agent;
	await new AgentApi(at.ada.engine.api).edit(agentId, { includePrivate: false });
	expect([(await at.agent.engine.api.snapshot()).newWaits, (await at.agent.engine.api.changes(0)).newWaits]).toEqual([undefined, undefined]);
	const open = await joinAgent(world, await makeAgent(at.ada, 'Open', [{ path: 'Open', level: 'edit' }], { includePrivate: true }), ['Open']);
	expect((await open.engine.api.snapshot()).newWaits).toBeUndefined();
	const plain = await joinAgent(world, await makeAgent(at.ada, 'Plain', [{ path: 'Work', level: 'edit' }]), ['Work']);
	expect((await plain.engine.api.snapshot()).newWaits).toBeUndefined();
}, LONG);

// ── A file that went up already ──

const PART = `${Array.from({ length: 12 }, (_, i) => `Page ${i} of what was found in the archive about roofs, slates and gutters in the year ${1800 + 7 * i}.`).join('\n')}\n${LETTER.split('\n').slice(4).join('\n')}`;
for (const [how, options, allowNew, stays] of [
	['a new file that nobody named', { fetch: olderServer() }, [], false],
	['one that was named as a new one', { fetch: olderServer() }, ['Work/part.md'], true],
	['one that waits for its person anyway', { includePrivate: true, folders: ['Work', 'Mine'] }, [], true]
] as const)
	test(`${how} ${stays ? 'stays in the vault' : 'comes out of the vault again, and waits,'} when something alike goes missing just after`, async () => {
		const at = await place({ ...options, folders: ['Work'] });
		await does(at, (fs) => fs.put('Work/part.md', PART));
		expect(await flush(at, [...allowNew])).toEqual([]);
		const { fileId } = (await at.ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/part.md')!;
		await does(at, (fs) => fs.files.delete('Work/Quiet/letter.md'));
		expect((await flush(at)).map((f) => f.path)).toEqual(stays ? [] : ['Work/part.md']);
		expect((await at.ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/part.md')?.fileId).toBe(stays ? fileId : undefined!);
		expect(await vault(at)).toEqual(stays ? ALL.map((path) => (path === 'Work/Quiet/letter.md' ? 'Work/part.md' : path)).sort() : ALL);
	}, LONG);

test('one whose missing original everybody has who got it stays in the vault too', async () => {
	const at = await place();
	await does(at, (fs) => fs.put('Work/part.txt', `${PLAN.split('\n').slice(4).join('\n')}And more of my own, a good deal more than what I took from there.\n`));
	expect(await flush(at)).toEqual([]);
	const { fileId } = (await at.ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/part.txt')!;
	await does(at, (fs) => fs.files.delete('Work/plan.md'));
	expect(await flush(at)).toEqual([]);
	expect((await at.ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/part.txt')?.fileId).toBe(fileId);
	expect(await vault(at)).toEqual(instead('Work/plan.md', 'Work/part.txt'));
}, LONG);
