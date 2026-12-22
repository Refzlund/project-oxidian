import { getStroke } from 'perfect-freehand';

/*
	How a pen stroke's ink is drawn from its points: a smooth curve through them that stays sharp at
	corners, then an outline whose width follows the stroke's width sources, in its brush's look.

	→ KEY: points are saved already cleaned up, so they can be far apart. Nothing here may lag behind
	  them: perfect-freehand's `streamline` did, and on three points (an "L") it cut the whole corner
	  into one long curve.
	→ KEY: a stroke is made smooth as it's drawn (`steadyLine`), and saved so; afterwards its points are
	  drawn through as they are.
	→ A point's fourth value marks a corner, found where the stroke was drawn (`cornersOf`); saved
	  strokes without marks still get a corner wherever the line turns sharply between two points.
	→ The width at each point is the point's third value (0–1), as recorded from the pen's pressure
	  and speed. Without either the stroke is even; with `varied`, the width wanders as well.
	→ GOTCHA: perfect-freehand assumes screen-pixel units. It skips every point within 3 units of a
	  stroke's end and nudges a lone point by 1 unit, both fixed. A thin pen in small units (a day is
	  100 wide) then lost a short stroke's middle and drew only its caps: a half-disc several pens wide,
	  which flickered through every stroke being written. So `outline` hands it the line scaled up
	  until the pen is `outlineSize` wide, and scales the outline back.
*/

/**
 * What a stroke's width follows: the pen's pressure, its speed, a brush pen's wander, and the way it's
 * going (`nib`: a calligraphy pen held at 45°, broad across that slant, thin along it). None: even.
 * → NOTE: `nib` came after the companion app's Kotlin port of this file; until it's ported there, the
 *   app draws such strokes with their other width sources (or evenly).
 */
export type WidthSource = 'pressure' | 'speed' | 'varied' | 'nib';
/** What a stroke looks like drawn: clean ink, grainy pencil, or a loose, hand-drawn double line. */
export type Brush = 'clean' | 'pencil' | 'rough';

/** A point of a stroke: x, y, its width (0–1), and 1 when it's a corner. */
export type InkPoint = [number, number, number] | [number, number, number, number];

/** A stroke point, marked as a corner only when `corner` is 1 (unmarked points are kept short in files). */
export const inkPoint = (x: number, y: number, width: number, corner?: number): InkPoint => (corner === 1 ? [x, y, width, 1] : [x, y, width]);

/** What `inkPath` needs to know about a stroke. */
export interface InkOptions {
	/** Its base width, in drawing units. */
	size: number;
	widthBy: readonly WidthSource[];
	brush: Brush;
	/** Picks the stroke's own wander (`varied`, `rough`): its id, so it stays the same each time it's drawn. */
	seed: string;
	/** False while it's still being drawn: its end isn't capped yet. */
	complete?: boolean;
}

/** The turn, in degrees, past which a point of a saved stroke is a corner even without a mark. */
const sharpTurn = 75;

/**
 * What a stroke's width follows. Strokes saved before there was a choice follow the pen's pressure,
 * or its speed without one (their widths were recorded either way).
 */
export function widthSourcesOf(el: { widthBy?: readonly WidthSource[]; pressure?: boolean }): WidthSource[] {
	return el.widthBy ? [...el.widthBy] : [el.pressure ? 'pressure' : 'speed'];
}

/** Whether the stroke's recorded widths (pressure, speed) are used, rather than one even width. */
const recorded = (widthBy: readonly WidthSource[]) => widthBy.includes('pressure') || widthBy.includes('speed');

/**
 * The distance between the smoothed line's points, in drawing units: a quarter of the pen, kept between
 * 0.75 and 2 for ordinary pens, and half the pen for one thinner than 1.5 (in small units, a day's).
 */
const stepFor = (size: number) => Math.min(2, Math.max(Math.min(0.75, size / 2), size / 4));

