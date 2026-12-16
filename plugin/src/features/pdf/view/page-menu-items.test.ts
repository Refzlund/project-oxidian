import { afterAll, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import type { App, TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { compileRunes } from '../../../testing/rune-modules'
import type { SidebarRegistry } from './sidebar/registry.svelte'

/*
	The Pages tab's copy items (`page-menu-items.ts`), registered on the sidebar's real registry (compiled: bun
	can't run a rune module as it is, as `tools/sidebar-organise.test.ts` does) and run as the tab runs them, the
	clipboard a stand-in.
*/

const sidebarRunes = await compileRunes(join(import.meta.dir, 'sidebar'), ['registry'])
const { SidebarRegistry: Registry } = await sidebarRunes.load<{ SidebarRegistry: typeof SidebarRegistry }>('registry')
const registry = new Registry()
mock.module('./pdf-sidebar-source.svelte', () => ({ sidebarRegistry: registry }))
const { registerPageMenuItems } = await import('./page-menu-items')
afterAll(() => sidebarRunes.remove())

/** Every layer, as an embed names them all. */
const allLayers = 'highlights,ink,shapes,text,comments,bookmarks,covers'

const paper = { name: 'Paper.pdf', basename: 'Paper', path: 'Paper.pdf', extension: 'pdf' } as TFile

/** A wikilink vault holding `Paper.pdf`, whose embed setting shows no layers by default (it must not matter). */
const app = {
	vault: { getConfig: () => false },
	metadataCache: { getFirstLinkpathDest: () => paper, fileToLinktext: (file: TFile) => file.name },
	fileManager: {}
} as unknown as App

test('the Pages tab’s two embeds pin their annotations: every layer named, or none', async () => {
	const copied: string[] = []
	const had = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
	const cleanups: (() => void)[] = []
	const plugin = { app, register: (cleanup: () => void) => void cleanups.push(cleanup), settings: { data: { pdf: { embedLayers: { page: 'none', range: 'none', region: 'none', whole: 'none' } } } } }
	try {
		registerPageMenuItems(plugin as unknown as OxidianPlugin)
		const run = (id: string, pages: number[]) => registry.menuItems.find((item) => item.id === id)!.run(pages, { linkpath: 'Paper.pdf' } as never, {} as never)
		await run('copy-embed', [3])
		await run('copy-embed-bare', [3, 4, 5])
		await run('copy-link', [3])
		expect(copied).toEqual([`![[Paper.pdf#page=3&annotations=${allLayers}]]`, '![[Paper.pdf#page=3-5&annotations=none]]', '[[Paper.pdf#page=3]]'])
	} finally {
		cleanups.forEach((cleanup) => cleanup())
		if (had) Object.defineProperty(navigator, 'clipboard', had)
		else delete (navigator as { clipboard?: unknown }).clipboard
	}
})
