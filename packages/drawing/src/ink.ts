import { getStrokeOutlinePoints } from 'perfect-freehand';

/*
	How a pen stroke's ink is drawn from its points: a smooth curve through them that stays sharp at
	corners, then an outline whose width follows the stroke's width sources, in its brush's look.

	→ KEY: points are saved already cleaned up, so they can be far apart. Nothing here may lag behind
	  them: perfect-freehand's `streamline` did, and on three points (an "L") it cut the whole corner
	  into one long curve.
	→ KEY: a stroke is made smooth as it's drawn (`steadyLine`), and saved so; afterwards its points are
	  drawn through as they are.
	→ A point's fourth value marks a corner: a held shape's (`shape-snap.ts`), and those strokes were once
	  given as they were drawn. Without marks there's a corner wherever the line turns sharply between two points.
	→ The width at each point is the point's third value (0–1), as recorded from the pen's pressure
	  and speed. Without either the stroke is even; with `varied`, the width wanders as well.
	→ GOTCHA: perfect-freehand assumes screen-pixel units. It skips every point within 3 units of a
	  stroke's end, however big a unit is. A thin pen in small units (a day is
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
	const line = widened(smoothLine(points, stepFor(options.size)), options);
	return passesOf(options)
		.map((pass) => outline(passLine(line, pass, options), options.size * pass.width, options))
		.join(' ')
		.trim();
}

/** The line with the widths its sources give it (`InkOptions.widthBy`), from its recorded ones. */
function widened(line: number[][], options: InkOptions): number[][] {
	let out = recorded(options.widthBy) ? line : line.map(([x, y]) => [x, y, 0.5]);
	if (options.widthBy.includes('varied')) out = varied(out, options.seed, options.size);
	if (options.widthBy.includes('nib')) out = nibbed(out, 3 * stepFor(options.size));
	return out;
}

/** One time a brush goes over the line. */
interface Pass {
	/** How wide, in pens. */
	width: number;
	/** How far it strays from the line to either side, in pens. */
	stray: number;
	/** How see-through it is where layers are drawn (`inkLayers`); a single path (`inkPath`) is solid. */
	opacity: number;
}

/**
 * How each brush goes over the line. Everything is in PENS, so a brush looks the same however far in it was drawn:
 * with distances in drawing units, the rough brush's two lines were a whole pen apart on small, zoomed-in writing.
 */
const passes: Record<Brush, readonly Pass[]> = {
	clean: [{ width: 1, stray: 0, opacity: 1 }],
	// A soft edge, and the darker middle of the lead.
	pencil: [
		{ width: 0.95, stray: 0, opacity: 0.5 },
		{ width: 0.62, stray: 0, opacity: 0.75 }
	],
	// Two loose lines, as a quick hand goes over it twice: near enough that a small letter still reads.
	rough: [
		{ width: 0.6, stray: 0.22, opacity: 1 },
		{ width: 0.35, stray: 0.6, opacity: 1 }
	]
};

/** The passes one path draws: a pencil's middle lies wholly in its edge. */
const passesOf = ({ brush }: Pick<InkOptions, 'brush'>) => (brush === 'pencil' ? passes.pencil.slice(0, 1) : passes[brush]);

/** The line as a pass follows it. */
const passLine = (line: number[][], pass: Pass, options: InkOptions) => (pass.stray ? wobbled(line, `${options.seed}:${pass.width}`, pass.stray * options.size, options.size) : line);

/** A layer of a stroke's ink: a path, and how see-through it's filled. */
export interface InkLayer {
	d: string;
	opacity: number;
}

/** How many shades a stroke that fades has: enough that no step shows (a pencil's grain hides more). */
const shadesOf = (brush: Brush) => (brush === 'pencil' ? 6 : 10);

/** How much narrower than the pen the darkest shade is: layers add up along an edge they share, which made it hard. */
const shadeInset = 0.12;

/** How see-through ink pressed this hard is: a light touch still shows, and half the pen's reach is nearly solid. */
const pressedOpacity = (pressure: number) => Math.min(1, 0.1 + 1.6 * pressure);

