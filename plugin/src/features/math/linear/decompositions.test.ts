/*
	The decompositions graded by what defines them, over seeded random matrices of every shape and kind
	(real, complex, symmetric, rank-deficient, with repeated eigenvalues): QR multiplies back to A with
	orthonormal Q and triangular R; the SVD multiplies back with orthonormal U and V and sorted values; each
	eigenpair satisfies Av = λv with v of length 1. Hand-checked answers pin the conventions (order, sign).
*/

import { describe, expect, test } from 'bun:test'
import { determinant, factor, inverse, multiply, rank } from './elimination'
import { complexField, exactField, realField } from './field'
import { eigen } from './eigen'
import { qr } from './qr'
import { minus, modulus, pair, plus, times, type Pair } from './rotation'
import { svd } from './svd'
import { complex, exact } from '../value'

/** A seeded source of numbers in [-1, 1), so every run sees the same matrices. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0
		return state / 2 ** 31 - 1
	}
}

/** A random m×n matrix; complex when asked. */
function randomMatrix(next: () => number, rows: number, cols: number, isComplex: boolean): Pair[][] {
	return Array.from({ length: rows }, () => Array.from({ length: cols }, () => pair(next() * 10, isComplex ? next() * 10 : 0)))
}

/** The product of two complex matrices. */
function product(a: Pair[][], b: Pair[][]): Pair[][] {
	return a.map((row) => b[0].map((_, j) => row.reduce((total, value, k) => plus(total, times(value, b[k][j])), pair(0))))
}

/** The conjugate transpose. */
const adjoint = (a: Pair[][]): Pair[][] => a[0].map((_, j) => a.map((row) => pair(row[j].re, -row[j].im)))

/** The largest entry-wise distance between two matrices. */
function distance(a: Pair[][], b: Pair[][]): number {
	return Math.max(...a.flatMap((row, i) => row.map((value, j) => modulus(minus(value, b[i][j])))))
}

/** The identity of a size. */
const eye = (size: number): Pair[][] => Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => pair(i === j ? 1 : 0)))

/** Real numbers as pairs. */
const pairs = (rows: number[][]): Pair[][] => rows.map((row) => row.map((value) => pair(value)))

const shapes: [number, number][] = [
	[1, 1],
	[2, 2],
	[3, 3],
	[5, 5],
	[8, 8],
	[4, 2],
	[2, 4],
	[6, 3]
]

describe('QR', () => {
	for (const isComplex of [false, true]) {
		for (const [rows, cols] of shapes) {
			test(`${rows}×${cols} ${isComplex ? 'complex' : 'real'}: Q·R = A, Q orthonormal, R triangular with a real diagonal ≥ 0`, () => {
				const a = randomMatrix(seeded(rows * 31 + cols), rows, cols, isComplex)
				const { q, r } = qr(a)
				const k = Math.min(rows, cols)
				expect(q.length).toBe(rows)
				expect(q[0].length).toBe(k)
				expect(r.length).toBe(k)
				expect(distance(product(q, r), a)).toBeLessThan(1e-12)
				expect(distance(product(adjoint(q), q), eye(k))).toBeLessThan(1e-13)
				r.forEach((row, i) => {
					row.slice(0, i).forEach((value) => expect(modulus(value)).toBe(0))
					expect(row[i].im).toBe(0)
					expect(row[i].re).toBeGreaterThanOrEqual(0)
				})
				if (!isComplex) expect(q.flat().every((value) => value.im === 0)).toBe(true)
			})
		}
	}
})

