import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { Outgoing } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { offline, online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A delete on an agent's machine that waits, as the missing file may be a new one that isn't in the vault yet. It waits for no file
 * that has nothing to do with it, never for long where the two can't be compared, and `flush` says so: in a workspace with a folder
 * that a rule keeps from a guest.
 */
let world: World;
afterEach(() => world.stop());

const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
const NOTES = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Work/${i}.md`, `note ${i} about something of its own\n`]));
const LETTER = '# The letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n';
/** Longer than any text that is compared. */
const LOG = '12:00:01 GET /index.html 200 in 3 ms\n'.repeat(20_000);

interface Place {
	ada: TestDevice;
	agent: AgentDevice;
	/** So much later, for what went missing here. */
	later(ms: number): void;
	/** The next command, without a program in the background: a program of its own. */
	again(): Promise<void>;
}

async function place(outgoing: (path: string) => Outgoing = () => 'send'): Promise<Place> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await ada.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Work/Quiet")', who: [guest.info.personId], level: 'hidden' }]);
	for (const [path, text] of Object.entries({ ...NOTES, 'Work/Quiet/letter.md': LETTER, 'Work/old.png': '\u0000PNG old', 'Work/clip.mp4': '\u0000MP4 a clip' })) ada.fs.put(path, text);
	await world.settle(2);
	const made = await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]);
	const agent = { deleteBrake, outgoing: async (path: string) => outgoing(path) };
	let on = 0;
	const clock = (d: AgentDevice) => {
		(d.engine as unknown as { gone: { ports: { now(): number } } }).gone.ports.now = () => Date.now() + on;
		return d;
	};
	const at: Place = {
		ada,
		agent: clock(await joinAgent(world, made, ['Work'], { agent })),
		later: (ms) => void (on += ms),
		async again() {
			await offline(at.agent);
			at.agent = clock(await joinAgent(world, made, ['Work'], { fs: at.agent.fs, store: at.agent.store, agent: { ...agent, formerDevice: at.agent.info.deviceId } as JoinOptions['agent'] }));
		}
	};
	await at.agent.engine.syncNow();
	return at;
}
const inVault = async ({ ada }: Place) => new Set((await ada.engine.api.snapshot()).files.map((f) => f.path));
const flush = ({ agent }: Place) => agent.engine.flush({ waitMs: 0 });
const NEVER: Outgoing = { refuse: 'It is 300 MB, over the 100 MB this machine sends.' };

test('a file that this machine never sends holds back no delete, also where each command is a program of its own', async () => {
	const at = await place((path) => (path === 'Work/film.mp4' ? NEVER : 'send'));
	at.agent.fs.put('Work/film.mp4', '\u0000MP4 a film');
	at.agent.fs.files.delete('Work/clip.mp4');
	expect(await flush(at)).toMatchObject({ waiting: [], refused: [{ path: 'Work/film.mp4' }] });
	expect(await inVault(at)).not.toContain('Work/clip.mp4');
	await at.again();
	at.agent.fs.files.delete('Work/old.png');
	at.agent.fs.put('Work/film.mp4', '\u0000MP4 a longer film');
	expect(await flush(at)).toMatchObject({ waiting: [], refused: [{ path: 'Work/film.mp4' }] });
	expect(await inVault(at)).not.toContain('Work/old.png');
}, 40_000);

test('a long text that is still being written holds back no delete, of notes or of pictures', async () => {
	const at = await place((path) => (path === 'Work/server.log' ? 'wait' : 'send'));
	at.agent.fs.put('Work/server.log', LOG);
	for (const path of ['Work/1.md', 'Work/2.md', 'Work/old.png']) at.agent.fs.files.delete(path);
	expect((await flush(at)).waiting).toEqual([{ path: 'Work/server.log', why: 'Something is still writing to it.' }]);
	const there = await inVault(at);
	expect(['Work/1.md', 'Work/2.md', 'Work/old.png'].filter((path) => there.has(path))).toEqual([]);
}, 40_000);

test('a picture that was there before another one went holds back no delete', async () => {
	const at = await place((path) => (path === 'Work/new.png' ? 'wait' : 'send'));
	at.agent.fs.put('Work/new.png', '\u0000PNG quite another');
	await flush(at);
	at.agent.fs.files.delete('Work/old.png');
	expect((await flush(at)).waiting.map((f) => f.path)).toEqual(['Work/new.png']);
	expect(await inVault(at)).not.toContain('Work/old.png');
}, 40_000);

for (const own of [false, true])
	test(`a picture made as another one went keeps that in the vault for a few minutes, and flush says so${own ? ', also where each command is a program of its own' : ''}`, async () => {
		const at = await place();
		const next = () => (own ? at.again() : undefined);
		await next();
		at.agent.fs.files.delete('Work/old.png');
		at.agent.fs.put('Work/new.png', '\u0000PNG quite another');
		const says = await flush(at);
		expect([says.done, says.waiting]).toEqual([false, [{ path: 'Work/new.png', why: expect.stringContaining('Until then the vault keeps "Work/old.png", for a few minutes at most.') }]]);
		at.later(60_000);
		await next();
		await flush(at);
		expect(await inVault(at)).toContain('Work/old.png');
		at.later(61_000);
		await next();
		const after = await flush(at);
		expect(after.waiting).toEqual([{ path: 'Work/new.png', why: expect.not.stringContaining('the vault keeps') }]);
		expect(await inVault(at)).not.toContain('Work/old.png');
		// The new one still waits until somebody says that it's meant.
		expect(await inVault(at)).not.toContain('Work/new.png');
	}, 40_000);

test('a new picture that can’t be read just now holds up nothing but the one it may be', async () => {
	const at = await place((path) => {
		if (path === 'Work/new.png') throw new Error('It is locked.');
		return 'send';
	});
	for (const path of ['Work/1.md', 'Work/old.png']) at.agent.fs.files.delete(path);
	at.agent.fs.put('Work/new.png', '\u0000PNG quite another');
	at.agent.fs.put('Work/more.md', 'something new\n');
	const says = await flush(at);
	expect([says.stopped, says.waiting]).toEqual([null, [{ path: 'Work/new.png', why: 'It is locked.' }, { path: 'Work/old.png', why: expect.stringContaining('the vault keeps it for now') }]]);
	const there = await inVault(at);
	expect(['Work/1.md', 'Work/more.md', 'Work/old.png'].map((path) => there.has(path))).toEqual([false, true, true]);
}, 40_000);

test('a delete that waits for a new file that is refused, or still being written, is told of by itself', async () => {
	let answer: Outgoing = { refuse: 'It holds a password.' };
	const at = await place((path) => (path === 'Work/letter.txt' ? answer : 'send'));
	at.agent.fs.files.delete('Work/Quiet/letter.md');
	at.agent.fs.put('Work/letter.txt', `${LETTER}One line more.\n`);
	const kept = { path: 'Work/Quiet/letter.md', why: `It's missing here, and the vault keeps it for now: it may be "Work/letter.txt", which isn't there yet.` };
	expect(await flush(at)).toMatchObject({ waiting: [kept], refused: [{ path: 'Work/letter.txt', why: 'It holds a password.' }] });
	answer = 'wait';
	expect((await flush(at)).waiting).toEqual([{ path: 'Work/letter.txt', why: 'Something is still writing to it.' }, kept]);
	answer = 'send';
	expect((await flush(at)).waiting).toEqual([{ path: 'Work/letter.txt', why: expect.stringMatching(/Until then the vault keeps "Work\/Quiet\/letter\.md"\.$/) }]);
	expect(await inVault(at)).toContain('Work/Quiet/letter.md');
}, 40_000);