/**
 * @description A stroke's ink as layers, drawn one over the other in its colour: the pencil's soft edge and dark
 *   middle, and, when it fades, a shade for each step of pressure.
 *
 * → KEY: a fading stroke isn't cut into pieces of different opacity, which show where they overlap or part. Each shade
 *   is drawn wherever the ink is at least that dark, over the lighter ones, and is just see-through enough that
 *   together they're the shade asked for. Within a shade the ink is one path, so where a stroke crosses itself it
 *   doesn't darken. The shades the whole stroke has are one layer: evenly pressed, it's drawn as plain ink is.
 * @param options - as `inkPath`'s, and whether its opacity follows its recorded widths (the pen's pressure)
 */
export function inkLayers(points: readonly (readonly number[])[], options: InkOptions & { fades?: boolean }): InkLayer[] {
	if (!points.length || !(options.size > 0)) return [];
	const smooth = smoothLine(points, stepFor(options.size));
	const line = widened(smooth, options);
	return passes[options.brush].flatMap((pass) => {
		const followed = passLine(line, pass, options);
		const drawn = (part: number[][], inset = 0) => outline(part, options.size * pass.width * (1 - inset), options);
		if (!options.fades) return [{ d: drawn(followed), opacity: pass.opacity }];

		const shades = shadesOf(options.brush);
		const dark = smooth.map((p) => pressedOpacity(p[2]) * shades);
		const everywhere = Math.max(1, Math.floor(dark.reduce((least, v) => Math.min(least, v), shades) + 0.5));
		const end = followed[followed.length - 1];
		const layers: InkLayer[] = [{ d: drawn(followed), opacity: (everywhere / shades) * pass.opacity }];
		for (let k = everywhere; k < shades; k++) {
			const [under, upTo] = [(k / shades) * pass.opacity, ((k + 1) / shades) * pass.opacity];
			const inset = (shadeInset * (k + 1 - everywhere)) / shades;
			const d = stretches(followed, dark, k + 0.5)
				.map((part) => (options.complete === false && part[part.length - 1] !== end ? finished(part, options, pass.width * (1 - inset), () => drawn(part, inset)) : drawn(part, inset)))
				.join(' ');
			if (d) layers.push({ d, opacity: Math.round((1 - (1 - upTo) / (1 - under)) * 1000) / 1000 });
		}
		return layers;
	});
}

/** The outlines of the stroke being drawn's finished stretches, and that stroke's seed. */
let drawing = { seed: '', outlines: new Map<string, string>() };

/**
 * @description The outline of a stretch of a stroke still being drawn that the pen has left behind: kept, as it's the
 *   same at every move of the pen. (A long stroke that fades took 40 ms a move without this, and the ink fell behind.)
 * → A stretch is known by its ends and how many points it has: within one stroke, what lies between follows from them.
 */
function finished(part: readonly number[][], options: InkOptions, width: number, draw: () => string): string {
	if (drawing.seed !== options.seed) drawing = { seed: options.seed, outlines: new Map() };
	const key = [options.size, options.brush, options.widthBy, width, part.length, part[0], part[part.length - 1]].join('|');
	let outline = drawing.outlines.get(key);
	if (outline === undefined) drawing.outlines.set(key, (outline = draw()));
	return outline;
}

/** The stretches of a line where `values` (one a point) is at least `least`, cut where it crosses it. */
function stretches(line: number[][], values: readonly number[], least: number): number[][][] {
	const out: number[][][] = [];
	let run: number[][] = [];
	const crossing = (i: number) => {
		const t = (least - values[i - 1]) / (values[i] - values[i - 1]);
		return line[i].map((v, k) => line[i - 1][k] + (v - line[i - 1][k]) * t);
	};
	line.forEach((p, i) => {
		const dark = values[i] >= least;
		if (i && dark !== values[i - 1] >= least) run.push(crossing(i));
		if (dark) run.push(p);
		else if (run.length) {
			out.push(run);
			run = [];
		}
	});
	if (run.length) out.push(run);
	return out;
}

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
	return Math.max(...passes[options.brush].map((pass) => radius(options.size * pass.width) + pass.stray * options.size));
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
	const scale = Math.max(1, outlineSize / size);
	const shape = getStrokeOutlinePoints(strokePoints(line, scale), {
		size: size * scale,
		thinning: options.widthBy.length ? thinning : 0,
		// (How far apart its points are, in pen widths. More rounds off small letters: 0.6 was up to 3 units off for a pen of 16.)
		smoothing: 0.2,
		simulatePressure: false,
		last: options.complete ?? true
	});
	const ink = svgPath(scale === 1 ? shape : shape.map(([x, y]) => [x / scale, y / scale]));
	return [ink, ...tips(line, size, options).map(svgPath)].join(' ').trim();
}

