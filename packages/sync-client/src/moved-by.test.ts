import { expect, test } from 'bun:test';
import { movedBy, movedByAll } from './moved-by';

test('one file, a folder, and one after the other', () => {
	const moves = [
		{ from: 'Trips', to: 'Journeys' },
		{ from: 'Journeys/Rome.md', to: 'Rome.md', file: true as const },
		{ from: 'Rome.md', to: 'Trips/Rome.md', file: true as const }
	];
	const at = movedByAll(moves);
	const paths = ['Trips/Rome.md', 'Trips/Oslo.md', 'Rome.md', 'Trips.md', 'Trips'];
	expect(paths.map(at)).toEqual(['Trips/Rome.md', 'Journeys/Oslo.md', 'Trips/Rome.md', 'Trips.md', 'Trips']);
	expect(movedByAll([])('Trips/Rome.md')).toBe('Trips/Rome.md');
});

test('for many paths at once it says what it says for each: names handed on, swapped, taken back, and a move that is listed twice', () => {
	const folders = ['A', 'B', 'A/In', 'C'];
	const paths = ['A', 'B', 'A/In', 'C', ''].flatMap((folder) => ['x.md', 'y.md', 'z.md'].map((name) => (folder ? `${folder}/${name}` : name)));
	let seed = 7;
	const pick = <T>(from: readonly T[]): T => {
		seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
		return from[(seed >>> 16) % from.length];
	};
	let moved = 0;
	for (let round = 0; round < 500; round++) {
		const moves = Array.from({ length: 1 + (round % 9) }, () => {
			const [from, to] = round % 2 && pick([true, false]) ? [pick(folders), pick(folders)] : [null, null];
			return from !== null && to !== null ? { from, to } : { from: pick(paths), to: pick(paths), file: true as const };
		});
		const all = [...moves, moves[moves.length - 1]];
		const at = movedByAll(all);
		for (const path of paths) {
			expect([all, path, at(path)]).toEqual([all, path, movedBy(all, path)]);
			if (at(path) !== path) moved++;
		}
	}
	expect(moved).toBeGreaterThan(1000);
});
