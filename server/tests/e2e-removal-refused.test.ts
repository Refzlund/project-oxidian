import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { offline, online, until, World, type TestDevice } from './harness';
import { heldLine } from './saved-meanwhile';

/*
	Arthur deletes a file, and Basia's device takes that in. Another program can have the file open just then, and the
	removal is refused (Windows). Tried again later, it must come to the same: gone where it was only his to delete, and
	there where she had changed it.
*/

describe('another program has the file open as it is to go', () => {
	let world: World;
	let arthur: TestDevice;
	let basia: TestDevice;
	let line: ReturnType<typeof heldLine>;
	beforeEach(async () => {
		line = heldLine();
		world = new World();
		arthur = await world.setup('Arthur');
		await online(arthur);
		basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', 'laptop', 'Basia', { socket: line.socket });
		await online(basia);
		// (Enough other files that one gone isn't held back as most of the vault.)
		for (let i = 0; i < 12; i++) arthur.fs.put(`Notes/${i}.md`, `Note ${i}\n`);
	});
	afterEach(() => world.stop());

	/** The next \`times\` removals on her disk are refused; returns how many were. */
	function refusing(times: number): () => number {
		const remove = basia.fs.remove.bind(basia.fs);
		let refused = 0;
		basia.fs.remove = async (path, trash) => {
			if (refused === times) return remove(path, trash);
			refused++;
			throw new Error(`EPERM: ${path}`);
		};
		return () => refused;
	}
	const filesOf = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.startsWith('Work/')).map((p) => [p, d.fs.text(p)]);

	for (const path of ['Work/plan.txt'])
		for (const times of [0, 1, 3]) {
			test(`${path}, refused ${times} times: it goes, and doesn't come back for anyone`, async () => {
				arthur.fs.put(path, 'one\n');
				await world.settle();
				const refused = refusing(times);
				arthur.fs.files.delete(path);
				await world.settle(8);
				expect(refused()).toBe(times);
				for (const d of [arthur, basia]) expect(filesOf(d)).toEqual([]);
			});

			test(`${path}, refused ${times} times, and she had changed it: hers is there for both, however often sync starts`, async () => {
				arthur.fs.put(path, 'one\n');
				await world.settle();
				await offline(basia);
				basia.fs.put(path, 'one\ntwo\n');
				arthur.fs.files.delete(path);
				await arthur.engine.syncNow();
				refusing(times);
				await online(basia);
				await world.settle(6);
				await offline(basia);
				await online(basia);
				await world.settle(2);
				for (const d of [arthur, basia]) expect(filesOf(d)).toEqual([[path, 'one\ntwo\n']]);
			});

			// Hers is a new file at its place by then, which the deletion of the old one says nothing of.
			test(`${path}, refused ${times} times, and she changed it before her device heard of that: hers is there for both, however often sync starts`, async () => {
				arthur.fs.put(path, 'one\n');
				await world.settle();
				await until(() => basia.engine.connected);
				line.hold();
				arthur.fs.files.delete(path);
				await arthur.engine.syncNow();
				basia.fs.put(path, 'one\ntwo\n');
				basia.engine.fileChanged(path);
				await basia.engine.idle();
				refusing(times);
				line.release();
				await world.settle(6);
				await offline(basia);
				await online(basia);
				await world.settle(2);
				for (const d of [arthur, basia]) expect(filesOf(d)).toEqual([[path, 'one\ntwo\n']]);
				expect(basia.events.filter((e) => e.type !== 'error')).toEqual([]);
			});
		}
});
