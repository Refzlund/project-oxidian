import { beforeEach, describe, expect, test } from 'bun:test';
import { closedAt, momentsOf, onDemand, settle, shown, startFrom, steppedVault, type DeviceState, type MakeVault, type OnDemand, type Run } from './closed-midway';
import { until } from './harness';
import { canvas } from './saved-meanwhile';

/**
 * Arthur moves files, and Basia's Obsidian ends between her disk and what sync knows of it; or she had been away. A file missing
 * where sync last knew it is no deletion then: nobody deleted anything. And what he wrote that she never saw is not hers to delete.
 */

const NOTE = 'Pics/Plan.md';
const FILES = { [NOTE]: 'A line.\n', 'Pics/plan.canvas': canvas({ a: 'one' }), 'Pics/plan.png': 'not really a picture', 'Pics/other.png': 'another picture' } as const;
const PATHS = [NOTE, 'Pics/plan.canvas', 'Pics/plan.png'] as const;

let on: OnDemand;
beforeEach(async () => {
	on = await onDemand({ ...FILES });
}, 60_000);

async function moves(from: string, to: string): Promise<void> {
	await on.arthur.fs.rename(from, to);
	on.arthur.engine.fileRenamed(from, to);
	await on.arthur.engine.idle();
}
async function writes(path: string, text: string): Promise<void> {
	on.arthur.fs.put(path, text);
	on.arthur.engine.fileChanged(path);
	await on.arthur.engine.idle();
}
/** What her device leaves when Obsidian ends right after `step` of taking in what he did. */
const endedAfter = (step: string, from: DeviceState = on.whole) => closedAt(from, on.pairing, null, { what: step });
async function again(state: DeviceState): Promise<Run> {
	const run = startFrom(state, on.pairing);
	await run.ready;
	await settle(on, run);
	return run;
}
async function end(run: Run): Promise<void> {
	await run.engine.stop();
	await on.world.stop();
}
/** What both have at a path. */
const at = (run: Run, path: string) => [on.arthur.fs, run.fs].map((fs) => shown(fs.files.get(path)?.bytes));
const copy = (state: DeviceState): DeviceState => ({ files: new Map(state.files), data: structuredClone(state.data) });

describe('Obsidian ends as his move is on her disk, and sync has not written that down', () => {
	for (const path of PATHS)
		for (const words of path === NOTE ? ['', 'His words.\n'] : [''])
			test(`(${path}) he moves it back${words && ' and writes in it'}: it is there for both, the same file as before`, async () => {
				const id = on.arthur.engine.fileIdOf(path);
				const to = path.replace('Pics', 'New');
				await moves(path, to);
				const left = await endedAfter(`move ${path}`);
				expect([left.files.has(path), left.files.has(to)]).toEqual([false, true]);
				await moves(to, path);
				if (words) await writes(path, FILES[NOTE] + words);
				const basia = await again(left);
				expect(at(basia, path)).toEqual([FILES[path] + words, FILES[path] + words]);
				expect([on.arthur.engine.fileIdOf(path), basia.engine.fileIdOf(path)]).toEqual([id, id]);
				await end(basia);
			});

	test('he swaps two, and swaps them back: each is what it was', async () => {
		const [a, b, between] = ['Pics/plan.png', 'Pics/other.png', 'Pics/between.png'];
		const swap = async () => {
			await moves(a, between);
			await moves(b, a);
			await moves(between, b);
		};
		await swap();
		const left = await endedAfter(`move ${a}`);
		expect(left.files.has(a)).toBe(false);
		await swap();
		const basia = await again(left);
		expect([at(basia, a), at(basia, b)]).toEqual([
			[FILES['Pics/plan.png'], FILES['Pics/plan.png']],
			[FILES['Pics/other.png'], FILES['Pics/other.png']]
		]);
		await end(basia);
	});

	test('hers, set aside for his, whose number had moved on unseen: his is there for both, and hers beside it', async () => {
		const path = 'Pics/plan.png';
		await moves(path, 'New/plan.png');
		await moves('New/plan.png', path);
		const from = copy(on.whole);
		from.files.set(path, { bytes: new TextEncoder().encode('hers'), mtime: Date.now() + 5_000 });
		const left = await endedAfter(`move ${path}`, from);
		expect(left.files.has(path)).toBe(false);
		const basia = await again(left);
		expect(at(basia, path)).toEqual([FILES[path], FILES[path]]);
		for (const { files } of [on.arthur.fs, basia.fs]) expect([...files].filter(([p]) => p.includes('(conflict')).map(([, f]) => shown(f.bytes))).toEqual(['hers']);
		await end(basia);
	});
});

