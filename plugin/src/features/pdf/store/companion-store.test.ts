import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { frontmatterBlock } from '@oxidian/metadata'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion, findFencedBlocks, holdsOwnText, readCompanionNote, writeCompanionNote } from '../core/companion'
import { recordRemap } from '../core/remap'
import type { Annotation, Companion, HighlightAnnotation } from '../core/types'
import { PageTexts, pageText } from '../render/page-text'
import { updateCompanion } from '../tools/vault-io'
import { readCompanionFiles } from './companion-files'
import type { CompanionSource, CompanionStore as Store } from './companion-store.svelte'
import { setOnDemandFiles } from './on-demand'
import { fakeVault, FakeFile } from '../testing/fake-vault'
import { anythingUnsaved } from '../../../shared/quit-saves'
import { quitObsidian } from '../../../testing/quit'

/*
	The companion store against a vault in memory (`testing/fake-vault.ts`), and a PDF given as its fingerprint and
	page texts.
*/

/** A PDF of `pages` pages, with these texts, known by this SHA-256. */
const source = (sha256: string | null, pages: string[] = ['Page one text.', 'Page two text.']): CompanionSource => ({
	say: () => {},
	fingerprint: async () => (sha256 ? { sha256, size: 100 } : null),
	pageCount: () => pages.length,
	texts: () => new PageTexts(pages.length, async (page) => pageText({ items: [{ str: pages[page - 1], dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: 100, height: 12, fontName: 'f', hasEOL: false }], styles: {} }))
})

const stroke = (id: string, page: number): Annotation => ({ id, type: 'stroke', page, map: 0, x: 630, y: 520, w: 10, h: 10, points: [[0, 0, 0.5]] }) as Annotation

