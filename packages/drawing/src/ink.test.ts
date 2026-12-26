import { describe, expect, test } from 'bun:test';
import { centerPath, inkPath, inkReach, inkReachLimit, type InkOptions } from './ink';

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

/** The outline's points (every number pair in SVG path data). */
function pointsOf(d: string): [number, number][] {
	const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
	return Array.from({ length: numbers.length / 2 }, (_, i) => [numbers[2 * i], numbers[2 * i + 1]]);
}

/** How tall the outline is over a stretch of x (the ink's thickness there, on a horizontal stroke). */
function thicknessBetween(d: string, from: number, to: number): number {
	const ys = pointsOf(d)
		.filter(([x]) => x >= from && x <= to)
		.map(([, y]) => y);
	return Math.max(...ys) - Math.min(...ys);
}

describe('uneven pressure: the ink is thicker where the pen pressed harder', () => {
	// From 0.2 at the left end to 1 at the right; perfect-freehand's half-width is size × (0.5 − 0.6 × (0.5 − p)).
	const ramp = (length: number) => Array.from({ length: 11 }, (_, i) => [50 + (length * i) / 10, 30, 0.2 + 0.08 * i]);
	// A thin pen (outlined scaled up, see ink.ts) and one past the scaling (outlined as it is).
	for (const pen of [0.6, 20]) {
		test(`pen ${pen}`, () => {
			const length = pen * 40;
			const d = inkPath(ramp(length), { size: pen, widthBy: ['pressure'], brush: 'clean', seed: 's' });
			const light = thicknessBetween(d, 50 + length * 0.15, 50 + length * 0.25);
			const heavy = thicknessBetween(d, 50 + length * 0.75, 50 + length * 0.85);
			// Pressure about 0.4 vs 0.88: 0.88 vs 1.46 pens thick (an even pen would be 1 and 1).
			expect(heavy / light).toBeGreaterThan(1.4);
			expect(heavy / pen).toBeGreaterThan(1.3);
			expect(light / pen).toBeLessThan(0.95);
		});
	}
});

describe('a thin pen is followed closely along a curve', () => {
	test('a pen thinner than 1.5 sets the line\'s points half a pen apart, not 0.75', () => {
		// A quarter circle of radius 10 (in a day's units), drawn with the one-day writer's 0.6 pen.
		const arc = Array.from({ length: 9 }, (_, i) => {
			const a = (Math.PI / 2) * (i / 8);
			return [10 * Math.cos(a), 10 * Math.sin(a), 0.5];
		});
		const line = pointsOf(centerPath(arc, 0.6));
		const gaps = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]));
		// (Rounded to 1/100 in the path.)
		expect(Math.max(...gaps)).toBeLessThanOrEqual(0.3 + 0.02);
		// An ordinary pen keeps the old spacing, up to 0.75.
		const four = pointsOf(centerPath(arc, 4));
		const fourGaps = four.slice(1).map((p, i) => Math.hypot(p[0] - four[i][0], p[1] - four[i][1]));
		expect(Math.max(...fourGaps)).toBeGreaterThan(0.6);
	});
});

test('a pen with no width draws nothing (not NaN)', () => {
	expect(inkPath(line(10), { size: 0, widthBy: ['pressure'], brush: 'clean', seed: 's' })).toBe('');
});

