import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mathJobsFixture } from '../math/jobs-fixture'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import type { Resolver } from '../variables/expression'
import { compilePlot, plotFigure } from './plot-model'
import type { PlotBlockState as PlotBlockStateType } from './plot-block.svelte'
import { parsePlotSource } from './plot-source'
import { seededSource } from '../variables/volatile'

/*
	A plot whose curve runs a maths job for every sample (`MATHJS.EVALUATE`): sampling stops at the first
	answer still being worked out, so a drawing asks for one new answer, not one per sample; the plot
	block draws a new figure when values arrive, rather than keeping the one that was waiting.
*/

const noNote: Resolver = { variable: (name) => ({ error: `no $${name}` }), reference: () => ({ error: 'none' }) }
const xs = Array.from({ length: 50 }, (_, i) => i - 25)

let engine: ReturnType<typeof mathJobsFixture>
afterEach(() => engine.dispose())

describe('sampling a curve of maths jobs', () => {
	test('stops at the first answer still being worked out: one job per drawing, and the figure says it waits', async () => {
		engine = mathJobsFixture()
		const plot = compilePlot(parsePlotSource('y = MATHJS.EVALUATE($x)'), noNote)

		const first = plotFigure(plot)
		expect(xs.map((x) => first.curves[0].y!(x))).toEqual(xs.map(() => null))
		engine.start()
		expect(engine.sent()).toEqual(['mathjs.evaluate("-25")'])
		// (Not merely queued behind it: the cache was asked for that one answer alone.)
		expect(engine.jobs.size).toBe(1)
		expect(first.jobs.first?.job.key).toBe('mathjs.evaluate["-25"]')

		await engine.answer('-25')
		const second = plotFigure(plot)
		expect(xs.slice(0, 3).map((x) => second.curves[0].y!(x))).toEqual([-25, null, null])
		engine.start()
		expect(engine.sent()).toHaveLength(2)
	})
})

describe('a plot block', () => {
	let runes: CompiledRunes
	let PlotBlockState: typeof PlotBlockStateType
	beforeAll(async () => {
		runes = await compileRunes(import.meta.dir, ['plot-block'])
		const loaded = await runes.load<{ PlotBlockState: typeof PlotBlockStateType }>('plot-block')
		PlotBlockState = loaded.PlotBlockState
	})
	afterAll(() => runes.remove())

	test('draws a new figure when values arrive while its last one waited; keeps one that didn’t', async () => {
		engine = mathJobsFixture()
		const state = new PlotBlockState(
			() => noNote,
			() => () => seededSource(1, new Date(0))
		)
		state.source = 'y = MATHJS.EVALUATE($x)'
		const waiting = state.figure
		waiting.curves[0].y!(1)
		await engine.answer('1')
		state.version++
		const next = state.figure
		expect(next).not.toBe(waiting)
		expect(next.curves[0].y!(1)).toBe(1)

		state.source = 'y = $x'
		const plain = state.figure
		plain.curves[0].y!(1)
		state.version++
		expect(state.figure).toBe(plain)
	})
})
