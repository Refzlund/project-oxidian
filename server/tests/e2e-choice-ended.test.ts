import { beforeEach, describe, expect, test } from 'bun:test';
import { closedAt, momentsOf, onDemand, settle, startFrom, stateOf, steppedVault, type DeviceState, type OnDemand, type Run } from './closed-midway';
import { canvas } from './saved-meanwhile';

/**
 * Basia chooses what of a folder her device keeps, and Obsidian ends as that is being done, which takes minutes for a large one.
 * At the next start she has what she chose, or what she had, never a choice nothing is done about: a folder she was told her
 * device keeps, and that stays empty.
 */

const FILES = { 'Pics/Plan.md': '---\ntitle: Plan\n---\nA line.\n', 'Pics/plan.canvas': canvas({ a: 'one' }), 'Pics/plan.png': 'not really a picture', 'Pics/Deep/other.png': 'another picture' } as const;
const PATHS = Object.keys(FILES).sort();

let on: OnDemand;
beforeEach(async () => {
	on = await onDemand({ ...FILES });
}, 60_000);

/** What her device leaves once it has done `act`, and no more is waiting. */
async function having(from: DeviceState, act: (run: Run) => Promise<unknown>): Promise<DeviceState> {
	const run = startFrom(from, on.pairing);
	await run.ready;
	await act(run);
	await settle(on, run);
	await run.engine.stop();
	return stateOf(run);
}
const whole = (run: Pick<Run, 'fs'>) => PATHS.filter((path) => run.fs.text(path) === FILES[path as keyof typeof FILES]);
const there = (run: Pick<Run, 'fs'>) => PATHS.filter((path) => run.fs.files.has(path));

/** What she had, what she chooses, and whether her device has done it. */
const CHOICES = {
	'a folder that was not on this device, to be kept': {
		had: () => having(on.whole, (run) => run.engine.setDeviceMode('Pics', 'skip')),
		chooses: (run: Run) => run.engine.setDeviceMode('Pics', null),
		chosen: (run: Run) => run.engine.deviceModeOf('Pics') === 'keep',
		before: (run: Run) => there(run).length === 0,
		done: (run: Run) => whole(run).length === PATHS.length
	},
	'a folder on demand, to be kept': {
		had: () =>
			having(on.whole, async (run) => {
				await run.engine.setDeviceMode('Pics', 'demand');
				await run.engine.evictIdle(0);
			}),
		chooses: (run: Run) => run.engine.setDeviceMode('Pics', 'keep'),
		chosen: (run: Run) => run.engine.deviceModeOf('Pics') === 'keep',
		// (Some may be whole already. Each is there, or its stand-in.)
		before: (run: Run) => there(run).length === PATHS.length,
		done: (run: Run) => whole(run).length === PATHS.length
	},
	'a folder this device keeps, not to be on it': {
		had: async () => on.whole,
		chooses: (run: Run) => run.engine.setDeviceMode('Pics', 'skip'),
		chosen: (run: Run) => run.engine.deviceModeOf('Pics') === 'skip',
		before: (run: Run) => whole(run).length === PATHS.length,
		done: (run: Run) => there(run).length === 0
	}
};

describe('Obsidian ends at any step of it: she has what she chose, or what she had', () => {
	for (const [what, { had, chooses, chosen, before, done }] of Object.entries(CHOICES))
		test(what, async () => {
			const from = await had();
			const probe = startFrom(from, on.pairing);
			await probe.ready;
			expect([before(probe), chosen(probe)]).toEqual([true, false]);
			probe.power.arm(undefined);
			await chooses(probe);
			await probe.engine.idle();
			await probe.engine.stop();
			// (The records and lists of other files, looked at beside it, come in another order each time. After the last step nothing is left.)
			const moments = momentsOf(probe.power.steps).filter((m) => m && (/^store device-/.test(m.what) || /Pics/.test(m.what)) && m.nth === 1);
			expect(moments.length).toBeGreaterThan(5);

			const wrong: string[] = [];
			for (const moment of moments.slice(0, -1)) {
				let left: DeviceState;
				try {
					left = await closedAt(from, on.pairing, chooses, moment);
				} catch (e) {
					// (Two files at once: not every run makes each of their steps.)
					if (/^Never came to/.test((e as Error).message)) continue;
					throw e;
				}
				const basia = startFrom(left, on.pairing);
				await basia.ready;
				await settle(on, basia);
				if (!(chosen(basia) ? done(basia) : before(basia))) wrong.push(`after ${moment!.what}: ${chosen(basia) ? 'chosen' : 'not chosen'}, whole here: ${whole(basia)}, here: ${there(basia)}`);
				if (PATHS.some((path) => on.arthur.fs.text(path) !== FILES[path as keyof typeof FILES])) wrong.push(`after ${moment!.what}: his are not as they were`);
				await basia.engine.stop();
			}
			expect(wrong).toEqual([]);
			await on.world.stop();
		}, 90_000);
});