/** Lets queued promises (reads after an event) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

describe('the companion store', () => {
	test('opening a PDF writes nothing; the first annotation makes the note, with the PDF it belongs to', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Papers/Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('ready')
		await store.flush()
		expect(vault.writes).toEqual([])

		expect(store.add(stroke('s1', 2))).toBe(true)
		await store.flush()
		const text = vault.text('Papers/Paper.pdf.annotations.md')!
		expect(text.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n```oxidian-pdf\n')).toBe(true)
		const saved = readCompanionNote(text).companion
		expect(saved.header).toMatchObject({ sha256: 'abc', size: 100, pages: 2 })
		expect(saved.annotations).toEqual([expect.objectContaining({ id: 's1', page: 2, x: 630, y: 520 })])
		expect(store.exists).toBe(true)
		await store.close(from)
	})

	// Mutants killed: left to the save 1.5 s later; a store that closed still asked.
	test('an annotation made just before Obsidian quits is in the note by the time it is through', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('s1', 1))
		await quitObsidian()
		expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.annotations.map(({ id }) => id)).toEqual(['s1'])
		await store.close(from)
		let asked = false
		store.flush = async () => void (asked = true)
		await quitObsidian()
		expect(asked).toBe(false)
	})

	// Mutants killed: an open PDF always counts as unsaved, or never.
	test('it counts as unsaved from a change until that is saved, and not for being open', async () => {
		const vault = fakeVault()
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, vault.pdf('Paper.pdf') as never, from)
		await store.ready
		const isUnsaved = () => anythingUnsaved({ app: { workspace: { iterateAllLeaves() {} } } } as never)
		expect(isUnsaved()).toBe(false)
		store.add(stroke('s1', 1))
		expect(isUnsaved()).toBe(true)
		await store.flush()
		expect(isUnsaved()).toBe(false)
		await store.close(from)
	})

	test("its own write isn't taken for a change made elsewhere; one made elsewhere is shown", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		const heard: unknown[] = []
		store.subscribe((_c, origin) => heard.push(origin))
		store.add(stroke('s1', 1), 'editor')
		await store.flush()
		await settle()
		expect(heard).toEqual(['editor'])

		const elsewhere: Companion = { ...store.companion, annotations: [...store.companion.annotations, stroke('s2', 2)] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(vault.text('Paper.pdf.annotations.md'), elsewhere, 'Paper.pdf'))
		await settle()
		expect(heard).toEqual(['editor', null])
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 's2'])
		await store.close(from)
	})

	test('unsaved changes here and a change elsewhere are merged and written back; the comments section stays', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const comments = '<!-- oxidian-comments -->\n{"k3a9x2m1":[]}\n<!-- /oxidian-comments -->'
		const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }
		vault.put('Paper.pdf.annotations.md', `${writeCompanionNote(null, start, 'Paper.pdf')}\n${comments}\n`)
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('mine', 1))
		const theirs = { ...start, annotations: [...start.annotations, stroke('theirs', 2)] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(vault.text('Paper.pdf.annotations.md'), theirs, 'Paper.pdf'))
		await settle()
		await store.flush()
		const text = vault.text('Paper.pdf.annotations.md')!
		expect(readCompanionNote(text).companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect(text).toContain(comments)
		await store.close(from)
	})

	test('a write merges a change on disk that has not reached the store yet', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const start: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, start, 'Paper.pdf'))
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('mine', 1))
		// Changed on disk without an event yet (sync writing while this device saves).
		const path = 'Paper.pdf.annotations.md'
		const quiet = writeCompanionNote(vault.text(path), { ...start, annotations: [...start.annotations, stroke('theirs', 2)] }, 'Paper.pdf')
		;(vault.app.vault as unknown as { read: unknown }).read = async () => quiet
		const process = vault.app.vault.process
		vault.app.vault.process = async (file, edit) => process(file, () => edit(quiet))
		await store.flush()
		expect(readCompanionNote(vault.text(path)!).companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		expect(store.companion.annotations.map((a) => a.id).sort()).toEqual(['mine', 's1', 'theirs'])
		await store.close(from)
	})

	test('a PDF the note has moved on from shows the annotations read-only, waiting for the new version', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const note: Companion = {
			header: { version: 1, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [2, 1], sha256: 'new', fromSha256: 'old' }], sha256: 'new' },
			annotations: [{ ...stroke('s1', 1), map: 1 } as Annotation],
			unplaced: [],
			broken: []
		}
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source('old')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('waiting')
		expect(store.readOnly).toBe(true)
		expect(store.add(stroke('s2', 1))).toBe(false)
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await store.close(from)

		// Only a placeholder here: waiting too.
		const placeholder = source(null)
		const again = CompanionStore.open(vault.app as never, pdf as never, placeholder)
		await again.ready
		expect(again.status).toBe('waiting')
		await again.close(placeholder)
	})

	test('a PDF no version knows: highlights are found again by their quotes, and the change is recorded', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const quote = { exact: 'Gravity bends light', prefix: '', suffix: ' around stars.' }
		const note: Companion = {
			header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', pages: 1 },
			annotations: [{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote } as Annotation],
			unplaced: [],
			broken: []
		}
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source('new', ['A new cover page.', 'Gravity bends light around stars.'])
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('ready')
		const saved = readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion
		expect(saved.header).toMatchObject({ sha256: 'new', pageMap: 1 })
		expect(saved.annotations[0]).toMatchObject({ id: 'h1', page: 2, map: 1 })
		expect(store.problems).toEqual({ couldntPlace: [], checkThis: [] })
		await store.close(from)
	})

	test("the Notes tab's actions: a Couldn't place quote searched for again is placed with its rectangles, and It's right clears Check this", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const lost = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote: { exact: 'Gravity bends light', prefix: '', suffix: ' around stars.' }, unplaced: 'not-found' } as Annotation
		const checked = { id: 'h2', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote: { exact: 'Page one', prefix: '', suffix: '' }, unverified: true } as Annotation
		const note: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc', pages: 2 }, annotations: [checked], unplaced: [lost], broken: [] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source('abc', ['Page one text.', 'Gravity bends light around stars.'])
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.problems.couldntPlace.map((a) => a.id)).toEqual(['h1'])

		expect(await store.placeOneAgain('h1')).toBe('placed')
		const placed = store.companion.annotations.find((a) => a.id === 'h1')!
		expect(placed).toMatchObject({ page: 2, map: 0 })
		// Its rectangles come from the page's text runs, not the old ones.
		expect(placed.quads).not.toEqual([[0, 0, 1, 1]])
		expect(store.confirmPlaced('h2')).toBe(true)
		expect(store.problems).toEqual({ couldntPlace: [], checkThis: [] })
		await store.flush()
		const saved = readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion
		expect(saved.unplaced).toEqual([])
		expect(saved.annotations.map((a) => [a.id, a.page, a.unverified])).toEqual([
			['h2', 1, undefined],
			['h1', 2, undefined]
		])
		await store.close(from)
	})

	test('one mark searched for again is found where the pages show its words, without numbers on a part moved there', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const words = 'Gravity bends light around stars.'
		const lost = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote: { exact: 'Gravity bends light', prefix: '', suffix: ' around stars.' }, unverified: true } as Annotation
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [lost], unplaced: [], broken: [] } as Companion, 'Paper.pdf'))
		// The words are printed on page 1, and a part with them was put on page 2.
		const own = { str: words, dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: 100, height: 12, fontName: 'f', hasEOL: false }
		const moved = { ...own, transform: [12, 0, 0, 12, 72, 100], movedFrom: { page: 1, run: own, edges: null, from: 0 } }
		const from: CompanionSource = { ...source('abc', [words, '']), shownTexts: () => new PageTexts(2, async (page) => pageText({ items: page === 2 ? [moved] : [], styles: {} })) }
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(await store.placeOneAgain('h1')).toBe('placed')
		const [placed] = store.companion.annotations as HighlightAnnotation[]
		expect([placed.page, placed.selection, Math.round(placed.quads[0][0])]).toEqual([2, undefined, 72])
		await store.close(from)
	})

	test('searching again is refused while the annotations wait for their PDF', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const note: Companion = { header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc' }, annotations: [], unplaced: [], broken: [] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('waiting')
		expect(await store.placeOneAgain('h1')).toBe('refused')
		await store.close(from)
	})

	test('two panes on one PDF share one store; it closes with the last', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const one = source('abc')
		const two = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, one)
		expect(CompanionStore.open(vault.app as never, pdf as never, two)).toBe(store)
		await store.ready
		await store.close(one)
		expect(store.add(stroke('s1', 1))).toBe(true)
		await store.close(two)
		// Written on the way out, then closed: a new open reads it afresh.
		expect(vault.text('Paper.pdf.annotations.md')).toContain('"id":"s1"')
		const three = source('abc')
		const reopened = CompanionStore.open(vault.app as never, pdf as never, three)
		expect(reopened).not.toBe(store)
		await reopened.ready
		expect(reopened.companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await reopened.close(three)
	})

	test('the note deleted elsewhere takes its annotations with it; a new change makes it again', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.add(stroke('s1', 1))
		await store.flush()
		vault.remove('Paper.pdf.annotations.md')
		expect(store.exists).toBe(false)
		expect(store.companion.annotations).toEqual([])
		store.add(stroke('s2', 1))
		await store.flush()
		expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.annotations.map((a) => a.id)).toEqual(['s2'])
		await store.close(from)
	})

	test("the first note takes this device's look and room, whatever write makes it; a note already there keeps its own", async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from: CompanionSource = { ...source('abc'), deviceChoices: () => ({ room: 0.5, look: 'sepia' }) }
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		// A highlight (any annotation through `change`), not ink: the first write.
		const highlight = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'x', prefix: '', suffix: '' } } as Annotation
		store.add(highlight)
		await store.flush()
		expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.header).toMatchObject({ look: 'sepia', roomToWrite: 0.5 })
		expect(store.companion.header.look).toBe('sepia')
		await store.close(from)

		// A note there already (made elsewhere): its header isn't changed by this device's choices.
		const other = fakeVault()
		const pdf2 = other.pdf('Paper.pdf')
		other.put('Paper.pdf.annotations.md', writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', look: 'theme' } }, 'Paper.pdf'))
		const store2 = CompanionStore.open(other.app as never, pdf2 as never, from)
		await store2.ready
		store2.add(stroke('s1', 1))
		await store2.flush()
		const header = readCompanionNote(other.text('Paper.pdf.annotations.md')!).companion.header
		expect(header.look).toBe('theme')
		expect(header.roomToWrite).toBeUndefined()
		await store2.close(from)
	})

	describe('changes found on disk while saving', () => {
		/** The note both devices started from: one highlight, no PDF recorded (so opening hashes nothing). */
		const base: Companion = { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }
		/** Another device renumbered pages from the same version, and made a highlight H on its numbering. */
		const theirs = (): Companion => ({
			header: { version: 1, pageMap: 1, remaps: [{ id: 'r-theirs', from: 0, to: 1, pages: [1, null], sha256: 'theirs-pdf' }], sha256: 'theirs-pdf' },
			annotations: [{ ...stroke('s1', 1), map: 1 } as Annotation, { ...stroke('H', 1), map: 1 } as Annotation],
			unplaced: [],
			broken: []
		})
		/** This device renumbered pages from the same version too (its own page tool). */
		const ours = (c: Companion): Companion => ({ ...c, header: { ...c.header, pageMap: 1, sha256: 'ours-pdf', remaps: [{ id: 'r-ours', from: 0, to: 1, pages: [2, 1], sha256: 'ours-pdf' }] }, annotations: c.annotations.map((a) => ({ ...a, page: 2, map: 1 }) as Annotation) })
		const path = 'Paper.pdf.annotations.md'
		const copies = (vault: ReturnType<typeof fakeVault>) => vault.paths().filter((p) => p.includes('(conflict'))

		test('two renumberings from one version: with OUR PDF here, ours is written and theirs (with H) goes to a conflict copy', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(path, writeCompanionNote(null, base, 'Paper.pdf'))
			const from = source('ours-pdf')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.change(ours)
			vault.quiet(path, writeCompanionNote(vault.text(path), theirs(), 'Paper.pdf'))
			await store.flush()
			await settle()
			const saved = readCompanionNote(vault.text(path)!).companion
			expect(saved.header.remaps.map((r) => r.id)).toEqual(['r-ours'])
			const [copy] = copies(vault)
			expect(copy).toBeDefined()
			expect(readCompanionNote(vault.text(copy)!).companion.annotations.map((a) => a.id)).toContain('H')
			await store.close(from)
		})

		test("with THEIR PDF here, the note on disk stands, ours goes to the copy, and nothing is left unsaved", async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(path, writeCompanionNote(null, base, 'Paper.pdf'))
			const from = source('theirs-pdf')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.change(ours)
			const onDisk = writeCompanionNote(vault.text(path), theirs(), 'Paper.pdf')
			vault.quiet(path, onDisk)
			await store.flush()
			await settle()
			expect(vault.text(path)).toBe(onDisk)
			expect(store.companion.annotations.map((a) => a.id).sort()).toEqual(['H', 's1'])
			const [copy] = copies(vault)
			expect(readCompanionNote(vault.text(copy)!).companion.header.remaps.map((r) => r.id)).toEqual(['r-ours'])
			const writes = vault.writes.length
			await store.flush()
			expect(vault.writes.length).toBe(writes)
			await store.close(from)
		})

		test('the same from the change event: with our PDF here, ours is written back over theirs', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(path, writeCompanionNote(null, base, 'Paper.pdf'))
			const from = source('ours-pdf')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.change(ours)
			vault.put(path, writeCompanionNote(vault.text(path), theirs(), 'Paper.pdf'))
			await settle()
			await store.flush()
			expect(readCompanionNote(vault.text(path)!).companion.header.remaps.map((r) => r.id)).toEqual(['r-ours'])
			expect(copies(vault)).toHaveLength(1)
			await store.close(from)
		})
	})

	describe('saves that fail', () => {
		test('a locked note is saved later: the error shows meanwhile, the person is told once', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const said: string[] = []
			const from = { ...source('abc'), say: (m: string) => void said.push(m) }
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('s1', 1))
			vault.lock(1)
			await store.flush()
			expect(store.error).toContain('EPERM')
			expect(vault.text('Paper.pdf.annotations.md')).toBeNull()
			expect(said).toHaveLength(1)
			// Tried again after the save delay, without another change.
			await new Promise((resolve) => setTimeout(resolve, 1700))
			expect(vault.text('Paper.pdf.annotations.md')).toContain('"id":"s1"')
			expect(store.error).toBeNull()
			await store.close(from)
		})

		test('a closed store stops trying, whether its last save failed while closing or after', { timeout: 10_000 }, async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const said: string[] = []
			const from = { ...source('abc'), say: (message: string) => void said.push(message) }
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('s1', 1))
			vault.lock(100)
			await store.close(from)
			await store.flush()
			const tried = vault.attempts.count
			// The save while closing, the copy of what it couldn't save (locked too: said lost), the save after.
			expect(tried).toBe(3)
			expect(said.at(-1)).toContain('and were lost')
			// (Past the second wait, which doubles: 3 s.)
			await new Promise((resolve) => setTimeout(resolve, 3200))
			expect(vault.attempts.count).toBe(tried)
		})
	})

	describe('the note moving', () => {
		test("when the note can't follow its PDF (the name is taken), saves keep going to the note it read", async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const from = source('abc')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('s1', 1))
			await store.flush()
			// The PDF is renamed; its note couldn't follow: someone else's note has that name.
			const other = writeCompanionNote(null, { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [stroke('theirs', 1)], unplaced: [], broken: [] }, 'Renamed.pdf')
			vault.put('Renamed.pdf.annotations.md', other)
			vault.rename('Paper.pdf', 'Renamed.pdf')
			await settle()
			expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1'])
			store.add(stroke('s2', 1))
			await store.flush()
			expect(vault.text('Renamed.pdf.annotations.md')).toBe(other)
			expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.annotations.map((a) => a.id)).toEqual(['s1', 's2'])
			await store.close(from)
		})

		test('when it follows, saves follow it', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const from = source('abc')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('s1', 1))
			await store.flush()
			vault.rename('Paper.pdf', 'Read/Paper.pdf')
			vault.rename('Paper.pdf.annotations.md', 'Read/Paper.pdf.annotations.md')
			await settle()
			store.add(stroke('s2', 1))
			await store.flush()
			expect(vault.paths()).toEqual(['Read/Paper.pdf', 'Read/Paper.pdf.annotations.md'])
			expect(store.companion.annotations.map((a) => a.id)).toEqual(['s1', 's2'])
			await store.close(from)
		})

		test('renamed away from a companion name, the note has left: its page numbering stays for new annotations', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const note: Companion = { header: { version: 1, pageMap: 3, remaps: [] }, annotations: [{ ...stroke('s1', 1), map: 3 } as Annotation], unplaced: [], broken: [] }
			vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note, 'Paper.pdf'))
			const from = source('abc')
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			vault.rename('Paper.pdf.annotations.md', 'My reading notes.md')
			await settle()
			expect(store.companion.annotations).toEqual([])
			expect(store.companion.header.pageMap).toBe(3)
			store.add({ ...stroke('s2', 1), map: store.companion.header.pageMap } as Annotation)
			await store.flush()
			expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.header.pageMap).toBe(3)
			expect(readCompanionNote(vault.text('My reading notes.md')!).companion.annotations.map((a) => a.id)).toEqual(['s1'])
			await store.close(from)
		})

		test('a PDF deleted before its first annotation was saved gets no note', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const said: string[] = []
			const from = { ...source('abc'), say: (m: string) => void said.push(m) }
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('s1', 1))
			vault.remove('Paper.pdf')
			await store.flush()
			expect(vault.paths()).toEqual([])
			expect(said).toHaveLength(1)
			await store.close(from)
		})
	})
})

