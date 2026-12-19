import { describe, expect, mock, test } from 'bun:test'
// Obsidian's DOM helpers (`createFragment`), for the links notice the in-place rewrite shows.
import '../../../testing/obsidian-dom'
import { companionPathFor, emptyCompanion, readCompanionNote, writeCompanionNote } from '../core/companion'
import { pdfVersionState } from '../core/remap'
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
const { setOnDemandFiles } = await import('../store/on-demand')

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

	test('refused before the PDF changes while a join of its notes made elsewhere is half here', async () => {
		const { bytes } = await corpusFile('text')
		const main = companionPathFor('Papers/Paper.pdf')
		const part = 'Papers/Paper.pdf.annotations 51-100.md'
		const stroke = { id: 's70', type: 'stroke', page: 70, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]] } as Annotation
		const joined: Companion = { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], sha256: await sha256Hex(bytes) }, annotations: [stroke] }
		const v = fakeApp(
			{
				'Papers/Paper.pdf': bytes,
				[main]: writeCompanionNote(null, joined, 'Paper.pdf'),
				[part]: writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], part: '51-100' }, annotations: [stroke] }, 'Paper.pdf')
			},
			{ systemTrash: false }
		)
		// The joined main note came after the part it emptied; the part's removal hasn't.
		v.file(part).stat.mtime = 1
		v.file(main).stat.mtime = 2
		const output = await engine.organise(bytes, [{ kind: 'delete', pages: [2] }], {})
		await expect(applyInPlace(v.app as never, v.file('Papers/Paper.pdf') as never, bytes, { ...output, pages: 2 })).rejects.toThrow('this PDF’s notes are still being joined on this device; try again once sync is done')
		expect(v.bytesOf('Papers/Paper.pdf')).toEqual(bytes)
		expect(v.record.trashed).toEqual([])
		// The other way round (a split whose trimmed main note hasn't arrived) isn't a join: the tool goes ahead.
		v.file(main).stat.mtime = 0
		await applyInPlace(v.app as never, v.file('Papers/Paper.pdf') as never, bytes, { ...output, pages: 2 })
		expect(v.bytesOf('Papers/Paper.pdf')).toEqual(output.bytes)
	})

	test('goes ahead for a companion in parts as ever: a main note written after its parts, holding none of theirs', async () => {
		const { bytes } = await corpusFile('text')
		const main = companionPathFor('Papers/Paper.pdf')
		const part = 'Papers/Paper.pdf.annotations 51-100.md'
		const at = (id: string, page: number) => ({ id, type: 'stroke', page, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]] }) as Annotation
		const header = { version: 1 as const, pageMap: 0, remaps: [], sha256: await sha256Hex(bytes) }
		const v = fakeApp(
			{
				'Papers/Paper.pdf': bytes,
				[main]: writeCompanionNote(null, { ...emptyCompanion(), header, annotations: [at('s3', 3)] }, 'Paper.pdf'),
				[part]: writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], part: '51-100' }, annotations: [at('s70', 70)] }, 'Paper.pdf')
			},
			{ systemTrash: false }
		)
		// (A save of the main note after the split: written last, as ever.)
		v.file(part).stat.mtime = 1
		v.file(main).stat.mtime = 2
		const output = await engine.organise(bytes, [{ kind: 'delete', pages: [2] }], {})
		await applyInPlace(v.app as never, v.file('Papers/Paper.pdf') as never, bytes, { ...output, pages: 2 })
		expect(v.bytesOf('Papers/Paper.pdf')).toEqual(output.bytes)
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
		// The note is new, but its remap still names the PDF replaced: a device holding that one waits for this one.
		expect(companion.header.remaps[0]).toMatchObject({ fromSha256: await sha256Hex(bytes), sha256: await sha256Hex(output.bytes) })
		expect(pdfVersionState(companion.header, await sha256Hex(bytes))).toBe('behind')
	})

	test('a note held for a moment is written on a later try, once', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes, [companionPathFor('Paper.pdf')]: companionNote(await sha256Hex(bytes)) })
		const process = v.app.vault.process
		let fails = 1
		v.app.vault.process = async (file, change) => {
			if (fails-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
			return process(file, change)
		}
		const output = await engine.rotate(bytes, [1], 90, {})
		await applyInPlace(v.app as never, v.file('Paper.pdf') as never, bytes, { ...output, pages: 3 })
		expect(readCompanionNote(v.textOf(companionPathFor('Paper.pdf'))!).companion.header.remaps).toHaveLength(1)
	})

	test('a note that can’t be written at all: the PDF is changed and links followed, and the error says the note wasn’t', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes, [companionPathFor('Paper.pdf')]: companionNote(await sha256Hex(bytes)), 'Reading.md': '[[Paper.pdf#page=3]]' })
		const process = v.app.vault.process
		v.app.vault.process = async (file, change) => {
			if (file.path === companionPathFor('Paper.pdf')) throw new Error('EPERM: operation not permitted')
			return process(file, change)
		}
		const output = await engine.organise(bytes, [{ kind: 'delete', pages: [1] }], {})
		await expect(applyInPlace(v.app as never, v.file('Paper.pdf') as never, bytes, { ...output, pages: 2 })).rejects.toThrow('its annotations note couldn’t be updated')
		expect(v.bytesOf('Paper.pdf')).toEqual(output.bytes)
		expect(v.textOf('Reading.md')).toBe('[[Paper.pdf#page=2]]')
	})
})

