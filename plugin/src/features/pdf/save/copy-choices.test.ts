import { describe, expect, test } from 'bun:test'
import { lookNote } from '../core/left-out'
import type { RedactionCheck } from '../write/redact-check'
import { checkSummary, cleanFileName, copyName, copyOptions, defaultChoices, defaultInclude, elsewhereNote, freePath, includeChoices, includeRows, passwordProblem, picturedNote, printNotice, unreadNote } from './copy-choices'

describe('defaults', () => {
	test('a copy includes everything but comments, as the design says', () => {
		const include = defaultInclude()
		expect(Object.entries(include).filter(([, on]) => !on).map(([key]) => key)).toEqual(['comments'])
		// One row per CopyInclude key, in the dialog's order.
		expect(includeChoices.map((c): string => c.key).sort()).toEqual(Object.keys(include).sort())
	})

	test('a print offers no redaction, and doesn’t speak of text left in a file', () => {
		const rows = includeRows('print')
		expect(rows.map(({ key }): string => key)).toEqual(includeChoices.map(({ key }): string => key).filter((key) => key !== 'redactions'))
		expect(rows.find(({ key }) => key === 'pieces')!.description).not.toContain('copied out')
		expect(includeRows('annotated')).toEqual([...includeChoices])
	})

	test('a redacted copy applies the marks only, moved parts of pages where they were put; a print never redacts (it writes no file to check)', () => {
		expect(Object.entries(defaultInclude('redacted')).filter(([, on]) => on).map(([key]) => key)).toEqual(['pieces', 'redactions'])
		const print = defaultInclude('print')
		expect([print.redactions, print.highlights, print.comments]).toEqual([false, true, false])
	})

	test('each dialog opens editable, growing pages, painting cleared areas, keeping the password', () => {
		expect(defaultChoices('annotated', 'Paper.pdf', 'pw')).toEqual({
			include: defaultInclude(),
			mode: 'editable',
			outside: 'grow',
			covers: 'paint',
			password: { keep: true, open: 'pw', owner: '' },
			fileName: 'Paper (annotated).pdf'
		})
		expect(defaultChoices('redacted', 'Paper.pdf').fileName).toBe('Paper (redacted).pdf')
		expect(defaultChoices('print', 'Paper.pdf')).toMatchObject({ mode: 'flatten', fileName: '' })
	})
})

describe('choices as buildCopy options', () => {
	const choices = defaultChoices('annotated', 'Paper.pdf', 'open-me')
	const comments = [{ id: 'c', page: 1, text: 'Hi', time: '2026-12-13T00:00:00Z' }]

	test('a protected original keeps its password, with the owner password when typed; or drops it', () => {
		expect(copyOptions('annotated', choices, true).password).toEqual({ keep: { user: 'open-me' } })
		expect(copyOptions('annotated', { ...choices, password: { keep: true, open: 'open-me', owner: 'boss' } }, true).password).toEqual({ keep: { user: 'open-me', owner: 'boss' } })
		expect(copyOptions('annotated', { ...choices, password: { keep: false, open: 'open-me', owner: 'boss' } }, true).password).toEqual({ drop: true, open: 'open-me' })
		expect(copyOptions('annotated', choices, false).password).toBeUndefined()
	})

	test('the choices pass through; the include set is a copy, not the dialog’s own', () => {
		const options = copyOptions('annotated', { ...choices, mode: 'flatten', outside: 'leave', covers: 'redact' }, false, comments)
		expect(options).toEqual({ include: choices.include, mode: 'flatten', outside: 'leave', covers: 'redact', password: undefined, comments })
		expect(options.include).not.toBe(choices.include)
	})

	test('written open, the owner password may open the original when the open one isn’t known', () => {
		expect(copyOptions('annotated', { ...choices, password: { keep: false, open: '', owner: 'boss' } }, true).password).toEqual({ drop: true, open: 'boss' })
	})

	test('the passwords do once there is one to open with, and an open password for a protected copy', () => {
		const typed = (open: string, owner: string, keep = true) => ({ keep, open, owner })
		expect(passwordProblem('annotated', false, typed('', ''))).toBeNull()
		expect(passwordProblem('annotated', true, typed('', ''))).toBe('Type the PDF’s password.')
		expect(passwordProblem('print', true, typed('', ''))).toBe('Type the PDF’s password.')
		expect(passwordProblem('annotated', true, typed('', 'boss'))).toContain('Type the password it opens with')
		expect(passwordProblem('annotated', true, typed('', 'boss', false))).toBeNull()
		expect(passwordProblem('print', true, typed('', 'boss'))).toBeNull()
		expect(passwordProblem('annotated', true, typed('open-me', ''))).toBeNull()
	})

	test('a print is flattened, grows its pages and never keeps the password, whatever was chosen', () => {
		const options = copyOptions('print', { ...choices, mode: 'editable', outside: 'leave' }, true)
		expect(options).toMatchObject({ mode: 'flatten', outside: 'grow', password: { drop: true, open: 'open-me' } })
	})
})

