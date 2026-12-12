import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { mathJobsFixture } from '../math/jobs-fixture'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { noteDataContext } from '../charts/note-data'
import type { ChartBlockState as ChartBlockStateType } from '../charts/chart-block.svelte'
import { chartContextFor } from '../drawings/chart-host'
import { chartData } from '../drawings/chart-element'
import { drawingBlock } from '../drawings/format'
import { drawingPlot } from '../drawings/plot-element'
import { valuesFor } from '../drawings/text'
import { bindingResult } from '../drawings/values'
import type { PlotBlockState as PlotBlockStateType } from '../plots/plot-block.svelte'
import { spreadsheetWith } from '../sheets/engine/workbook-fixture'
import { plotDefinition, isSheetPlot, type SheetChartData, type Spreadsheet } from '../sheets/model'
import type { SheetSession as SheetSessionType } from '../sheets/session.svelte'
import { sheetPlotParts } from '../sheets/sheet-plots'
import { VariablesService } from './service'

/*
	RAND and NOW where values are worked out outside a note's own evaluation: a chart's cells, a plot's
	samples (in a note, a drawing and a spreadsheet), a drawing's shape settings. Each of them works its
	values out again whenever an answer arrives (`values-arrived`), so each must read its note's seeded
	source (`VariablesService.volatileAt`), or `MATHJS.EVALUATE(RAND())` asks for a new job on every
	drawing, for ever. The oracle: drawing again and again sends ONE job.
*/

const path = 'Here.md'
const app = {
	vault: { getFileByPath: (p: string) => ({ path: p, extension: 'md', basename: p.replace(/\.md$/, '') }) },
	metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => ({}) },
	workspace: { getLeavesOfType: () => [], trigger: () => {} }
} as unknown as App
const plugin = { app, settings: { data: { variables: { enabled: true } } } } as unknown as OxidianPlugin
const noTimers = { setTimer: () => 0, clearTimer: () => {} }

let engine: ReturnType<typeof mathJobsFixture>
let service: VariablesService
beforeEach(() => {
	engine = mathJobsFixture()
	service = new VariablesService(app, noTimers)
})
afterEach(() => engine.dispose())

/** The distinct jobs asked for so far (the engine runs one at a time, so the jobs SENT would hide the rest). */
const asked = () => engine.jobs.size

let runes: CompiledRunes[] = []
let ChartBlockState: typeof ChartBlockStateType
let PlotBlockState: typeof PlotBlockStateType
let SheetSession: typeof SheetSessionType
beforeAll(async () => {
	const charts = await compileRunes(join(import.meta.dir, '../charts'), ['chart-block'])
	const plots = await compileRunes(join(import.meta.dir, '../plots'), ['plot-block'])
	const sheets = await compileRunes(join(import.meta.dir, '../sheets'), ['session', 'markdown-cells'])
	runes = [charts, plots, sheets]
	ChartBlockState = (await charts.load<{ ChartBlockState: typeof ChartBlockStateType }>('chart-block')).ChartBlockState
	PlotBlockState = (await plots.load<{ PlotBlockState: typeof PlotBlockStateType }>('plot-block')).PlotBlockState
	SheetSession = (await sheets.load<{ SheetSession: typeof SheetSessionType }>('session')).SheetSession
})
afterAll(() => {
	for (const compiled of runes) compiled.remove()
})