/** The outline of a stroke, as SVG path data. */
export function inkPath(points: readonly (readonly number[])[], options: InkOptions): string {
	// (A pen with no width has no ink: outlining it would scale by 16 / 0 and print NaN. The Kotlin port guards the same.)
	if (!points.length || !(options.size > 0)) return '';
	const step = stepFor(options.size);
	let line = smoothLine(points, step);
	if (!recorded(options.widthBy)) line = line.map(([x, y]) => [x, y, 0.5]);
	if (options.widthBy.includes('varied')) line = varied(line, options.seed, options.size);
	if (options.widthBy.includes('nib')) line = nibbed(line);

	if (options.brush === 'rough') {
		// Two loose passes over the line, as a quick hand would draw it.
		const wobble = wobbleOf(options.size);
		const first = outline(wobbled(line, `${options.seed}:a`, wobble, options.size), options.size * 0.85, options);
		const second = outline(wobbled(line, `${options.seed}:b`, wobble * 1.4, options.size), options.size * 0.5, options);
		return `${first} ${second}`.trim();
	}
	return outline(line, options.brush === 'pencil' ? options.size * 0.8 : options.size, options);
}

/**
 * @description How a pen's fixed distances (its wobble, how often it swells, a pencil's grain) scale with it. A pen
 *   much finer or broader than those picked at 100% (2 to 14 units) was drawn zoomed in or out, where a unit is many
 *   pixels or few, and must look there as any pen does at 100%. Those from 2 to 14 keep the look they always had: 1.
 * @param size - the pen's width, in drawing units
 */
export const penScale = (size: number) => (size < 2 ? size / 2 : size > 14 ? size / 14 : 1);

/** How far the rough brush's first pass strays from the line, in drawing units. */
const wobbleOf = (size: number) => 0.8 * penScale(size) + size * 0.3;

/** How much thinner perfect-freehand draws a low width than a high one, when a stroke's width varies (`outline`). */
const thinning = 0.6;

/**
 * @description How far a stroke's drawn ink can reach from the line through its points, in drawing units: half
 * its widest width (a heavy pen point is up to 0.8 of the pen wide, not 0.5), plus the rough brush's
 * sideways wobble. What the eraser measures from that line, so a circle sitting on the ink erases it.
 * → It is the WIDEST reach, used along the whole stroke: a thin stretch of a pressure stroke is cut a
 *   little further back than the circle touches, rather than visible ink being missed.
 * @param points - the stroke's points (their third value is the width 0–1)
 * @param options - its pen size, width sources and brush
 */
export function inkReach(points: readonly (readonly number[])[], options: Pick<InkOptions, 'size' | 'widthBy' | 'brush'>): number {
	let widest = recorded(options.widthBy) ? Math.max(0.5, ...points.map((p) => p[2] ?? 0.5)) : 0.5;
	// `varied` swells a width up to 1.9 times (`varied`), never past 1.
	if (options.widthBy.includes('varied')) widest = Math.min(1, widest * 1.9);
	// A nib's broad stroke is the whole pen wide (`nibbed`).
	if (options.widthBy.includes('nib')) widest = 1;
	return reachAtWidth(widest, options);
}

/**
 * @description The most any stroke with these options can reach from its line, whatever its points: `inkReach`
 * at the widest width there is (1). Needs no points, so the eraser can pass over a far stroke on its box
 * without reading them.
 * @param options - the stroke's pen size, width sources and brush
 */
export function inkReachLimit(options: Pick<InkOptions, 'size' | 'widthBy' | 'brush'>): number {
	return reachAtWidth(1, options);
}

/**
 * How far ink drawn at a width reaches from its line (`inkReach`).
 * @param widest - the widest width along the stroke, 0–1 (more counts as 1)
 * @param options - its pen size, width sources and brush
 */
function reachAtWidth(widest: number, options: Pick<InkOptions, 'size' | 'widthBy' | 'brush'>): number {
	const thin = options.widthBy.length ? thinning : 0;
	// perfect-freehand's radius at a width: size × (0.5 − thinning × (0.5 − width)).
	const radius = (size: number) => size * (0.5 - thin * (0.5 - Math.min(1, widest)));
	if (options.brush === 'rough') {
		const wobble = wobbleOf(options.size);
		return Math.max(radius(options.size * 0.85) + wobble, radius(options.size * 0.5) + wobble * 1.4);
	}
	return radius(options.brush === 'pencil' ? options.size * 0.8 : options.size);
}

