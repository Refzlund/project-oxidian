import { describe, expect, test } from 'bun:test';
import { inkPath } from './ink';

/** The width and height of SVG path data (every number pair in it). */
function size(d: string): { w: number; h: number } {
	const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
	const xs = numbers.filter((_, i) => i % 2 === 0);
	const ys = numbers.filter((_, i) => i % 2 === 1);
	return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/** A straight, even stroke `length` long, in six points. */
const line = (length: number) => Array.from({ length: 6 }, (_, i) => [50 + (length * i) / 5, 30, 0.5]);

describe('a stroke outline is as thick as its pen, at any length and any unit', () => {
	// A day is 100 units wide, so a calendar pen is under 1 unit: perfect-freehand's fixed 3-unit end
	// window once turned such a short stroke into a half-disc several pens wide.
	for (const pen of [0.6, 1.4, 4]) {
		for (const length of [0.3, 1, 2, 4, 20]) {
			for (const complete of [true, false]) {
				test(`pen ${pen}, ${length} long, ${complete ? 'finished' : 'being drawn'}`, () => {
					const box = size(inkPath(line(length), { size: pen, widthBy: [], brush: 'clean', seed: 's', complete }));
					expect(box.h).toBeCloseTo(pen, 1);
					expect(box.w).toBeCloseTo(length + pen, 1);
				});
			}
		}
	}
});
