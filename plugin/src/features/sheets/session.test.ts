import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { parseRange } from './address'
import { copySelection, fillTyped } from './commands'
import { cellAt } from './edit'
import { mathsEditStart, startWithPick } from './math-cell'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Spreadsheet } from './model'
import type { SheetSession as Session } from './session.svelte'

/*
	The real `SheetSession`, compiled for bun: its runes only run once Svelte's compiler has turned them
	into its runtime's calls, which bun's own loader doesn't do. The session module (and the one rune module
	it imports) is compiled into a scratch folder with every import made absolute, so the rest of the
	plugin's modules are the very ones the other tests load.

	→ NOTE: other test files stand a fake in for `./session.svelte` (`mock.module`); this copy has its own
	  path, so it is never the fake, whichever file runs first.
*/

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells']

/** A rune module compiled to plain JavaScript, its imports pointing at absolute paths. */
async function compiled(name: string): Promise<string> {
	const source = await Bun.file(join(here, `${name}.svelte.ts`)).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code
	return code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const rune = runeModules.find((other) => specifier === `./${other}.svelte`)
		if (rune) return `from './${rune}.svelte.js'`
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
}

let SheetSession: typeof Session
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-session-'))
	for (const name of runeModules) await Bun.write(join(folder, `${name}.svelte.js`), await compiled(name))
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A real session on a spreadsheet, its active cell at `cell`. */
function sessionOn(spreadsheet: Spreadsheet, cell: string): Session {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof Session>[0])
	session.load(spreadsheet, true)
	session.select(parseRange(cell)!.start)
	return session
}

const inputAt = (session: Session, cell: string) => cellAt(session.spreadsheet, 's1', parseRange(cell)!.start)?.input

describe('what a cell draws, for fitting a column or row to it', () => {
	test('a named cell draws what is written (and its answer), not its value; others their value', () => {
		const session = sessionOn(spreadsheetWith({ A1: '$total = 2+3', A2: '**$asks = 2+3 =**', A3: '=2+3', A4: '{{$set = 2+3}}' }), 'A1')
		expect(['A1', 'A2', 'A3', 'A4'].map((cell) => session.drawn(parseRange(cell)!.start.row, 0))).toEqual(['$total = 2+3', '$asks = 2+3 = 5', '5', '5'])
		expect(session.shown(0, 0)).toBe('5')
	})

	test('typed maths shows, draws and copies as written, while its value is its number', () => {
		const session = sessionOn(spreadsheetWith({ A1: '$\\frac12$', B1: '=A1*2' }), 'A1')
		expect(session.value(0, 0)).toBe(0.5)
		expect([session.shown(0, 0), session.drawn(0, 0), session.shown(0, 1)]).toEqual(['$\\frac12$', '$\\frac12$', '1'])
		session.extendSelection(parseRange('B1')!.start)
		expect(copySelection(session, false).text).toBe('$\\frac12$\t1')
	})
})

describe('typing in a cell with Markdown emphasis (the real session)', () => {
	test('opened on its input (F2, Enter), the caret is inside the emphasis, at the end of the formula', () => {
		const session = sessionOn(spreadsheetWith({ A1: '1', B1: '**=SUM(A1:A3)**' }), 'B1')
		session.startEdit()
		expect(session.editing?.text).toBe('**=SUM(A1:A3)**')
		expect(session.editing?.caret).toBe('**=SUM(A1:A3)'.length)
	})

	test('typed over, the new value keeps the emphasis; opened and changed, the text is written as it stands', () => {
		const session = sessionOn(spreadsheetWith({ C1: '**5**', C2: '**6**' }), 'C1')
		session.startEdit({ text: '7' })
		session.commitEdit(null)
		expect(inputAt(session, 'C1')).toBe('**7**')

		session.select(parseRange('C2')!.start)
		session.startEdit()
		session.updateEdit('8', 1)
		session.commitEdit(null)
		expect(inputAt(session, 'C2')).toBe('8')
	})

	test('Ctrl/Cmd+Enter after opening a cell: that cell takes the text as written, the others keep their emphasis', () => {
		const session = sessionOn(spreadsheetWith({ C1: '**5**', C2: '*6*' }), 'C1')
		const both = parseRange('C1:C2')!
		session.selection = { ranges: [both], active: both.start, focus: both.end }
		session.startEdit()
		session.updateEdit('9', 1)
		session.commitToSelection(fillTyped)
		expect([inputAt(session, 'C1'), inputAt(session, 'C2')]).toEqual(['9', '*9*'])
	})
})