describe('SVD', () => {
	for (const [rows, cols] of shapes) {
		test(`${rows}×${cols}: U·S·Vᵀ = A, U and V orthonormal, values sorted`, () => {
			const a = randomMatrix(seeded(rows * 7 + cols), rows, cols, false)
			const found = svd(a.map((row) => row.map((value) => value.re)))!
			const k = Math.min(rows, cols)
			const u = pairs(found.u)
			const v = pairs(found.v)
			const s = pairs(found.values.map((value, i) => found.values.map((_, j) => (i === j ? value : 0))))
			expect(distance(product(product(u, s), adjoint(v)), a)).toBeLessThan(1e-12)
			expect(distance(product(adjoint(u), u), eye(k))).toBeLessThan(1e-13)
			expect(distance(product(adjoint(v), v), eye(k))).toBeLessThan(1e-13)
			expect([...found.values].sort((x, y) => y - x)).toEqual(found.values)
			// The sign rule, wide matrices included: each column of V has its largest entry positive.
			for (let col = 0; col < k; col++) {
				const column = found.v.map((row) => row[col])
				const largest = Math.max(...column.map(Math.abs))
				expect(column.find((value) => Math.abs(value) >= largest * (1 - 1e-9))).toBeGreaterThan(0)
			}
		})
	}

	test('a rank-deficient matrix: zero singular values, and U is still orthonormal', () => {
		const found = svd([
			[1, 2, 3],
			[2, 4, 6],
			[1, 1, 1]
		])!
		expect(found.values[2]).toBe(0)
		expect(found.values[1]).toBeGreaterThan(0.1)
		expect(distance(product(adjoint(pairs(found.u)), pairs(found.u)), eye(3))).toBeLessThan(1e-13)
		const zero = svd([
			[0, 0],
			[0, 0]
		])!
		expect(zero.values).toEqual([0, 0])
		expect(distance(product(adjoint(pairs(zero.u)), pairs(zero.u)), eye(2))).toBeLessThan(1e-15)
	})

	test('hand-checked: {3, 0; 4, 5} has singular values 3√5 and √5', () => {
		const found = svd([
			[3, 0],
			[4, 5]
		])!
		expect(found.values[0]).toBeCloseTo(3 * Math.sqrt(5), 13)
		expect(found.values[1]).toBeCloseTo(Math.sqrt(5), 13)
		// The sign rule: each column of V has its largest entry positive.
		for (let col = 0; col < 2; col++) {
			const column = found.v.map((row) => row[col])
			expect(column.reduce((best, value) => (Math.abs(value) > Math.abs(best) ? value : best))).toBeGreaterThan(0)
		}
	})
})