describe('a companion too big for one note', () => {
	/** A stroke of `points` points: big enough that a few hundred fill a note past one sync segment. */
	const inked = (id: string, page: number, points = 120): Annotation =>
		({ ...stroke(id, page), points: Array.from({ length: points }, (_, i) => [i * 1.37, (i * 7) % 23, 0.5 + (i % 5) / 10]) }) as Annotation
	/** 140 pages inked: past 1 MB as one note, so the next save splits it. */
	const textbook = () => Array.from({ length: 700 }, (_, i) => inked(`s${i}`, 1 + (i % 140)))
	const main = 'Paper.pdf.annotations.md'
	const ids = (path: string, vault: ReturnType<typeof fakeVault>) => readCompanionNote(vault.text(path)!).companion.annotations.map((a) => a.id)

	/** A store on a PDF whose single note holds `annotations` (written as another device would). */
	async function opened(annotations: Annotation[]) {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(main, writeCompanionNote(null, { header: { version: 1, pageMap: 0, remaps: [] }, annotations, unplaced: [], broken: [] }, 'Paper.pdf'))
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		return { vault, store, from }
	}

	test('is split by 50 pages at the next save: the main note keeps pages 1–50 and the header', async () => {
		const { vault, store, from } = await opened(textbook())
		expect(vault.text(main)!.length).toBeGreaterThan(1024 * 1024)
		store.add(inked('new', 70))
		await store.flush()
		expect(vault.paths()).toEqual(['Paper.pdf', 'Paper.pdf.annotations 101-150.md', 'Paper.pdf.annotations 51-100.md', main])
		const pagesIn = (path: string) => new Set(readCompanionNote(vault.text(path)!).companion.annotations.map((a) => a.page))
		expect([...pagesIn(main)].every((page) => page <= 50)).toBe(true)
		expect([...pagesIn('Paper.pdf.annotations 51-100.md')].every((page) => page >= 51 && page <= 100)).toBe(true)
		expect(ids('Paper.pdf.annotations 51-100.md', vault)).toContain('new')
		// The parts are found by name and hidden as companion notes are, and name their PDF too.
		expect(vault.text('Paper.pdf.annotations 51-100.md')!.startsWith('---\noxidian-pdf: "[[Paper.pdf]]"\n---\n')).toBe(true)
		expect(store.companion.annotations).toHaveLength(701)
		await store.close(from)
	})

	test('it says which notes it has, as their files hold them, and that one changed until it was read: any of them', async () => {
		const { vault, store, from } = await opened(textbook())
		const part = 'Paper.pdf.annotations 51-100.md'
		expect(store.notes).toEqual({ link: null, unbound: [{ path: main, text: vault.text(main)! }] })
		await store.flush()
		store.add(inked('new', 70))
		await store.flush()
		const all = () => Object.fromEntries(store.notes.unbound.map(({ path, text }) => [path, text]))
		expect(all()).toEqual(Object.fromEntries(vault.paths().slice(1).map((path) => [path, vault.text(path)!])))
		expect(store.unread).toBe(false)

		const files = vault.app.vault
		const read = files.read
		for (const path of [part, main]) {
			const changed = vault.text(path)!.replace('---\n', '---\ntag: a\n')
			let release = () => {}
			files.read = async (file) => (await new Promise<void>((done) => (release = done)), read(file))
			vault.put(path, changed)
			await Bun.sleep(0)
			expect([store.unread, store.liveUnread()]).toEqual([true, path === main])
			files.read = read
			release()
			while (store.unread) await Bun.sleep(1)
			expect(all()[path]).toBe(changed)
		}
		// (With a pane that has the main note bound live, the others are left.)
		const link = { changed: () => {}, awareness: null as never, readOnly: false }
		store.attachLive(link)
		expect(store.notes.link).toBe(link)
		expect(store.notes.unbound.map(({ path }) => path)).not.toContain(main)
		expect(store.notes.unbound.map(({ path }) => path)).toContain(part)
		store.attachLive(null, link)
		await store.close(from)
	})

	test('once split, a save writes only the notes whose annotations changed', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		vault.writes.length = 0
		store.add(inked('later', 120))
		await store.flush()
		expect(vault.writes).toEqual(['Paper.pdf.annotations 101-150.md'])
		store.remove('s0')
		await store.flush()
		expect(vault.writes).toEqual(['Paper.pdf.annotations 101-150.md', main])
		await store.close(from)
	})

	test('is read whole from its notes, and a change elsewhere in a part is shown', async () => {
		const first = await opened(textbook())
		first.store.add(inked('new', 70))
		await first.store.flush()
		await first.store.close(first.from)

		const { vault } = first
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, vault.app.vault.getFileByPath('Paper.pdf') as never, from)
		await store.ready
		expect(store.companion.annotations).toHaveLength(701)
		expect(store.companion.annotations.map((a) => a.id)).toContain('new')

		const part = 'Paper.pdf.annotations 51-100.md'
		const there = readCompanionNote(vault.text(part)!).companion
		vault.put(part, writeCompanionNote(vault.text(part), { ...there, annotations: [...there.annotations, inked('theirs', 99)] }, 'Paper.pdf'))
		await settle()
		expect(store.companion.annotations.map((a) => a.id)).toContain('theirs')
		expect(store.companion.annotations).toHaveLength(702)
		await store.close(from)
	})

	test('joins again once small, and its emptied parts go to the trash', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		// Down to a handful: the next save writes one note again (two saves: the first still sees the old size).
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => ['s0', 's60', 'new'].includes(a.id)) }))
		await store.flush()
		store.add(inked('after', 3))
		await store.flush()
		expect(vault.paths()).toEqual(['Paper.pdf', main])
		expect(ids(main, vault).sort()).toEqual(['after', 'new', 's0', 's60'])
		expect(vault.trashed.sort()).toEqual(['Paper.pdf.annotations 101-150.md', 'Paper.pdf.annotations 51-100.md'])
		await store.close(from)
	})

	test('a part changed elsewhere is kept, not trashed, and its change is merged', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => ['s0', 'new'].includes(a.id)) }))
		await store.flush()
		// Still split (the save went by the size before it); pages 101–150 were left empty and went to the trash.
		expect(vault.trashed).toEqual(['Paper.pdf.annotations 101-150.md'])
		// Another device adds to a part while this one is about to empty it (joining); its event hasn't arrived yet.
		const part = 'Paper.pdf.annotations 51-100.md'
		const there = readCompanionNote(vault.text(part)!).companion
		vault.quiet(part, writeCompanionNote(vault.text(part), { ...there, annotations: [...there.annotations, inked('theirs', 99)] }, 'Paper.pdf'))
		store.add(inked('after', 3))
		await store.flush()
		expect(vault.trashed).not.toContain(part)
		vault.put(part, vault.text(part)!)
		await settle()
		expect(store.companion.annotations.map((a) => a.id)).toContain('theirs')
		await store.close(from)
	})
})