test("her device's store refuses a write at any step of it, all goes on, and Obsidian is opened again later: he has all of his", async () => {
	const { chooses, chosen, before, done } = CHOICES['a folder this device keeps, not to be on it'];
	/** Her device in a vault of its own, whose store refuses the write that comes after so many. @returns what is wrong then, and how many there were */
	const refusing = async (after: number) => {
		const own = await onDemand({ ...FILES });
		const basia = startFrom(own.whole, own.pairing);
		await basia.ready;
		let writes = 0;
		let refused = '';
		for (const op of ['set', 'delete'] as const) {
			const real = basia.store[op].bind(basia.store) as (...args: unknown[]) => Promise<void>;
			(basia.store as unknown as Record<string, typeof real>)[op] = async (...args) => {
				if (writes++ === after) {
					refused = `${op} ${args[0]}`;
					throw new Error('the store refuses it');
				}
				return real(...args);
			};
		}
		await chooses(basia).catch(() => {});
		await basia.engine.idle();
		const all = writes;
		await settle(own, basia);
		const state = stateOf(basia);
		await basia.engine.stop();
		const again = startFrom(state, own.pairing);
		await again.ready;
		await settle(own, again);
		// (What is missing is counted for a while before it is deleted.)
		await Bun.sleep(3000);
		await settle(own, again);
		const his = PATHS.filter((path) => own.arthur.fs.text(path) !== FILES[path as keyof typeof FILES]);
		const wrong = [...his.map((path) => `after ${after}, ${refused}: he lost ${path}`), ...((chosen(again) ? done(again) : before(again)) ? [] : [`after ${after}, ${refused}: ${chosen(again) ? 'chosen' : 'not chosen'}, and here: ${there(again)}`])];
		await again.engine.stop();
		await own.world.stop();
		return { wrong, all };
	};
	const { all, wrong } = await refusing(Infinity);
	expect([all > 20, wrong]).toEqual([true, []]);
	const steps = Array.from({ length: all }, (_, i) => i);
	for (let i = 0; i < all; i += 8) wrong.push(...(await Promise.all(steps.slice(i, i + 8).map(refusing))).flatMap((r) => r.wrong));
	expect(wrong).toEqual([]);
	await on.world.stop();
}, 120_000);

test('Obsidian ends at any step as the files leave, and she moves one that is still there to another folder by hand before the next start: it moves for him as well', async () => {
	const path = 'Pics/plan.png';
	const to = 'Notes/plan.png';
	const { chooses, chosen } = CHOICES['a folder this device keeps, not to be on it'];
	const probe = startFrom(on.whole, on.pairing);
	await probe.ready;
	probe.power.arm(undefined);
	await chooses(probe);
	await probe.engine.idle();
	await probe.engine.stop();
	await on.world.stop();
	const moments = momentsOf(probe.power.steps).filter((m) => m && /^store device-modes|Pics/.test(m.what) && m.nth === 1).slice(0, -1);
	expect(moments.length).toBeGreaterThan(5);
	const wrong: string[] = [];
	for (const moment of moments) {
		on = await onDemand({ ...FILES });
		const left = await closedAt(on.whole, on.pairing, chooses, moment);
		const isThere = left.files.has(path);
		if (isThere) left.files.set(to, left.files.get(path)!);
		left.files.delete(path);
		const basia = startFrom(left, on.pairing);
		await basia.ready;
		await settle(on, basia);
		await Bun.sleep(300);
		await settle(on, basia);
		const his = Object.fromEntries([...on.arthur.fs.files.keys()].filter((at) => at === to || at.startsWith('Pics/')).map((at) => [at, on.arthur.fs.text(at)]));
		const { [path]: text, ...others } = FILES;
		if (!chosen(basia) || !Bun.deepEquals(his, { ...others, [isThere ? to : path]: text })) wrong.push(`after ${moment!.what}: he has ${Object.keys(his)}`);
		await basia.engine.stop();
		await on.world.stop();
	}
	expect(wrong).toEqual([]);
}, 90_000);

test("Obsidian tells of each file as it goes, before its removal has come to its end: that is nobody's delete, and she is asked nothing", async () => {
	await on.world.stop();
	const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Pics/${10 + i}.txt`, `words ${i}\n`]));
	on = await onDemand(many);
	const basia = startFrom(on.whole, on.pairing, (disk, power, engine) => {
		const vault = steppedVault(disk, power, engine);
		const { remove } = vault;
		return Object.assign(vault, {
			async remove(at: string, trash: boolean) {
				await remove.call(vault, at, trash);
				engine().fileDeleted(at);
				await Bun.sleep(1);
			}
		});
	});
	await basia.ready;
	await basia.engine.setDeviceMode('Pics', 'skip');
	await settle(on, basia);
	await Bun.sleep(3000);
	await settle(on, basia);
	expect([there(basia), basia.events, basia.engine.progress.state]).toEqual([[], [], 'idle']);
	expect(Object.keys(many).filter((path) => on.arthur.fs.text(path) !== many[path])).toEqual([]);
	await basia.engine.stop();
	await on.world.stop();
}, 30_000);
