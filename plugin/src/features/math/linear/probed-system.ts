/*
	──────────────────────────────
	   A linear system, read off by working it out
	──────────────────────────────
	A system known only as something to work out at a point: a note's bold equations (`variables/
	systems.ts`), SOLVE's equation in a list unknown (`functions/solve-for-list.ts`). If it is linear,
	f(x) = c + A·x, c is read off at 0 and each column of A at a unit point, and A x = −c is solved by
	elimination, as LINSOLVE solves (`elimination.ts`).

	→ KEY: linear is checked, not assumed: the model must also predict three more points, which mix signs,
	  fractions and sizes (about ±1.4, ±2.4 and ±1400), so a part that is only piecewise linear (ABS, MOD,
	  FLOOR, IF) is caught there unless every kink lies away from all of them.
	→ KEY: the solution is then worked out once more and must give 0 (exactly in exact arithmetic, to about 9
	  digits in floats), so a system that only looked linear refuses rather than gives a wrong answer.
	→ GOTCHA: a system linear at every point probed but not elsewhere (a kink beyond them) passes; its
	  solution is still checked, but it may have others this doesn't find.
*/

import { exact, isRich, type Exact, type Scalar } from '../value'
import { exactToNumber } from '../kinds/exact'
import { isCellError } from '../../sheets/model'
import { factor, multiply, rank, solveFactored, transpose } from './elimination'
import { fieldFor, inField, type Entry, type Field } from './field'

/**
 * What the system gives at one point: each equation's value (as many at every point), `null` where it can't
 * be worked out there, or `{ stop }` to stop altogether (an answer still being worked out).
 * @param point - a value for each unknown, in order: exact numbers, and at the end the solution, which is in
 *   floats or complex numbers where the system's arithmetic was
 */
export type Probe<Stop> = (point: readonly Scalar[]) => readonly Entry[] | null | { readonly stop: Stop }

/**
 * What solving gave: the one solution; `none` (the equations contradict) or `many` (they leave unknowns
 * free); `not linear`, including a solution that didn't check out; or the probe's reason to stop.
 */
export type ProbedSolution<Stop> =
	| { readonly kind: 'solved'; readonly values: readonly Scalar[] }
	| { readonly kind: 'none' | 'many' | 'not linear' }
	| { readonly kind: 'stopped'; readonly stop: Stop }

/** How close a float must come to count as the same, relative to the sizes involved (about 9 digits). */
const tolerance = 1e-9

/**
 * @description Solves a system known only through `probe`, if it is linear: m equations in `size`
 * unknowns, with one solution where the equations neither contradict nor leave an unknown free (more
 * equations than unknowns is fine when they agree).
 * @param size - how many unknowns
 * @param probe - works the system out at a point
 * @returns the solution's values in their exact form where the system's arithmetic was exact
 */
export function probedLinearSolution<Stop>(size: number, probe: Probe<Stop>): ProbedSolution<Stop> {
	const zero = Array.from({ length: size }, () => exact(0n) as Scalar)
	const unitPoints = zero.map((_, j) => zero.map((value, k) => (k === j ? exact(1n) : value)))
	// Near (±1.4…), of the other sign and a third larger, and far (±1400…), where a kink at 10 or 100 shows.
	const checks = [checkPoint(size, exact(1n)), checkPoint(size, exact(-5n, 3n)), checkPoint(size, exact(1000n))]

	const read: Entry[][] = []
	for (const point of [zero, ...unitPoints, ...checks]) {
		const entries = probe(point)
		if (entries === null) return { kind: 'not linear' }
		if ('stop' in entries) return { kind: 'stopped', stop: entries.stop }
		if (read.length > 0 && entries.length !== read[0].length) return { kind: 'not linear' }
		read.push(entries.map(wholeExactly))
	}
	if (read[0].length === 0) return { kind: 'many' }

	// The field is the model's (0 and the unit points): a check point may be worked out in floats where they
	// were whole numbers (Sheets' MMULT at a fraction), and is compared, not computed with.
	const model = read.slice(0, size + 1)
	const field = fieldFor(model.map((entries) => [entries])) as Field<unknown>
	const [origin, ...units] = model.map((entries) => inField(field, [entries])[0])
	// Rows are equations, columns unknowns: column j is the change from 0 to the j-th unit point.
	const matrix = origin.map((c, i) => units.map((unit) => field.sub(unit[i], c)))
	const predicted = (point: readonly unknown[]) => origin.map((c, i) => matrix[i].reduce((sum, a, j) => field.add(sum, field.mul(a, point[j])), c))
	for (const [n, point] of checks.entries()) {
		const actual = read[size + 1 + n]
		const expected = predicted(point.map((value) => field.from(value as Entry)))
		if (!expected.every((value, i) => agree(field, value, actual[i]))) return { kind: 'not linear' }
	}

	const solution = solveLinear(
		field,
		matrix,
		origin.map((c) => field.neg(c))
	)
	if (solution === 'none' || solution === 'many') return { kind: solution }
	return checkedSolution(field, matrix, origin, solution, probe)
}

