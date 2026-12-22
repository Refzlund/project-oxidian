import { MOBILE_DATA_DEFAULTS } from '@oxidian/protocol';
import type { MemoryFs } from '@oxidian/sync-client';
import { describe, expect, test } from 'bun:test';
import { offline, online, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf, type DeviceState, type KillPoint, type Pairing, type Run } from './kill-at-every-step';
import { broken, build, code, install, oldBuild, OWN, PLUGINS, restore, type Build } from './plugin-builds';

/**
 * A computer and two phones over one vault, in random order: builds of Oxidian and of another plugin come and go in both
 * directions, the phones' updater and the phone app write theirs, main.js waits for Wi-Fi, and the phones are killed at any
 * step. However it went, every device ends with the same builds, each of them one whole build.
 *
 * → KEY: found this way: a version staged and never completed, put in place after the vault had gone back to the one
 *   before. (Histories 21, 27, 31, 34, 43, 64 and 70 ended in a mix before that was
 *   mended.)
 */
const FIRST = Number(process.env.HISTORIES ?? 0);
/** (`HISTORIES=200` runs the first 200 instead: a second each, for a change to how plugins are staged.) */
const SEEDS = FIRST ? Array.from({ length: FIRST }, (_, i) => i + 1) : [1, 2, 3, 4, 21, 27, 31, 34, 43, 50, 64, 70];
const MOVES = 9;
const TASKS = `${PLUGINS}/tasks`;

/** (main.js large enough to be over the mobile-data limit below, as a real one may be.) */
const long = (files: Build): Build => ({ ...files, 'main.js': files['main.js']!.padEnd(500) });
/** Builds of Oxidian: two from before it marked its updates, and later ones, one with an old number. */
const OXIDIANS: Record<string, Build> = {
	'old 0.7.0': long(oldBuild('0.7.0')),
	'old 0.8.0': long(oldBuild('0.8.0')),
	...Object.fromEntries(['0.3.9', '0.8.1', '0.8.2', '0.9.0'].map((version) => [version, long(build(version))]))
};
/** Versions of another plugin, some of whose files are the same in two of them, as real ones' are. */
const PLUGIN: Record<string, Build> = Object.fromEntries(['1', '2', '3'].map((version) => [version, long(build(version, TASKS))]));
PLUGIN['2']['styles.css'] = PLUGIN['1']['styles.css'];
PLUGIN['3']['main.js'] = PLUGIN['2']['main.js'];