/*
	A companion in parts never loses an annotation: each case is a way a review found to lose some, run against
	this store, `readCompanionFiles` and the page tools' `updateCompanion`. What counts is what is on disk at the
	end, read as any device would read it.
*/
describe('a companion in parts loses nothing', () => {
	const inked = (id: string, page: number, points = 120): Annotation =>
		({ ...stroke(id, page), points: Array.from({ length: points }, (_, i) => [i * 1.37, (i * 7) % 23, 0.5 + (i % 5) / 10]) }) as Annotation
	/** 700 strokes over 140 pages: past 1 MB as one note, so the next save splits it. */
	const textbook = () => Array.from({ length: 700 }, (_, i) => inked(`s${i}`, 1 + (i % 140)))
	const main = 'Paper.pdf.annotations.md'
	const part = 'Paper.pdf.annotations 51-100.md'
	/** What the notes on disk hold together, as a device opening the PDF reads it. */
	const onDisk = async (vault: ReturnType<typeof fakeVault>) => (await readCompanionFiles(vault.app.vault as never, 'Paper.pdf')).companion!
	const idsOnDisk = async (vault: ReturnType<typeof fakeVault>) => (await onDisk(vault)).annotations.map((a) => a.id)
	const original = textbook().map((a) => a.id)

	/** A store on a PDF whose single note holds `annotations`. */
	async function opened(annotations: Annotation[], from: CompanionSource = source(null)) {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put(main, writeCompanionNote(null, { header: { version: 1, pageMap: 0, remaps: [] }, annotations, unplaced: [], broken: [] }, 'Paper.pdf'))
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		return { vault, pdf, store, from }
	}

	/** The textbook already in parts on disk (a save split it), and no store open. */
	async function inParts() {
		const first = await opened(textbook())
		first.store.add(inked('new', 70))
		await first.store.flush()
		await first.store.close(first.from)
		expect(first.vault.paths()).toContain(part)
		return first
	}

	test('the first split meets a change made elsewhere in the note: after closing, all of it is on disk', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		// A reply written into the note's comments while the save waits; its event hasn't arrived.
		vault.quiet(main, `${vault.text(main)}\nA reply from the comments.\n`)
		await store.flush()
		await store.close(from)
		const ids = await idsOnDisk(vault)
		expect(ids).toHaveLength(701)
		expect(ids).toEqual(expect.arrayContaining([...original, 'new']))
		expect(vault.text(main)).toContain('A reply from the comments.')
		expect(vault.paths()).toContain(part)
	})

	test('a part that can’t be made leaves every annotation where it was (nothing leaves a note before it has arrived)', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		vault.failCreates(100)
		await store.flush()
		// What a crash, or a phone killing the app, would leave now.
		expect(await idsOnDisk(vault)).toEqual(expect.arrayContaining(original))
		await store.close(from)
		expect(await idsOnDisk(vault)).toEqual(expect.arrayContaining(original))
	})

	test('an edit made elsewhere in a part this device is joining into the main note is kept', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => ['s0', 'new'].includes(a.id)) }))
		await store.flush()
		// Another device recolours `new` in its part while this one joins (its event hasn't arrived yet).
		const there = readCompanionNote(vault.text(part)!).companion
		vault.quiet(part, writeCompanionNote(vault.text(part), { ...there, annotations: there.annotations.map((a) => (a.id === 'new' ? { ...a, colour: 'red' } : a)) }, 'Paper.pdf'))
		store.add(inked('after', 3))
		await store.flush()
		vault.put(part, vault.text(part)!)
		await settle()
		expect(store.companion.annotations.find((a) => a.id === 'new')?.colour).toBe('red')
		// The next save empties the part: the edit is in the main note by then.
		store.add(inked('later', 4))
		await store.flush()
		await store.close(from)
		expect((await onDisk(vault)).annotations.find((a) => a.id === 'new')?.colour).toBe('red')
		expect(vault.paths()).toEqual(['Paper.pdf', main])
	})

	test('a deletion made elsewhere in such a part stays deleted', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => ['s0', 'new'].includes(a.id)) }))
		await store.flush()
		const there = readCompanionNote(vault.text(part)!).companion
		vault.quiet(part, writeCompanionNote(vault.text(part), { ...there, annotations: there.annotations.filter((a) => a.id !== 'new') }, 'Paper.pdf'))
		store.add(inked('after', 3))
		await store.flush()
		vault.put(part, vault.text(part)!)
		await settle()
		expect(store.companion.annotations.map((a) => a.id)).not.toContain('new')
		store.add(inked('later', 4))
		await store.flush()
		await store.close(from)
		expect(await idsOnDisk(vault)).not.toContain('new')
	})

	test('a duplicate on disk (a move a crash cut short) is read from its newest copy', async () => {
		const { vault } = await inParts()
		// A remap moved `s0` (page 1) to page 60 and the save stopped after writing the part: both copies are there.
		const there = readCompanionNote(vault.text(part)!).companion
		const moved = { ...inked('s0', 60), map: 1 }
		vault.put(part, writeCompanionNote(vault.text(part), { ...there, annotations: [...there.annotations, moved] }, 'Paper.pdf'))
		const s0 = (await onDisk(vault)).annotations.filter((a) => a.id === 's0')
		expect(s0.map((a) => [a.page, a.map])).toEqual([[60, 1]])
	})

	test('a page tool’s write and a save of the open view landing in between both stay', async () => {
		const { vault, pdf, store, from } = await inParts().then(async (done) => {
			const from = source(null)
			const store = CompanionStore.open(done.vault.app as never, done.pdf as never, from)
			await store.ready
			return { ...done, store, from }
		})
		store.add(inked('drawn', 60))
		// The view saves its stroke after the tool has read the notes and before it writes them.
		vault.beforeNextWrite(() => store.flush())
		const turned = Array.from({ length: 140 }, (_, i) => i + 1)
		await updateCompanion(vault.app as never, pdf as never, (c) => c && recordRemap(c, { id: 'turned', pages: turned, sha256: 'b'.repeat(64) }))
		await settle()
		expect(await idsOnDisk(vault)).toContain('drawn')
		expect(store.companion.annotations.map((a) => a.id)).toContain('drawn')
		expect((await onDisk(vault)).header.remaps.map((r) => r.id)).toEqual(['turned'])
		await store.close(from)
		expect(await idsOnDisk(vault)).toEqual(expect.arrayContaining([...original, 'new', 'drawn']))
	})

	test('a renumbering from the same version made elsewhere, met halfway through a save with its PDF here, is what every note holds after it', async () => {
		const { vault, pdf } = await inParts()
		const from = source('theirs-pdf')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		// Ours swaps pages 60 and 61 (both in the part for pages 51–100); theirs keeps every page where it was.
		const swapped = Array.from({ length: 140 }, (_, i) => i + 1)
		swapped[59] = 61
		swapped[60] = 60
		store.change((c) => recordRemap(c, { id: 'r-ours', pages: swapped, sha256: 'ours-pdf' }))
		const kept = Array.from({ length: 140 }, (_, i) => i + 1)
		const disk = readCompanionNote(vault.text(main)!).companion
		vault.quiet(main, writeCompanionNote(vault.text(main), recordRemap(disk, { id: 'r-theirs', pages: kept, sha256: 'theirs-pdf' }), 'Paper.pdf'))
		// The save writes the parts first, then meets their renumbering in the main note, which stands.
		await store.flush()
		await settle()
		const after = await onDisk(vault)
		expect(after.header.remaps.map((r) => r.id)).toEqual(['r-theirs'])
		// `s59` was on page 60 and `s60` on page 61: ours swapped them, theirs didn't, in the part as in the store.
		const pageOn = (companion: Companion, id: string) => companion.annotations.find((a) => a.id === id)?.page
		expect([pageOn(after, 's59'), pageOn(after, 's60')]).toEqual([60, 61])
		expect([pageOn(store.companion, 's59'), pageOn(store.companion, 's60')]).toEqual([60, 61])
		// Ours is kept beside them.
		expect(vault.paths().some((path) => path.includes('(conflict'))).toBe(true)
		await store.close(from)
	})

	/** Sync's placeholder of a note, as its engine writes one (`clearToPlaceholder`, `newPlaceholder`): its frontmatter. */
	const standIn = (text: string) => frontmatterBlock(text)

	/**
	 * Sync's on demand over the fake vault: the paths in `held` are placeholders until downloaded, which puts
	 * back their whole text (online) or fails (offline, until `goOnline`). `marked` lists the paths sync holds as
	 * used: as sync's own mark, each lands a few ms later (IndexedDB), and none is lost to another made at once;
	 * `marksDone(n)` resolves once `n` marks have finished. `connect` sets
 * whether sync is connected to its server (at first: `connectedAtFirst`) and says
	 * so, as its `status` event does, and `listening` counts who hears it. Undone after each test (`afterEach`
	 * below).
	 */
	function syncOnDemand(vault: ReturnType<typeof fakeVault>, wholes: Record<string, string>, online = true, connectedAtFirst = online) {
		const held = new Set(Object.keys(wholes))
		for (const path of held) vault.quiet(path, standIn(wholes[path]))
		const asked: string[] = []
		let marks: Record<string, number> = {}
		/** Marks finished, and who waits for a number of them. */
		let finished = 0
		const waiting: { count: number; resolve: () => void }[] = []
		const listeners = new Set<(status: { connected: boolean }) => void>()
		let reachable = online
		let connected = connectedAtFirst
		setOnDemandFiles(() => ({
			placeholderOf: (path: string) => (held.has(path) ? { size: wholes[path].length } : null),
			downloadNow: async (path: string) => {
				asked.push(path)
				if (!held.has(path)) return true
				if (!reachable) return false
				held.delete(path)
				vault.put(path, wholes[path])
				return true
			},
			markUsed: async (path: string) => {
				await new Promise((resolve) => setTimeout(resolve, 3))
				marks = { ...marks, [path]: 1 }
				finished++
				for (const waiter of waiting) if (finished >= waiter.count) waiter.resolve()
			},
			get connected() {
				return connected
			},
			events: {
				on: (_event: 'status', listener: (status: { connected: boolean }) => void) => {
					listeners.add(listener)
					return () => listeners.delete(listener)
				}
			}
		}))
		return {
			asked,
			held,
			marked: () => Object.keys(marks).sort(),
			marksDone: (count: number) => new Promise<void>((resolve) => (finished >= count ? resolve() : waiting.push({ count, resolve }))),
			goOnline: () => void (reachable = true),
			connect: (on: boolean) => {
				connected = on
				for (const listener of [...listeners]) listener({ connected: on })
			},
			listening: () => listeners.size
		}
	}

	/** Sync's `connected` and `status` event, for a stand-in that never connects or disconnects. */
	const quietSync = { connected: false, events: { on: () => () => {} } }
	afterEach(() => setOnDemandFiles(() => null))

	/** A source whose messages to the person are kept in `said`. */
	const saying = () => {
		const said: string[] = []
		return { said, from: { ...source(null), say: (message: string) => void said.push(message) } }
	}

	/**
	 * A note whose highlight `h` is on page 5 in numbering 1 (a page tool put two pages in front), with a
	 * property of the person's when asked (snippets and text boxes read the companion note's properties).
	 */
	function renumbered(property: boolean): string {
		const header = { version: 1 as const, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [3, 4, 5, 6, 7], sha256: 'b'.repeat(64) }] }
		const note = writeCompanionNote(null, { header, annotations: [{ ...stroke('h', 5), map: 1 } as Annotation], unplaced: [], broken: [] }, 'Paper.pdf')
		return property ? note.replace('---\n', '---\ntags: [paper]\n') : note
	}

	test('a PDF whose main note is a placeholder: it is downloaded before it is read, and ink lands on the page it was drawn on', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		// Another device inserted two pages at the front (numbering 1), then highlighted page 5.
		const header = { version: 1 as const, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [3, 4, 5, 6, 7], sha256: 'b'.repeat(64) }] }
		const whole = writeCompanionNote(null, { header, annotations: [{ ...stroke('h', 5), map: 1 } as Annotation], unplaced: [], broken: [] }, 'Paper.pdf')
		vault.put(main, whole)
		const { asked } = syncOnDemand(vault, { [main]: whole })
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(asked).toEqual([main])
		expect(store.status).toBe('ready')
		expect(store.companion.annotations.map((a) => a.id)).toEqual(['h'])
		// Drawn on page 3, in the numbering the note is in now (as the view stamps it).
		store.add({ ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation)
		await store.flush()
		await store.close(from)
		const fresh = (await onDisk(vault)).annotations.find((a) => a.id === 'fresh')
		expect([fresh?.page, fresh?.map]).toEqual([3, 1])
		expect(await idsOnDisk(vault)).toEqual(['h', 'fresh'])
	})

	test('a main note and a part that are placeholders are both downloaded, and nothing is trashed', async () => {
		const { vault, pdf } = await inParts()
		const { asked } = syncOnDemand(vault, { [main]: vault.text(main)!, [part]: vault.text(part)! })
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(asked.sort()).toEqual([part, main].sort())
		expect(store.companion.annotations).toHaveLength(701)
		store.add(inked('p3', 3))
		await store.flush()
		await store.close(from)
		expect(vault.trashed).toEqual([])
		expect(await idsOnDisk(vault)).toEqual(expect.arrayContaining([...original, 'new', 'p3']))
	})

	test('placeholders that can’t be downloaded (offline), the main note’s too: read-only, and nothing is written or trashed', async () => {
		for (const held of [[main], [part], [main, part]]) {
			setOnDemandFiles(() => null)
			const { vault, pdf } = await inParts()
			const wholes = Object.fromEntries(held.map((path) => [path, vault.text(path)!]))
			syncOnDemand(vault, wholes, false)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.status).toBe('waiting')
			expect(store.add(inked('p3', 3))).toBe(false)
			vault.writes.length = 0
			await store.flush()
			await store.close(from)
			expect(vault.writes).toEqual([])
			expect(vault.trashed).toEqual([])
			for (const path of held) expect(vault.text(path)).toBe(standIn(wholes[path]))
		}
	})

	test('without sync to ask, a part with no annotations block isn’t taken for an empty one', async () => {
		const { vault, pdf } = await inParts()
		const kept = standIn(vault.text(part)!)
		vault.quiet(part, kept)
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('waiting')
		await store.close(from)
		expect(vault.trashed).toEqual([])
		expect(vault.text(part)).toBe(kept)
	})

	test('a main note turned back into a placeholder while open, before sync has recorded it as one, isn’t taken as emptied', async () => {
		const { vault, pdf } = await inParts()
		const whole = vault.text(main)!
		let evicting = false
		// The eviction writes the placeholder, then records it; a download asked meanwhile runs after it, in sync's queue.
		setOnDemandFiles(() => ({
			placeholderOf: () => null,
			downloadNow: async (path: string) => {
				if (evicting && path === main) {
					evicting = false
					vault.put(main, whole)
				}
				return true
			},
			markUsed: async () => {},
			...quietSync
		}))
		const from = source(null)
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		evicting = true
		vault.put(main, standIn(whole))
		await settle()
		await settle()
		expect(store.companion.annotations).toHaveLength(701)
		expect(store.status).toBe('ready')
		await store.close(from)
		expect(await idsOnDisk(vault)).toHaveLength(701)
	})

	test('a page tool refuses a PDF whose part isn’t whole here, and writes nothing', async () => {
		const { vault, pdf } = await inParts()
		syncOnDemand(vault, { [part]: vault.text(part)! }, false)
		vault.writes.length = 0
		const turned = Array.from({ length: 140 }, (_, i) => i + 1)
		await expect(updateCompanion(vault.app as never, pdf as never, (c) => c && recordRemap(c, { id: 'turned', pages: turned, sha256: 'b'.repeat(64) }))).rejects.toThrow(/isn’t on this device/)
		expect(vault.writes).toEqual([])
		expect(vault.trashed).toEqual([])
	})

	test('a part left empty that holds text of its own is kept, its annotations block emptied', async () => {
		const { vault, store, from } = await opened(textbook())
		store.add(inked('new', 70))
		await store.flush()
		// Someone wrote in the part (opened from search, say).
		vault.put(part, `${vault.text(part)}\nMy own note about chapter 3.\n`)
		await settle()
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.page <= 50 || a.page > 100) }))
		await store.flush()
		expect(vault.trashed).not.toContain(part)
		expect(vault.text(part)).toContain('My own note about chapter 3.')
		expect(readCompanionNote(vault.text(part)!).companion.annotations).toEqual([])
		await store.close(from)
	})

	describe('sync clearing a note while its PDF is open', () => {
		/**
		 * Sync's on demand for one note it clears while the PDF is open (`evict`), as its engine does: the
		 * placeholder written first, recorded after (`engine.ts` `clearToPlaceholder`). `heard` says whether the
		 * store reads the change before the recording or after it; a download asked meanwhile runs after it, in
		 * sync's queue, and puts the note back (online) or fails (offline).
		 */
		function clearing(vault: ReturnType<typeof fakeVault>, path: string, online: boolean) {
			let whole = ''
			let recorded = false
			let unrecorded = false
			const record = () => {
				if (!unrecorded) return
				unrecorded = false
				recorded = true
			}
			setOnDemandFiles(() => ({
				placeholderOf: (asked: string) => (asked === path && recorded ? { size: whole.length } : null),
				downloadNow: async (asked: string) => {
					if (asked !== path) return true
					record()
					if (!recorded) return true
					if (!online) return false
					recorded = false
					vault.put(path, whole)
					return true
				},
				markUsed: async () => {},
				...quietSync
			}))
			return {
				/** @param quietly - no change event reaches the store (it arrives later, as sync's can) */
				evict(heard: 'before' | 'after', quietly = false) {
					whole = vault.text(path)!
					unrecorded = heard === 'before'
					recorded = heard === 'after'
					if (quietly) vault.quiet(path, standIn(whole))
					else vault.put(path, standIn(whole))
					// (Recorded once the store has read the change, unless a download asked meanwhile came first.)
					setTimeout(record, 0)
				}
			}
		}

		for (const heard of ['before', 'after'] as const)
			for (const property of [false, true])
				for (const online of [true, false])
					test(`a main note cleared, heard ${heard} sync records it, ${property ? 'with' : 'without'} a property of the person’s, ${online ? 'online' : 'offline'}: never taken as every annotation deleted`, async () => {
						const vault = fakeVault()
						const pdf = vault.pdf('Paper.pdf')
						const whole = renumbered(property)
						vault.put(main, whole)
						// What the case turns on: the placeholder keeps the properties, so only with one does it hold text of the person's.
						expect(holdsOwnText(standIn(whole))).toBe(property)
						const sync = clearing(vault, main, online)
						const from = source(null)
						const store = CompanionStore.open(vault.app as never, pdf as never, from)
						await store.ready
						sync.evict(heard)
						await settle()
						await settle()
						// Drawn on page 3, stamped with the numbering shown (as the view stamps it).
						const drawn = { ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation
						if (online) {
							expect(store.status).toBe('ready')
							expect(store.add(drawn)).toBe(true)
							await store.flush()
							await store.close(from)
							const fresh = (await onDisk(vault)).annotations.find((a) => a.id === 'fresh')
							expect([fresh?.page, fresh?.map]).toEqual([3, 1])
							expect(await idsOnDisk(vault)).toEqual(['h', 'fresh'])
							expect(vault.text(main)!.includes('tags: [paper]')).toBe(property)
							return
						}
						expect(store.status).toBe('waiting')
						expect(store.companion.annotations.map((a) => a.id)).toEqual(['h'])
						expect(store.add(drawn)).toBe(false)
						vault.writes.length = 0
						await store.flush()
						await store.close(from)
						expect(vault.writes).toEqual([])
						expect(vault.text(main)).toBe(standIn(whole))
					})

		test('ink not yet saved when sync clears the note, offline, and the pane closes: kept in a copy beside the note, and the closing view says where', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const whole = renumbered(false)
			vault.put(main, whole)
			const sync = clearing(vault, main, false)
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			// Drawn, then cleared within the save delay.
			expect(store.add({ ...stroke('fresh', 3), map: 1 } as Annotation)).toBe(true)
			sync.evict('after')
			await settle()
			expect(store.status).toBe('waiting')
			said.length = 0
			await store.close(from)
			const copies = vault.paths().filter((path) => path.includes('(conflict '))
			expect(copies).toHaveLength(1)
			expect(readCompanionNote(vault.text(copies[0])!).companion.annotations.map((a) => a.id)).toEqual(['h', 'fresh'])
			expect(said).toEqual([expect.stringContaining(copies[0])])
			// The placeholder itself is left as it is.
			expect(vault.text(main)).toBe(standIn(whole))
		})

		test('a copy made in the same minute as another gets a name of its own, and the other is left as it is', async () => {
			setSystemTime(new Date('2026-12-13T14:05:30Z'))
			try {
				const vault = fakeVault()
				const pdf = vault.pdf('Paper.pdf')
				vault.put(main, renumbered(false))
				const earlier = 'Paper.pdf.annotations (conflict 2026-12-13 1405).md'
				vault.put(earlier, 'an earlier copy')
				const sync = clearing(vault, main, false)
				const { said, from } = saying()
				const store = CompanionStore.open(vault.app as never, pdf as never, from)
				await store.ready
				store.add({ ...stroke('fresh', 3), map: 1 } as Annotation)
				sync.evict('after')
				await settle()
				await store.close(from)
				const copy = 'Paper.pdf.annotations (conflict 2026-12-13 1405 2).md'
				expect(vault.text(earlier)).toBe('an earlier copy')
				expect(readCompanionNote(vault.text(copy)!).companion.annotations.map((a) => a.id)).toEqual(['h', 'fresh'])
				expect(said.at(-1)).toContain(copy)
			} finally {
				setSystemTime()
			}
		})

		test('a pane closing with everything saved writes no copy and says nothing', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(main, renumbered(false))
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add({ ...stroke('fresh', 3), map: 1 } as Annotation)
			await store.close(from)
			expect(vault.paths().filter((path) => path.includes('(conflict '))).toEqual([])
			expect(said).toEqual([])
		})

		test('a main note changed elsewhere (a property) and cleared before the store read either change: waited for, then the change is taken', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(main, renumbered(false))
			const sync = clearing(vault, main, true)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			// Sync writes another device's property change, its event not yet here, then clears the note: the
			// placeholder is the frontmatter of a text the store never read.
			const withTag = renumbered(true)
			vault.quiet(main, withTag)
			sync.evict('before')
			expect(standIn(withTag)).not.toBe(frontmatterBlock(renumbered(false)))
			await settle()
			await settle()
			expect(store.status).toBe('ready')
			expect(store.companion.annotations.map((a) => a.id)).toEqual(['h'])
			expect(store.companion.header.pageMap).toBe(1)
			await store.close(from)
			expect(vault.text(main)).toBe(withTag)
		})

		/** A main note made for comments before any annotation: no annotations block. */
		const commentsOnly = '---\noxidian-pdf: "[[Paper.pdf]]"\n---\n<!-- oxidian-comments -->\n{"k3a9x2m1":[]}\n<!-- /oxidian-comments -->\n'

		for (const heard of ['before', 'after'] as const)
			test(`a main note with no annotations block (comments only), cleared and heard ${heard} sync records it, offline: waited for`, async () => {
				const vault = fakeVault()
				const pdf = vault.pdf('Paper.pdf')
				vault.put(main, commentsOnly)
				const sync = clearing(vault, main, false)
				const from = source(null)
				const store = CompanionStore.open(vault.app as never, pdf as never, from)
				await store.ready
				expect(store.status).toBe('ready')
				sync.evict(heard)
				await settle()
				await settle()
				expect(store.status).toBe('waiting')
				expect(store.add(stroke('fresh', 1))).toBe(false)
				await store.close(from)
				expect(vault.text(main)).toBe(standIn(commentsOnly))
			})

		test('such a note emptied by hand to exactly its frontmatter is taken once asking sync shows it isn’t a placeholder', async () => {
			for (const withSync of [false, true]) {
				setOnDemandFiles(() => null)
				const vault = fakeVault()
				const pdf = vault.pdf('Paper.pdf')
				vault.put(main, commentsOnly)
				// Sync holds the note whole: asked, it says so at once (as its queue does for a file that isn't a placeholder).
				const sync = withSync ? syncOnDemand(vault, {}) : null
				const from = source(null)
				const store = CompanionStore.open(vault.app as never, pdf as never, from)
				await store.ready
				vault.put(main, standIn(commentsOnly))
				await settle()
				await settle()
				if (sync) expect(sync.asked).toEqual([main])
				expect(store.status).toBe('ready')
				expect(store.add(stroke('fresh', 1))).toBe(true)
				await store.close(from)
				// The comments the person deleted stay deleted; the stroke is saved below the frontmatter.
				expect(vault.text(main)).not.toContain('oxidian-comments')
				expect(await idsOnDisk(vault)).toEqual(['fresh'])
			}
		})

		test('a main note not downloaded at open stays waited for when sync rewrites its placeholder (a property changed elsewhere)', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const whole = renumbered(false)
			vault.put(main, whole)
			syncOnDemand(vault, { [main]: whole }, false)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.status).toBe('waiting')
			// The store knows no text of it, so only sync can say this is a placeholder.
			const rewritten = standIn(whole.replace('---\n', '---\ntags: [paper]\n'))
			vault.put(main, rewritten)
			await settle()
			await settle()
			expect(store.status).toBe('waiting')
			expect(store.add(stroke('fresh', 1))).toBe(false)
			await store.close(from)
			expect(vault.text(main)).toBe(rewritten)
		})

		test('the annotations block taken out of the main note by hand while the PDF is open: its annotations go, and stay gone', async () => {
			// Without sync, nothing is on demand: the note is waited for only as long as asking takes, then taken.
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const whole = renumbered(true)
			vault.put(main, whole)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			const block = findFencedBlocks(whole)[0]
			vault.put(main, whole.slice(0, block.from) + whole.slice(block.to))
			await settle()
			expect(store.status).toBe('ready')
			expect(store.companion.annotations).toEqual([])
			expect(store.add(stroke('fresh', 1))).toBe(true)
			await store.close(from)
			expect(await idsOnDisk(vault)).toEqual(['fresh'])
		})

		test('without sync, a part whose annotations block disappears while the PDF is open is waited for, not taken as emptied', async () => {
			const { vault, pdf } = await inParts()
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			const kept = standIn(vault.text(part)!)
			vault.put(part, kept)
			await settle()
			await settle()
			expect(store.status).toBe('waiting')
			expect(store.companion.annotations).toHaveLength(701)
			await store.close(from)
			expect(vault.trashed).toEqual([])
			expect(vault.text(part)).toBe(kept)
		})

		test('a note cleared without the store hearing of it is downloaded before a save writes it', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(main, renumbered(false))
			const sync = clearing(vault, main, true)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			sync.evict('after', true)
			expect(store.add({ ...stroke('fresh', 3), map: 1 } as Annotation)).toBe(true)
			await store.close(from)
			expect(await idsOnDisk(vault)).toEqual(['h', 'fresh'])
		})

		test('a note cleared between a save’s download and its write is never written, and nothing it holds is shown as deleted', async () => {
			// A part, heard after sync records it; the main note, before (its block gone is the only sign then).
			const cases = [
				{ path: part, heard: 'after', drawn: inked('p60', 60) },
				{ path: main, heard: 'before', drawn: inked('p3', 3) }
			] as const
			for (const { path, heard, drawn } of cases)
				for (const online of [true, false]) {
					setOnDemandFiles(() => null)
					const { vault, pdf } = await inParts()
					const whole = vault.text(path)!
					const sync = clearing(vault, path, online)
					const from = source(null)
					const store = CompanionStore.open(vault.app as never, pdf as never, from)
					await store.ready
					const shown: number[] = []
					store.subscribe((companion) => shown.push(companion.annotations.length))
					store.add(drawn)
					// The note gaining the stroke is the first written: sync clears it just before, the store not hearing of it.
					vault.beforeNextWrite(async () => sync.evict(heard, true))
					await store.flush()
					await settle()
					expect(Math.min(...shown)).toBe(702)
					if (online) {
						await store.flush()
						await store.close(from)
						expect(await idsOnDisk(vault)).toEqual(expect.arrayContaining([...original, 'new', drawn.id]))
						continue
					}
					expect(store.status).toBe('waiting')
					await store.close(from)
					expect(vault.text(path)).toBe(standIn(whole))
				}
		})

		test('a part to be emptied that can’t be downloaded (offline) makes the annotations wait, and saves stop asking for it', async () => {
			const { vault, pdf } = await inParts()
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			// Cleared since it was read, without the store hearing of it.
			const whole = vault.text(part)!
			const { asked } = syncOnDemand(vault, { [part]: whole }, false)
			store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.page <= 50 || a.page > 100) }))
			await store.flush()
			expect(store.status).toBe('waiting')
			expect(said).toEqual([expect.stringContaining('couldn’t be downloaded')])
			const tries = asked.length
			await store.flush()
			expect(asked).toHaveLength(tries)
			await store.close(from)
			expect(vault.trashed).toEqual([])
			expect(vault.text(part)).toBe(standIn(whole))
		})

		test('a save that meets changes made elsewhere nine times running still writes the last stroke before the PDF closes', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(main, writeCompanionNote(null, { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] }, 'Paper.pdf'))
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			store.add(stroke('last', 1))
			// A reply lands in the note's comments before each write, its event not yet here: every pass meets one.
			let replies = 0
			const reply = async () => {
				replies++
				vault.quiet(main, `${vault.text(main)}\nReply ${replies}.\n`)
				if (replies < 9) vault.beforeNextWrite(reply)
			}
			vault.beforeNextWrite(reply)
			await store.close(from)
			expect(replies).toBe(9)
			expect(await idsOnDisk(vault)).toEqual(['s1', 'last'])
			expect(vault.text(main)).toContain('Reply 9.')
		})
	})

	describe('notes that can’t be downloaded now', () => {
		test('opening a PDF tells sync each of its notes is in use', async () => {
			const { vault, pdf } = await inParts()
			const sync = syncOnDemand(vault, {})
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			const notes = vault.paths().filter((path) => path !== 'Paper.pdf')
			expect(notes).toHaveLength(3)
			// Once all three have finished, never by the clock: timers fire late while the thread is busy. Measured
			// after `ready`, marks took 9–30 ms; a fixed 40 ms wait failed 1 run in 5 of the PDF and sheet suites.
			await sync.marksDone(3)
			expect(sync.marked()).toEqual(notes)
			await store.close(from)
		})

		test('one that couldn’t be downloaded at open is asked for again on “Try again”, and taken at once', async () => {
			const { vault, pdf } = await inParts()
			const sync = syncOnDemand(vault, { [part]: vault.text(part)! }, false)
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.status).toBe('waiting')
			expect(store.notesMissing).toBe(true)
			// The reason is said, without promising a download nothing would make.
			expect(said).toHaveLength(1)
			expect(said[0]).toContain('couldn’t be downloaded')
			expect(said[0]).not.toContain('they come down when you’re online')
			sync.goOnline()
			// Reads take time, as a disk's do: the download's change event hasn't been read when the retry looks.
			const read = vault.app.vault.read
			vault.app.vault.read = async (file: FakeFile) => {
				await settle()
				return read(file)
			}
			await store.retry()
			// Taken by the retry itself, not left to the download's change event: nothing says it still failed.
			expect(store.notesMissing).toBe(false)
			expect(store.status).toBe('ready')
			expect(said).toHaveLength(1)
			expect(store.companion.annotations).toHaveLength(701)
			await store.close(from)
		})

		test('one that couldn’t be downloaded is asked for again when sync connects again, once per reconnection; a closed store stops listening', async () => {
			const { vault, pdf } = await inParts()
			const sync = syncOnDemand(vault, { [part]: vault.text(part)! }, false)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.notesMissing).toBe(true)
			expect(sync.listening()).toBe(1)
			const asked = sync.asked.length
			// Connected, but the download still fails (the server is reached, the file isn't served yet).
			sync.connect(true)
			await settle()
			expect(sync.asked).toHaveLength(asked + 1)
			expect(store.notesMissing).toBe(true)
			// Another status while connected (syncing, idle) asks nothing more.
			sync.connect(true)
			await settle()
			expect(sync.asked).toHaveLength(asked + 1)
			// Offline, then back, with the file served: it comes down and is taken.
			sync.connect(false)
			sync.goOnline()
			sync.connect(true)
			await settle()
			await settle()
			expect(store.notesMissing).toBe(false)
			expect(store.status).toBe('ready')
			expect(store.companion.annotations).toHaveLength(701)
			await store.close(from)
			expect(sync.listening()).toBe(0)
		})

		test('a status from sync connected all along asks nothing', async () => {
			const { vault, pdf } = await inParts()
			// Connected, yet the part isn't served (a download that fails while online).
			const sync = syncOnDemand(vault, { [part]: vault.text(part)! }, false, true)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.notesMissing).toBe(true)
			const asked = sync.asked.length
			sync.connect(true)
			await settle()
			expect(sync.asked).toHaveLength(asked)
			await store.close(from)
		})

		test('“Try again” while still offline says so', async () => {
			const { vault, pdf } = await inParts()
			syncOnDemand(vault, { [part]: vault.text(part)! }, false)
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			said.length = 0
			await store.retry()
			expect(store.status).toBe('waiting')
			expect(said).toEqual([expect.stringContaining('still')])
			await store.close(from)
		})

		test('a note cleared while the PDF is open that can’t be downloaded: the reason is said', async () => {
			const { vault, pdf } = await inParts()
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			const sync = syncOnDemand(vault, { [part]: vault.text(part)! }, false)
			vault.put(part, vault.text(part)!)
			await settle()
			await settle()
			expect(sync.asked).toContain(part)
			expect(store.notesMissing).toBe(true)
			expect(said).toEqual([expect.stringContaining('couldn’t be downloaded')])
			await store.close(from)
		})
	})

	describe('the PDF moved while its main note is waited for', () => {
		const moved = `Read/${main}`

		/**
		 * Sync's on demand with its one queue, as its engine runs it: a move the vault reports is recorded only
		 * when the queue gets to it (`engine.ts` enqueues the rename, and moves the placeholder's record then), and a
		 * download asked runs after whatever the queue holds. Placeholders are recorded by path. `busy` holds the
		 * queue (the PDF's own move, a commit on a slow network) until it is released. Made before the store opens,
		 * so it hears a rename first, as sync's handler does.
		 */
		function queuedSync(vault: ReturnType<typeof fakeVault>, online: boolean) {
			const records = new Map<string, string>()
			let tail: Promise<unknown> = Promise.resolve()
			const enqueue = (task: () => unknown) => void (tail = tail.then(task))
			let reachable = online
			vault.app.vault.on('rename', (...args: unknown[]) => {
				const [file, from] = args as [FakeFile, string]
				enqueue(() => {
					const whole = records.get(from)
					if (whole === undefined) return
					records.delete(from)
					records.set(file.path, whole)
				})
			})
			setOnDemandFiles(() => ({
				placeholderOf: (path: string) => (records.has(path) ? { size: 1 } : null),
				downloadNow: (path: string) =>
					new Promise<boolean>((resolve) =>
						enqueue(() => {
							const whole = records.get(path)
							if (whole === undefined) return resolve(true)
							if (!reachable) return resolve(false)
							records.delete(path)
							vault.put(path, whole)
							resolve(true)
						})
					),
				markUsed: async () => {},
				...quietSync
			}))
			return {
				/** The note is a placeholder here already (before the store opens: no event). */
				held(path: string) {
					const whole = vault.text(path)!
					records.set(path, whole)
					vault.quiet(path, standIn(whole))
				},
				/** Sync clears the note while the PDF is open: the placeholder written and recorded. */
				clear(path: string) {
					const whole = vault.text(path)!
					records.set(path, whole)
					vault.put(path, standIn(whole))
				},
				/** Holds the queue; returns what releases it. */
				busy(): () => void {
					let release = () => {}
					const held = new Promise<void>((resolve) => (release = resolve))
					enqueue(() => held)
					return release
				},
				goOnline: () => void (reachable = true)
			}
		}

		/** The person moves the PDF into `Read/`, and its note follows it (`pair.ts`). */
		const movePair = (vault: ReturnType<typeof fakeVault>) => {
			vault.rename('Paper.pdf', 'Read/Paper.pdf')
			vault.rename(main, moved)
		}

		/** A PDF whose main note (highlight `h` on page 5, numbering 1) is a placeholder here, opened offline: waiting. */
		async function waitingOffline() {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const whole = renumbered(false)
			vault.put(main, whole)
			const sync = queuedSync(vault, false)
			sync.held(main)
			const from = source(null)
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			expect(store.status).toBe('waiting')
			return { vault, whole, sync, from, store }
		}

		test('offline, the move recorded later: still waiting, ink refused, nothing written into the placeholder', async () => {
			const { vault, whole, sync, from, store } = await waitingOffline()
			const release = sync.busy()
			movePair(vault)
			await settle()
			expect(store.status).toBe('waiting')
			expect(store.notesMissing).toBe(true)
			expect(store.add({ ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation)).toBe(false)
			release()
			await settle()
			await settle()
			expect(store.status).toBe('waiting')
			vault.writes.length = 0
			await store.close(from)
			expect(vault.writes).toEqual([])
			expect(vault.text(moved)).toBe(standIn(whole))
		})

		test('online again before anything is saved: the note comes down at its new place, and ink lands on the page it was drawn on', async () => {
			const { vault, sync, from, store } = await waitingOffline()
			const release = sync.busy()
			movePair(vault)
			await settle()
			expect(store.add({ ...stroke('early', 3), map: store.companion.header.pageMap } as Annotation)).toBe(false)
			sync.goOnline()
			release()
			await settle()
			await settle()
			expect(store.status).toBe('ready')
			expect(store.companion.header.pageMap).toBe(1)
			expect(store.add({ ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation)).toBe(true)
			await store.close(from)
			const companion = readCompanionNote(vault.text(moved)!).companion
			expect(companion.annotations.map((a) => [a.id, a.page, a.map])).toEqual([
				['h', 5, 1],
				['fresh', 3, 1]
			])
		})

		test('a save asked before sync records the move writes nothing into the placeholder', async () => {
			const { vault, whole, sync, from, store } = await waitingOffline()
			const release = sync.busy()
			movePair(vault)
			await settle()
			// What the case turns on: the ink is refused, so the save has nothing of it to put in the placeholder.
			expect(store.add({ ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation)).toBe(false)
			vault.writes.length = 0
			await store.flush()
			expect(vault.writes).toEqual([])
			expect(vault.text(moved)).toBe(standIn(whole))
			release()
			await store.close(from)
		})

		test('“Try again” while the move waits in sync’s queue waits for it: nothing shown as deleted, the numbering kept', async () => {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			const whole = renumbered(false)
			vault.put(main, whole)
			const sync = queuedSync(vault, false)
			const { said, from } = saying()
			const store = CompanionStore.open(vault.app as never, pdf as never, from)
			await store.ready
			// Cleared while the PDF is open, offline: the store read it before, and shows `h` while it waits.
			sync.clear(main)
			await settle()
			expect(store.status).toBe('waiting')
			const release = sync.busy()
			movePair(vault)
			const retrying = store.retry()
			await settle()
			expect(store.status).toBe('waiting')
			expect(store.companion.annotations.map((a) => a.id)).toEqual(['h'])
			expect(store.companion.header.pageMap).toBe(1)
			release()
			await retrying
			expect(store.status).toBe('waiting')
			expect(store.companion.annotations.map((a) => a.id)).toEqual(['h'])
			expect(said.at(-1)).toContain('still couldn’t be downloaded')
			await store.close(from)
			expect(vault.text(moved)).toBe(standIn(whole))
		})

		test('opened right after the move, before sync records it: waited for until sync’s queue answers', async () => {
			for (const online of [false, true]) {
				setOnDemandFiles(() => null)
				const vault = fakeVault()
				const pdf = vault.pdf('Paper.pdf')
				const whole = renumbered(false)
				vault.put(main, whole)
				const sync = queuedSync(vault, online)
				sync.held(main)
				const release = sync.busy()
				movePair(vault)
				const { said, from } = saying()
				const store = CompanionStore.open(vault.app as never, pdf as never, from)
				await store.ready
				expect(store.status).toBe('waiting')
				expect(store.add({ ...stroke('fresh', 3), map: store.companion.header.pageMap } as Annotation)).toBe(false)
				// Nothing has failed yet: nothing is said until sync's queue answers.
				expect(said).toEqual([])
				release()
				await settle()
				await settle()
				if (online) {
					expect(store.status).toBe('ready')
					expect(store.companion.header.pageMap).toBe(1)
				} else {
					expect(store.status).toBe('waiting')
					expect(said).toEqual([expect.stringContaining('couldn’t be downloaded')])
				}
				await store.close(from)
				expect(vault.text(moved)).toBe(online ? whole : standIn(whole))
			}
		})
	})
})

describe('the PDF’s own page labels, kept in its note for links', () => {
	const note = (sha256: string): Companion => ({ header: { version: 1, pageMap: 0, remaps: [], sha256, size: 100, pages: 2 }, annotations: [stroke('s1', 1)], unplaced: [], broken: [] })
	const kept = (vault: ReturnType<typeof fakeVault>) => readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.header.pageLabels

	test('a note there is gets them with the PDF they were read from, written only when they change', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, note('abc'), 'Paper.pdf'))
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		const heard: unknown[] = []
		store.subscribe((_c, origin) => heard.push(origin))
		store.rememberPageLabels(['i', 'ii'], 'view')
		await store.flush()
		expect(kept(vault)).toEqual({ sha256: 'abc', labels: ['i', 'ii'] })
		expect(heard).toEqual(['view'])

		const writes = vault.writes.length
		store.rememberPageLabels(['i', 'ii'], 'view')
		await store.flush()
		expect(vault.writes).toHaveLength(writes)
		// (Not even a change to hear.)
		expect(heard).toEqual(['view'])

		store.rememberPageLabels(null, 'view')
		await store.flush()
		expect(kept(vault)).toBeUndefined()
		expect(readCompanionNote(vault.text('Paper.pdf.annotations.md')!).companion.annotations.map((a) => a.id)).toEqual(['s1'])
		await store.close(from)
	})

	test('no note is made for them; the note the first annotation makes keeps them', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.rememberPageLabels(['i', 'ii'])
		await store.flush()
		expect(vault.writes).toEqual([])
		store.add(stroke('s1', 1))
		await store.flush()
		expect(kept(vault)).toEqual({ sha256: 'abc', labels: ['i', 'ii'] })
		await store.close(from)
	})

	test('a note that records no PDF yet (made for a comment first) gets them only as the first annotation records it', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, emptyCompanion(), 'Paper.pdf'))
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		store.rememberPageLabels(['i', 'ii'])
		await store.flush()
		expect(vault.writes).toEqual([])
		store.add(stroke('s1', 1))
		await store.flush()
		expect(kept(vault)).toEqual({ sha256: 'abc', labels: ['i', 'ii'] })
		await store.close(from)
	})

	test('a note deleted while the PDF is open isn’t made again for them', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const empty: Companion = { ...note('abc'), annotations: [] }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, empty, 'Paper.pdf'))
		const from = source('abc')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		vault.remove('Paper.pdf.annotations.md')
		await settle()
		store.rememberPageLabels(['i', 'ii'])
		await store.flush()
		expect(vault.paths()).toEqual(['Paper.pdf'])
		await store.close(from)
	})

	test('a PDF the note has moved on from, or isn’t placed against: nothing kept for it', async () => {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		const moved: Companion = { ...note('new'), header: { ...note('new').header, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [2, 1], sha256: 'new', fromSha256: 'old' }] } }
		vault.put('Paper.pdf.annotations.md', writeCompanionNote(null, moved, 'Paper.pdf'))
		const from = source('old')
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		expect(store.status).toBe('waiting')
		store.rememberPageLabels(['i', 'ii'])
		await store.flush()
		expect(kept(vault)).toBeUndefined()
		await store.close(from)
	})
})