describe('Apply in place refuses and stays safe', () => {
	test('a file that changed since the tool read it is left alone: nothing trashed, nothing written', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes })
		const output = await engine.rotate(bytes, [1], 90, {})
		const stale = bytes.slice()
		stale[stale.length - 1] ^= 1
		const refused = applyInPlace(v.app as never, v.file('Paper.pdf') as never, stale, { ...output, pages: 3 })
		await expect(refused).rejects.toThrow('changed since this tool opened it')
		// (Its remedy for the dialog and for the sidebar's Organise pages, which has no window to close.)
		await expect(refused).rejects.toThrow(/open the tool again, or choose Discard/)
		expect(v.record.trashed).toEqual([])
		expect(v.record.writes).toEqual([])
		expect(v.bytesOf('Paper.pdf')).toEqual(bytes)
	})

	test('the old version is in the trash before the new bytes are written, and still in the trash under “delete permanently”', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes }, { trashOption: 'none', systemTrash: true })
		const trashedWhenWritten: number[] = []
		const modifyBinary = v.app.vault.modifyBinary
		v.app.vault.modifyBinary = async (file, buffer) => {
			trashedWhenWritten.push(v.record.trashed.length)
			return modifyBinary(file, buffer)
		}
		const output = await engine.rotate(bytes, [1], 90, {})
		await applyInPlace(v.app as never, v.file('Paper.pdf') as never, bytes, { ...output, pages: 3 })
		expect(trashedWhenWritten).toEqual([1])
		expect(v.record.trashed.map((entry) => entry.where)).toEqual(['local'])
	})
})