/** The same numbers from 0 to 1 for the same seed. */
function randomFrom(seed: number): () => number {
	let last = seed;
	return () => (last = (last * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/** Which of `builds` the files in `dir` are, or what they are instead. */
function buildIn(fs: MemoryFs, builds: Record<string, Build>, dir: string): string {
	const there = code(fs, dir);
	const version = Object.keys(builds).find((name) => JSON.stringify(builds[name]) === JSON.stringify(there));
	return version ?? `a mix: ${Object.values(there).map((text) => text?.trim() ?? 'none').join(' | ')}`;
}
const buildsOf = ({ fs }: { fs: MemoryFs }) => `Oxidian ${buildIn(fs, OXIDIANS, OWN)}, tasks ${buildIn(fs, PLUGIN, TASKS)}`;

/** A phone between two starts of Obsidian. */
interface Phone {
	name: string;
	state: DeviceState;
	pairing: Pairing;
}

/** Starts Obsidian on the phone; `mobile`: over mobile data, whose limit no main.js passes. */
const started = ({ state, pairing }: Phone, mobile = false, kill?: KillPoint): Run =>
	startFrom(state, pairing, {
		kill,
		ports: {
			ownCodeByUpdaterOnly: true,
			network: () => ({ mobile, roaming: false }),
			mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
		}
	});

/** One random history. Returns what happened in it, and what each device holds at its end. */
async function history(world: World, seed: number): Promise<{ log: string[]; ends: string[]; broke: string | null; settled: boolean }> {
	const random = randomFrom(seed * 104729 + 7);
	const below = (n: number) => Math.floor(random() * n);
	const oneOf = <T>(all: T[]): T => all[below(all.length)];
	const log: string[] = [];

	const computer = await world.setup('Arthur');
	await online(computer);
	install(computer, OXIDIANS['old 0.8.0']);
	install(computer, PLUGIN['1'], TASKS);
	await computer.engine.syncNow();
	const phones: Phone[] = [];
	for (const name of ['Phone 1', 'Phone 2']) {
		const d: TestDevice = await world.join(await computer.engine.api.invite('device'), 'Arthur', name);
		await online(d);
		await world.settle(2);
		await offline(d);
		phones.push({ name, state: stateOf(d), pairing: pairingOf(d) });
	}

	let broke: string | null = null;
	for (let i = 0; i < MOVES && !broke; i++) {
		const move = below(8);
		const phone = phones[below(2)];
		const mobile = random() < 0.4;
		const over = mobile ? ' over mobile data' : '';
		if (move <= 1) {
			const version = oneOf(Object.keys(OXIDIANS));
			log.push(`the computer builds Oxidian ${version}`);
			install(computer, OXIDIANS[version]);
		} else if (move <= 3) {
			const version = oneOf(Object.keys(PLUGIN));
			log.push(`the computer gets tasks ${version}`);
			install(computer, PLUGIN[version], TASKS);
		} else if (move === 4) {
			const version = oneOf(['0.8.1', '0.8.2', '0.9.0']);
			log.push(`the phone app puts ${version} on ${phone.name}`);
			phone.state = restore(phone.state, OXIDIANS[version]);
		} else if (move === 5) {
			const version = oneOf(['0.8.1', '0.8.2']);
			const run = started(phone, mobile);
			await run.engine.start();
			await run.engine.changeOwnCode(async (coming) => {
				log.push(`${phone.name} updates itself to ${version}${over}${coming ? ', but for one that is coming' : ''}`);
				if (!coming) install(run, OXIDIANS[version]);
			});
			if (random() < 0.5) await run.done();
			if (random() < 0.5) run.kill();
			else await run.engine.stop();
			phone.state = stateOf(run);
		} else if (move === 6) {
			const whole = started(phone, mobile);
			await whole.done();
			whole.kill();
			const { steps } = whole.power;
			if (steps.length) {
				const at = below(steps.length);
				const kill = { what: steps[at], nth: steps.slice(0, at + 1).filter((step) => step === steps[at]).length };
				const run = started(phone, mobile, kill);
				await run.done();
				run.kill();
				log.push(`${phone.name} is killed after ${kill.what}${over}`);
				broke = broken(run.fs) ?? broken(run.fs, TASKS);
				phone.state = stateOf(run);
			}
		} else {
			log.push(`${phone.name} syncs${over}`);
			const run = started(phone, mobile);
			await run.done();
			await run.engine.stop();
			phone.state = stateOf(run);
		}
		if (random() < 0.6) await computer.engine.syncNow();
	}

	// Then everyone syncs, on Wi-Fi, until what one brings has reached the others; the last two rounds change nothing.
	const rounds: string[][] = [];
	for (let round = 0; round < 5 && !broke; round++) {
		const ends: string[] = [];
		for (const phone of phones) {
			const run = started(phone);
			await run.done();
			await run.engine.syncNow();
			ends.push(`${buildsOf(run)}, ${run.engine.progress.state}`);
			await run.engine.stop();
			phone.state = stateOf(run);
		}
		await computer.engine.syncNow();
		ends.push(`${buildsOf(computer)}, ${computer.engine.progress.state}`);
		rounds.push(ends);
	}
	return { log, broke, ends: rounds.at(-1) ?? [], settled: rounds.at(-1)?.join() === rounds.at(-2)?.join() };
}

describe('whatever comes and goes, every device ends with one whole build of each plugin, the same as the others', () => {
	for (const seed of SEEDS)
		test(`history ${seed}`, async () => {
			const world = new World();
			try {
				const { log, broke, ends, settled } = await history(world, seed);
				const [first] = ends;
				const right = !broke && settled && !first.includes('mix') && first.endsWith(', idle') && ends.every((end) => end === first);
				expect(right ? 'as it should be' : { log, broke, ends, settled }).toBe('as it should be');
			} finally {
				await world.stop();
			}
		}, 60_000);
});