describe('he moves a note and writes in it, and she deletes it without having seen that', () => {
	test('there and back while she was away: his words are there, for both', async () => {
		await moves(NOTE, 'New/Plan.md');
		await moves('New/Plan.md', NOTE);
		await writes(NOTE, 'A line.\nHis words.\n');
		const left = copy(on.whole);
		left.files.delete(NOTE);
		const basia = await again(left);
		expect(at(basia, NOTE)).toEqual(['A line.\nHis words.\n', 'A line.\nHis words.\n']);
		await end(basia);
	});

	test('it lands as her connection goes, and she deletes it before that is back: his words are there, for both', async () => {
		const to = 'New/Plan.md';
		await moves(NOTE, to);
		await writes(to, 'A line.\nHis words.\n');
		const basia = startFrom(on.whole, on.pairing, (disk) => {
			const { rename } = disk;
			return Object.assign(disk, {
				async rename(from: string, at: string) {
					await rename.call(disk, from, at);
					if (at === to) basia.offline = true;
				}
			});
		});
		basia.ready.catch(() => {});
		await until(() => basia.offline && basia.fs.files.has(to));
		await Bun.sleep(100);
		expect(basia.fs.text(to)).toBe('A line.\n');
		basia.fs.files.delete(to);
		basia.engine.fileDeleted(to);
		await Bun.sleep(100);
		basia.offline = false;
		await settle(on, basia, 5);
		expect(at(basia, to)).toEqual(['A line.\nHis words.\n', 'A line.\nHis words.\n']);
		await end(basia);
	});

	test('a picture he moved and changed, which she deletes as it lands: his new one is there, for both', async () => {
		const [from, to] = ['Pics/plan.png', 'New/plan.png'];
		await moves(from, to);
		await writes(to, 'his new picture');
		const basia = startFrom(on.whole, on.pairing, (disk, _power, engine) => {
			const { rename } = disk;
			return Object.assign(disk, {
				async rename(old: string, at: string) {
					await rename.call(disk, old, at);
					if (old !== from) return;
					disk.files.delete(to);
					engine().fileDeleted(to);
				}
			});
		});
		await basia.ready;
		await settle(on, basia);
		expect(at(basia, to)).toEqual(['his new picture', 'his new picture']);
		await end(basia);
	});

	describe('she deletes it as it lands, and before it is put back with his words', () => {
		const to = 'New/Plan.md';
		const WHOLE = 'A line.\nHis words.\n';
		/** Deletes the note the moment it's at its new place. */
		const deletes: MakeVault = (disk, power, engine) => {
			const { rename } = disk;
			let once = true;
			disk.rename = async (from, at) => {
				await rename.call(disk, from, at);
				if (at !== to || !once) return;
				once = false;
				disk.files.delete(to);
				engine().fileDeleted(to);
			};
			return steppedVault(disk, power, engine);
		};

		test('Obsidian ends, whenever: his words are there, for both', async () => {
			await moves(NOTE, to);
			await writes(to, WHOLE);
			const probe = startFrom(on.whole, on.pairing, deletes);
			probe.power.arm(undefined);
			await probe.ready;
			await settle(on, probe);
			const { steps } = probe.power;
			await end(probe);
			// From the move to the note's being there again, with its record.
			const moments = momentsOf(steps).filter((m, i) => m && /^(move|unstore tree|store tree|empty|fill)/.test(m.what) && m.what.includes('Plan.md') && i <= steps.indexOf(`fill ${to}`) + 1);
			expect(moments.length).toBeGreaterThan(5);
			for (const moment of moments) {
				on = await onDemand({ ...FILES });
				await moves(NOTE, to);
				await writes(to, WHOLE);
				const basia = await again(await closedAt(on.whole, on.pairing, null, moment, deletes));
				expect({ moment, is: at(basia, to) }).toEqual({ moment, is: [WHOLE, WHOLE] });
				await end(basia);
			}
		}, 60_000);

		// A guard: the mark on its record (swap.ts) sees to this, with the number set early too.
		test('her disk refuses it for a while: his words are there, for both, once it takes it', async () => {
			await moves(NOTE, to);
			await writes(to, WHOLE);
			let refused = 0;
			const basia = startFrom(on.whole, on.pairing, (disk, power, engine) => {
				const vault = deletes(disk, power, engine);
				const { replaceText } = vault;
				return Object.assign(vault, {
					async replaceText(path: string, was: string | null, text: string) {
						if (path === to && refused < 2) throw (refused++, Object.assign(new Error('EACCES'), { code: 'EACCES' }));
						return replaceText.call(vault, path, was, text);
					}
				});
			});
			await basia.ready;
			await settle(on, basia, 6);
			expect(refused).toBe(2);
			expect(at(basia, to)).toEqual([WHOLE, WHOLE]);
			await end(basia);
		});
	});

	for (const ms of [0, 1, 3, 10])
		test(`${ms} ms after it landed on her disk: it stays deleted if his words were in it by then, and else they are there for both`, async () => {
			const to = 'New/Plan.md';
			await moves(NOTE, to);
			await writes(to, 'A line.\nHis words.\n');
			let deleted: string | undefined;
			const basia = startFrom(on.whole, on.pairing, (disk, _power, engine) => {
				const { rename } = disk;
				return Object.assign(disk, {
					async rename(from: string, at: string) {
						await rename.call(disk, from, at);
						if (at !== to) return;
						setTimeout(() => {
							deleted = disk.text(to);
							disk.files.delete(to);
							engine().fileDeleted(to);
						}, ms);
					}
				});
			});
			await basia.ready;
			await settle(on, basia);
			const seen = deleted!.includes('His words.');
			expect({ ms, is: at(basia, to) }).toEqual({ ms, is: seen ? ['gone', 'gone'] : ['A line.\nHis words.\n', 'A line.\nHis words.\n'] });
			await end(basia);
		});
});
