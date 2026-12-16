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

/** A view's sidebar over the corpus text file (3 pages), and the link the menu items get; `Other.pdf` beside it. */
async function sidebarOver() {
	const { bytes } = await corpusFile('text')
	const v = fakeApp({ 'Paper.pdf': bytes, 'Other.pdf': bytes })
	const source = { linkpath: 'Paper.pdf', pageCount: 3 } as never
	const linkTo = (path: string): Organising.ViewLink => ({ file: v.file(path) as unknown as TFile, password: null, phone: false })
	return { v, source, link: linkTo('Paper.pdf'), linkTo }
}

describe('the page menu collects into the sidebar’s grid', () => {
	test('page numbers from the Pages tab are the PDF’s on disk, found where the collected changes put them', async () => {
		const { v, source, link } = await sidebarOver()
		expect(await organising.collect(v.app as never, source, link, [1], 'delete')).toBe('collected')
		// Disk page 3 is at position 2 now.
		expect(await organising.collect(v.app as never, source, link, [3], 'turn-right')).toBe('collected')
		expect(await organising.collect(v.app as never, source, link, [2, 3], 'insert-blank')).toBe('collected')
		const session = (await organising.organiseFor(v.app as never, source).current(link))!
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
		const second = (await organise.current(link))!
		expect(second).not.toBe(first)
		second.grid.remove()
		second.grid.selected = [1]
		second.grid.remove()
		link.file.stat = { ...link.file.stat, mtime: 9 }
		expect(await organise.current(link)).toBe(second)
		organise.discard()
		expect(organise.session).toBeNull()
	})

	test('the view showing another PDF before the first is read: only the PDF it shows now is installed', async () => {
		const { v, source, link, linkTo } = await sidebarOver()
		const organise = organising.organiseFor(v.app as never, source)
		const first = organise.current(link)
		const other = organise.current(linkTo('Other.pdf'))
		const [late, now] = await Promise.all([first, other])
		expect(late).toBeNull()
		expect(now?.input.file.path).toBe('Other.pdf')
		expect(organise.session).toBe(now)
		// A menu action for the PDF no longer shown is dropped, not collected into another PDF's grid.
		const third = organising.collect(v.app as never, source, link, [1], 'delete')
		const back = organise.current(linkTo('Other.pdf'))
		expect(await third).toBe('cancelled')
		expect((await back)?.grid.steps).toEqual([])
	})

	test('and back again before the other is read: the one held stays, and the late read is dropped', async () => {
		const { v, source, link, linkTo } = await sidebarOver()
		const organise = organising.organiseFor(v.app as never, source)
		const held = await organise.current(link)
		const away = organise.current(linkTo('Other.pdf'))
		expect(await organise.current(link)).toBe(held)
		expect(await away).toBeNull()
		expect(organise.session).toBe(held)
	})
})

describe('pages dragged in the Pages tab collect a move into the sidebar’s grid', () => {
	test('a drag (or Alt+Up/Down) is one move step, beside the page in the grid wherever it is, and the pages moved stay picked', async () => {
		const { v, source, link } = await sidebarOver()
		const move = (pages: number[], page: number, after: boolean) => organising.collectMove(v.app as never, source, link, pages, { page, after })
		expect(await move([3], 1, false)).toBe('collected')
		const session = (await organising.organiseFor(v.app as never, source).current(link))!
		expect(session.grid.steps).toEqual([{ kind: 'move', pages: [3], before: 1 }])
		expect(session.grid.view.map).toEqual([2, 3, 1])
		expect(session.grid.selected).toEqual([1])
		// The grid is [3, 1, 2] in disk pages: disk page 1 (at position 2) after disk page 2 (at 3) is the end.
		expect(await move([1], 2, true)).toBe('collected')
		expect(session.grid.steps.at(-1)).toEqual({ kind: 'move', pages: [2], before: null })
		expect(session.grid.view.map).toEqual([3, 2, 1])
		// Now [3, 2, 1]: disk page 3 before disk page 2 is where it is already, among the changes collected (as
		// Alt+Up on page 3 in the Pages tab, which shows the pages as they are on disk, asks): it is picked in the
		// grid, to be seen there. Before disk page 1 (at 3), it moves.
		expect(await move([3], 2, false)).toBe('already')
		expect(session.grid.steps).toHaveLength(2)
		expect(session.grid.selected).toEqual([1])
		expect(await move([3], 1, false)).toBe('collected')
		expect(session.grid.view.map).toEqual([3, 1, 2])
	})

	test('a drop that leaves the pages where they are collects nothing', async () => {
		const { v, source, link } = await sidebarOver()
		expect(await organising.collectMove(v.app as never, source, link, [1, 2], { page: 3, after: false })).toBe('unchanged')
		expect(await organising.collectMove(v.app as never, source, link, [2], { page: 1, after: true })).toBe('unchanged')
		expect((await organising.organiseFor(v.app as never, source).current(link))!.grid.steps).toEqual([])
	})

	test('pages already deleted in the grid are said, not moved', async () => {
		const { v, source, link } = await sidebarOver()
		await organising.collect(v.app as never, source, link, [2], 'delete')
		expect(await organising.collectMove(v.app as never, source, link, [2], { page: 1, after: false })).toBe('gone')
	})
})

describe('a sidebar closing for good', () => {
	test('lets its organising go: the session closed, and a new one made for a sidebar opened again', async () => {
		const { v, source, link } = await sidebarOver()
		const organise = organising.organiseFor(v.app as never, source)
		expect(await organising.collect(v.app as never, source, link, [1], 'delete')).toBe('collected')
		organising.releaseSidebar(source)
		expect(organise.session).toBeNull()
		expect(organising.organiseFor(v.app as never, source)).not.toBe(organise)
		// (Twice, or for a sidebar that never organised: nothing to do.)
		organising.releaseSidebar(source)
	})
})
