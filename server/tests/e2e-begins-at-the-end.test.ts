import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { AgentApi, MemoryFs, MemoryStore, type SocketLike } from '@oxidian/sync-client';
import { LIMITS } from '@oxidian/protocol';
import type { Agents } from '../src/core/agents';
import type { Files } from '../src/core/files';
import { joinAgent, makeAgent, noteOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A new agent's machine with an empty folder begins at the end of the server's log, in place of reading all of it: it keeps nothing yet, and what it
 * keeps later comes by a list that is taken after that. In any doubt it reads the log from the start. What comes of it afterwards is the same: see
 * e2e-begins-at-the-end-alike.test.ts.
 */
setDefaultTimeout(30_000);
let world: World;
const { changesPage } = LIMITS;
afterEach(() => {
	Object.assign(LIMITS, { changesPage });
	return world.stop();
});

const FOLDERS = [{ path: 'Work', level: 'edit' as const }];
/** Sockets that never open: nothing is heard but by asking. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};
const never = { activeMs: 3_600_000, idleMs: 3_600_000 };

/** The questions about the log that a machine asks: `after n`, and `end` for its end alone. */
function counted(how: { older?: boolean; before?: (asked: string) => Promise<void> | void } = {}): { asked: string[]; fetch: typeof fetch } {
	const asked: string[] = [];
	const net = async (url: string, init?: RequestInit) => {
		const query = /\/changes\?(.*)$/.exec(url)?.[1];
		if (query !== undefined) {
			const words = new URLSearchParams(query);
			asked.push(words.has('end') ? 'end' : `after ${words.get('since')}`);
			await how.before?.(asked.at(-1)!);
		}
		// (A server from before this doesn't know the word.)
		return fetch(how.older ? url.replace(/&end=1|\?below=.*/, '') : url, init);
	};
	return { asked, fetch: net as typeof fetch };
}

/** A vault with a log of more than two pages, and a workspace on one folder of it. */
async function vault(notes = 2 * LIMITS.changesPage + 100): Promise<{ ada: TestDevice; made: MadeAgent; end: () => number }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const core = world.server.core(world.vault);
	const me = { vault: world.vault, person: ada.info.personId, device: ada.info.deviceId };
	for (let i = 0; i < notes; i += 200) core.commit(me, Array.from({ length: Math.min(200, notes - i) }, (_, k) => ({ op: 'note' as const, path: `${(i + k) % 100 ? 'Else' : 'Work'}/n${i + k}.md`, update: noteOf(`note ${i + k}\n`), mtime: 1 })));
	world.server.advance(120_000);
	const made = await makeAgent(ada, 'Claude', FOLDERS);
	return { ada, made, end: () => core.snapshot(me).head };
}