/** How many points a round tip's circle has. */
const tipPoints = 16;
/** The least turn that gets one, as `tips` measures it: 60°. */
const leastTurn = -0.5;

/**
 * @description The round tips of a line's sharp turns (a "v"'s, a zigzag's), as circles to fill with its outline.
 * → perfect-freehand rounds only a turn made at one point. One made over a few, as a pen's are, it cuts flat across,
 *   an eighth of the pen short. A circle as wide as the pen, on the line, is ink wherever it is, so one more than is
 *   needed adds nothing to see.
 * → GOTCHA: they go round the way the outline does (its left side first), or filling the two together would leave a
 *   hole where they overlap.
 */
function tips(line: readonly number[][], size: number, options: InkOptions): number[][][] {
	const radius = (p: readonly number[]) => size * (0.5 - (options.widthBy.length ? thinning : 0) * (0.5 - p[2]));
	/** The way from point i to the first one a pen's radius away, back (-1) or on (1); null past the line's end, or where it stays closer for long (scribbled over, it's ink all round). */
	const way = (i: number, by: -1 | 1): [number, number] | null => {
		const reach = radius(line[i]);
		let along = 0;
		for (let k = i + by; k >= 0 && k < line.length && along < 4 * reach; k += by) {
			along += Math.hypot(line[k][0] - line[k - by][0], line[k][1] - line[k - by][1]);
			const [dx, dy] = [line[k][0] - line[i][0], line[k][1] - line[i][1]];
			const far = Math.hypot(dx, dy);
			if (far >= reach) return [dx / far, dy / far];
		}
		return null;
	};

	const out: number[][][] = [];
	let sharpest = { i: -1, turn: leastTurn };
	for (let i = 1; i < line.length; i++) {
		const [back, on] = i < line.length - 1 ? [way(i, -1), way(i, 1)] : [null, null];
		// (-1 where it goes straight on, 1 where it goes back the way it came.)
		const turn = back && on ? back[0] * on[0] + back[1] * on[1] : -1;
		if (turn > sharpest.turn) sharpest = { i, turn };
		if (turn > leastTurn || sharpest.i < 0) continue;

		const [x, y] = line[sharpest.i];
		// (Its curves pass a little inside its points: out by that much.)
		const r = radius(line[sharpest.i]) / Math.cos(Math.PI / tipPoints);
		out.push(Array.from({ length: tipPoints }, (_, k) => [x + r * Math.cos((2 * Math.PI * k) / tipPoints), y + r * Math.sin((2 * Math.PI * k) / tipPoints)]));
		sharpest = { i: -1, turn: leastTurn };
	}
	return out;
}

/** A point as perfect-freehand's outliner takes it. */
type StrokePoint = Parameters<typeof getStrokeOutlinePoints>[0][number];

/**
 * @description A line's points for perfect-freehand's outliner, scaled up by `scale`.
 * → Its own `getStrokePoints` isn't used: it drops everything in a stroke's first pen's width, which drew a thick
 *   pen's start, or a whole small letter of it, as one straight line to wherever the pen was.
 */