describe('eigenvalues and eigenvectors', () => {
	/** Checks every eigenpair: Av = λv and |v| = 1. */
	function checkPairs(a: Pair[][], tolerance: number) {
		const found = eigen(a)!
		expect(found.values.length).toBe(a.length)
		found.values.forEach((lambda, i) => {
			const v = found.vectors[i]
			const av = product(
				a,
				v.map((value) => [value])
			)
			const lv = v.map((value) => [times(lambda, value)])
			expect(distance(av, lv)).toBeLessThan(tolerance)
			expect(Math.hypot(...v.map(modulus))).toBeCloseTo(1, 12)
		})
		return found
	}

	for (const size of [1, 2, 3, 4, 6, 9]) {
		test(`${size}×${size} real, symmetric and complex: Av = λv for every pair`, () => {
			const next = seeded(size * 101)
			const real = randomMatrix(next, size, size, false)
			const found = checkPairs(real, 1e-9)
			// A real matrix's complex eigenvalues come in conjugate pairs.
			const imaginary = found.values.map((value) => value.im).sort((x, y) => x - y)
			expect(imaginary.map((value, i) => value + imaginary[imaginary.length - 1 - i]).every((sum) => Math.abs(sum) < 1e-9)).toBe(true)

			const symmetric = real.map((row, i) => row.map((value, j) => pair((value.re + real[j][i].re) / 2)))
			const sym = checkPairs(symmetric, 1e-10)
			expect(sym.values.every((value) => value.im === 0)).toBe(true)
			expect(sym.vectors.flat().every((value) => value.im === 0)).toBe(true)

			checkPairs(randomMatrix(next, size, size, true), 1e-9)
		})
	}

	test('hand-checked: {1, 2; 3, 4} has (5 ∓ √33) / 2, in order of real part', () => {
		const found = eigen(
			pairs([
				[1, 2],
				[3, 4]
			])
		)!
		expect(found.values[0].re).toBeCloseTo((5 - Math.sqrt(33)) / 2, 13)
		expect(found.values[1].re).toBeCloseTo((5 + Math.sqrt(33)) / 2, 13)
		expect(found.values.every((value) => value.im === 0)).toBe(true)
	})

	test('a rotation has ±i, conjugates ordered by imaginary part', () => {
		const found = eigen(
			pairs([
				[0, -1],
				[1, 0]
			])
		)!
		expect(found.values.map((value) => [value.re, Math.round(value.im * 1e12) / 1e12])).toEqual([
			[0, -1],
			[0, 1]
		])
		// Its eigenvectors are complex: (1, ±i)/√2 up to phase, with the largest entry real and positive.
		expect(found.vectors[0][0].re).toBeCloseTo(Math.SQRT1_2, 13)
		expect(found.vectors[0][0].im).toBe(0)
	})

	test('a repeated eigenvalue: the identity and a diagonal matrix give the unit vectors', () => {
		expect(eigen(eye(3))).toEqual({ values: [pair(1), pair(1), pair(1)], vectors: eye(3) })
		const found = eigen(
			pairs([
				[2, 0, 0],
				[0, 3, 0],
				[0, 0, 2]
			])
		)!
		expect(found.values).toEqual([pair(2), pair(2), pair(3)])
		expect(found.vectors[2]).toEqual([pair(0), pair(1), pair(0)])
	})

	test('a defective matrix: its one eigenvector, twice', () => {
		const found = eigen(
			pairs([
				[1, 1],
				[0, 1]
			])
		)!
		expect(found.values).toEqual([pair(1), pair(1)])
		expect(found.vectors).toEqual([
			[pair(1), pair(0)],
			[pair(1), pair(0)]
		])
	})

	test("a real matrix's eigenvalues keep its structure: exact conjugate pairs, and an odd one out real", () => {
		// P · J₃(2) · P⁻¹: a triple eigenvalue 2 with one eigenvector, which complex steps split into three values.
		const found = eigen(
			pairs([
				[0, 1, 0],
				[3, 1, 1],
				[23, -10, 5]
			])
		)!
		const complexOnes = found.values.filter((value) => value.im !== 0)
		expect(complexOnes.length).toBe(2)
		expect(complexOnes[0]).toEqual(pair(complexOnes[1].re, -complexOnes[1].im))
		const [low, high] = found.values.flatMap((value, i) => (value.im !== 0 ? [i] : []))
		expect(found.vectors[high]).toEqual(found.vectors[low].map((entry) => pair(entry.re, -entry.im + 0)))
		for (const value of found.values) expect(Math.hypot(value.re - 2, value.im)).toBeLessThan(1e-4)
	})

	test('a defective complex matrix: its one eigenvector twice, with no division by zero', () => {
		const found = eigen([
			[pair(1, 1), pair(1)],
			[pair(0), pair(1, 1)]
		])!
		expect(found.vectors).toEqual([
			[pair(1), pair(0)],
			[pair(1), pair(0)]
		])
	})

	test('a triangular matrix with a non-symmetric part and a zero eigenvalue', () => {
		const found = checkPairs(
			pairs([
				[0, 1, 2],
				[0, 3, 4],
				[0, 0, 5]
			]),
			1e-12
		)
		expect(found.values).toEqual([pair(0), pair(3), pair(5)])
	})

	test('eigenvalues far apart in size keep the small ones, in order', () => {
		const diagonal = (values: number[]) => pairs(values.map((value, i) => values.map((_, j) => (i === j ? value : 0))))
		expect(eigen(diagonal([1e6, 1e-7]))!.values).toEqual([pair(1e-7), pair(1e6)])
		expect(eigen(diagonal([1e13, 1]))!.values).toEqual([pair(1), pair(1e13)])
		expect(eigen(diagonal([1e7, 0.002, 0.001]))!.values).toEqual([pair(0.001), pair(0.002), pair(1e7)])
		expect(eigen(diagonal([1, 1e-13]))!.vectors).toEqual([
			[pair(0), pair(1)],
			[pair(1), pair(0)]
		])
		// A non-symmetric one, through the Schur form.
		const triangular = pairs([
			[1e6, 1],
			[0, 1e-7]
		])
		expect(eigen(triangular)!.values).toEqual([pair(1e-7), pair(1e6)])
	})

	test('a real eigenvalue repeated beside a complex pair: its eigenvectors are real, independent and Av = λv', () => {
		// A = P · blockdiag(1, 1, [[0, −1], [1, 0]]) · P⁻¹, P unit lower triangular so every entry stays whole.
		const p = [
			[1, 0, 0, 0],
			[2, 1, 0, 0],
			[-1, 3, 1, 0],
			[1, -2, 2, 1]
		]
		const block = [
			[1, 0, 0, 0],
			[0, 1, 0, 0],
			[0, 0, 0, -1],
			[0, 0, 1, 0]
		]
		const inverse = p.map((_, col) => {
			// Forward substitution for column col of P⁻¹.
			const x = [0, 0, 0, 0]
			for (let i = 0; i < 4; i++) x[i] = (i === col ? 1 : 0) - p[i].slice(0, i).reduce((total, value, k) => total + value * x[k], 0)
			return x
		})
		const inv = inverse[0].map((_, i) => inverse.map((column) => column[i]))
		const times4 = (a: number[][], b: number[][]) => a.map((row) => b[0].map((_, j) => row.reduce((total, value, k) => total + value * b[k][j], 0)))
		const a = pairs(times4(times4(p, block), inv))
		const found = checkPairs(a, 1e-9)
		const ones = found.values.flatMap((value, i) => (value.im === 0 ? [i] : []))
		expect(ones.length).toBe(2)
		for (const i of ones) {
			expect(found.values[i].re).toBeCloseTo(1, 12)
			expect(found.vectors[i].every((entry) => entry.im === 0)).toBe(true)
		}
		// Independent: the two real eigenvectors are orthonormal.
		const [first, second] = ones.map((i) => found.vectors[i].map((entry) => entry.re))
		expect(Math.abs(first.reduce((total, value, k) => total + value * second[k], 0))).toBeLessThan(1e-12)
	})
})