/** The line along the middle of a stroke, as SVG path data: what dashes are cut along, and what a fill fills. */
export function centerPath(points: readonly (readonly number[])[], size: number, closed = false): string {
	const line = smoothLine(points, stepFor(size));
	if (!line.length) return '';
	const f = (n: number) => Math.round(n * 100) / 100;
	return `M${line.map((p) => `${f(p[0])},${f(p[1])}`).join(' L')}${closed ? 'Z' : ''}`;
}

/** The pen width perfect-freehand is given at least: thin pens are outlined scaled up to it (see the GOTCHA above). */
const outlineSize = 16;

/** A smoothed line's outline at a pen width, from perfect-freehand, as SVG path data. */
function outline(line: number[][], size: number, options: InkOptions): string {
	// Pens this wide or wider are given as they are, so their outlines are exactly what they always were.
	const scale = Math.max(1, outlineSize / size);
	const scaled = scale === 1 ? line : line.map(([x, y, ...rest]) => [x * scale, y * scale, ...rest]);
	const shape = getStroke(scaled, {
		size: size * scale,
		thinning: options.widthBy.length ? thinning : 0,
		smoothing: 0.6,
		// (See the note above: the points are where the line is, so nothing lags.)
		streamline: 0,
		simulatePressure: false,
		last: options.complete ?? true
	});
	return svgPath(scale === 1 ? shape : shape.map(([x, y]) => [x / scale, y / scale]));
}

/*
	──────────────────────────────
	   Smoothing what was drawn
	──────────────────────────────
	The pen's points, cut at their corners, each eased with its near neighbours only, so a hand's tremble and
	the screen's own jitter go and the line stays under the pen.

	→ KEY: ink already on the page must not move. Each point's place is decided by what's near it on the line
	  (a corner within 2 × `cornerReach`, then 3 × `easing`), so once the pen is some 17 screen pixels past (or a few points, where a fast pen's are
	  further apart), no later point can change it, and what the pen's lift saves is what was being shown. Never fit or thin the whole stroke while it's drawn: this once fitted Bézier curves
	  to all of it on every move, which redrew finished letters as the pen went on (by 3–5 px a frame).
	→ KEY: everything here is measured in SCREEN pixels (`pixel`), never in pen widths: how steady a hand is has
	  nothing to do with how thick its pen is. Allowing a share of the pen's width put a zoomed-in marker 11 px
	  from the finger.
*/

/** How strongly the line is eased, in screen pixels (the Gaussian's spread): a tremble goes, a 5 px loop stays. */
const easing = 1.5;
/** How far along the line a corner is looked for either way, in screen pixels. */
const cornerReach = 6;
/** Points closer together than this, in screen pixels, are one: a pen resting in place sends dozens. */
const nearest = 1;

/**
 * @description The line a pen is drawing, as it's shown and saved: steadied, sharp at its corners (marked),
 *   starting and ending exactly where the pen did. Only the ink nearest the pen
 *   can still change when points are added (see above).
 * @param points - where the pen was, in drawing units, each with its width (0–1)
 * @param pixel - the size of one screen pixel in drawing units (1 / zoom) while it was drawn
 */
export function steadyLine(points: readonly (readonly number[])[], pixel: number): InkPoint[] {
	const pts = points.filter(farFromLast(nearest * pixel));
	// (The pen's own place is always the line's end, however close to the point before.)
	const tip = points[points.length - 1];
	if (tip && pts[pts.length - 1] !== tip) pts.push(tip);
	if (pts.length < 3) return pts.map((p) => inkPoint(p[0], p[1], p[2] ?? 0.5));

	const corner = cornersOf(pts, cornerReach * pixel);
	const widths = eased(pts.map((p) => p[2] ?? 0.5), 3);
	const out: InkPoint[] = [inkPoint(pts[0][0], pts[0][1], widths[0])];
	let from = 0;
	for (let to = 1; to < pts.length; to++) {
		if (!corner[to] && to < pts.length - 1) continue;
		const piece = steadied(pts.slice(from, to + 1).map((p) => ({ x: p[0], y: p[1] })), easing * pixel);
		for (let i = 1; i < piece.length; i++) out.push(inkPoint(piece[i].x, piece[i].y, widths[from + i], corner[from + i] ? 1 : 0));
		from = to;
	}
	return out;
}