function strokePoints(line: readonly (readonly number[])[], scale: number): StrokePoint[] {
	const out: StrokePoint[] = [];
	let runningLength = 0;
	for (const [x, y, pressure] of line) {
		const point: StrokePoint['point'] = [x * scale, y * scale];
		const last = out[out.length - 1];
		const distance = last ? Math.hypot(point[0] - last.point[0], point[1] - last.point[1]) : 0;
		if (last && !distance) continue;
		runningLength += distance;
		const vector: StrokePoint['vector'] = last ? [(last.point[0] - point[0]) / distance, (last.point[1] - point[1]) / distance] : [1, 1];
		out.push({ point, pressure, vector, distance, runningLength });
	}
	if (out[1]) out[0].vector = out[1].vector;
	return out;
}

/*
	──────────────────────────────
	   The line a pen draws
	──────────────────────────────
	A smooth curve through every point the pen reported, after a tremble under a pixel is eased out.

	→ KEY: nothing here DECIDES anything about a stroke (a corner or not, this curve or that), so nothing can change
	  its mind as the pen goes on. Finding corners while drawing turned a small round letter into one with points: on
	  a letter 15 px across every bend is as tight as a corner, and a quick pen's points, 6 px apart, look the same
	  either way. A corner needs no mark: the pen's points sit close round it, so the curve through them is sharp there.
	→ KEY: each part of the line depends only on the points beside it (the two either side, and those within 4 px),
	  so only the ink right behind the pen can still move, and by less than its own tremble.
	→ KEY: everything here is measured in SCREEN pixels (`pixel`), never in pen widths or drawing units: how steady a
	  hand is has nothing to do with how thick its pen is or how far the drawing is zoomed.
*/

/** How strongly the line is eased, in screen pixels (the Gaussian's spread): just the digitiser's own jitter. */
const easing = 1.3;
/** The same for its widths, whose jitter shows as lumps. */
const widthEasing = 3;
/** Points closer together than this, in screen pixels, are one: a pen resting in place sends dozens. */
const nearest = 1;
/** How far apart the line's points are set down, in screen pixels. */
const lineStep = 1;

/**
 * @description The line a pen is drawing, as it's shown and saved: it starts and ends exactly where the pen did and
 *   runs through where it was, whatever the pen's speed.
 * @param points - where the pen was, in drawing units, each with its width (0–1)
 * @param pixel - the size of one screen pixel in drawing units (1 / zoom) while it was drawn
 */