describe('elimination over each field', () => {
	test('exact: the determinant and inverse are exact fractions', () => {
		const a = [
			[exact(1n), exact(2n)],
			[exact(3n), exact(4n)]
		]
		expect(determinant(exactField, a)).toEqual(exact(-2n))
		expect(inverse(exactField, a)).toEqual([
			[exact(-2n), exact(1n)],
			[exact(3n, 2n), exact(-1n, 2n)]
		])
		expect(
			inverse(exactField, [
				[exact(1n), exact(2n)],
				[exact(2n), exact(4n)]
			])
		).toBeNull()
	})

	test('complex: A · A⁻¹ is the identity', () => {
		const a = randomMatrix(seeded(9), 4, 4, true).map((row) => row.map((value) => complex(value.re, value.im)))
		const inv = inverse(complexField, a)!
		const back = multiply(complexField, a, inv)
		back.forEach((row, i) => row.forEach((value, j) => expect(Math.hypot(value.re - (i === j ? 1 : 0), value.im)).toBeLessThan(1e-12)))
	})

	test('rank: by the same rule as a singular matrix', () => {
		expect(
			rank(realField, [
				[1, 2, 3],
				[4, 5, 6],
				[7, 8, 9]
			])
		).toBe(2)
		expect(rank(realField, [[0, 0]])).toBe(0)
		expect(
			rank(realField, [
				[1, 1e13],
				[0, 1]
			])
		).toBe(2)
		expect(
			rank(exactField, [
				[exact(1n, 3n), exact(1n)],
				[exact(1n), exact(3n)]
			])
		).toBe(1)
		expect(rank(realField, [[1], [2], [3]])).toBe(1)
	})

	test('a zero pivot gives way only to a non-zero one of the same size, never to NaN (an overflowed entry)', () => {
		expect(
			factor(realField, [
				[0, 1],
				[Number.NaN, 1]
			]).order
		).toEqual([0, 1])
		expect(
			factor(exactField, [
				[exact(0n), exact(1n)],
				[exact(1n, 10n ** 400n), exact(0n)]
			]).order
		).toEqual([1, 0])
	})

	test('factor is a true factorization even for a singular matrix: L·U = P·A', () => {
		const a = [
			[1, 2, 3],
			[2, 4, 6],
			[1, 0, 1]
		]
		const { lu, order, singular } = factor(realField, a)
		expect(singular).toBe(true)
		const l = lu.map((row, i) => row.map((value, j) => (j < i ? value : j === i ? 1 : 0)))
		const u = lu.map((row, i) => row.map((value, j) => (j >= i ? value : 0)))
		expect(multiply(realField, l, u)).toEqual(order.map((row) => a[row]))
	})
})