/** A check point: each unknown a different fraction, signs alternating, scaled by `scale`. */
function checkPoint(size: number, { num, den }: Exact): Scalar[] {
	// ±(j + 10/7): never a whole number, so a FLOOR, MOD or ROUND step shows.
	return Array.from({ length: size }, (_, j) => exact((j % 2 === 0 ? 1n : -1n) * (7n * BigInt(j) + 10n) * num, 7n * den) as Scalar)
}

/**
 * A whole number worked out in floats as that number exactly: Sheets' MMULT answers in floats even inside
 * EXACTLY, and `{1, 2; 3, 4}` should still solve to 9/2, not 4.499999999999999.
 */
const wholeExactly = (entry: Entry): Entry => (typeof entry === 'number' && Number.isSafeInteger(entry) ? exact(BigInt(entry)) : entry)

/** Whether the model's value agrees with one worked out: exactly where both are exact, to about 9 digits otherwise. */
function agree(field: Field<unknown>, predicted: unknown, actual: Entry): boolean {
	if (field.kind === 'exact' && isRich(actual) && actual.kind === 'exact') return field.isZero(field.sub(predicted, field.from(actual)))
	const expected = field.scalar(predicted)
	if (isCellError(expected)) return false
	const [re, im] = partsOf(expected as Entry)
	const [actualRe, actualIm] = partsOf(actual)
	const size = Math.hypot(re - actualRe, im - actualIm)
	return size <= tolerance * Math.max(1, Math.hypot(re, im), Math.hypot(actualRe, actualIm))
}

/** An entry as a complex float's two parts. */
function partsOf(entry: Entry): [number, number] {
	if (typeof entry === 'number') return [entry, 0]
	return entry.kind === 'exact' ? [exactToNumber(entry), 0] : [entry.re, entry.im]
}

/**
 * The one x with A x = b, or why there is none: `none` where the equations contradict, `many` where they
 * leave an unknown free. More equations than unknowns that agree are solved through AᴴA x = Aᴴb, which
 * has the same single solution then.
 */
function solveLinear(field: Field<unknown>, matrix: unknown[][], rhs: unknown[]): unknown[] | 'none' | 'many' {
	const size = matrix[0].length
	const coefficientRank = rank(field, matrix)
	const augmentedRank = rank(
		field,
		matrix.map((row, i) => [...row, rhs[i]])
	)
	if (augmentedRank > coefficientRank) return 'none'
	if (coefficientRank < size) return 'many'
	const column = rhs.map((value) => [value])
	if (matrix.length === size) return solveFactored(field, factor(field, matrix), column).map(([x]) => x)
	const adjoint = transpose(field, matrix, true)
	return solveFactored(field, factor(field, multiply(field, adjoint, matrix)), multiply(field, adjoint, column)).map(([x]) => x)
}

/** The solution, once working the system out there gives 0 in every equation; `not linear` if it doesn't. */
function checkedSolution<Stop>(field: Field<unknown>, matrix: unknown[][], origin: unknown[], solution: unknown[], probe: Probe<Stop>): ProbedSolution<Stop> {
	const values: Scalar[] = []
	for (const x of solution) {
		const value = field.scalar(x)
		if (isCellError(value)) return { kind: 'not linear' }
		values.push(value)
	}
	const entries = probe(values)
	if (entries === null) return { kind: 'not linear' }
	if ('stop' in entries) return { kind: 'stopped', stop: entries.stop }
	// What a 0 is next to: the sizes of the terms that cancel to it.
	const scales = origin.map((c, i) => matrix[i].reduce<number>((sum, a, j) => sum + field.size(a) * field.size(solution[j]), field.size(c)))
	const vanishes = (entry: Entry, i: number) => (isRich(entry) && entry.kind === 'exact' ? entry.num === 0n : entrySize(entry) <= tolerance * scales[i])
	return entries.length === origin.length && entries.every(vanishes) ? { kind: 'solved', values } : { kind: 'not linear' }
}

/** An entry's magnitude as a float. */
const entrySize = (entry: Entry): number => Math.hypot(...partsOf(entry))