describe('how far a stroke\'s ink reaches from its line (what the eraser measures)', () => {
	const even = [
		[0, 0, 0.5],
		[10, 0, 0.5]
	];
	const pressed = [
		[0, 0, 0.2],
		[10, 0, 1]
	];
	test('an even stroke reaches half its pen; a pressed one, its widest point', () => {
		expect(inkReach(even, { size: 2, widthBy: [], brush: 'clean' })).toBeCloseTo(1, 9);
		expect(inkReach(pressed, { size: 2, widthBy: ['pressure'], brush: 'clean' })).toBeCloseTo(1.6, 9);
		// Recorded widths left unused (no width source): even.
		expect(inkReach(pressed, { size: 2, widthBy: [], brush: 'clean' })).toBeCloseTo(1, 9);
	});

	test('a pencil is narrower, a varied pen swells, a rough brush wobbles', () => {
		expect(inkReach(even, { size: 2, widthBy: [], brush: 'pencil' })).toBeCloseTo(0.95, 9);
		expect(inkReach(even, { size: 2, widthBy: ['varied'], brush: 'clean' })).toBeCloseTo(2 * (0.5 - 0.6 * (0.5 - 0.95)), 9);
		// Its second pass: 0.35 of the pen, straying 0.6 of it.
		expect(inkReach(even, { size: 2, widthBy: [], brush: 'rough' })).toBeCloseTo(0.35 + 0.6 * 2, 9);
	});

	test('it covers the drawn outline', () => {
		for (const brush of ['clean', 'pencil', 'rough'] as const) {
			const options = { size: 2, widthBy: ['pressure' as const], brush, seed: 'reach' };
			const ink = pointsOf(inkPath(pressed.map(([x, y, p]) => [x * 3, y, p]), options));
			const farthest = Math.max(...ink.map(([, y]) => Math.abs(y)));
			expect(farthest).toBeLessThanOrEqual(inkReach(pressed, options) + 0.02);
		}
	});

	test('the limit needs no points and is never less than any stroke\'s reach with the same options', () => {
		const widest = [[0, 0, 1], [10, 0, 1]];
		for (const widthBy of [[], ['pressure'], ['speed'], ['varied'], ['speed', 'varied']] as const) {
			for (const brush of ['clean', 'pencil', 'rough'] as const) {
				const options = { size: 3, widthBy: [...widthBy], brush };
				for (const points of [even, pressed, widest]) expect(inkReachLimit(options)).toBeGreaterThanOrEqual(inkReach(points, options));
			}
		}
	});
});

describe('sharp turns', () => {
	/** A "v" with its tip at (0, 0), its sides this many degrees apart, a point every unit. */
	const v = (degrees: number) => {
		const a = (degrees / 360) * Math.PI;
		return Array.from({ length: 81 }, (_, i) => [(i - 40) * Math.sin(a), -Math.abs(i - 40) * Math.cos(a), 0.5]);
	};
	/** How far below its tip the ink goes: half the pen, where the tip is round. */
	const below = (degrees: number, size: number) => Math.max(...pointsOf(inkPath(v(degrees), { size, widthBy: [], brush: 'clean', seed: 'v' })).map(([, y]) => y));

	test('the tip is round, as wide as the pen, however sharp', () => {
		for (const size of [4, 16]) for (const degrees of [20, 45, 70, 100]) expect(below(degrees, size) / size).toBeWithin(0.47, 0.53);
	});

	test('a tip goes round the way the outline does, so where they overlap is no hole', () => {
		/** Twice the area a closed path goes round, positive one way and negative the other. */
		const area = (d: string) => {
			const p = pointsOf(d);
			return p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0);
		};
		const parts = inkPath(v(45), { size: 16, widthBy: [], brush: 'clean', seed: 'v' }).split(/(?=M)/);
		expect(parts).toHaveLength(2);
		expect(Math.sign(area(parts[0]))).toBe(Math.sign(area(parts[1])));
	});

	test('a line that bends gently gets none', () => {
		const wave = Array.from({ length: 80 }, (_, i) => [i * 2, Math.sin(i / 8) * 20, 0.5]);
		expect(inkPath(wave, { size: 4, widthBy: [], brush: 'clean', seed: 'v' }).match(/M/g)).toHaveLength(1);
	});
});