/** @param from - what an earlier start of it left */
async function join(made: MadeAgent, options: JoinOptions = {}, from?: { fs: MemoryFs; store: MemoryStore }, keep: string[] = []): Promise<AgentDevice> {
	const { fs, store } = from ?? { fs: options.fs ?? new MemoryFs(), store: new MemoryStore() };
	const agent = await joinAgent(world, made, keep, { socket: noSocket, ...options, fs, store, agent: { poll: never, joinedEmpty: async () => isBare(fs), ...options.agent } });
	await agent.engine.syncNow();
	return agent;
}
/** As the program looks: whether a folder holds nothing but what sync itself keeps there. */
const isBare = (fs: MemoryFs) => ![...fs.files.keys()].some((path) => !path.startsWith('.oxidian/'));
const placeOf = (d: TestDevice) => (d.store.data.get('position') as number | undefined) ?? null;
const below = (d: TestDevice, folder: string) => [...d.fs.files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort();
const keep = (d: TestDevice, ...paths: string[]) => d.engine.keepTogether(paths, async () => () => []);
/** Whether the log was read from the start, all of its pages. */
const whole = (asked: readonly string[]) => asked[0] === 'after 0' && new Set(asked).size > 2;

test('it asks where the log ends, once, and reads on from there', async () => {
	const { ada, made, end } = await vault();
	const { asked, fetch } = counted();
	const at = end();
	const agent = await join(made, { fetch });
	expect([asked[0], placeOf(agent)]).toEqual(['end', at]);

	// (A new note that is empty reaches others half a minute later.)
	ada.fs.put('Work/after.md', '');
	await ada.engine.syncNow();
	expect((await keep(agent, 'Work')).length).toBe(11);
	world.server.advance(31_000);
	await agent.engine.syncNow();
	expect(asked.filter((one) => one !== `after ${at}` && one !== `after ${end()}`)).toEqual(['end']);
	expect(below(agent, 'Work')).toEqual(['Work/after.md', ...Array.from({ length: 11 }, (_, i) => `Work/n${i * 100}.md`)].sort());
	expect(agent.engine.progress.incomplete).toMatchObject({ failed: 0, notTried: 0, pullFailed: null });
});

test('a server that doesn’t know the question answers with the first page, and the log is read as ever, without one request more', async () => {
	const { made, end } = await vault();
	const [asking, reading] = [counted({ older: true }), counted({ older: true })];
	const agent = await join(made, { fetch: asking.fetch });
	const other = await join(made, { fetch: reading.fetch, agent: { joinedEmpty: undefined } });
	expect(asking.asked).toEqual(['end', ...reading.asked.slice(1)]);
	expect(reading.asked.length).toBeGreaterThan(2);
	expect([placeOf(agent), placeOf(other)]).toEqual([end(), end()]);
	await Promise.all([keep(agent, 'Work'), keep(other, 'Work')]);
	expect(below(agent, 'Work').length).toBe(11);
	expect(agent.engine.progress.incomplete).toMatchObject({ failed: 0, notTried: 0, pullFailed: null });
});

test('the server answers it to an agent’s machine that has read nothing yet, and to nobody else', async () => {
	const { ada, made, end } = await vault();
	const agent = await join(made);
	const ask = async (d: TestDevice, query: string) => (await d.engine.api.call(`changes?${query}`)) as { entries: unknown[]; next: number; more: boolean; end?: true; oneAudience?: true; newWaits?: true };
	const [all, atEnd] = [await ask(agent, 'since=0&most=500'), await ask(agent, 'since=0&most=500&end=1')];
	expect(all.end).toBeUndefined();
	// What it says of who may see what is said there too.
	expect(atEnd).toEqual({ entries: [], next: end(), more: false, end: true, ...(all.oneAudience && { oneAudience: true }), ...(all.newWaits && { newWaits: true }) });
	expect(all.oneAudience).toBe(true);
	// Not where somebody is kept from one of the folders it writes in and sees the other.
	await online(await world.join(await ada.engine.api.invite('person'), 'Basia', 'laptop', 'Basia'));
	await ada.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Else")', who: 'everyone', level: 'hidden' }]);
	const both = await join(await makeAgent(ada, 'Both', [...FOLDERS, { path: 'Else', level: 'edit' }]));
	const kept = [await ask(both, 'since=0'), await ask(both, 'since=0&end=1')];
	expect(kept.map(({ oneAudience, newWaits }) => [oneAudience, newWaits])).toEqual([[undefined, undefined], [undefined, undefined]]);
	// One with Private files, once it was given a file that somebody can't see: what it makes waits from here on, as after reading all of it.
	await ada.engine.api.setPathSetting('folder', 'Work', 'hidden');
	const answers: Promise<unknown>[] = [];
	const heard = (async (url: string, init?: RequestInit) => {
		const answer = await fetch(url, init);
		if (url.includes('/changes?')) answers.push(answer.clone().json());
		return answer;
	}) as typeof fetch;
	await join(await makeAgent(ada, 'Reader', FOLDERS, { includePrivate: true }), { fetch: heard });
	expect(await answers[0]).toEqual({ entries: [], next: end(), more: false, end: true, oneAudience: true, newWaits: true });
	for (const query of ['since=3&most=500&end=1', 'since=0&most=500&end=0', 'since=0&most=500&end='])
		expect(await ask(agent, query)).toEqual(await ask(agent, query.replace(/&end=.*/, '')));
	const theirs = await ask(ada, 'since=0&most=500&end=1');
	expect([theirs.entries.length, theirs.more, theirs.end]).toEqual([500, true, undefined]);
	expect(theirs).toEqual(await ask(ada, 'since=0&most=500'));
});

// ── What the server looks for in its log first, for an access with Private files ──

/** Beside the vault of `vault()`: one with pages of a hundred lines, an access with Private files on both its folders, and how the server reads the log for it. */
async function readFor() {
	const { ada, end } = await vault(1100);
	Object.assign(LIMITS, { changesPage: 100 });
	const made = await makeAgent(ada, 'Reader', [...FOLDERS, { path: 'Else', level: 'edit' }], { includePrivate: true });
	const { files } = world.server.core(world.vault) as unknown as { files: Omit<Files, 'agents'> & { agents: Agents } };
	const readerOf = ({ agent: { agentId } }: MadeAgent) => files.agents.notEnded().find(({ agent }) => agent.agentId === agentId)!;
	const { agentMade } = files.sharing;
	/** From which lines on it's read while one question of a machine is answered, and whether that was all. */
	const ask = (machine: string, reader = readerOf(made)) => {
		const lines: number[] = [];
		const isDone = agentMade.readFor(reader.agent, machine, (line) => (lines.push(line), files.changes(reader, line)));
		return [...lines, isDone];
	};
	/** All that it asks until it's done, or far more often than it takes. */
	const asks = (machine: string) => {
		const all = [ask(machine)];
		while (!all.at(-1)!.at(-1) && all.length < 20) all.push(ask(machine));
		return all;
	};
	return { ada, made, end, files, agentMade, reader: readerOf(made), readerOf, ask, asks };
}
const ALL = [[0, 100, 200, false], [300, 400, 500, false], [600, 700, 800, false], [900, 1000, 1100, true]];

test('the server looks through all of its log for each of their machines, in portions', async () => {
	const { ada, made, files, agentMade, reader, ask, asks } = await readFor();
	const [one, two] = ['one', 'two'];
	expect([asks(one), asks(two)]).toEqual([ALL, ALL]);
	// Both at the same time as well. And for one that asks again after it was done.
	expect([one, one, two, one, two, one, two, one, two].map((machine) => ask(machine))).toEqual([ALL[0], ALL[1], ALL[0], ALL[2], ALL[1], ALL[3], ALL[2], ALL[0], ALL[3]]);

	// Its access may see others now: they aren't in what comes later, and each of its machines starts over.
	expect([ask(one), ask(two)]).toEqual([ALL[1], ALL[0]]);
	await new AgentApi(ada.engine.api).edit(made.agent.agentId, { folders: FOLDERS });
	expect([ask(one), ask(two), ask(one)]).toEqual([ALL[0], ALL[0], ALL[1]]);
	files.rescope(reader.agent.agentId);
	expect([ask(one), ask(two)]).toEqual([ALL[0], ALL[0]]);
	// Also when that is said while a portion is being read.
	agentMade.readFor(reader.agent, one, (line) => (files.rescope(reader.agent.agentId), files.changes(reader, line)));
	expect([ask(one), ask(two)]).toEqual([ALL[0], ALL[0]]);
	// Nothing else makes them do so: not another access, a change that was undone, or that it's given a first file that somebody can't see.
	const another = await makeAgent(ada, 'Another', FOLDERS, { includePrivate: true });
	files.rescope(another.agent.agentId);
	agentMade.forget();
	expect([ask(one), ask(two)]).toEqual([ALL[1], ALL[1]]);
	await ada.engine.api.setPathSetting('folder', 'Work', 'hidden');
	expect(agentMade.waits(reader.agent)).toBe(true);
	expect([asks(one), ask(two)]).toEqual([ALL.slice(2), ALL[2]]);

	// One that something else closes: nothing more is to be found. Nor has one without Private files anything.
	expect(ask(one)).toEqual(ALL[0]);
	await ada.engine.api.setPathSetting('file', (await ada.engine.api.snapshot()).files.find((f) => f.path === 'Work/n100.md')!.fileId, 'hidden');
	expect([ask(one), ask(two)]).toEqual([[true], [true]]);
	expect(agentMade.readFor({ ...reader.agent, agentId: 'another', includePrivate: false }, 'three', () => expect.unreachable())).toBe(true);
	// Of those that are done nothing is kept.
	expect(agentMade['readTo'].size).toBe(0);
});

test('of more machines than a thousand at the same time, the one that began longest ago begins anew', async () => {
	const { agentMade, reader } = await readFor();
	/** The line that a machine's next portion begins at, in a log of fifty pages with a line each. */
	const next = (machine: number) => {
		const lines: number[] = [];
		agentMade.readFor(reader.agent, `${machine}`, (line) => (lines.push(line), { next: line + 1, more: line < 49 }));
		return lines[0];
	};
	for (let i = 0; i < 1000; i++) next(i);
	expect([next(0), next(999), next(1000)]).toEqual([3, 3, 0]);
	expect([next(1), next(1000), next(0)]).toEqual([3, 3, 0]);
});

test('it looks no further once it found a file that more than its folder closes, and says so at once', async () => {
	const { ada, ask, readerOf } = await readFor();
	const { files: listed } = await ada.engine.api.snapshot();
	// The later one first, as each access finds the earliest that is closed when it's made.
	for (const [path, lines] of [['Work/n200.md', [0, 100, 200, true]], ['Work/n0.md', [0, true]]] as const) {
		await ada.engine.api.setPathSetting('file', listed.find((f) => f.path === path)!.fileId, 'hidden');
		const made = await makeAgent(ada, path.replace(/\W/g, ' '), [...FOLDERS, { path: 'Else', level: 'edit' }], { includePrivate: true });
		expect([path, ask('one', readerOf(made))]).toEqual([path, [...lines]]);
	}
});

test('until it’s done, a machine asks again and keeps nothing; and so does its access’s next one', async () => {
	const { made, end } = await readFor();
	const places: (number | null)[] = [];
	const answers: Record<string, unknown>[] = [];
	const how = counted();
	const fetch = (async (url: string, init?: RequestInit) => {
		const answer = await how.fetch(url, init);
		if (url.includes('&end=1')) answers.push((await answer.clone().json()) as Record<string, unknown>);
		places.push(placeOf(world.devices.at(-1)!));
		return answer;
	}) as typeof globalThis.fetch;
	const agent = await join(made, { fetch });
	expect(how.asked.slice(0, 4)).toEqual(['end', 'end', 'end', 'end']);
	expect(how.asked.slice(4).filter((one) => one !== `after ${end()}`)).toEqual([]);
	const notYet = { entries: [], next: 0, more: true };
	expect(answers).toEqual([notYet, notYet, notYet, { entries: [], next: end(), more: false, end: true }]);
	expect([places[2], placeOf(agent)]).toEqual([null, end()]);
	how.asked.length = 0;
	await join(made, { fetch });
	expect(how.asked.filter((one) => one === 'end')).toEqual(['end', 'end', 'end', 'end']);
	expect((await keep(agent, 'Work')).length).toBe(11);
});

test('machines that ask at the same time are read for each by itself, and one that signed in again from the start', async () => {
	const { made } = await readFor();
	const [one, two] = [await join(made), await join(made)];
	/** Which of the questions, in this order, are answered with the end. */
	const ends = async (...machines: AgentDevice[]) => {
		const all: boolean[] = [];
		for (const machine of machines) all.push(!!(await machine.engine.api.changes(0, true)).end);
		return all;
	};
	expect(await ends(one, two, one, one, two, one, two, two)).toEqual([false, false, false, false, false, true, false, true]);
	expect(await ends(one, two, one, two, one, two)).toEqual([false, false, false, false, false, false]);
	await one.engine.api.signInAnew();
	expect(await ends(two, one, one, one, one)).toEqual([true, false, false, false, true]);
});

test('killed between two questions, and started again: it asks on, and has all', async () => {
	const { ada, made, end } = await readFor();
	let left: ReturnType<typeof remains> | null = null;
	const first = counted({
		before: () => {
			if (first.asked.length === 3) left ??= remains(world.devices.at(-1)!);
		}
	});
	await offline(await join(made, { fetch: first.fetch }));
	ada.fs.put('Work/meanwhile.md', 'meanwhile\n');
	await ada.engine.syncNow();
	world.server.advance(31_000);
	const { asked, fetch } = counted();
	const agent = await join(made, { fetch }, takenOver(left!));
	expect([asked[0], placeOf(agent)]).toEqual(['end', end()]);
	expect(asked).not.toContain('after 0');
	expect(await keep(agent, 'Work')).toContain('Work/meanwhile.md');
});

test('a server that is never done: after many questions the machine reads the log itself', async () => {
	const { made, end } = await vault();
	const { asked, fetch } = counted();
	const agent = await join(made, { fetch: (async (url: string, init?: RequestInit) => {
		const answer = await fetch(url, init);
		// (Far more often than it asks: else one that asks for ever would never come back from here.)
		if (asked.length > 300) throw new TypeError('asked without end');
		return url.includes('&end=1') ? Response.json({ entries: [], next: 0, more: true }) : answer;
	}) as typeof globalThis.fetch });
	expect(asked.lastIndexOf('end')).toBe(199);
	expect(whole(asked.slice(200))).toBe(true);
	expect(placeOf(agent)).toBe(end());
	expect((await keep(agent, 'Work')).length).toBe(11);
});

test('a vault whose log is empty ends at its start: it’s asked once', async () => {
	const { made, end } = await vault(0);
	expect(end()).toBe(0);
	const { asked, fetch } = counted();
	const agent = await join(made, { fetch });
	expect([asked.filter((one) => one === 'end'), placeOf(agent)]).toEqual([['end'], 0]);
	// A server from before says the same but for the word. Nothing was left out then, and it isn't asked what it may see.
	const older = counted({ older: true });
	let self = 0;
	const other = await join(made, { fetch: older.fetch, agent: { rescoped: async () => void self++ } });
	expect([older.asked[0], placeOf(other), self]).toEqual(['end', 0, 0]);
});

test('its first question went unanswered, and it’s given a folder next: the end is enough still', async () => {
	const { made, end } = await vault();
	let down = true;
	const { asked, fetch: net } = counted({
		before: () => {
			if (down) throw new TypeError('offline');
		}
	});
	const order: string[] = [];
	const fetch = (async (url: string, init?: RequestInit) => {
		if (url.includes('/snapshot')) order.push('the list');
		const answer = await net(url, init);
		if (!url.includes('&end=1')) return answer;
		// (Time enough to ask for the list beside it.)
		await Bun.sleep(100);
		order.push('its place');
		return answer;
	}) as typeof globalThis.fetch;
	const agent = await join(made, { fetch }).catch(() => world.devices.at(-1)! as AgentDevice);
	expect(placeOf(agent)).toBeNull();
	down = false;
	asked.length = 0;
	expect((await keep(agent, 'Work')).length).toBe(11);
	// The list last: what is made between the two would be in neither.
	expect(order).toEqual(['its place', 'the list']);
	await agent.engine.syncNow();
	expect(new Set(asked)).toEqual(new Set(['end', `after ${end()}`]));
	expect([asked[0], agent.engine.progress.incomplete.pullFailed]).toEqual(['end', null]);
});

test('its first question went unanswered, and it has something: the list is asked for first, as ever', async () => {
	const { made, end } = await vault();
	let down = true;
	const order: string[] = [];
	const { fetch } = counted({
		before: () => {
			if (down) throw new TypeError('offline');
			order.push('the log');
		}
	});
	const listed = (async (url: string, init?: RequestInit) => {
		if (url.includes('/snapshot')) order.push('the list');
		return fetch(url, init);
	}) as typeof globalThis.fetch;
	const agent = await join(made, { fetch: listed, agent: { joinedEmpty: undefined } }).catch(() => world.devices.at(-1)! as AgentDevice);
	down = false;
	expect((await keep(agent, 'Work')).length).toBe(11);
	expect(order[0]).toBe('the list');
	await agent.engine.syncNow();
	expect(placeOf(agent)).toBe(end());
});

// (A page of a long log with nothing in it for this machine, all of a short one, and one with lines and more to come.)
for (const [what, notes, folder] of [['says that there is more', undefined, 'Empty'], ['has lines', 5, 'Work'], ['has lines, and says that there is more', undefined, 'Work']] as const)
	test(`an answer that ${what} is read like any other page, whatever it says of itself`, async () => {
		const { ada, end } = await vault(notes);
		const made = await makeAgent(ada, 'Other', [{ path: folder, level: 'edit' }]);
		let self = 0;
		const agent = await join(made, {
			fetch: (async (url: string, init?: RequestInit) => {
				const answer = await fetch(url.replace('&end=1', ''), init);
				return url.includes('&end=1') ? Response.json({ ...((await answer.json()) as object), end: true }) : answer;
			}) as typeof fetch,
			agent: { rescoped: async () => void self++ }
		});
		expect([placeOf(agent), self]).toEqual([end(), 0]);
	});

test('what an answer holds beside the word is read like any other page', async () => {
	const { made, end } = await vault();
	// A page of the log that says of itself that it's the end.
	const asked: string[] = [];
	let self = 0;
	const agent = await join(made, {
		fetch: (async (url: string, init?: RequestInit) => {
			if (!url.includes('/changes?')) return fetch(url, init);
			asked.push(url.includes('&end=1') ? 'end' : 'on');
			const answer = await fetch(url.replace('&end=1', ''), init);
			return Response.json({ ...((await answer.json()) as object), end: true });
		}) as typeof fetch,
		agent: { rescoped: async () => void self++ }
	});
	expect(asked.slice(0, 3)).toEqual(['end', 'on', 'on']);
	expect(placeOf(agent)).toBe(end());
	expect(self).toBe(0);
});

// ── Who begins there: what has nothing, for certain ──

const DOUBT: Record<string, (made: MadeAgent) => Promise<string[]>> = {
	'a file is in its folder': async (made) => {
		const { asked, fetch } = counted();
		const fs = new MemoryFs();
		fs.put('Work/mine.md', 'mine\n');
		await join(made, { fetch, fs });
		return asked;
	},
	'the program doesn’t say that the folder was empty when it joined': async (made) => {
		const { asked, fetch } = counted();
		await join(made, { fetch, agent: { joinedEmpty: undefined } });
		return asked;
	},
	'it keeps a folder from the start': async (made) => {
		const { asked, fetch } = counted();
		expect(below(await join(made, { fetch }, undefined, ['Work']), 'Work').length).toBe(11);
		return asked;
	},
	'it has records of files, and nothing else is left': async (made) => {
		const first = await join(made, {}, undefined, ['Work']);
		await first.engine.stop();
		first.online = false;
		const left = takenOver(remains(first));
		for (const key of ['position', 'device-modes']) left.store.data.delete(key);
		// (Written in here, it stays, though nothing is kept any more.)
		left.fs.put('Work/n0.md', 'mine\n');
		const { asked, fetch } = counted();
		await join(made, { fetch, agent: { joinedEmpty: async () => true } }, left);
		return asked;
	},
	'it had a place in the log, though at its start': async (made) => {
		const { asked, fetch } = counted();
		const store = new MemoryStore();
		await store.set('position', 0);
		// (Its folder's, by the id in both. Otherwise the place counts for nothing, and it starts over.)
		await store.set('store-folder', 'AbCdEfGhIjKlMnOpQrStUv');
		const fs = new MemoryFs();
		fs.put('.oxidian/folder-id', 'AbCdEfGhIjKlMnOpQrStUv');
		await join(made, { fetch }, { fs, store });
		return asked;
	},
	'it was another machine before': async (made) => {
		const { asked, fetch } = counted();
		await join(made, { fetch, agent: { formerDevice: 'another' } });
		return asked;
	},
	'its first read failed, and it was given a folder since': async (made) => {
		let down = true;
		const { asked, fetch } = counted({
			before: () => {
				if (down) throw new TypeError('offline');
			}
		});
		const agent = await join(made, { fetch }).catch(() => world.devices.at(-1)! as AgentDevice);
		expect(new Set(asked)).toEqual(new Set(['end']));
		await keep(agent, 'Work').catch(() => null);
		expect(below(agent, 'Work').length).toBe(11);
		// (Out of its folder again by now, with the records of what it kept.)
		down = false;
		asked.length = 0;
		await agent.engine.syncNow();
		expect(placeOf(agent)).toBeGreaterThan(1000);
		return asked;
	},
	'its first read failed, and it was given a folder with nothing in it since': async (made) => {
		let down = true;
		const { asked, fetch } = counted({
			before: () => {
				if (down) throw new TypeError('offline');
			}
		});
		const agent = await join(made, { fetch }).catch(() => world.devices.at(-1)! as AgentDevice);
		await keep(agent, 'Work/New').catch(() => null);
		// Made after that list, and before the log is read.
		const ada = world.devices[0];
		ada.fs.put('Work/New/first.md', 'first\n');
		await ada.engine.syncNow();
		world.server.advance(31_000);
		await ada.engine.syncNow();
		down = false;
		asked.length = 0;
		await agent.engine.syncNow();
		expect(below(agent, 'Work')).toEqual(['Work/New/first.md']);
		return asked;
	},
	'it got part of the log before it was stopped': async (made) => {
		const { asked, fetch } = counted({ older: true, before: (one) => (one === 'after 500' ? Promise.reject(new TypeError('offline')) : undefined) });
		await join(made, { fetch }).catch(() => null);
		const first = world.devices.at(-1)!;
		expect(placeOf(first)).toBe(500);
		await first.engine.stop();
		first.online = false;
		asked.length = 0;
		const again = counted();
		await join(made, { fetch: again.fetch, agent: { formerDevice: first.info.deviceId } }, { fs: first.fs, store: first.store });
		expect(again.asked[0]).toBe('after 500');
		return ['after 0', ...again.asked];
	}
};
for (const [what, act] of Object.entries(DOUBT))
	test(`it reads the whole log when ${what}`, async () => {
		const { made } = await vault();
		const asked = await act(made);
		expect(asked).not.toContain('end');
		expect(whole(asked)).toBe(true);
	});

test('a person’s new device reads the whole log', async () => {
	const { ada } = await vault();
	const { asked, fetch } = counted();
	const phone = await world.join(await ada.engine.api.invite('device'), 'Ada', "Ada's phone", undefined, { fetch, agent: { joinedEmpty: async () => true } });
	await online(phone);
	await phone.engine.syncNow();
	expect(asked).not.toContain('end');
	expect(whole(asked)).toBe(true);
});

// ── Cut off, and what its person changed meanwhile ──

/** What a machine that was killed leaves: its disk and its store as they were at that moment. */
const remains = ({ fs, store }: TestDevice) => {
	const left = { fs: new MemoryFs(), store: new MemoryStore() };
	for (const [path, file] of fs.files) left.fs.files.set(path, file);
	for (const [key, value] of structuredClone(store.data)) left.store.data.set(key, value);
	return left;
};

for (const [when, word] of [['before the question', 'end'], ['with the answer had, and its place not kept', 'self'], ['right after its place was kept', 'kept']] as const)
	test(`killed ${when}, and started again: nothing is missed`, async () => {
		const { ada, made, end } = await vault();
		let left: ReturnType<typeof remains> | null = null;
		const die = async (at: string) => {
			if (at !== word || left) return;
			left = remains(world.devices.at(-1)!);
			ada.fs.put('Work/meanwhile.md', 'meanwhile\n');
			await ada.engine.syncNow();
			world.server.advance(31_000);
		};
		const { fetch } = counted({ before: die });
		const store = new MemoryStore();
		const set = store.set.bind(store);
		store.set = async (key, value) => {
			await set(key, value);
			if (key === 'position') await die('kept');
		};
		const first = await joinAgent(world, made, [], { fetch, store, socket: noSocket, agent: { poll: never, joinedEmpty: async () => true, rescoped: () => die('self') } });
		await first.engine.syncNow();
		await offline(first);
		expect(left).not.toBeNull();
		const place = left!.store.data.get('position');
		expect(place === undefined).toBe(word !== 'kept');

		const again = counted();
		const agent = await join(made, { fetch: again.fetch, agent: { formerDevice: undefined } }, takenOver(left!));
		expect(again.asked[0]).toBe(word === 'kept' ? `after ${place}` : 'end');
		expect(placeOf(agent)).toBe(end());
		await keep(agent, 'Work');
		expect(below(agent, 'Work')).toContain('Work/meanwhile.md');
		expect(below(agent, 'Work').length).toBe(12);
	});

/** The same machine's store, for a harness that joins as a new one each time. */
function takenOver(left: { fs: MemoryFs; store: MemoryStore }): { fs: MemoryFs; store: MemoryStore } {
	left.store.data.delete('store-device');
	left.store.data.delete('join-choices-applied');
	return left;
}

test('its folders changed after it signed in, and before its place: it asks what they are once it has the place', async () => {
	const { ada, made, end } = await vault();
	const heard: string[] = [];
	const { asked, fetch } = counted({
		// The line that would have said so is before its place, and is never read.
		before: async (one) => void (one === 'end' && (await new AgentApi(ada.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Work', level: 'read' }] })))
	});
	let fails = 1;
	const agent = await joinAgent(world, made, [], {
		fetch,
		socket: noSocket,
		agent: {
			poll: never,
			joinedEmpty: async () => true,
			rescoped: async () => {
				const place = placeOf(world.devices.at(-1)!);
				if (fails-- > 0) {
					heard.push(`no answer, place ${place}`);
					throw new TypeError('fetch failed');
				}
				const { folders } = await new AgentApi(world.devices.at(-1)!.engine.api).me();
				heard.push(`${folders.map(({ path, level }) => `${path} ${level}`).join()}, place ${place}`);
			}
		}
	});
	await agent.engine.syncNow().catch(() => null);
	await agent.engine.syncNow();
	// With no answer to that it hasn't begun: the place isn't kept before it knows.
	expect(heard).toEqual(['no answer, place null', 'Work read, place null']);
	expect(asked.slice(0, 2)).toEqual(['end', 'end']);
	expect(placeOf(agent)).toBe(end());
});
