import { describe, expect, mock, test } from 'bun:test'
// Obsidian's DOM helpers (`createFragment`), for the links notice the in-place rewrite shows.
import '../../../testing/obsidian-dom'
import { companionPathFor, emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { FakeFile, fakeApp } from './fake-app'

mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		hide() {}
	},
	normalizePath: (path: string) => path,
	Modal: class {},
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) })
}))

const { applyInPlace, retireOriginal, saveNewPdf } = await import('./apply')
const engine = await import('./engine')
const { sha256Hex } = await import('./vault-io')

/** A companion note with bookmarks on pages 1–3, made against the PDF with SHA `sha`. */
function companionNote(sha: string): string {
	const companion: Companion = {
		...emptyCompanion(),
		header: { version: 1, pageMap: 0, remaps: [], sha256: sha },
		annotations: [1, 2, 3].map((page) => ({ id: `b${page}`, type: 'bookmark', page, map: 0, y: 100, name: `p${page}` }) as Annotation)
	}
	return writeCompanionNote(null, companion, 'Paper.pdf') + '\n<!-- oxidian-comments -->\n- a thread\n<!-- /oxidian-comments -->\n'
}

describe('Apply in place', () => {
	test('old version to the trash, new bytes in the same file, companion remapped with the new SHA, links followed', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp(
			{
				'Papers/Paper.pdf': bytes,
				[companionPathFor('Papers/Paper.pdf')]: companionNote(await sha256Hex(bytes)),
				'Notes/Reading.md': 'Read [[Paper.pdf#page=3]] and [[Paper.pdf#page=2]].'
			},
			{ systemTrash: false }
		)
		const pdf = v.file('Papers/Paper.pdf')
		const output = await engine.organise(bytes, [{ kind: 'delete', pages: [2] }], {})
		const followed = await applyInPlace(v.app as never, pdf as never, bytes, { ...output, pages: 2 })

		// The old bytes went to the trash under the PDF's own name; the vault never saw a stray copy.
		expect(v.record.trashed).toEqual([{ path: '.obsidian/oxidian-pdf-replaced/Paper.pdf', bytes, where: 'local' }])
		expect(v.bytesOf('Papers/Paper.pdf')).toEqual(output.bytes)
		expect(v.record.writes[0]).toBe('modify Papers/Paper.pdf')

		const { companion } = readCompanionNote(v.textOf(companionPathFor('Papers/Paper.pdf'))!)
		expect(companion.header).toMatchObject({ pageMap: 1, sha256: await sha256Hex(output.bytes), pages: 2 })
		expect(companion.annotations.map((a) => [a.id, a.page])).toEqual([
			['b1', 1],
			['b3', 2]
		])
		expect(companion.unplaced?.map((a) => a.id)).toEqual(['b2'])
		// The comments system's section is left as it was.
		expect(v.textOf(companionPathFor('Papers/Paper.pdf'))).toContain('<!-- oxidian-comments -->\n- a thread\n<!-- /oxidian-comments -->')

		expect(v.textOf('Notes/Reading.md')).toBe('Read [[Paper.pdf#page=2]] and [[Paper.pdf#page=2]].')
		expect(followed?.problems).toEqual([{ where: 'Notes/Reading.md', text: '[[Paper.pdf#page=2]]', status: 'deleted' }])
	})

	test('a PDF without a companion note gets none, and pages that didn’t move follow no links', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes }, { systemTrash: true })
		const output = await engine.rotate(bytes, [1], 90, {})
		expect(await applyInPlace(v.app as never, v.file('Paper.pdf') as never, bytes, { ...output, pages: 3 })).toBeNull()
		expect(v.paths()).toEqual(['Paper.pdf'])
		expect(v.record.trashed[0].where).toBe('system')
	})

	test('a crop makes a companion note to keep the box Remove crop needs', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes })
		const { withCropsKept } = await import('./companion-ops')
		const output = await engine.crop(bytes, [1], [100, 100, 400, 500], {})
		await applyInPlace(v.app as never, v.file('Paper.pdf') as never, bytes, { ...output, pages: 3 }, (c) => withCropsKept(c ?? emptyCompanion(), output.previous))
		const { companion, pdf } = readCompanionNote(v.textOf('Paper.pdf.annotations.md')!)
		expect(pdf).toBe('Paper.pdf')
		expect(companion.header.crops).toEqual({ '1': [0, 0, 612, 792] })
	})
})

describe('Save as new PDF', () => {
	test('a same-pages copy goes next to the input under a free name, with the companion note copied and pointed at it', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({
			'Papers/Paper.pdf': bytes,
			'Papers/Paper (compressed).pdf': new Uint8Array([1]),
			[companionPathFor('Papers/Paper.pdf')]: companionNote('old')
		})
		const file = await saveNewPdf(v.app as never, { folder: 'Papers', base: 'Paper (compressed)', bytes, pages: 3 }, { kind: 'copy', from: v.file('Papers/Paper.pdf') as never })
		expect(file.path).toBe('Papers/Paper (compressed) 1.pdf')
		expect(v.record.opened).toEqual(['Papers/Paper (compressed) 1.pdf'])
		const note = v.textOf(companionPathFor('Papers/Paper (compressed) 1.pdf'))!
		const { companion, pdf } = readCompanionNote(note)
		expect(pdf).toBe('Paper (compressed) 1.pdf')
		expect(companion.header.sha256).toBe(await sha256Hex(bytes))
		expect(companion.annotations).toHaveLength(3)
		expect(note).toContain('- a thread')
		// The original's note is unchanged.
		expect(readCompanionNote(v.textOf(companionPathFor('Papers/Paper.pdf'))!).companion.header.sha256).toBe('old')
	})
})

describe('retiring an original after a split', () => {
	test('links point at the parts first, then the note and the PDF go to the trash', async () => {
		const v = fakeApp({
			'Paper.pdf': new Uint8Array([1]),
			'Paper (part 1).pdf': new Uint8Array([2]),
			'Paper (part 2).pdf': new Uint8Array([3]),
			'Paper.pdf.annotations.md': companionNote('x'),
			'Notes/Reading.md': '[[Paper.pdf#page=2]] [[Paper.pdf#page=1]]'
		})
		await retireOriginal(v.app as never, v.file('Paper.pdf') as never, [1, 1], ['Paper (part 1).pdf', 'Paper (part 2).pdf'])
		expect(v.textOf('Notes/Reading.md')).toBe('[[Paper (part 2).pdf#page=1]] [[Paper (part 1).pdf#page=1]]')
		expect(v.record.trashedFiles).toEqual(['Paper.pdf.annotations.md', 'Paper.pdf'])
	})
})
