import { expect, test } from 'bun:test';
import { stackCards } from './stack';

/** Every pair of cards keeps at least `gap` between them, in anchor order. */
function assertNoOverlap(placed: { id: string; y: number }[], heights: Record<string, number>, gap: number) {
	for (let i = 1; i < placed.length; i++) expect(placed[i].y).toBeGreaterThanOrEqual(placed[i - 1].y + heights[placed[i - 1].id] + gap);
}

test('cards far apart sit at their anchors', () =>
	expect(
		stackCards(
			[
				{ id: 'a', anchorY: 0, height: 50 },
				{ id: 'b', anchorY: 200, height: 50 }
			],
			8
		)
	).toEqual([
		{ id: 'a', y: 0 },
		{ id: 'b', y: 200 }
	]));

test('cards that would overlap are pushed down below the one above, in anchor order', () => {
	const items = [
		{ id: 'c', anchorY: 30, height: 40 },
		{ id: 'a', anchorY: 0, height: 50 },
		{ id: 'b', anchorY: 10, height: 20 },
		{ id: 'd', anchorY: 300, height: 10 }
	];
	// a 0..50; b max(10, 58) = 58..78; c max(30, 86) = 86..126; d stays at 300.
	expect(stackCards(items, 8)).toEqual([
		{ id: 'a', y: 0 },
		{ id: 'b', y: 58 },
		{ id: 'c', y: 86 },
		{ id: 'd', y: 300 }
	]);
});

test('equal anchors keep the input order', () =>
	expect(
		stackCards(
			[
				{ id: 'x', anchorY: 5, height: 10 },
				{ id: 'y', anchorY: 5, height: 10 }
			],
			0
		).map((p) => p.id)
	).toEqual(['x', 'y']));

test('the open card sits exactly at its anchor; cards above move up, cards below move down', () => {
	const heights = { a: 50, b: 50, c: 50, d: 50 };
	const items = [
		{ id: 'a', anchorY: 100, height: 50 },
		{ id: 'b', anchorY: 110, height: 50 },
		{ id: 'c', anchorY: 120, height: 50 },
		{ id: 'd', anchorY: 130, height: 50 }
	];
	// Open c at 120: b up to 120 - 10 - 50 = 60, a up to 60 - 10 - 50 = 0; d down to 120 + 50 + 10 = 180.
	const placed = stackCards(items, 10, 'c');
	expect(placed).toEqual([
		{ id: 'a', y: 0 },
		{ id: 'b', y: 60 },
		{ id: 'c', y: 120 },
		{ id: 'd', y: 180 }
	]);
	assertNoOverlap(placed, heights, 10);
});

test('cards above the open one that already clear it stay where they stacked', () => {
	const items = [
		{ id: 'a', anchorY: 0, height: 20 },
		{ id: 'b', anchorY: 5, height: 20 },
		{ id: 'c', anchorY: 500, height: 20 }
	];
	// a 0, b pushed to 30 as usual; c open at 500 is far below, so nothing moves up.
	expect(stackCards(items, 10, 'c')).toEqual([
		{ id: 'a', y: 0 },
		{ id: 'b', y: 30 },
		{ id: 'c', y: 500 }
	]);
});

test('the open card first in order behaves like no open card; an unknown open id is ignored', () => {
	const items = [
		{ id: 'a', anchorY: 0, height: 50 },
		{ id: 'b', anchorY: 10, height: 50 }
	];
	expect(stackCards(items, 8, 'a')).toEqual(stackCards(items, 8));
	expect(stackCards(items, 8, 'zzz')).toEqual(stackCards(items, 8));
});

test('no overlaps with many crowded cards, open or not', () => {
	const items = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, anchorY: (i * 37) % 200, height: 20 + (i % 5) * 7 }));
	const heights = Object.fromEntries(items.map((item) => [item.id, item.height]));
	for (const open of [undefined, 'c0', 'c7', 'c29']) {
		const placed = stackCards(items, 6, open);
		assertNoOverlap(placed, heights, 6);
		if (open) expect(placed.find((p) => p.id === open)!.y).toBe(items.find((item) => item.id === open)!.anchorY);
	}
});
