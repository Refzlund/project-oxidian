import { describe, expect, test } from 'bun:test'
import { readCompanionNote, writeCompanionNote } from '../core/companion'
import { joinBelow, layoutCompanion, mainPart, splitAbove } from '../core/companion-parts'
import type { Annotation, Companion } from '../core/types'
import { fakeApp } from '../tools/fake-app'
import { companionFiles, companionStamp, readCompanionFiles, writeCompanionFiles } from './companion-files'

/** A stroke of `points` points on a page. */
const inked = (id: string, page: number, points = 120): Annotation =>
	({ id, type: 'stroke', page, map: 0, x: 1, y: 2, w: 3, h: 4, points: Array.from({ length: points }, (_, i) => [i * 1.37, (i * 7) % 23, 0.5]) }) as Annotation
const companion = (annotations: Annotation[]): Companion => ({ header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations, unplaced: [], broken: [] })
/** Notes on disk for a companion laid out in parts. */
const inParts = (c: Companion) => Object.fromEntries([...layoutCompanion(c, true)].map(([key, note]) => [key ? `Paper.pdf.annotations ${key}.md` : 'Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf')]))

describe('a PDF’s notes', () => {
	test('are the main note and its parts, in page order, and nothing else beside them', () => {
		const { app } = fakeApp({
			'Paper.pdf.annotations 101-150.md': 'x',
			'Paper.pdf.annotations.md': 'x',
			'Paper.pdf.annotations 51-100.md': 'x',
			'Paper.pdf.annotations notes.md': 'mine',
			'Other.pdf.annotations 51-100.md': 'x'
		})
		expect([...companionFiles(app.vault as never, 'Paper.pdf')].map(([key, file]) => [key, file.path])).toEqual([
			[mainPart, 'Paper.pdf.annotations.md'],
			['51-100', 'Paper.pdf.annotations 51-100.md'],
			['101-150', 'Paper.pdf.annotations 101-150.md']
		])
		expect(companionStamp(companionFiles(app.vault as never, 'Paper.pdf'))).toContain('51-100')
	})

	test('are read as one companion', async () => {
		const whole = companion([inked('a', 3), inked('b', 70), inked('c', 130)])
		const { app } = fakeApp(inParts(whole))
		const { notes, companion: read } = await readCompanionFiles(app.vault as never, 'Paper.pdf')
		expect([...notes.keys()]).toEqual([mainPart, '51-100', '101-150'])
		expect(read!.annotations.map((a) => a.id)).toEqual(['a', 'b', 'c'])
		expect(read!.header.sha256).toBe('abc')
		expect((await readCompanionFiles(app.vault as never, 'None.pdf')).companion).toBeNull()
	})

	test('a tool’s change of a split note is written in parts; a part left empty goes to the trash, never deleted', async () => {
		const whole = companion(Array.from({ length: 800 }, (_, i) => inked(`s${i}`, 1 + (i % 160))))
		const { app, record, textOf } = fakeApp(inParts(whole), { trashOption: 'local' })
		const before = await readCompanionFiles(app.vault as never, 'Paper.pdf')
		// A page tool deleted pages 151–160: their annotations are gone.
		const next = { ...before.companion!, annotations: before.companion!.annotations.filter((a) => a.page <= 150) }
		await writeCompanionFiles(app as never, 'Paper.pdf', next, before.notes, 'Paper.pdf')
		expect(record.trashedFiles).toEqual([{ path: 'Paper.pdf.annotations 151-200.md', system: false }])
		expect(record.fileManagerTrash).toEqual([])
		expect(readCompanionNote(textOf('Paper.pdf.annotations 101-150.md')!).companion.annotations.every((a) => a.page >= 101 && a.page <= 150)).toBe(true)
	})

	test('a tool’s change of a companion joined elsewhere, its parts not yet removed here, is measured once: written as one note', async () => {
		// The main note holds everything (joined on another device, ~460 KB); the parts still hold copies of pages
		// 51 and up (~340 KB more). Counted twice, that is over the line to stay in parts, and the main note was cut.
		const whole = companion(Array.from({ length: 270 }, (_, i) => inked(`s${i}`, 1 + (i % 135))))
		const stale = Object.fromEntries(Object.entries(inParts(whole)).filter(([path]) => path !== 'Paper.pdf.annotations.md'))
		const { app, record, textOf } = fakeApp({ ...stale, 'Paper.pdf.annotations.md': writeCompanionNote(null, whole, 'Paper.pdf') }, { trashOption: 'local' })
		const before = await readCompanionFiles(app.vault as never, 'Paper.pdf')
		expect([...before.notes.values()].reduce((sum, note) => sum + note.text.length, 0)).toBeGreaterThanOrEqual(joinBelow)
		const next = { ...before.companion!, annotations: before.companion!.annotations.filter((a) => a.id !== 's0') }
		await writeCompanionFiles(app as never, 'Paper.pdf', next, before.notes, 'Paper.pdf')
		expect(readCompanionNote(textOf('Paper.pdf.annotations.md')!).companion.annotations).toHaveLength(269)
		expect(record.trashedFiles.map((f) => f.path).sort()).toEqual(['Paper.pdf.annotations 101-150.md', 'Paper.pdf.annotations 51-100.md'])
	})

	test('a new PDF’s companion is split when it is too big for one note, and starts from the text given', async () => {
		const big = companion(Array.from({ length: 800 }, (_, i) => inked(`s${i}`, 1 + (i % 160))))
		const { app, textOf } = fakeApp({})
		await writeCompanionFiles(app as never, 'Copy.pdf', big, new Map(), 'Copy.pdf', '---\noxidian-pdf: "[[Paper.pdf]]"\n---\nMy note.\n')
		expect(textOf('Copy.pdf.annotations.md')).toContain('My note.')
		expect(textOf('Copy.pdf.annotations 151-200.md')).toContain('"s159"')
		const small = fakeApp({})
		await writeCompanionFiles(small.app as never, 'Copy.pdf', companion([inked('a', 120)]), new Map(), 'Copy.pdf')
		expect(small.paths()).toEqual(['Copy.pdf.annotations.md'])
		// The big one really was past the line.
		expect(JSON.stringify(big).length).toBeGreaterThan(splitAbove)
	})
})
