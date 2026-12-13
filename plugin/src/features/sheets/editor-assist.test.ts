import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { parseRange } from './address'
import type { EditorAssist as Assist } from './editor-assist.svelte'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Spreadsheet } from './model'
import type { SheetHost, SheetSession as Session } from './session.svelte'
import { cellAt } from './edit'
import { sheetPdfPaste, withQuoteCell } from './pdf-parts'
import { quoteWords } from './quote-words'
import { escapeQuoted } from '../pdf/core/markdown-escape'

/*
	The real `EditorAssist` on a real `SheetSession`, compiled for bun as `session.test.ts` does (their
	runes only run once Svelte's compiler has turned them into its runtime's calls): what the `{{` list
	offers in a cell, from the sheet's named cells, the host's note variables and properties.
*/

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells', 'editor-assist']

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
let EditorAssist: typeof Assist
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-assist-'))
	for (const name of runeModules) await Bun.write(join(folder, `${name}.svelte.js`), await compiled(name))
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
	EditorAssist = (await import(join(folder, 'editor-assist.svelte.js'))).EditorAssist
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** The note's variables a block reads (`$price`, and `$total`, which a named cell hides) and its properties. */
const noteHost: Partial<SheetHost> = {
	external: {
		variable: () => undefined,
		reference: () => null,
		visibleVariables: () => [
			{ name: 'price', value: '10' },
			{ name: 'total', value: '99' }
		]
	},
	properties: () => [{ name: 'Location', value: 'Aarhus' }]
}

/** Typing `text` (the caret at its `|`) in `cell` of a session on `spreadsheet`: the `{{` list's labels and values. */
function listed(spreadsheet: Spreadsheet, cell: string, text: string, host: Partial<SheetHost> = noteHost): string[] {
	const session = new SheetSession({ openLink() {}, notify() {}, ...host } as unknown as SheetHost)
	session.load(spreadsheet, true)
	session.select(parseRange(cell)!.start)
	session.startEdit({ text: text.replace('|', '') })
	session.updateEdit(text.replace('|', ''), text.indexOf('|'))
	const assist = new EditorAssist(session)
	return assist.braces.map((entry) => `${entry.label} ${entry.detail}`.trim())
}

const sheet = spreadsheetWith({ A1: '$total = 1+2', A2: '{{$tax = 0.25}}', B1: '5' })

describe('the `{{` list in a cell', () => {
	test('the sheet’s named cells with their values, then the note’s variables, then its properties', () => {
		expect(listed(sheet, 'C1', '{{|}}')).toEqual(['= Calculation: shows the result', '$name = … Assignment: names the result', '$total 3', '$tax 0.25', '$price 10', 'Location Aarhus'])
	})

	test('a named cell hides the note’s variable of the same name (`$total` is 3, not the note’s 99)', () => {
		expect(listed(sheet, 'C1', '{{$to|}}')).toEqual(['$total 3'])
	})

	test('not the named cell being typed in', () => {
		expect(listed(sheet, 'A1', '{{$|}}')).toEqual(['$tax 0.25', '$price 10'])
	})

	test('in a formula only properties; in a `\'` cell nothing', () => {
		expect(listed(sheet, 'C1', '=1+{{|}}')).toEqual(['Location Aarhus'])
		expect(listed(sheet, 'C1', "'{{|}}")).toEqual([])
	})

	test('a spreadsheet note of its own: no note variables, no properties without a host to give them', () => {
		expect(listed(sheet, 'C1', '{{$|}}', {})).toEqual(['$total 3', '$tax 0.25'])
	})
})

describe('AutoComplete in a quote cell’s words', () => {
	/** A quote of `words` in a cell, made as a real paste makes it. */
	const quoted = (spreadsheet: Spreadsheet, address: string, words: string) => {
		const pasted = sheetPdfPaste(`> [!quote]\n> ${escapeQuoted(words)}\n> — [[Paper.pdf#page=1|Paper, p. 1]]`)
		if (pasted?.kind !== 'quote') throw new Error('a quote cell')
		return withQuoteCell(spreadsheet, 's1', parseRange(address)!.start, pasted)
	}

	test('offers a quote’s words as they show, and the edit stores them once', () => {
		const spreadsheet = quoted(quoted(spreadsheetWith({}), 'A1', 'Total'), 'A2', 'Total $5 [net]')
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
		session.load(spreadsheet, true)
		session.select(parseRange('A1')!.start)
		session.startEdit()
		session.updateEdit('Total ', 6)
		new EditorAssist(session).autoComplete('insertText')
		expect(session.editing?.text).toBe('Total $5 [net]')
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', parseRange('A1')!.start)?.input).toBe(quoteWords('Total $5 [net]'))
	})

	test('typed over (an ordinary cell), it offers the stored form, which the cell keeps as written', () => {
		const spreadsheet = quoted(spreadsheetWith({}), 'A2', 'Total <b>net</b>')
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
		session.load(spreadsheet, true)
		session.select(parseRange('A1')!.start)
		session.startEdit({ text: 'Tot' })
		session.updateEdit('Tot', 3)
		new EditorAssist(session).autoComplete('insertText')
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', parseRange('A1')!.start)?.input).toBe(quoteWords('Total <b>net</b>'))
		// Typed on after the completion: what the completion put in the text is the stored form, never the words.
		session.select(parseRange('A1')!.start)
		session.startEdit({ text: 'Tot' })
		session.updateEdit('Tot', 3)
		new EditorAssist(session).autoComplete('insertText')
		session.updateEdit(`${session.editing!.text}!`, session.editing!.text.length + 1)
		session.commitEdit()
		expect(cellAt(session.spreadsheet, 's1', parseRange('A1')!.start)?.input).toBe(`${quoteWords('Total <b>net</b>')}!`)
	})
})