describe('how soon changes are saved', () => {
	const notePath = 'Paper.pdf.annotations.md'
	const ids = (text: string | null) => (text === null ? null : readCompanionNote(text).companion.annotations.map((a) => a.id))

	/** A PDF without annotations, open, with others in it or not. */
	async function opened(more: Partial<CompanionSource>, text?: string) {
		const vault = fakeVault()
		const pdf = vault.pdf('Paper.pdf')
		if (text) vault.put(notePath, text)
		const from = { ...source('abc'), ...more }
		const store = CompanionStore.open(vault.app as never, pdf as never, from)
		await store.ready
		return { vault, store, from }
	}

	test('alone, once the person pauses', async () => {
		const { vault, store, from } = await opened({ othersHere: () => false })
		store.add(stroke('s1', 1))
		await Bun.sleep(300)
		expect(vault.writes).toEqual([])
		await Bun.sleep(1400)
		expect(ids(vault.text(notePath))).toEqual(['s1'])
		await store.close(from)
	})

	test('with somebody else in the PDF, its first mark makes the note at once', async () => {
		const { vault, store, from } = await opened({ othersHere: () => true })
		store.add(stroke('s1', 1))
		await Bun.sleep(100)
		expect(ids(vault.text(notePath))).toEqual(['s1'])
		expect(readCompanionNote(vault.text(notePath)!).companion.header).toMatchObject({ sha256: 'abc', pages: 2 })
		await store.close(from)
	})

	test('after that at least every 1.5 s, though the person doesn’t pause', async () => {
		const { vault, store, from } = await opened({ othersHere: () => true })
		store.add(stroke('s0', 1))
		await Bun.sleep(100)
		const before = vault.writes.length
		for (let n = 1; n <= 20; n++) {
			store.add(stroke(`s${n}`, 1))
			await Bun.sleep(100)
		}
		// (2 s of strokes: one save on the way, not one for each.)
		const saves = vault.writes.length - before
		expect(saves).toBeGreaterThanOrEqual(1)
		expect(saves).toBeLessThanOrEqual(2)
		expect(ids(vault.text(notePath))!.length).toBeGreaterThan(8)
		await store.close(from)
	})

	test('a PDF that takes long to hash doesn’t keep the first mark: its version is recorded once known', async () => {
		let hashed!: (value: { sha256: string; size: number }) => void
		const hash = new Promise<{ sha256: string; size: number }>((resolve) => (hashed = resolve))
		const { vault, store, from } = await opened({ othersHere: () => true, fingerprint: () => hash })
		store.add(stroke('s1', 1))
		await Bun.sleep(400)
		expect(ids(vault.text(notePath))).toEqual(['s1'])
		expect(store.companion.header.sha256).toBeUndefined()
		hashed({ sha256: 'late', size: 7 })
		await Bun.sleep(1700)
		expect(readCompanionNote(vault.text(notePath)!).companion.header).toMatchObject({ sha256: 'late', size: 7, pages: 2 })
		expect(ids(vault.text(notePath))).toEqual(['s1'])
		await store.close(from)
	})

	test.each([['before it is known', 300, ['s1']], ['before the mark is saved', 0, null]])('its version is recorded too when the PDF is closed %s', async (_, after, saved) => {
		const { vault, store, from } = await opened({ othersHere: () => true, fingerprint: () => Bun.sleep(600).then(() => ({ sha256: 'late', size: 7 })) })
		store.add(stroke('s1', 1))
		await Bun.sleep(after)
		expect(vault.text(notePath) ? ids(vault.text(notePath)) : null).toEqual(saved)
		await store.close(from)
		expect(readCompanionNote(vault.text(notePath)!).companion.header).toMatchObject({ sha256: 'late', size: 7 })
	})

	test('alone in it, the first save has its version, also when the PDF is closed meanwhile', async () => {
		const { vault, store, from } = await opened({ fingerprint: () => Bun.sleep(700).then(() => ({ sha256: 'late', size: 7 })) })
		store.add(stroke('s1', 1))
		await Bun.sleep(1900)
		await store.close(from)
		expect(readCompanionNote(vault.text(notePath)!).companion.header).toMatchObject({ sha256: 'late', size: 7 })
		expect(ids(vault.text(notePath))).toEqual(['s1'])
		expect(vault.writes).toHaveLength(1)
	})

	test('a first save that fails isn’t tried with every stroke', async () => {
		const { vault, store, from } = await opened({ othersHere: () => true })
		vault.lock(1)
		store.add(stroke('s1', 1))
		await Bun.sleep(50)
		for (let n = 2; n <= 5; n++) {
			store.add(stroke(`s${n}`, 1))
			await Bun.sleep(50)
		}
		expect(vault.attempts.count).toBe(1)
		await store.flush()
		expect(ids(vault.text(notePath))).toHaveLength(5)
		await store.close(from)
	})
})