describe('a maths palette pick with no cell edited (the real session)', () => {
	/** The maths editor a cell may use, on a stand-in runtime that keeps any LaTeX as written. */
	const maths = { runtime: { carries: () => true } } as unknown as Parameters<typeof mathsEditStart>[1]

	test('a cell holding one formula is edited, a maths field from the start, the pick held for it once', () => {
		const session = sessionOn(spreadsheetWith({ A1: '$x+1$' }), 'A1')
		startWithPick(session, '\\frac{#?}{#?}')
		expect(session.editing?.text).toBe('$x+1$')
		expect(mathsEditStart(session.editing!, maths)).toBe('$x+1$')
		expect(session.takePick()).toBe('\\frac{#?}{#?}')
		// Taken: a field opened again for this edit (the formula bar and back) doesn't put it in twice.
		expect(session.takePick()).toBeNull()
		// Escape leaves the cell as it was.
		session.cancelEdit()
		expect(inputAt(session, 'A1')).toBe('$x+1$')
	})

	test('any other cell, empty or not, is typed over with a new formula, as `$$` typed into it starts one', () => {
		for (const input of [undefined, '42']) {
			const session = sessionOn(spreadsheetWith(input === undefined ? {} : { A1: input }), 'A1')
			startWithPick(session, '\\sqrt{#?}')
			expect([input, session.editing?.text, mathsEditStart(session.editing!, maths)]).toEqual([input, '$$', ''])
			// The edit goes on in its maths field, the pick still held for it.
			session.editAsMaths('')
			expect(session.takePick()).toBe('\\sqrt{#?}')
			session.cancelEdit()
			expect(inputAt(session, 'A1')).toBe(input)
		}
	})
})

describe('outside values', () => {
	/** A session whose outside variables answer nothing, `bad` being assigned (an error) and every other name unknown. */
	const withOutside = (cells: Record<string, string>) => {
		const external = { variable: () => undefined, isUnknown: (name: string) => name !== 'bad', reference: () => null }
		const session = new SheetSession({ openLink() {}, notify() {}, external } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells), true)
		return session
	}

	test('which names are unknown comes from the host: an assigned error stays an error to a symbolic function', () => {
		const session = withOutside({ A1: '=SIMPLIFY($bad*$x)', A2: '=SIMPLIFY($x)' })
		expect(session.workbook.value('s1', 0, 0)).toEqual({ error: '#NAME?', message: "Unknown variable: '$bad'." })
		// An unknown goes to the maths engine (none runs in this test, so the answer is #N/A).
		expect(session.workbook.value('s1', 1, 0)).toMatchObject({ error: '#N/A', message: 'The maths engine isn’t running.' })
		// A plot's copy reads the same outside values.
		expect(session.copyWorkbook().value('s1', 0, 0)).toEqual({ error: '#NAME?', message: "Unknown variable: '$bad'." })
	})
})

/*
	The cells' comment anchors through undo and redo: the session tells its comments host which threads'
	anchors an undo or redo takes away or brings back (`travelled`), and which an ordinary edit takes away
	(`anchorsTaken`), so a thread's lines can follow its anchor (`drawings/thread-undo.ts`).
*/
describe('comment anchors through undo and redo (mutant: the comments never told)', () => {
	/** A real session whose comments host records what it was told. */
	function withComments() {
		const told: string[] = []
		const comments = {
			following: true,
			travelled: (gone: readonly string[], back: readonly string[]) => void told.push(`travelled -${gone.join(',')} +${back.join(',')}`),
			anchorsTaken: (threads: readonly string[]) => void told.push(`taken ${threads.join(',')}`)
		}
		const session = new SheetSession({ openLink() {}, notify() {}, comments } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: '1' }), true)
		return { session, comments, told }
	}
	const withThread = (spreadsheet: Spreadsheet, thread: string): Spreadsheet => ({ ...spreadsheet, cells: [...spreadsheet.cells, { sheet: 's1', cell: 'B2', comments: [{ thread }] }] })
	const withoutThreads = (spreadsheet: Spreadsheet): Spreadsheet => ({ ...spreadsheet, cells: spreadsheet.cells.filter((cell) => !cell.comments) })

	test('undoing a comment’s anchor takes it away; redoing brings it back', () => {
		const { session, told } = withComments()
		session.apply((s) => withThread(s, 't0000001'))
		session.undo()
		session.redo()
		expect(told).toEqual(['travelled -t0000001 +', 'travelled - +t0000001'])
	})

	test('an edit taking an anchor away says so; one that doesn’t, nothing', () => {
		const { session, told } = withComments()
		session.apply((s) => withThread(s, 't0000001'))
		session.apply((s) => s)
		session.apply((s) => withoutThreads(s))
		expect(told).toEqual(['taken t0000001'])
	})

	test('while no thread follows its anchor, nothing is worked out or told', () => {
		const { session, comments, told } = withComments()
		comments.following = false
		session.apply((s) => withThread(s, 't0000001'))
		session.undo()
		session.apply((s) => withoutThreads(withThread(s, 't0000002')))
		expect(told).toEqual([])
	})
})

describe('the Comment tool and the Comments setting', () => {
	test('armed, then comments turned off: no longer armed (its button is hidden); never armed while off', () => {
		const session = new SheetSession({ openLink() {}, notify() {}, comments: {} } as unknown as ConstructorParameters<typeof Session>[0])
		session.options = { ...session.options, comments: true }
		session.commentTool = true
		expect(session.commentTool).toBe(true)
		session.options = { ...session.options, comments: false }
		expect(session.commentTool).toBe(false)
		session.commentTool = true
		expect(session.commentTool).toBe(false)
	})
})