/** A filter that keeps the first point, then each one at least `gap` from the last it kept. */
function farFromLast(gap: number): (p: readonly number[]) => boolean {
	let last: readonly number[] | null = null;
	return (p) => {
		if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < gap) return false;
		last = p;
		return true;
	};
}

/**
 * The points eased along the line (a Gaussian over distance, `spread` wide), its two ends kept where
 * they are. A hand's tremble, a few units across, mostly goes; a squiggle many times wider than
 * `spread` keeps nearly all its size (one 20 × `spread` across keeps 95%).
 *
 * → KEY: a point is eased only by points within 3 × `spread` of it, so adding points further on never moves it.
 */
function steadied(pts: readonly { x: number; y: number }[], spread: number): { x: number; y: number }[] {
	if (pts.length < 3 || spread <= 0) return [...pts];
	const along = [0];
	for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
	const reach = spread * 3;
	return pts.map((p, i) => {
		if (i === 0 || i === pts.length - 1) return p;
		// (No further than the nearer end, either way, so the ends don't drag the line in.)
		const room = Math.min(reach, along[i], along[pts.length - 1] - along[i]);
		let x = 0;
		let y = 0;
		let total = 0;
		for (let j = i; j >= 0 && along[i] - along[j] <= room; j--) {
			const w = Math.exp(-(((along[i] - along[j]) / spread) ** 2) / 2);
			x += pts[j].x * w;
			y += pts[j].y * w;
			total += w;
		}
		for (let j = i + 1; j < pts.length && along[j] - along[i] <= room; j++) {
			const w = Math.exp(-(((along[j] - along[i]) / spread) ** 2) / 2);
			x += pts[j].x * w;
			y += pts[j].y * w;
			total += w;
		}
		return { x: x / total, y: y / total };
	});
}

/** Each value averaged with `reach` neighbours either side. */
function eased(values: number[], reach: number): number[] {
	return values.map((_, i) => {
		const part = values.slice(Math.max(0, i - reach), i + reach + 1);
		return part.reduce((a, b) => a + b, 0) / part.length;
	});
}

/** A closed path through outline points, smoothed with quadratic curves. */
export function svgPath(outline: number[][]): string {
	if (outline.length < 2) return '';
	const f = (n: number) => Math.round(n * 100) / 100;
	const first = outline[0];
	let d = `M${f(first[0])},${f(first[1])} Q`;
	for (let i = 0; i < outline.length; i++) {
		const a = outline[i];
		const b = outline[(i + 1) % outline.length];
		d += `${f(a[0])},${f(a[1])} ${f((a[0] + b[0]) / 2)},${f((a[1] + b[1]) / 2)} `;
	}
	return `${d.trim()}Z`;
}

/*
	──────────────────────────────
	   A smooth line through points
	──────────────────────────────
	Each stretch between two points is a cubic curve whose ends point along the line (as Catmull-Rom),
	but each end's pull is only as long as its own stretch, so a short wiggle beside a long straight run
	doesn't bulge out. At a corner each side points straight at its neighbour, so the corner stays sharp.
*/

/** Whether the line turns sharply at point `i`: it's marked as a corner, or it turns more than `sharpTurn`. */
function isCorner(points: readonly (readonly number[])[], i: number): boolean {
	if (i <= 0 || i >= points.length - 1) return true;
	if (points[i][3] === 1) return true;
	return turnAt(points[i - 1], points[i], points[i + 1]) > sharpTurn;
}

/** How far the line turns at `b`, coming from `a` and going to `c`, in degrees (0 = straight on). */
function turnAt(a: readonly number[], b: readonly number[], c: readonly number[]): number {
	const ux = b[0] - a[0];
	const uy = b[1] - a[1];
	const vx = c[0] - b[0];
	const vy = c[1] - b[1];
	const lengths = Math.hypot(ux, uy) * Math.hypot(vx, vy);
	if (!lengths) return 0;
	return (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / lengths))) * 180) / Math.PI;
}