describe('Save as new PDF', () => {
	test('a name whose companion note is left over (its PDF gone) isn’t used: the new PDF would take its annotations', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes, 'Paper (compressed).pdf.annotations.md': companionNote('gone') })
		const file = await saveNewPdf(v.app as never, { folder: '', base: 'Paper (compressed)', bytes, pages: 3 }, { kind: 'none' })
		expect(file.path).toBe('Paper (compressed) 1.pdf')
		expect(v.textOf('Paper (compressed).pdf.annotations.md')).toBe(companionNote('gone'))
	})

	test('a crop saved as new keeps the boxes from before it, so Remove crop works on the new file', async () => {
		const { bytes } = await corpusFile('text')
		const v = fakeApp({ 'Paper.pdf': bytes })
		const { withCropsKept } = await import('./companion-ops')
		const output = await engine.crop(bytes, [1], [100, 100, 400, 500], {})
		const file = await saveNewPdf(v.app as never, { folder: '', base: 'Paper (cropped)', bytes: output.bytes, pages: 3 }, { kind: 'pages', sources: [{ file: v.file('Paper.pdf') as never, map: output.map }] }, false, (c) =>
			withCropsKept(c ?? emptyCompanion(), output.previous)
		)
		const { companion, pdf } = readCompanionNote(v.textOf(companionPathFor(file.path))!)
		expect(pdf).toBe('Paper (cropped).pdf')
		expect(companion.header).toMatchObject({ crops: { '1': [0, 0, 612, 792] }, sha256: await sha256Hex(output.bytes), pages: 3 })
		expect(v.paths()).not.toContain('Paper.pdf.annotations.md')
	})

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
		await retireOriginal(v.app as never, v.file('Paper.pdf') as never, v.bytesOf('Paper.pdf')!, [1, 1], ['Paper (part 1).pdf', 'Paper (part 2).pdf'])
		expect(v.textOf('Notes/Reading.md')).toBe('[[Paper (part 2).pdf#page=1]] [[Paper (part 1).pdf#page=1]]')
		expect(v.record.trashedFiles).toEqual([
			{ path: 'Paper.pdf.annotations.md', system: true },
			{ path: 'Paper.pdf', system: true }
		])
		expect(v.record.fileManagerTrash).toEqual([])
	})

	test('kept out of the trash while a note sync keeps on demand wasn’t checked, since its links would point at it', async () => {
		const v = fakeApp({ 'Paper.pdf': new Uint8Array([1]), 'Paper (part 1).pdf': new Uint8Array([2]), 'Notes/Held.md': '---\ntags: reading\n---\n' })
		// Offline: the held note can't be downloaded, so whatever it links stays unchecked.
		setOnDemandFiles(() => ({
			placeholderOf: (path: string) => (path === 'Notes/Held.md' ? { size: 1 } : null),
			downloadNow: async () => false,
			markUsed: async () => {},
			connected: false,
			events: { on: () => () => {} }
		}))
		try {
			const { followed, retired } = await retireOriginal(v.app as never, v.file('Paper.pdf') as never, v.bytesOf('Paper.pdf')!, [1], ['Paper (part 1).pdf'])
			expect(followed?.unchecked).toEqual(['Notes/Held.md'])
			expect(retired).toBe(false)
			expect(v.record.trashedFiles).toEqual([])
		} finally {
			setOnDemandFiles(() => null)
		}
	})

	test('kept, with its links and note as they were, when it changed since the split read it', async () => {
		const v = fakeApp({ 'Paper.pdf': new Uint8Array([9]), 'Paper (part 1).pdf': new Uint8Array([2]), 'Paper.pdf.annotations.md': companionNote('x'), 'Notes/Reading.md': '[[Paper.pdf#page=1]]' })
		const { followed, retired } = await retireOriginal(v.app as never, v.file('Paper.pdf') as never, new Uint8Array([1]), [1], ['Paper (part 1).pdf'])
		expect(followed).toBeNull()
		expect(retired).toBe(false)
		expect(v.textOf('Notes/Reading.md')).toBe('[[Paper.pdf#page=1]]')
		expect(v.record.trashedFiles).toEqual([])
	})

	test('never deleted outright: with Obsidian set to delete permanently, they go to the vault’s trash', async () => {
		const v = fakeApp({ 'Paper.pdf': new Uint8Array([1]), 'Paper (part 1).pdf': new Uint8Array([2]) }, { trashOption: 'none' })
		await retireOriginal(v.app as never, v.file('Paper.pdf') as never, v.bytesOf('Paper.pdf')!, [1], ['Paper (part 1).pdf'])
		expect(v.record.trashedFiles).toEqual([{ path: 'Paper.pdf', system: false }])
		expect(v.record.fileManagerTrash).toEqual([])
	})
})