describe('a calligraphy nib: broad across its slant, thin along it', () => {
	/** A straight stroke from (0, 0) along (dx, dy), in eleven points. */
	const along = (dx: number, dy: number) => Array.from({ length: 11 }, (_, i) => [(dx * i) / 10, (dy * i) / 10, 0.5]);
	/** How thick the outline is across a stroke going along (dx, dy): its spread along the stroke's normal. */
	function across(d: string, dx: number, dy: number): number {
		const n = Math.hypot(dx, dy);
		const spread = pointsOf(d).map(([x, y]) => (x * -dy + y * dx) / n);
		return Math.max(...spread) - Math.min(...spread);
	}
	const pen = 8;
	const draw = (dx: number, dy: number, widthBy: ('nib' | 'pressure')[]) => inkPath(along(dx, dy), { size: pen, widthBy, brush: 'clean', seed: 's' });

	test('down to the right (across a nib held up to the right) is broad; up to the right is thin', () => {
		const broad = across(draw(100, 100, ['nib']), 100, 100);
		const thin = across(draw(100, -100, ['nib']), 100, -100);
		expect(broad / thin).toBeGreaterThan(2.5);
		// The broad stroke is wider than the pen's even width; the thin one narrower.
		expect(broad).toBeGreaterThan(pen);
		expect(thin).toBeLessThan(pen * 0.6);
	});

	test('the reach the eraser measures covers the broadest nib stroke', () => {
		const broad = across(draw(100, 100, ['nib']), 100, 100);
		// (Within the outline's rounding: its numbers are written to two decimals.)
		expect(inkReach(along(100, 100), { size: pen, widthBy: ['nib'], brush: 'clean' }) * 2).toBeGreaterThanOrEqual(broad - 0.05);
	});

	test('its width is the same with its points close together (as drawn) or apart (as saved), round a bend too', () => {
		const bend = (n: number) => Array.from({ length: n + 1 }, (_, i) => [30 * Math.cos((i / n) * Math.PI), 30 * Math.sin((i / n) * Math.PI), 0.5]);
		const outer = (n: number) => pointsOf(inkPath(bend(n), { size: 12, widthBy: ['nib'], brush: 'clean', seed: 's' })).map(([x, y]) => [Math.atan2(y, x), Math.hypot(x, y)]);
		const [dense, sparse] = [outer(300), outer(24)];
		/** How far the ink reaches outward at an angle: the outermost of its points near there. */
		const reach = (ink: number[][], angle: number) => Math.max(...ink.filter(([a]) => Math.abs(a - angle) < 0.12).map(([, r]) => r));
		for (let angle = 0.4; angle < 2.8; angle += 0.2) expect(Math.abs(reach(dense, angle) - reach(sparse, angle))).toBeLessThan(0.5);
	});

	test('without the nib, the way a stroke goes changes nothing', () => {
		const a = across(draw(100, 100, []), 100, 100);
		const b = across(draw(100, -100, []), 100, -100);
		expect(a).toBeCloseTo(b, 1);
	});
});

describe('a pen picked up zoomed in or out looks as it does at 100%, only smaller or bigger', () => {
	const wave = (k: number) => Array.from({ length: 60 }, (_, i) => [i * 2 * k, Math.sin(i / 6) * 12 * k, 0.5]);
	const looks: Pick<InkOptions, 'widthBy' | 'brush'>[] = [
		{ widthBy: [], brush: 'rough' },
		{ widthBy: ['varied'], brush: 'clean' }
	];
	for (const look of looks) {
		test(`${look.brush} ${look.widthBy.join()}`, () => {
			// A pen of 2 at 100%, and the same line drawn at 400% (all of it a quarter as big), seen at the same size.
			const at100 = pointsOf(inkPath(wave(1), { ...look, size: 2, seed: 's' }));
			const at400 = pointsOf(inkPath(wave(1 / 4), { ...look, size: 0.5, seed: 's' })).map(([x, y]) => [x * 4, y * 4]);
			for (const p of at100) expect(Math.min(...at400.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))).toBeLessThan(0.9);
		});
	}
});