/**
 * Points along a smooth line through `points`, about `step` apart, sharp at corners. Each keeps its
 * width (third value), shared out along the way.
 */
export function smoothLine(points: readonly (readonly number[])[], step: number): number[][] {
	const pts = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
	if (pts.length < 2) return pts.map((p) => [p[0], p[1], p[2] ?? 0.5]);
	const corner = pts.map((_, i) => isCorner(pts, i));
	const out: number[][] = [[pts[0][0], pts[0][1], pts[0][2] ?? 0.5]];

	for (let i = 0; i < pts.length - 1; i++) {
		const a = pts[i];
		const b = pts[i + 1];
		const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
		const toward = (from: readonly number[], to: readonly number[]) => {
			const d = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
			return [((to[0] - from[0]) / d) * length, ((to[1] - from[1]) / d) * length];
		};
		let leave = corner[i] ? toward(a, b) : toward(pts[i - 1], b);
		let arrive = corner[i + 1] ? toward(a, b) : toward(a, pts[i + 2]);
		// At the stroke's ends (unmarked), the curve keeps bending as it does next door, rather than going
		// straight at the next point (a natural end: no bend at the very end).
		const chord = [b[0] - a[0], b[1] - a[1]];
		if (i === 0 && pts[0][3] !== 1 && !corner[1]) leave = [(3 * chord[0] - arrive[0]) / 2, (3 * chord[1] - arrive[1]) / 2];
		if (i === pts.length - 2 && pts[i + 1][3] !== 1 && !corner[i]) arrive = [(3 * chord[0] - leave[0]) / 2, (3 * chord[1] - leave[1]) / 2];
		const n = Math.max(1, Math.ceil(length / step));
		for (let k = 1; k <= n; k++) {
			const t = k / n;
			const t2 = t * t;
			const t3 = t2 * t;
			const h00 = 2 * t3 - 3 * t2 + 1;
			const h10 = t3 - 2 * t2 + t;
			const h01 = -2 * t3 + 3 * t2;
			const h11 = t3 - t2;
			out.push([
				h00 * a[0] + h10 * leave[0] + h01 * b[0] + h11 * arrive[0],
				h00 * a[1] + h10 * leave[1] + h01 * b[1] + h11 * arrive[1],
				(a[2] ?? 0.5) + ((b[2] ?? 0.5) - (a[2] ?? 0.5)) * t
			]);
		}
	}
	return out;
}

/*
	──────────────────────────────
	      Corners where drawn
	──────────────────────────────
	Found on the points as they came from the pen, before they're thinned out: afterwards, a tight curve
	and a corner can both be one point between two far-off ones.
*/

/**
 * Which points are corners: where the line, looked at `reach` back and `reach` ahead, turns more than
 * `minTurn` degrees, and still turns about as much looked at half as far (a curve would turn half as
 * much). Only the sharpest point of each corner counts.
 *
 * @param reach - How far along the line to look either way, in the points' units (a few screen pixels).
 */
export function cornersOf(points: readonly (readonly number[])[], reach: number, minTurn = 50): boolean[] {
	const n = points.length;
	const along: number[] = [0];
	for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
	/** The point `distance` before (-1) or after (1) point `i`, or null past the ends. */
	const away = (i: number, distance: number, way: -1 | 1) => {
		let j = i;
		while (j >= 0 && j < n && Math.abs(along[j] - along[i]) < distance) j += way;
		return j >= 0 && j < n ? points[j] : null;
	};
	const turns = points.map((p, i) => {
		const before = away(i, reach, -1);
		const after = away(i, reach, 1);
		if (!before || !after) return 0;
		const turn = turnAt(before, p, after);
		if (turn < minTurn) return 0;
		const nearBefore = away(i, reach / 2, -1)!;
		const nearAfter = away(i, reach / 2, 1)!;
		return turnAt(nearBefore, p, nearAfter) >= turn * 0.7 ? turn : 0;
	});
	// The sharpest point of each run of turning points.
	return turns.map((turn, i) => {
		if (!turn) return false;
		for (let j = i - 1; j >= 0 && along[i] - along[j] < reach; j--) if (turns[j] > turn || (turns[j] === turn && j < i)) return false;
		for (let j = i + 1; j < n && along[j] - along[i] < reach; j++) if (turns[j] > turn) return false;
		return true;
	});
}