export function steadyLine(points: readonly (readonly number[])[], pixel: number): InkPoint[] {
	const pts = points.filter(farFromLast(nearest * pixel));
	// (The pen's own place is always the line's end, however close to the point before.)
	const tip = points[points.length - 1];
	if (tip && pts[pts.length - 1] !== tip) pts.push(tip);
	if (pts.length < 3) return pts.map((p) => inkPoint(p[0], p[1], p[2] ?? 0.5));
	return curveThrough(eased(pts, easing * pixel, widthEasing * pixel), lineStep * pixel);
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
 * @description The points eased along the line, each by a Gaussian over distance; the two ends stay where they are.
 *   Points further apart than the easing reaches, a quick pen's, are left exactly as they came.
 * @param spread - the Gaussian's spread for places, in the points' units
 * @param widthSpread - the same for widths
 */
function eased(pts: readonly (readonly number[])[], spread: number, widthSpread: number): InkPoint[] {
	const along = distances(pts);
	const total = along[pts.length - 1];
	return pts.map((p, i) => {
		// (No further than the nearer end, either way, so the ends don't drag the line in.)
		const room = Math.min(along[i], total - along[i]);
		let [x, y, places, width, widths] = [0, 0, 0, 0, 0];
		const take = (j: number) => {
			const away = Math.abs(along[j] - along[i]);
			if (away > room || away > 3 * Math.max(spread, widthSpread)) return false;
			if (away <= 3 * spread) {
				const w = Math.exp(-((away / spread) ** 2) / 2);
				x += pts[j][0] * w;
				y += pts[j][1] * w;
				places += w;
			}
			if (away <= 3 * widthSpread) {
				const w = Math.exp(-((away / widthSpread) ** 2) / 2);
				width += (pts[j][2] ?? 0.5) * w;
				widths += w;
			}
			return true;
		};
		for (let j = i; j >= 0 && take(j); ) j--;
		for (let j = i + 1; j < pts.length && take(j); ) j++;
		// (An end is itself alone, to the last bit.)
		return places === 1 ? inkPoint(p[0], p[1], width / widths) : inkPoint(x / places, y / places, width / widths);
	});
}

/**
 * @description The points of a smooth curve through every one of `pts`, about `step` apart: a centripetal Catmull-Rom,
 *   which never loops or overshoots between points however unevenly they're spaced (Yuksel et al., 2011).
 */
function curveThrough(pts: readonly InkPoint[], step: number): InkPoint[] {
	const out: InkPoint[] = [pts[0]];
	const mirrored = (end: InkPoint, next: InkPoint): readonly number[] => [2 * end[0] - next[0], 2 * end[1] - next[1]];
	/** The share of the curve's time between two points: the square root of how far apart they are. */
	const time = (a: readonly number[], b: readonly number[]) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1e-6;
	for (let i = 0; i < pts.length - 1; i++) {
		const b = pts[i];
		const c = pts[i + 1];
		const a = pts[i - 1] ?? mirrored(b, c);
		const d = pts[i + 2] ?? mirrored(c, b);
		const [ab, bc, cd] = [time(a, b), time(b, c), time(c, d)];
		const leave = (k: 0 | 1) => bc * ((b[k] - a[k]) / ab - (c[k] - a[k]) / (ab + bc) + (c[k] - b[k]) / bc);
		const arrive = (k: 0 | 1) => bc * ((c[k] - b[k]) / bc - (d[k] - b[k]) / (bc + cd) + (d[k] - c[k]) / cd);
		const [leaveX, leaveY, arriveX, arriveY] = [leave(0), leave(1), arrive(0), arrive(1)];
		const n = Math.max(1, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / step));
		for (let k = 1; k < n; k++) {
			const t = k / n;
			const t2 = t * t;
			const t3 = t2 * t;
			const [h00, h10, h01, h11] = [2 * t3 - 3 * t2 + 1, t3 - 2 * t2 + t, -2 * t3 + 3 * t2, t3 - t2];
			out.push(inkPoint(h00 * b[0] + h10 * leaveX + h01 * c[0] + h11 * arriveX, h00 * b[1] + h10 * leaveY + h01 * c[1] + h11 * arriveY, b[2] + (c[2] - b[2]) * t));
		}
		out.push(c);
	}
	return out;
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
function distances(line: readonly (readonly number[])[]): number[] {
	const out = [0];
	for (let i = 1; i < line.length; i++) out.push(out[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
	return out;
}

/** The line with widths that swell and thin along it, as a brush pen held loosely (on top of any recorded width). */
function varied(line: number[][], seed: string, size: number): number[][] {
	const start = hash(seed);
	const along = distances(line);
	const span = size * 11.5;
	return line.map(([x, y, p], i) => [x, y, Math.min(1, Math.max(0.05, p * (0.3 + 1.6 * noise(start, along[i] / span))))]);
}

/** The slant a calligraphy nib is held at, in radians (up and to the right, as a right hand holds it). */
const nibSlant = -Math.PI / 4;

/**
 * The line with the widths a calligraphy nib gives: broad where it goes across the nib's slant, thin where
 * it goes along it (on top of any recorded width, which still thins or swells it). The way it goes is
 * read over `reach` to either side, so a shaky hand doesn't flicker the width. (A distance, not a number of points:
 * those are closer together while a stroke is drawn than once it's saved, and its width would change as the pen lifts.)
 */
function nibbed(line: number[][], reach: number): number[][] {
	const along = distances(line);
	let [from, to] = [0, 0];
	return line.map(([x, y, p], i) => {
		while (along[i] - along[from] > reach) from++;
		while (to < line.length - 1 && along[to] - along[i] < reach) to++;
		const [a, b] = [line[from], line[to]];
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
		const shift = (noise(start, along[i] / (size * 8)) - 0.5) * 2 * amount;
		return [x - ((b[1] - a[1]) / d) * shift, y + ((b[0] - a[0]) / d) * shift, p];
	});
}
