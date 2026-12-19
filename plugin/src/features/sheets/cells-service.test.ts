import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

/*
	`SheetCells` against a stand-in vault: notes with text and frontmatter, read asynchronously (a read
	can be held back to stand for "still loading"). Wired as `sheets/index.ts` wires it: Variables reads
	cells through `readCells` and blocks' named cells through `blockCells`.
*/

// cells-service reaches Obsidian at run time only for `MarkdownView` (and Live Preview's fields, through its import).
mock.module('obsidian', () => ({
	...obsidianStandIns,
	MarkdownView: class {},
	editorLivePreviewField: {},
	editorInfoField: {},
	setIcon: () => {},
	Menu: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { SheetCells } = await import('./cells-service')
const { VariablesService } = await import('../variables/service')
const { evaluateFormula } = await import('../variables/spreadsheet-functions')
const { Workbook } = await import('./engine/workbook')
const { sheetBlock } = await import('./format')
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { isRich } = await import('../math/value')
const { resolveData } = await import('../charts/resolve-data')
const { mathJobsFixture } = await import('../math/jobs-fixture')
const { nextVariables } = await import('../variables/frontmatter')

/** `#valuesArrived` waits on `window.setTimeout`; bun has no `window` (put back afterwards for other files). */
const hadWindow = 'window' in globalThis
beforeAll(() => {
	if (!hadWindow) (globalThis as { window?: unknown }).window = globalThis
})
afterAll(() => {
	if (!hadWindow) delete (globalThis as { window?: unknown }).window
})

/** A note of the stand-in vault: its text (a spreadsheet note's, for `cells`) and frontmatter. */
interface NoteSpec {
	cells?: Record<string, string>
	text?: string
	frontmatter?: Record<string, unknown>
}

/** A spreadsheet note's text holding `cells`. */
const sheetNote = (cells: Record<string, string>) => `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(cells))}\n`

/**
 * A stand-in vault with `SheetCells` and `VariablesService` wired up. `hold()` makes reads wait until
 * `release()`, as a note being read in the background does.
 */
function setup(notes: Record<string, NoteSpec>) {
	const files = new Map<string, { file: TFile; text: string; frontmatter: Record<string, unknown> }>()
	for (const [name, spec] of Object.entries(notes)) {
		const file = { path: `${name}.md`, basename: name, extension: 'md', stat: { mtime: 1 } } as unknown as TFile
		const frontmatter = { ...(spec.cells ? { 'oxidian-sheet': true } : {}), ...spec.frontmatter }
		files.set(file.path, { file, text: spec.cells ? sheetNote(spec.cells) : (spec.text ?? ''), frontmatter })
	}
	let holding = false
	const waiting: (() => void)[] = []
	const triggered: string[] = []
	const app = {
		vault: {
			getFileByPath: (path: string) => files.get(path)?.file ?? null,
			getMarkdownFiles: () => [...files.values()].map((n) => n.file),
			cachedRead: (file: TFile) =>
				new Promise<string>((resolve) => {
					const answer = () => resolve(files.get(file.path)!.text)
					if (holding) waiting.push(answer)
					else answer()
				}),
			// (The vault's own events never fire here.)
			on: () => ({})
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: files.get(file.path)?.frontmatter }),
			getFirstLinkpathDest: (name: string) => [...files.values()].find((n) => n.file.basename === name)?.file ?? null,
			on: () => ({})
		},
		workspace: { getLeavesOfType: () => [], trigger: (name: string) => void triggered.push(name) }
	}
	const service = new VariablesService(app as never)
	const cells = new SheetCells({ app, registerEvent: () => {}, register: () => {} } as never, service, () => true)
	cells.register()
	service.cellReader = (file, ref) => cells.readCells(file, ref)
	service.sheetBlockReader = (file, source, resolver) => cells.blockCells(file, source, resolver)
	const file = (name: string) => files.get(`${name}.md`)!.file
	return {
		service,
		cells,
		file,
		triggered,
		hold: () => void (holding = true),
		/** Reads every spreadsheet note once and waits for their text, as a vault some time after opening. */
		ready: async () => {
			for (const note of files.values()) if (note.frontmatter['oxidian-sheet']) cells.readCells(note.file, { range: rangeOf('A1'), text: 'A1' })
			await Bun.sleep(80)
		},
		/** Answers the reads held back, and waits for what follows them (the 50 ms "values arrived"). */
		release: async () => {
			holding = false
			for (const answer of waiting.splice(0)) answer()
			await Bun.sleep(80)
		},
		/** Reads `{{…}}` as a note's text does. */
		read: (from: string, raw: string) => service.contextFor(`${from}.md`).external(parseRef(raw)),
		/** A `=` formula in a note, as Variables calculates it. */
		formula: (from: string, formula: string) =>
			evaluateFormula(formula, {
				variable: (name) => ({ error: `No variable $${name}` }),
				reference: (target) => service.contextFor(`${from}.md`).external(target)
			}),
		/** A cell of a spreadsheet note, as `{{Note:A1}}` reads it. */
		cell: (name: string, address: string) => cells.readCells(file(name), { range: rangeOf(address), text: address })
	}
}

const { parseReference } = await import('../variables/reference')
const { parseRange } = await import('./address')
const parseRef = (raw: string) => parseReference(raw)!
const rangeOf = (address: string) => parseRange(address.includes(':') ? address : `${address}:${address}`)!

describe('error cells in a range stay errors', () => {
	const budget = { cells: { A1: '1', A2: '=1/0', A3: '3' } }

	test('a note’s SUM and AVERAGE over the range are the error, not a sum that skipped it', async () => {
		const { formula, ready } = setup({ Budget: budget, Note: { text: '' } })
		await ready()
		// (Not 4 and 2, as when the error came through as the text "#DIV/0!", which SUM skips.)
		expect(formula('Note', '=SUM({{Budget:A1:A3}})')).toEqual({ error: expect.stringContaining('zero'), code: '#DIV/0!' })
		expect(formula('Note', '=AVERAGE({{Budget:A1:A3}})')).toEqual({ error: expect.stringContaining('zero'), code: '#DIV/0!' })
		expect(formula('Note', '=IFERROR(SUM({{Budget:A1:A3}}), -1)')).toEqual({ value: -1 })
	})

	test('the range’s value holds the error value with its reason (a note’s table shows it on hover)', async () => {
		const { read, ready } = setup({ Budget: budget, Note: { text: '' } })
		await ready()
		const result = read('Note', 'Budget:A1:A3')
		expect(result).toEqual({ value: [[1], [{ error: '#DIV/0!', message: expect.any(String) }], [3]], from: 'Budget.md' })
	})

	test('a chart of the range leaves a gap for the error cell, not the text “#DIV/0!”', async () => {
		const { cells, file, ready } = setup({ Budget: budget })
		await ready()
		const data = resolveData({ range: '{{Budget:A1:A3}}' }, { position: 0, readRange: (target) => cells.readCells(file(target.note), target.cells)! })
		expect(data).toEqual({ table: { rows: [[1], [null], [3]] }, problems: [] })
	})

	test('another spreadsheet’s formula over the range gets the error', async () => {
		const { cell, ready } = setup({ Budget: budget, Report: { cells: { A1: '=SUM({{Budget:A1:A3}})', A2: '=IFERROR(SUM({{Budget:A1:A3}}), "bad")' } } })
		await ready()
		expect(cell('Report', 'A1')).toEqual({ error: expect.stringContaining('#DIV/0!') })
		expect(cell('Report', 'A2')).toEqual({ value: 'bad', from: 'Report.md' })
	})

	test('one error cell read by another spreadsheet keeps its code, so IFNA and ERROR.TYPE see it', async () => {
		const { cell, ready } = setup({
			Lookup: { cells: { A1: '=NA()' } },
			Report: { cells: { A1: '=IFNA({{Lookup:A1}}, "none")', A2: '=ERROR.TYPE({{Lookup:A1}})', A3: '=ISNA({{Lookup:A1}})' } }
		})
		await ready()
		expect(cell('Report', 'A1')).toEqual({ value: 'none', from: 'Report.md' })
		expect(cell('Report', 'A2')).toEqual({ value: 7, from: 'Report.md' })
		expect(cell('Report', 'A3')).toEqual({ value: true, from: 'Report.md' })
	})
})

describe('values arriving while other spreadsheets were built', () => {
	test('a chain of two spreadsheets read cold (a note shows C’s A1, which reads B’s A1) ends with the value', async () => {
		const { cell, hold, release, triggered } = setup({ B: { cells: { A1: '5' } }, C: { cells: { A1: '={{B:A1}}*2' } } })
		hold()
		expect(cell('C', 'A1')).toEqual({ error: 'Loading the spreadsheet…' })
		await release()
		// C is read now; its A1 asks for B, which starts loading.
		hold()
		expect(cell('C', 'A1')).toEqual({ error: expect.stringContaining('Loading') })
		await release()
		expect(cell('C', 'A1')).toEqual({ value: 10, from: 'C.md' })
		expect(triggered).toContain('oxidian:values-arrived')
	})
})

describe('a spreadsheet note’s own variables are its named cells', () => {
	const notes = async () => {
		const vault = setup({
			Budget: {
				cells: { A1: '=$x', A2: '={{variables}}', A3: '={{$x}}', A4: '={{Budget$x}}', A5: '=$total', B1: '$total =2+3', A6: '={{Other$y}}', A7: '={{title}}', A8: '={{variables exact}}' },
				// What saving wrote for other notes, edited by hand: never read by the note itself.
				frontmatter: { variables: { $x: 99, $total: 1 }, 'variables exact': { $x: '99' }, title: 'Budget 2026' }
			},
			Other: { frontmatter: { variables: { $y: 7 } } }
		})
		await vault.ready()
		return vault
	}

	test('a $name it doesn’t define is unknown, not read from its saved variables', async () => {
		expect((await notes()).cell('Budget', 'A1')).toEqual({ error: expect.stringContaining('#NAME?') })
	})

	test('{{variables}}, {{variables exact}}, {{$x}} and {{Budget$x}} in its formulas are errors with the reason', async () => {
		const { cell } = await notes()
		expect(cell('Budget', 'A2')).toEqual({ error: expect.stringContaining('saved variables can only be read from other notes') })
		expect(cell('Budget', 'A8')).toEqual({ error: expect.stringContaining('saved variables can only be read from other notes') })
		expect(cell('Budget', 'A3')).toEqual({ error: expect.stringContaining('write $x') })
		expect(cell('Budget', 'A4')).toEqual({ error: expect.stringContaining('write $x') })
	})

	test('its named cell, another note’s variable and its own other properties still read', async () => {
		const { cell } = await notes()
		expect(cell('Budget', 'A5')).toEqual({ value: 5, from: 'Budget.md' })
		expect(cell('Budget', 'A6')).toEqual({ value: 7, from: 'Budget.md' })
		expect(cell('Budget', 'A7')).toEqual({ value: 'Budget 2026', from: 'Budget.md' })
	})
})

describe('blocks in a note, evaluated on every keystroke', () => {
	const block = (cells: Record<string, string>) => sheetBlock(spreadsheetWith(cells))
	const noteText = (rate: number, extra = '') => `**$rate = ${rate}**\n\n${block({ A1: '10', A2: '20', A3: '$total =SUM(A1:A2)*$rate' })}\n\n${block({ A1: '=$rate*1000' })}\n${extra}`
	const total = (service: InstanceType<typeof VariablesService>, text: string) => service.evaluate(service.scan(text, 'Note.md'), 'Note.md').finalValues.get('total')

	test('a block’s workbook is built once while its text stays the same; a block naming no cells isn’t calculated', () => {
		const { service } = setup({ Note: { text: '' } })
		const loads = spyOn(Workbook.prototype, 'load')
		try {
			expect(total(service, noteText(2))).toEqual({ value: 60, from: 'Note.md' })
			expect(loads).toHaveBeenCalledTimes(1)
			// Typing elsewhere in the note: nothing is built again.
			for (let i = 0; i < 5; i++) total(service, noteText(2, 'x'.repeat(i + 1)))
			expect(loads).toHaveBeenCalledTimes(1)
		} finally {
			loads.mockRestore()
		}
	})

	test('a kept block still follows what’s assigned above it', () => {
		const { service } = setup({ Note: { text: '' } })
		expect(total(service, noteText(2))).toEqual({ value: 60, from: 'Note.md' })
		expect(total(service, noteText(3))).toEqual({ value: 90, from: 'Note.md' })
		expect(total(service, noteText(2))).toEqual({ value: 60, from: 'Note.md' })
	})

	test('a `{{$x = …}}` in a block’s cell, whole or inside text, names it for the note too', () => {
		const { service } = setup({ Note: { text: '' } })
		const values = (cells: Record<string, string>) => service.evaluate(service.scan(`**$rate = 2**\n\n${block(cells)}\n`, 'Note.md'), 'Note.md').finalValues
		expect(values({ A1: '{{$total = 5*$rate}}' }).get('total')).toEqual({ value: 10, from: 'Note.md' })
		expect(values({ A1: 'Sum: {{$total = 6*$rate}}' }).get('total')).toEqual({ value: 12, from: 'Note.md' })
	})

	test('the same block twice in a note reads the values above each one', () => {
		const { service } = setup({ Note: { text: '' } })
		const named = block({ A1: '$total =$rate*10' })
		const text = `**$rate = 1**\n\n${named}\n\n**$first = $total**\n\n**$rate = 4**\n\n${named}\n`
		const evaluation = service.evaluate(service.scan(text, 'Note.md'), 'Note.md')
		expect(evaluation.finalValues.get('first')).toMatchObject({ value: 10 })
		expect(evaluation.finalValues.get('total')).toEqual({ value: 40, from: 'Note.md' })
	})
})

describe('what a block in a note can list for `{{$`', () => {
	test('the variables assigned above the block, valued as seen there; none below it', async () => {
		const block = sheetBlock(spreadsheetWith({ A1: '{{$price}}' }))
		const text = `$price = 10\n\n$price = 12\n\n${block}\n\n$after = 5\n`
		const { cells, ready } = setup({ Note: { text } })
		await ready()
		const resolver = cells.resolverAt('Note.md', text, text.indexOf(block))
		expect(resolver.visibleVariables?.()).toEqual([{ name: 'price', value: '12' }])
	})

	test('a spreadsheet note’s own formulas read only its named cells: nothing to list from outside', async () => {
		const { cells, ready } = setup({ Budget: { cells: { A1: '1' } } })
		await ready()
		expect(cells.resolver('Budget.md').visibleVariables).toBeUndefined()
	})
})

describe('a cell whose answer is still being worked out (a maths job)', () => {
	let engine: ReturnType<typeof mathJobsFixture>
	afterEach(() => engine.dispose())

	test('reads in a note as pending with its job, a range holding it too, and another sheet sees #BUSY!', async () => {
		engine = mathJobsFixture()
		const { read, cell, ready } = setup({
			Budget: { cells: { A1: '=MATHJS.EVALUATE("2+2")', A2: '1' } },
			Report: { cells: { A1: '=IFERROR({{Budget:A1}}, "caught")' } },
			Note: { text: '' }
		})
		await ready()
		const job = { key: 'mathjs.evaluate["2+2"]', state: 'working' as const, quiet: true }
		expect(read('Note', 'Budget:A1')).toEqual({ error: 'Working on the answer…', job })
		// Never a value holding `#BUSY!`: saving would write it into `variables` as text.
		expect(read('Note', 'Budget:A1:A2')).toEqual({ error: 'Working on the answer…', job })
		// Its words once, not "#BUSY! #BUSY! Working…" (the code read back into a cell was kept as words).
		expect(cell('Report', 'A1')).toEqual({ error: 'Working on the answer…', job })
	})

	test('a note variable holding such a range is pending, so saving keeps what `variables` has stored', async () => {
		engine = mathJobsFixture()
		const text = '**$r = {{Budget:A1:A3}}** and **$n = 2**'
		const { service, ready } = setup({ Budget: { cells: { A1: '1', A2: '=MATHJS.EVALUATE("2+2")', A3: '3' } }, Note: { text } })
		await ready()
		const { finalValues } = service.evaluate(service.scan(text, 'Note.md'), 'Note.md')
		expect(finalValues.get('r')).toEqual({ error: 'Working on the answer…', job: expect.objectContaining({ state: 'working' }) })
		expect(nextVariables({ variables: { $r: [[1], [4], [3]], $n: 1 }, exact: { $r: '{1; 4; 3}' } }, finalValues)).toEqual({ variables: { $r: [[1], [4], [3]], $n: 2 }, exact: null })
	})

	test('an answer arriving leaves a workbook that wasn’t waiting for it as it was (RAND included)', async () => {
		engine = mathJobsFixture()
		const { read, ready, service } = setup({ Budget: { cells: { A1: '=RAND()' } }, Note: { text: '' } })
		engine.jobs.onChange((keys) => service.refresh.pending(keys))
		await ready()
		const before = read('Note', 'Budget:A1')
		engine.jobs.result('mathjs.evaluate', ['elsewhere'])
		await engine.answer('x')
		await Bun.sleep(80)
		expect(read('Note', 'Budget:A1')).toEqual(before)
	})

	test('once the answer arrives, the workbooks waiting for it calculate those cells again and every reader has it', async () => {
		engine = mathJobsFixture()
		const { read, cell, ready, service } = setup({
			Budget: { cells: { A1: '=MATHJS.EVALUATE("2+2")' } },
			Report: { cells: { A1: '={{Budget:A1}}&"!"' } },
			Note: { text: '' }
		})
		engine.jobs.onChange((keys) => service.refresh.pending(keys))
		await ready()
		expect(cell('Report', 'A1')).toMatchObject({ job: { state: 'working' } })
		await engine.answer('4')
		await Bun.sleep(80)
		expect(read('Note', 'Budget:A1')).toEqual({ value: '4', from: 'Budget.md' })
		expect(cell('Report', 'A1')).toEqual({ value: '4!', from: 'Report.md' })
	})

	test('a sheet note reading another’s waiting cell gets the answer too when it was stored first', async () => {
		// Report is calculated again before Budget has the answer: it must be calculated again after.
		engine = mathJobsFixture()
		const { cell, ready, service } = setup({
			Report: { cells: { A1: '={{Budget:A1}}&"!"' } },
			Budget: { cells: { A1: '=MATHJS.EVALUATE("2+2")' } },
			Note: { text: '' }
		})
		engine.jobs.onChange((keys) => service.refresh.pending(keys))
		await ready()
		expect(cell('Report', 'A1')).toMatchObject({ job: { state: 'working' } })
		await engine.answer('4')
		await Bun.sleep(80)
		expect(cell('Report', 'A1')).toEqual({ value: '4!', from: 'Report.md' })
	})

	test('a spreadsheet note’s workbook built again (as any note changing does) reads the same RAND: no new job', async () => {
		// Saving its named cells changes the note too: with new random numbers it would save new values for ever.
		engine = mathJobsFixture()
		const { cell, ready, cells } = setup({ Budget: { cells: { A1: '=MATHJS.EVALUATE(RAND())' } }, Note: { text: '' } })
		await ready()
		const first = cell('Budget', 'A1')
		cells.invalidateWorkbooks()
		expect(cell('Budget', 'A1')).toEqual(first)
		expect(engine.jobs.size).toBe(1)
	})

	test('a block’s RAND stays put when its note is worked out again (each cell its own, whatever order it is calculated in)', async () => {
		engine = mathJobsFixture()
		const cells = { A1: '$a =RAND()', A2: '$b =A1 + RAND()', A3: '$c =MATHJS.EVALUATE(RAND())', A4: '$d =RAND()', A5: '$e =RAND() - RAND()', A6: '$t =NOW()' }
		const text = `${sheetBlock(spreadsheetWith(cells))}\n\n${sheetBlock(spreadsheetWith({ A1: '$other =RAND()' }))}\n`
		const { service } = setup({ Note: { text } })
		const values = () => {
			const { finalValues } = service.evaluate(service.scan(text, 'Note.md'), 'Note.md')
			return Object.fromEntries(['a', 'b', 'd', 'e', 't', 'other'].map((name) => [name, (finalValues.get(name) as { value: unknown }).value]))
		}
		const first = values()
		// (NOW answers a date, rule 20; the others numbers.)
		expect(Object.values(first).every((value) => typeof value === 'number' || (isRich(value) && value.kind === 'date'))).toBe(true)
		// Worked out again (an answer arrived) a moment later: the block's workbook is kept, and calculates
		// its RAND and NOW cells again.
		await Bun.sleep(5)
		service.invalidatePaths(['Note.md'])
		expect(values()).toEqual(first)
		expect(engine.jobs.size).toBe(1)
		// Each cell, each RAND in it, and another block's A1 read RAND apart.
		expect(first.d).not.toBe(first.a)
		expect(first.e).not.toBe(0)
		expect(first.other).not.toBe(first.a)
	})

	test('a block reading a note value that waits has it when its cells are calculated again (as an embed does on answers)', async () => {
		// The block's outside values (`resolverAt`) must read the note's evaluation from after the answer,
		// not the one it read first.
		engine = mathJobsFixture()
		const text = '**$x = MATHJS.EVALUATE("2+2")**\n\n'
		const { cells, service } = setup({ Note: { text } })
		engine.jobs.onChange((keys) => service.refresh.pending(keys))
		const workbook = new Workbook(spreadsheetWith({ A1: '=$x' }), cells.resolverAt('Note.md', text, text.length))
		expect(workbook.value('s1', 0, 0)).toMatchObject({ error: '#BUSY!' })
		await engine.answer('4')
		await Bun.sleep(80)
		workbook.refreshPending()
		expect(workbook.value('s1', 0, 0)).toBe('4')
	})
})

describe('unknowns in spreadsheets: a $name nothing assigns is an unknown to a symbolic function (Math Q1)', () => {
	let engine: ReturnType<typeof mathJobsFixture>
	afterEach(() => engine.dispose())
	const block = (cells: Record<string, string>) => sheetBlock(spreadsheetWith(cells))
	/** Whether the engine was sent a job whose tree holds the unknown `name` (started first: the host sends once it is). */
	const sentUnknown = (name: string) => {
		engine.start()
		return engine.sent().some((job) => job.includes(`{"type":"symbol","name":"${name}"}`))
	}

	test('a spreadsheet note’s cell: its unknown goes to the job; a plain formula still says the name is unknown (Q2)', async () => {
		engine = mathJobsFixture()
		const { cell, ready } = setup({ Budget: { cells: { A1: '=SIMPLIFY($x+1)', A2: '=$totl*2', B1: '$a =2', A3: '=SIMPLIFY($a*$x)' } } })
		await ready()
		expect(cell('Budget', 'A1')).toMatchObject({ job: expect.anything() })
		expect(sentUnknown('x')).toBe(true)
		expect(cell('Budget', 'A2')).toEqual({ error: expect.stringContaining('#NAME?') })
		// The named cell is its value, not an unknown.
		cell('Budget', 'A3')
		engine.start()
		expect(engine.sent().some((job) => job.includes('{"type":"value","value":2}') && job.includes('{"type":"symbol","name":"x"}'))).toBe(true)
		expect(sentUnknown('a')).toBe(false)
	})

	test('a block in a note: a variable assigned above is its value, one assigned an error stays that error', () => {
		engine = mathJobsFixture()
		const { service } = setup({ Note: { text: '' } })
		const text = `**$a = 2**\n\n**$bad = 1/0**\n\n${block({ A1: '$r =SIMPLIFY($a*$x)', A2: '$s =SIMPLIFY($bad*$x)' })}\n`
		const values = service.evaluate(service.scan(text, 'Note.md'), 'Note.md').finalValues
		expect(values.get('r')).toMatchObject({ job: expect.anything() })
		expect(sentUnknown('x')).toBe(true)
		expect(sentUnknown('a')).toBe(false)
		expect(sentUnknown('bad')).toBe(false)
		expect(values.get('s')).toEqual({ error: expect.stringContaining('#NAME?') })
	})

	test('a block read in Reading view (`resolverAt`): unknown below the block or nowhere, known above it', async () => {
		engine = mathJobsFixture()
		const sheet = block({ A1: '=1' })
		const text = `**$price = 10**\n\n${sheet}\n\n**$after = 5**\n`
		const { cells, ready } = setup({ Note: { text } })
		await ready()
		const resolver = cells.resolverAt('Note.md', text, text.indexOf(sheet))
		expect(resolver.isUnknown?.('price')).toBe(false)
		expect(resolver.isUnknown?.('after')).toBe(true)
		expect(resolver.isUnknown?.('nowhere')).toBe(true)
	})
})

const { readSheetNote } = await import('./format')
const { sheetValuesSection } = await import('./note-values')
const { cellDrawnAsMarkdown, shownText } = await import('./display')

describe('another note’s quote cell, read by a formula, stays text', () => {
	/** The tags a line of Markdown opens as raw HTML, read as CommonMark reads them (nothing is rendered). */
	const liveTags = (markdown: string) => [...markdown.matchAll(/(?<!\\)((?:\\\\)*)<([A-Za-z/!?][^\s>]*)/g)].map((m) => m[2])
	const words = 'Results <img src="https://example.invalid/VERIFY-pdfsec4.png"> shown'
	// Each cross-note form a sheet reads another note by, and formulas passing it on.
	const forms = {
		A1: '={{Quotes:A1}}',
		A2: "={{Quotes:'Sheet 1'!A1}}",
		A3: '=INDEX({{Quotes:A1:A2}}, 1, 1)',
		A4: '={{Quotes$quoted}}',
		A5: '=UPPER({{Quotes:A1}})',
		A6: '=A1'
	}

	test('in every form: the grid draws it as written, the values section writes it as text', async () => {
		// Quotes: a quote cell (its words kept as text by `'`, as a pasted quote's are) and a named cell over it,
		// whose value Variables' sync saved to the note's `variables` (what `{{Quotes$quoted}}` reads).
		const quotes = { cells: { A1: `'${words}`, B1: '$quoted =A1' }, frontmatter: { variables: { $quoted: words } } }
		const { cells, ready, cell } = setup({ Quotes: quotes, Report: { cells: forms } })
		await ready()
		expect(cell('Quotes', 'A1')).toEqual({ value: words, from: 'Quotes.md' })
		// Report's workbook, as `SheetCells` builds a spreadsheet note's.
		const sheet = readSheetNote(sheetNote(forms)).spreadsheet
		const workbook = new Workbook(sheet, cells.resolver('Report.md'))
		const section = sheetValuesSection(sheet, workbook)
		for (const [address, input] of Object.entries(forms)) {
			const row = Number(address.slice(1)) - 1
			const value = workbook.value('s1', row, 0)
			const drawn = cellDrawnAsMarkdown(workbook, 's1', row, 0, { input }, value, shownText(input, value, undefined))
			const line = section.split('\n').find((l) => l.startsWith(`| ${row + 1} |`))!
			expect({ input, reads: String(value).toLowerCase().includes('<img src="https://example.invalid/verify-pdfsec4.png">'), drawn, live: liveTags(line) }).toEqual({ input, reads: true, drawn: false, live: [] })
		}
	})

	test('a {{Quotes:A1}} in a cell’s text isn’t calculated by the sheet: the cell holds the brace, which Variables renders', async () => {
		const { cells, ready } = setup({ Quotes: { cells: { A1: `'${words}` } } })
		await ready()
		const sheet = spreadsheetWith({ A1: 'See {{Quotes:A1}} here' })
		const workbook = new Workbook(sheet, cells.resolver('Report.md'))
		expect(workbook.value('s1', 0, 0)).toBe('See {{Quotes:A1}} here')
		expect(liveTags(sheetValuesSection(sheet, workbook).split('\n').find((line) => line.startsWith('| 1 |'))!)).toEqual([])
	})

	test('a block’s formula reading its note’s $variable (which may hold a quote’s words) is text too', () => {
		const sheet = spreadsheetWith({ A1: '=$fromNote' })
		const workbook = new Workbook(sheet, { variable: (name) => (name === 'fromNote' ? words : undefined), reference: () => null })
		const value = workbook.value('s1', 0, 0)
		expect(value).toBe(words)
		expect(cellDrawnAsMarkdown(workbook, 's1', 0, 0, { input: '=$fromNote' }, value, shownText('=$fromNote', value, undefined))).toBe(false)
	})

	test('another note’s ordinary link or bold is drawn as Markdown, as before; only text that could fetch or run is text', async () => {
		const { cells, ready } = setup({ Contacts: { cells: { B2: '[[Alice]]', B3: 'a **bold** word', B4: 'a `$= x` span', B5: "'see {{$secret}}", B6: '~~~js' } } })
		await ready()
		const forms = { A1: '={{Contacts:B2}}', A2: '={{Contacts:B3}}', A3: '={{Contacts:B4}}', A4: '={{Contacts:B5}}', A5: '={{Contacts:B6}}' }
		const sheet = spreadsheetWith(forms)
		const workbook = new Workbook(sheet, cells.resolver('Report.md'))
		const drawn = Object.values(forms).map((input, row) => {
			const value = workbook.value('s1', row, 0)
			return cellDrawnAsMarkdown(workbook, 's1', row, 0, { input }, value, shownText(input, value, undefined))
		})
		expect(drawn).toEqual([true, true, false, false, false])
		// The values section keeps the link a link (a backlink), unescaped.
		expect(sheetValuesSection(sheet, workbook)).toContain('| 1 | [[Alice]] |')
	})

	test('a {{ written another way that still shows as {{ counts: backslash escapes and character references are read away', () => {
		// Each shows `{{$secret}}` once drawn, which Variables would fill in.
		const respellings = ['\\{\\{$secret}}', '{\\{$secret}}', '&#123;&#123;$secret}}', '&lbrace;{$secret}}']
		// Control: a PDF's escaped braces (`escapeQuoted`: a zero-width non-joiner between them) never show as `{{`.
		const values = [...respellings, '\\{\u200c\\{$secret}}']
		// (Named `$said_a`…, not `$v1`, which reads as the cell V1.)
		const sheet = spreadsheetWith(Object.fromEntries(values.map((_, i) => [`A${i + 1}`, `=$said_${'abcde'[i]}`])))
		const workbook = new Workbook(sheet, { variable: (name) => values['abcde'.indexOf(name.slice('said_'.length))], reference: () => null })
		expect(values.map((_, row) => workbook.readsOutsideText('s1', row, 0))).toEqual([true, true, true, true, false])
	})

	test('asking whether a free $x is an unknown (SOLVE, SIMPLIFY, D) reads nothing from outside', () => {
		const forms = ['=SOLVE($x^2=4, $x)', '=SIMPLIFY($x+$x)', '=D($x^2, $x)', '=SIMPLIFY($y+$y)&" **ok**"']
		const sheet = spreadsheetWith(Object.fromEntries(forms.map((input, i) => [`A${i + 1}`, input])))
		const workbook = new Workbook(sheet, { variable: () => undefined, reference: () => null })
		expect(forms.map((_, row) => workbook.readsOutsideText('s1', row, 0))).toEqual([false, false, false, false])
	})

	test('a formula reading nothing from outside is still drawn as Markdown', async () => {
		const { cells } = setup({ Report: { cells: { A1: '="<b>"&"own"&"</b>"' } } })
		const sheet = spreadsheetWith({ A1: '="<b>"&"own"&"</b>"' })
		const workbook = new Workbook(sheet, cells.resolver('Report.md'))
		const value = workbook.value('s1', 0, 0)
		expect(cellDrawnAsMarkdown(workbook, 's1', 0, 0, { input: '="<b>"&"own"&"</b>"' }, value, shownText('="<b>"&"own"&"</b>"', value, undefined))).toBe(true)
	})
})
