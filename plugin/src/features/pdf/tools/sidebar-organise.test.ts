import { afterAll, describe, expect, mock, test } from 'bun:test'
import { workHeld } from '../../../shared/held-work'
import { join } from 'node:path'
import type { TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { compileRunes } from '../../../testing/rune-modules'
import type { PagePlace, SidebarRegistry } from '../view/sidebar/registry.svelte'
import { corpusFile } from '../testing/corpus'
import { fakeApp } from './fake-app'
import type * as Organising from './organise-sidebar.svelte'

/*
	What `registerOrganiseInSidebar` wires: the page mover the Pages tab drags and Alt+Up/Down through, reaching
	the sidebar's real grid. The sidebar's registry and the organising are rune modules bun can't run as they are,
	so the compiled ones stand in for them.

	→ GOTCHA: a module mock stays for every later test file. Both modules' uncompiled copies can't even load
	  (`$state` isn't defined), so no other test file imports them; one that does gets these compiled ones.
*/

const sidebarRunes = await compileRunes(join(import.meta.dir, '../view/sidebar'), ['registry'])
const { SidebarRegistry: Registry } = await sidebarRunes.load<{ SidebarRegistry: typeof SidebarRegistry }>('registry')
const registry = new Registry()
mock.module('../view/pdf-sidebar-source.svelte', () => ({ sidebarRegistry: registry }))
const organiseRunes = await compileRunes(import.meta.dir, ['organise-sidebar', 'organise-session', 'organise-state', 'in-place-state', 'session'])
const organising = await organiseRunes.load<typeof Organising>('organise-sidebar')
mock.module('./organise-sidebar.svelte', () => organising)
const { organiseTabId, registerOrganiseInSidebar } = await import('./sidebar-organise')

afterAll(() => {
	sidebarRunes.remove()
	organiseRunes.remove()
})

/** Organising registered on a fake plugin over the corpus text file (3 pages), and what unregisters it. */
async function registered() {
	const { bytes } = await corpusFile('text')
	const v = fakeApp({ 'Paper.pdf': bytes })
	const cleanups: (() => void)[] = []
	registerOrganiseInSidebar({ app: v.app, register: (cleanup: () => void) => void cleanups.push(cleanup) } as unknown as OxidianPlugin)
	const source = { linkpath: 'Paper.pdf', pageCount: 3 } as never
	const shown: string[] = []
	/** Moves pages through the registered mover, as the Pages tab does. */
	const move = (pages: number[], place: PagePlace) => registry.pageMover!.move(pages, place, source, { showTab: (id) => void shown.push(id) })
	/** The sidebar's grid. */
	const grid = async () => (await organising.organiseFor(v.app as never, source).current({ file: v.file('Paper.pdf') as unknown as TFile, password: null, phone: false }))!.grid
	return { move, grid, shown, source, unregister: () => cleanups.forEach((cleanup) => cleanup()) }
}

describe('the Pages tab’s page mover', () => {
	test('is registered with organising: a drag reaches the sidebar’s grid and shows *Organise pages*; it goes when organising does', async () => {
		const { move, grid, shown, unregister } = await registered()
		expect(registry.pageMover).not.toBeNull()
		await move([3], { page: 1, after: false })
		expect((await grid()).steps).toEqual([{ kind: 'move', pages: [3], before: 1 }])
		expect(shown).toEqual([organiseTabId])
		unregister()
		expect(registry.pageMover).toBeNull()
	})

	// Found by a reader: pages moved about and not applied were thrown away by a reload, as nothing on the page tells of them.
	test('changes that are collected are held until they are let go of, whatever tab of the sidebar is in front', async () => {
		const { move, grid, source, unregister } = await registered()
		// (The tests before left theirs.)
		const count = () => workHeld().filter((what) => what === 'pages being organised').length
		const before = count()
		const held = () => count() > before
		await move([2], { page: 1, after: true })
		expect(held()).toBe(false)
		await move([3], { page: 1, after: false })
		expect(held()).toBe(true)
		;(await grid()).undo()
		expect(held()).toBe(false)
		await move([3], { page: 1, after: false })
		expect(held()).toBe(true)
		organising.releaseSidebar(source)
		expect(held()).toBe(false)
		unregister()
	})

	test('pages that are where they’d go: said by showing them in *Organise pages* when changes are collected, else nothing', async () => {
		const { move, grid, shown, unregister } = await registered()
		// Nothing collected, and page 2 is after page 1 already: nothing to show.
		await move([2], { page: 1, after: true })
		expect(shown).toEqual([])
		// [2, 1, 3] once collected: Alt+Up on page 2 (before page 1, as the Pages tab numbers it) is where it is.
		await move([2], { page: 1, after: false })
		await move([2], { page: 1, after: false })
		expect((await grid()).steps).toHaveLength(1)
		expect(shown).toEqual([organiseTabId, organiseTabId])
		unregister()
	})
})