describe('drawn again and again, RAND asks for one job', () => {
	test('a chart block in a note; an edit (any note changing) draws afresh', async () => {
		const state = new ChartBlockState((text, position) => noteDataContext(app, service, path, text, position, true))
		state.noteText = '**$a = 1**\n'
		state.position = 12
		state.saved = { definition: { type: 'bar', data: { rows: [['$a * MATHJS.EVALUATE(RAND())']] } } } as never
		for (let i = 0; i < 4; i++) {
			void state.data
			state.version++
		}
		expect(asked()).toBe(1)

		await engine.answer('0.5')
		state.version++
		expect(state.data).toMatchObject({ table: { rows: [[0.5]] } })
		expect(asked()).toBe(1)

		service.invalidate()
		state.version++
		void state.data
		expect(asked()).toBe(2)
	})

	test('a plot block in a note', () => {
		const state = new PlotBlockState(
			() => null,
			(position) => (place) => service.volatileAt(path, `${position} plot ${place}`)
		)
		state.source = 'y = MATHJS.EVALUATE(RAND())'
		for (let i = 0; i < 4; i++) {
			state.figure.curves[0].y!(1)
			state.version++
		}
		expect(asked()).toBe(1)

		// Each sample its own: `y = RAND()` is noise, not a flat line.
		state.source = 'y = RAND()'
		const noise = state.figure.curves[0].y!
		expect(noise(1)).not.toBe(noise(2))
		state.version++
		expect(state.figure.curves[0].y!(1)).toBe(noise(1))

		// A slider's range is worked out on its own too.
		state.source = 'y = $a\n$a from 0 to MATHJS.EVALUATE(RAND())'
		for (let i = 0; i < 3; i++) {
			void state.sliders
			state.version++
		}
		expect(asked()).toBe(2)
	})

	test('a drawing’s plot, its chart and a shape’s setting (two shapes apart)', () => {
		const noteText = `**$a = 1**\n\n${drawingBlock({ version: 1, elements: [] })}\n`
		const context = () => chartContextFor(app, service, path, noteText, valuesFor(plugin, service, noteText, path))
		for (let i = 0; i < 3; i++) drawingPlot('y = MATHJS.EVALUATE(RAND())', context()).figure.curves[0].y!(1)
		expect(asked()).toBe(1)
		// Two plots in one drawing read RAND apart (else this one is exactly the other plus 1).
		const lower = drawingPlot('y = RAND()', context()).figure.curves[0].y!(1)!
		expect(drawingPlot('y = RAND() + 1', context()).figure.curves[0].y!(1)).not.toBe(lower + 1)

		const chart = { type: 'bar', data: { rows: [['$a * MATHJS.EVALUATE(RAND())']] } }
		for (let i = 0; i < 3; i++) chartData(chart, context())
		expect(asked()).toBe(2)

		for (let i = 0; i < 3; i++) bindingResult('MATHJS.EVALUATE(RAND())', valuesFor(plugin, service, noteText, path)!, 'shape-a')
		expect(asked()).toBe(3)
		// Another shape with the same setting reads RAND apart, as before RAND was seeded.
		bindingResult('MATHJS.EVALUATE(RAND())', valuesFor(plugin, service, noteText, path)!, 'shape-b')
		expect(asked()).toBe(4)
	})

	test('a plot on a spreadsheet, RAND in its own expression; changing the spreadsheet draws afresh', () => {
		const plot: SheetChartData = { chart: 'p1', name: 'Plot', sheet: 's1', anchor: { cell: 'D2', dx: 0, dy: 0, width: 480, height: 300 }, definition: plotDefinition('y = MATHJS.EVALUATE(RAND())') }
		const spreadsheet: Spreadsheet = { ...spreadsheetWith({ A1: '1' }), charts: [plot] }
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof SheetSessionType>[0])
		session.load(spreadsheet, true)
		const parts = () => sheetPlotParts(session, session.spreadsheet.charts.find(isSheetPlot)!)
		for (let i = 0; i < 3; i++) parts().figure.curves[0].y!(1)
		expect(asked()).toBe(1)

		session.load({ ...spreadsheet, cells: [] }, false)
		parts().figure.curves[0].y!(1)
		expect(asked()).toBe(2)
	})

	test('a plot on a spreadsheet reading a cell its sample stands in for (RAND in the cell, in the plot’s own copy)', () => {
		// The copy is made again whenever the spreadsheet's values change, as each arriving answer does.
		const plot: SheetChartData = { chart: 'p1', name: 'Plot', sheet: 's1', anchor: { cell: 'D2', dx: 0, dy: 0, width: 480, height: 300 }, definition: plotDefinition('y = {{B2}}\n$x in A2') }
		const spreadsheet: Spreadsheet = { ...spreadsheetWith({ A2: '1', B2: '=MATHJS.EVALUATE(A2 + RAND())' }), charts: [plot] }
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof SheetSessionType>[0])
		session.load(spreadsheet, true)
		const before = asked()
		for (let i = 0; i < 5; i++) sheetPlotParts(session, session.spreadsheet.charts.find(isSheetPlot)!).figure.curves[0].y!(1)
		expect(asked() - before).toBe(1)
	})
})
