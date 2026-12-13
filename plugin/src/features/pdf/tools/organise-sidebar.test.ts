import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { corpusFile } from '../testing/corpus'
import { fakeApp } from './fake-app'
import type * as Organising from './organise-sidebar.svelte'

let runes: CompiledRunes
let organising: typeof Organising

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['organise-sidebar', 'organise-session', 'organise-state', 'in-place-state', 'session'])
	organising = await runes.load<typeof Organising>('organise-sidebar')
})
afterAll(() => runes.remove())

/** A view's sidebar over the corpus text file (3 pages), and the link the menu items get. */
async function sidebarOver() {
	const { bytes } = await corpusFile('text')
	const v = fakeApp({ 'Paper.pdf': bytes })
	const source = { linkpath: 'Paper.pdf', pageCount: 3 } as never
	const link: Organising.ViewLink = { file: v.file('Paper.pdf') as unknown as TFile, password: null, phone: false }
	return { v, source, link }
}

describe('the page menu collects into the sidebar’s grid', () => {
	test('page numbers from the Pages tab are the PDF’s on disk, found where the collected changes put them', async () => {
		const { v, source, link } = await sidebarOver()
		expect(await organising.collect(v.app as never, source, link, [1], 'delete')).toBe('collected')
		// Disk page 3 is at position 2 now.
		expect(await organising.collect(v.app as never, source, link, [3], 'turn-right')).toBe('collected')
		expect(await organising.collect(v.app as never, source, link, [2, 3], 'insert-blank')).toBe('collected')
		const session = await organising.organiseFor(v.app as never, source).current(link)
		expect(session.grid.steps).toEqual([
			{ kind: 'delete', pages: [1] },
			{ kind: 'rotate', pages: [2], by: 90 },
			{ kind: 'insertBlank', before: null }
		])
		expect(session.grid.view.slots.map((slot) => slot.kind)).toEqual(['original', 'original', 'blank'])
	})

	test('a page already deleted in the grid is said, not acted on', async () => {
		const { v, source, link } = await sidebarOver()
		await organising.collect(v.app as never, source, link, [2], 'delete')
		expect(await organising.collect(v.app as never, source, link, [2], 'duplicate')).toBe('gone')
	})

	test('the session follows its file: changed on disk with nothing collected, it is read again; with changes, kept', async () => {
		const { v, source, link } = await sidebarOver()
		const organise = organising.organiseFor(v.app as never, source)
		const first = await organise.current(link)
		link.file.stat = { ...link.file.stat, mtime: 5 }
		const second = await organise.current(link)
		expect(second).not.toBe(first)
		second.grid.remove()
		second.grid.selected = [1]
		second.grid.remove()
		link.file.stat = { ...link.file.stat, mtime: 9 }
		expect(await organise.current(link)).toBe(second)
		organise.discard()
		expect(organise.session).toBeNull()
	})
})