/*
	──────────────────────────────
	      Width from speed
	──────────────────────────────
*/

/**
 * Widths (0–1) from how fast the pen moved: slow is wide, fast is thin, as ink pools and thins.
 *
 * @param points - Where the pen was, in drawing units.
 * @param times - When, in milliseconds (the events' `timeStamp`), one per point.
 * @param zoom - Screen pixels per drawing unit: speed is felt on screen.
 */
export function speedWidths(points: readonly (readonly number[])[], times: readonly number[], zoom: number): number[] {
	const widths: number[] = [];
	let speed = -1;
	for (let i = 1; i < points.length; i++) {
		const dt = Math.max(1, (times[i] ?? 0) - (times[i - 1] ?? 0));
		const v = (Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) * zoom) / dt;
		// Eased, so one quick jump doesn't pinch the line.
		speed = speed < 0 ? v : speed * 0.75 + v * 0.25;
		widths.push(Math.round((0.2 + 0.7 * Math.exp(-speed / 1.5)) * 1000) / 1000);
	}
	return [widths[0] ?? 0.5, ...widths];
}

/*
	──────────────────────────────
	   Wobble: varied width, rough
	──────────────────────────────
	Smooth noise picked by the stroke's id, so a stroke looks the same each time it's drawn.
*/

/** A number from a string, to start the noise at. */
function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return h >>> 0;
}

/** Smooth noise 0–1 at `at` (one bump about every 1). */
function noise(seed: number, at: number): number {
	const value = (k: number) => {
		const h = Math.imul(seed ^ Math.imul(k, 374761393), 668265263);
		return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
	};
	const k = Math.floor(at);
	const t = at - k;
	const eased = t * t * (3 - 2 * t);
	return value(k) + (value(k + 1) - value(k)) * eased;
}

/** The line's distance along at each point. */
function distances(line: number[][]): number[] {
	const out = [0];
	for (let i = 1; i < line.length; i++) out.push(out[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
	return out;
}

/** The line with widths that swell and thin along it, as a brush pen held loosely (on top of any recorded width). */
function varied(line: number[][], seed: string, size: number): number[][] {
	const start = hash(seed);
	const along = distances(line);
	const span = 30 * penScale(size) + size * 4;
	return line.map(([x, y, p], i) => [x, y, Math.min(1, Math.max(0.05, p * (0.3 + 1.6 * noise(start, along[i] / span))))]);
}

/** The slant a calligraphy nib is held at, in radians (up and to the right, as a right hand holds it). */
const nibSlant = -Math.PI / 4;

/**
 * The line with the widths a calligraphy nib gives: broad where it goes across the nib's slant, thin where
 * it goes along it (on top of any recorded width, which still thins or swells it). The way it goes is
 * read over a few points either side, so a shaky hand doesn't flicker the width.
 */
function nibbed(line: number[][]): number[][] {
	const reach = 3;
	return line.map(([x, y, p], i) => {
		const a = line[Math.max(0, i - reach)];
		const b = line[Math.min(line.length - 1, i + reach)];
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		// (A dot, with no way it goes, is drawn broad.)
		const across = dx || dy ? Math.abs(Math.sin(Math.atan2(dy, dx) - nibSlant)) : 1;
		return [x, y, Math.min(1, Math.max(0.03, p * 2 * (0.05 + 0.95 * across)))];
	});
}

/** The line moved a little to and fro (by up to `amount`), slowly along its length; `size` is its pen's. */
function wobbled(line: number[][], seed: string, amount: number, size: number): number[][] {
	const start = hash(seed);
	const along = distances(line);
	return line.map(([x, y, p], i) => {
		const a = line[Math.max(0, i - 1)];
		const b = line[Math.min(line.length - 1, i + 1)];
		const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		// Across the line, so it wobbles sideways.
		const shift = (noise(start, along[i] / (45 * penScale(size))) - 0.5) * 2 * amount;
		return [x - ((b[1] - a[1]) / d) * shift, y + ((b[0] - a[0]) / d) * shift, p];
	});
}
