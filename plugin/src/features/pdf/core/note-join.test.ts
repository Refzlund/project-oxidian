import { describe, expect, test } from 'bun:test'
import { joinPdfNotes } from '@oxidian/notes/pdf-notes'
import { foldThreads } from '@oxidian/comments/fold'
import { appendLines, applyEdits, readLines } from '@oxidian/comments/section'
import { annotationLine, companionTextSection, emptyCompanion, hasOtherVersions, readCompanionNote, writeCompanionNote } from './companion'
import type { Annotation } from './types'

/*
	The joining of two annotations notes (`@oxidian/notes/pdf-notes`) knows only their lines. Here notes as the plugin
	really writes them are joined, and what the plugin reads back is what counts.
*/

/** A stroke, a highlight with words, or a text box, by its number. */
function annotation(id: string, n: number, page: number): Annotation {
	const place = { id, page, map: 0 }
	if (n % 3 === 0) return { ...place, type: 'stroke', x: n, y: 700 - n, w: 10, h: 10, size: 2, points: [[0, 0, 0.5], [10, 10, 0.5]] } as unknown as Annotation
	if (n % 3 === 1) return { ...place, type: 'highlight', color: 'yellow', quads: [[10, 700 - n, 90, 712 - n]], quote: { exact: `Quoted ${id} <!-- [[x]] \`\`\``, prefix: '', suffix: '' } } as unknown as Annotation
	return { ...place, type: 'text', x: 10, y: 700 - n, w: 80, h: 12, text: `Note ${id}\n\n\`\`\`js\n# not a heading` } as unknown as Annotation
}

/** A note with these annotations, as the first save of a device writes it. */
const firstNote = (annotations: Annotation[], header: Record<string, unknown> = {}) =>
	writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, ...header }, annotations }, 'Paper.pdf')

/** The lines of the marks a note shows. */
const shown = (text: string) => readCompanionNote(text).companion.annotations.map(annotationLine)

/** The words of a note's text section, one line each, sorted. */
const words = (text: string) => /<!-- oxidian-pdf-text -->([\s\S]*?)<!-- \/oxidian-pdf-text -->/.exec(text)![1].split('\n').filter(Boolean).sort()

describe('two people’s first notes for one PDF, joined', () => {
	test('show every mark once, with the words search finds, whatever each made', () => {
		for (let round = 0; round < 60; round++) {
			const make = (who: string, count: number) => Array.from({ length: count }, (_, n) => annotation(`${who}${n}`, round + n, 1 + ((round * 7 + n * 5) % 12)))
			const [ann, ben] = [make('ann', round % 7), make('ben', 1 + (round % 5))]
			const text = joinPdfNotes(firstNote(ann, { pages: 12 }), firstNote(ben, { sha256: 'c'.repeat(64) }))!.text

			const { companion, pdf } = readCompanionNote(text)
			expect(shown(text)).toEqual([...ann, ...ben].map(annotationLine))
			expect(companion.broken).toEqual([])
			expect(companion.annotations.some(hasOtherVersions)).toBe(false)
			expect(companion.header).toMatchObject({ pages: 12, sha256: 'c'.repeat(64) })
			expect(pdf).toBe('Paper.pdf')

			// The next save writes the same marks, and only puts the words in reading order.
			const saved = writeCompanionNote(text, companion, 'Paper.pdf')
			expect(shown(saved)).toEqual(shown(text))
			expect(words(text)).toEqual(words(companionTextSection(companion)))
		}
	})

	test('keep the version of a mark the note that stays has, and the other one unseen', () => {
		const [mine, theirs] = [annotation('a', 0, 1), { ...annotation('a', 0, 1), x: 99 } as Annotation]
		const text = joinPdfNotes(firstNote([mine]), firstNote([theirs, annotation('b', 3, 1)]), { ids: new Set(), complete: true })!.text
		expect(shown(text)).toEqual([annotationLine(mine), annotationLine(annotation('b', 3, 1))])
		expect(hasOtherVersions(readCompanionNote(text).companion.annotations[0])).toBe(true)
	})

	test('keep both conversations', () => {
		const talk = (text: string, thread: string) => {
			const base = { by: 'p', name: 'P', at: '2026-01-01T00:00:00.000Z' }
			return applyEdits(text, [appendLines(text, [{ id: thread, type: 'thread', ...base }, { id: `${thread}m`, type: 'message', thread, text: 'Hello', ...base }])])
		}
		const text = joinPdfNotes(talk(firstNote([]), 't1'), talk(firstNote([annotation('a', 1, 2)]), 't2'))!.text
		expect(foldThreads(readLines(text)).map(({ id, messages }) => [id, messages.length])).toEqual([['t1', 1], ['t2', 1]])
		expect(shown(text)).toHaveLength(1)
	})
})