describe('the file name', () => {
	test('the default names', () => {
		expect(copyName('Paper.pdf', 'annotated')).toBe('Paper (annotated).pdf')
		expect(copyName('Scan.PDF', 'redacted')).toBe('Scan (redacted).pdf')
	})

	test('a typed name is made safe, and gets .pdf', () => {
		expect(cleanFileName('  My: report/final  ')).toBe('My report final.pdf')
		expect(cleanFileName('Paper (annotated).PDF')).toBe('Paper (annotated).pdf')
		expect(cleanFileName('[[link]]#^x')).toBe('link x.pdf')
		expect(cleanFileName('...hidden')).toBe('hidden.pdf')
		expect(cleanFileName(' / ')).toBe('')
	})

	test('a name that is taken gets the first free number', () => {
		const taken = new Set(['Papers/Paper (annotated).pdf', 'Papers/Paper (annotated) 2.pdf'])
		expect(freePath('Papers', 'Paper (annotated).pdf', (p) => taken.has(p))).toBe('Papers/Paper (annotated) 3.pdf')
		expect(freePath('Papers', 'New.pdf', (p) => taken.has(p))).toBe('Papers/New.pdf')
		// The vault's root has no folder prefix.
		expect(freePath('/', 'Paper.pdf', () => false)).toBe('Paper.pdf')
		expect(freePath('', 'Paper.pdf', (p) => p === 'Paper.pdf')).toBe('Paper 2.pdf')
	})
})

test('printing says what the pages won’t have, and nothing about how the rest looks', () => {
	const missing = "Page 1: a picture (Signature.png) is left out: its file isn't in the vault, or can't be read"
	expect(printNotice(['Page 2: a rectangle has square corners in the copy', missing])).toBe(`Not on the printed pages:\n${missing}`)
	expect(printNotice(['Page 2: a rectangle has square corners in the copy'])).toBeNull()
	// So is a page to look at: the dialog, whose notes would say it, closes on printing.
	const look = lookNote(3, 'something couldn’t be told')
	expect(printNotice([missing, look])).toBe(`${look}\nNot on the printed pages:\n${missing}`)
})

/** A copy whose pages show no marked words elsewhere, and are no pictures. */
const nothingSeen = { elsewhere: [], pictured: [] }

test('the check report: only the parts that passed are listed as done; the rest with why', () => {
	const check: RedactionCheck = {
		passed: false,
		unread: [],
		notes: [],
		checks: [
			{ name: 'nothing-visible', status: 'passed', problems: [] },
			{ name: 'nothing-hidden', status: 'failed', problems: ['Page 1: text is still under the mark'] },
			{ name: 'nothing-left-behind', status: 'not-run', problems: ['No renderer'] }
		]
	}
	expect(checkSummary(check, nothingSeen)).toEqual({
		passed: ['Nothing visible under a mark'],
		failed: [
			{ title: 'Nothing hidden under a mark', problems: ['Page 1: text is still under the mark'] },
			{ title: 'Nothing left behind in the file', problems: ['It couldn’t run.', 'No renderer'] }
		]
	})
	expect(unreadNote(check)).toBeNull()
})

test('pages the check couldn’t read are named, and not among what passed', () => {
	const check = (...unread: number[]): RedactionCheck => ({ passed: true, unread, notes: [], checks: [{ name: 'nothing-hidden', status: 'passed', problems: [] }, { name: 'nothing-left-behind', status: 'passed', problems: [] }] })
	expect(checkSummary(check(), nothingSeen).passed).toEqual(['Nothing hidden under a mark', 'Nothing left behind in the file'])
	expect(checkSummary(check(2), nothingSeen).passed).toEqual(['Nothing hidden under a mark', 'Nothing left behind in what could be read of the file'])
	expect(unreadNote(check(2))).toBe('Page 2 couldn’t be checked for the words you marked: it has letters that can’t be told, as their font doesn’t say what they are or their part of the file can’t be read. Read it yourself before you give the copy to anyone.')
	expect(unreadNote(check(2, 3, 7))).toStartWith('Pages 2–3 and 7 couldn’t be checked for the words you marked: they have letters')
})

test('pages that show marked words in another place too are named', () => {
	const seen = (...elsewhere: number[]) => ({ elsewhere, pictured: [] })
	const check: RedactionCheck = { passed: true, unread: [2], notes: [], checks: [{ name: 'nothing-hidden', status: 'passed', problems: [] }, { name: 'nothing-left-behind', status: 'passed', problems: [] }] }
	expect(elsewhereNote(seen())).toBeNull()
	expect(elsewhereNote(seen(1))).toBe('Page 1 shows words you marked in another place too, where no mark covers them, and there they can still be read in the copy. Mark them there as well, or use Redact every match.')
	expect(elsewhereNote(seen(1, 3))).toStartWith('Pages 1 and 3 show words')
	expect(checkSummary(check, seen(1)).passed).toEqual(['Nothing hidden under a mark'])
})

test('pages that are a picture are named, and not among what passed', () => {
	const seen = (...pictured: number[]) => ({ elsewhere: [], pictured })
	const check: RedactionCheck = { passed: true, unread: [], notes: [], checks: [{ name: 'nothing-left-behind', status: 'passed', problems: [] }] }
	expect(picturedNote(seen())).toBeNull()
	expect(picturedNote(seen(4))).toBe('On page 4, words may be in a picture or drawn as shapes, where the ones you marked can’t all be looked for. Read it yourself before you give the copy to anyone.')
	expect(picturedNote(seen(4, 5))).toStartWith('On pages 4–5, words may be in a picture')
	expect(checkSummary(check, seen(4)).passed).toEqual(['Nothing left behind in what could be read of the file'])
	expect(picturedNote({ ...seen(4), isUnsearched: true })).toStartWith('The pages’ text couldn’t be searched')
	expect(checkSummary(check, { ...seen(), isUnsearched: true }).passed).toEqual(['Nothing left behind in what could be read of the file'])
})
