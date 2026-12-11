/*
	Fits as few smooth cubic Bézier curves as it can to a run of drawn points, never straying more than
	`error` from any of them (Philip J. Schneider, "An Algorithm for Automatically Fitting Digitized
	Curves", Graphics Gems, 1990, the method Paper.js uses to simplify paths).

	→ KEY: this is what makes a drawn line smooth without making it imprecise. Hand wobble smaller than
	  `error` is drawn as one smooth curve; anything bigger (a squiggle, a loop) gets curves of its own,
	  because the fit is split wherever it misses a point by more than `error`.
	→ Pure, and blind to corners: `ink.ts` cuts the line at corners first and fits each piece.
*/

/** A point. */
interface P {
	x: number;
	y: number;
}

/** One cubic Bézier curve, and which of the fitted points it covers. */
export interface Curve {
	p0: P;
	c1: P;
	c2: P;
	p3: P;
	/** The first and last of the fitted points it runs through (indices). */
	from: number;
	to: number;
}

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: P, k: number): P => ({ x: a.x * k, y: a.y * k });
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y;
const length = (a: P) => Math.hypot(a.x, a.y);
const unit = (a: P): P => {
	const l = length(a);
	return l ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

/** The point at `t` (0–1) along a curve. */
export function pointOn(c: Pick<Curve, 'p0' | 'c1' | 'c2' | 'p3'>, t: number): P {
	const s = 1 - t;
	const a = s * s * s;
	const b = 3 * s * s * t;
	const d = 3 * s * t * t;
	const e = t * t * t;
	return { x: a * c.p0.x + b * c.c1.x + d * c.c2.x + e * c.p3.x, y: a * c.p0.y + b * c.c1.y + d * c.c2.y + e * c.p3.y };
}

/** The curve's first and second derivative at `t`. */
function slopes(c: Curve, t: number): [P, P] {
	const s = 1 - t;
	const d1 = add(add(scale(sub(c.c1, c.p0), 3 * s * s), scale(sub(c.c2, c.c1), 6 * s * t)), scale(sub(c.p3, c.c2), 3 * t * t));
	const d2 = add(scale(add(sub(c.c2, scale(c.c1, 2)), c.p0), 6 * s), scale(add(sub(c.p3, scale(c.c2, 2)), c.c1), 6 * t));
	return [d1, d2];
}

/**
 * The fewest curves through `points` (in order) that stay within `error` of every one. The curves
 * join smoothly; the first starts at the first point and the last ends at the last.
 *
 * @param error - The furthest a point may be from the curves, in the points' units.
 */
export function fitCurves(points: readonly P[], error: number): Curve[] {
	const pts = points.filter((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
	if (pts.length < 2) return [];
	const out: Curve[] = [];
	const last = pts.length - 1;
	fitPart(pts, 0, last, endTangent(pts, 0, 1, error), endTangent(pts, last, -1, error), error, out);
	return out;
}

/**
 * The middle of the points from `i` on (`way` 1) or back (-1), as far as `reach` along the line
 * and not past `stop`: a steadier place to aim at than any one point, which a trembling hand sets.
 */
function ahead(pts: P[], i: number, way: 1 | -1, reach: number, stop: number): P {
	let sum = { x: 0, y: 0 };
	let count = 0;
	let along = 0;
	for (let j = i + way; way > 0 ? j <= stop : j >= stop; j += way) {
		along += length(sub(pts[j], pts[j - way]));
		if (along > reach && count) break;
		sum = add(sum, pts[j]);
		count++;
	}
	return count ? scale(sum, 1 / count) : pts[i];
}

/** How far to look along the line for a direction: wobble of up to `error` evens out over it. */
const steadyReach = (error: number) => error * 8;

/** Which way the line leaves an end: toward the middle of the points a little way in. */
function endTangent(pts: P[], end: number, way: 1 | -1, error: number): P {
	const toward = unit(sub(ahead(pts, end, way, steadyReach(error), way > 0 ? pts.length - 1 : 0), pts[end]));
	return toward.x || toward.y ? toward : unit(sub(pts[end + way], pts[end]));
}

/** Fits points `first`–`last`, leaving along `tan1` and arriving back along `tan2`; splits where it can't. */
function fitPart(pts: P[], first: number, last: number, tan1: P, tan2: P, error: number, out: Curve[]) {
	const error2 = error * error;
	if (last - first === 1) {
		const reach = length(sub(pts[last], pts[first])) / 3;
		out.push({ p0: pts[first], c1: add(pts[first], scale(tan1, reach)), c2: add(pts[last], scale(tan2, reach)), p3: pts[last], from: first, to: last });
		return;
	}

	let u = chordLengths(pts, first, last);
	let split = Math.floor((first + last) / 2);
	for (let attempt = 0; attempt < 5; attempt++) {
		const curve = bestCurve(pts, first, last, u, tan1, tan2);
		const worst = furthest(pts, first, last, curve, u);
		if (worst.distance2 <= error2) {
			out.push(curve);
			return;
		}
		split = worst.index;
		// Far off: no nudging of the points' places along the curve will fix it.
		if (worst.distance2 > error2 * 4) break;
		const nudged = reparameterize(pts, first, curve, u);
		if (!nudged) break;
		u = nudged;
	}

	// Two parts, meeting smoothly at the worst point.
	split = Math.min(last - 1, Math.max(first + 1, split));
	// The way through the split, from the points either side of it (not just its neighbours).
	let middle = unit(sub(ahead(pts, split, -1, steadyReach(error), first), ahead(pts, split, 1, steadyReach(error), last)));
	if (!middle.x && !middle.y) middle = unit(sub(pts[split - 1], pts[split + 1]));
	fitPart(pts, first, split, tan1, middle, error, out);
	fitPart(pts, split, last, scale(middle, -1), tan2, error, out);
}

/** Each point's place along the run (0–1), by distance. */
function chordLengths(pts: P[], first: number, last: number): number[] {
	const u = [0];
	for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + length(sub(pts[i], pts[i - 1])));
	const total = u[u.length - 1] || 1;
	return u.map((d) => d / total);
}

/** The curve from `first` to `last` along the given tangents whose handle lengths fit the points best (least squares). */
function bestCurve(pts: P[], first: number, last: number, u: number[], tan1: P, tan2: P): Curve {
	const p0 = pts[first];
	const p3 = pts[last];
	let c00 = 0;
	let c01 = 0;
	let c11 = 0;
	let x0 = 0;
	let x1 = 0;
	for (let i = 0; i < u.length; i++) {
		const t = u[i];
		const s = 1 - t;
		const b0 = s * s * s;
		const b1 = 3 * s * s * t;
		const b2 = 3 * s * t * t;
		const b3 = t * t * t;
		const a0 = scale(tan1, b1);
		const a1 = scale(tan2, b2);
		c00 += dot(a0, a0);
		c01 += dot(a0, a1);
		c11 += dot(a1, a1);
		const rest = sub(pts[first + i], add(scale(p0, b0 + b1), scale(p3, b2 + b3)));
		x0 += dot(a0, rest);
		x1 += dot(a1, rest);
	}
	const span = length(sub(p3, p0));
	const det = c00 * c11 - c01 * c01;
	let alpha1 = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0;
	let alpha2 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
	// Handles pointing backwards, or flung far out, make loops: fall back to a third of the way.
	const tiny = 1e-6 * span;
	if (alpha1 < tiny || alpha2 < tiny || alpha1 > span * 2 || alpha2 > span * 2) alpha1 = alpha2 = span / 3;
	return { p0, c1: add(p0, scale(tan1, alpha1)), c2: add(p3, scale(tan2, alpha2)), p3, from: first, to: last };
}

/** The point furthest from the curve (squared distance), and which it is. */
function furthest(pts: P[], first: number, last: number, curve: Curve, u: number[]): { distance2: number; index: number } {
	let distance2 = 0;
	let index = Math.floor((first + last) / 2);
	for (let i = first + 1; i < last; i++) {
		const d = sub(pointOn(curve, u[i - first]), pts[i]);
		const d2 = dot(d, d);
		if (d2 >= distance2) {
			distance2 = d2;
			index = i;
		}
	}
	return { distance2, index };
}

/** Each point's place along the curve, moved to where the curve comes nearest it (Newton–Raphson); null if they'd go out of order. */
function reparameterize(pts: P[], first: number, curve: Curve, u: number[]): number[] | null {
	const next = u.map((t, i) => {
		const [d1, d2] = slopes(curve, t);
		const off = sub(pointOn(curve, t), pts[first + i]);
		const denominator = dot(d1, d1) + dot(off, d2);
		return denominator ? Math.min(1, Math.max(0, t - dot(off, d1) / denominator)) : t;
	});
	for (let i = 1; i < next.length; i++) if (next[i] <= next[i - 1]) return null;
	return next;
}
