import { expect, test } from 'bun:test'
import type { Menu, MenuItem } from 'obsidian'
import type { PdfThemeMode } from '../../../settings/settings'
import { addLookItems, addScrollingItems, addTurnItems } from './display-menu'

/** A menu that records its items: their title, icon, section and what a click does. */
function recordingMenu() {
	const items: { title: string; icon: string; section: string; checked: boolean; click: () => void }[] = []
	const menu = {
		addItem(build: (item: MenuItem) => void) {
			const entry = { title: '', icon: '', section: '', checked: false, click: () => {} }
			const item = {
				setTitle: (t: string) => ((entry.title = t), item),
				setIcon: (i: string) => ((entry.icon = i), item),
				setSection: (s: string) => ((entry.section = s), item),
				setChecked: (c: boolean) => ((entry.checked = c), item),
				onClick: (run: () => void) => ((entry.click = run), item)
			}
			build(item as unknown as MenuItem)
			items.push(entry)
			return menu
		}
	} as unknown as Pick<Menu, 'addItem'>
	return { menu, items }
}

test('the page in view turns on its own, or every page turns; upright again once anything is turned', () => {
	const done: string[] = []
	let turned = false
	const host = {
		page: () => 7,
		turnPage: (by: 90 | -90) => done.push(`page ${by}`),
		turn: (by: 90 | -90) => done.push(`all ${by}`),
		turned: () => turned,
		turnUpright: () => done.push('upright')
	}
	const plain = recordingMenu()
	addTurnItems(plain.menu, host)
	expect(plain.items.map((i) => i.title)).toEqual(['Turn page 7 clockwise', 'Turn page 7 anticlockwise', 'Turn all pages clockwise', 'Turn all pages anticlockwise'])
	expect(new Set(plain.items.map((i) => i.section))).toEqual(new Set(['turn']))
	for (const item of plain.items) item.click()
	expect(done).toEqual(['page 90', 'page -90', 'all 90', 'all -90'])

	turned = true
	const again = recordingMenu()
	addTurnItems(again.menu, host)
	expect(again.items.at(-1)?.title).toBe('Turn every page back upright')
	again.items.at(-1)!.click()
	expect(done.at(-1)).toBe('upright')
})

test("the page look: the setting, named by the look it gives, or the PDF's own; the one in use is checked", () => {
	const chosen: (PdfThemeMode | null)[] = []
	let own: PdfThemeMode | undefined
	const host = { ownMode: () => own, settingMode: (): PdfThemeMode => 'original', setMode: (mode: PdfThemeMode | null) => void chosen.push(mode) }
	const following = recordingMenu()
	addLookItems(following.menu, host)
	expect(following.items.map((i) => i.title)).toEqual(['Use the setting (Original)', 'Theme colours', 'Original', 'Sepia'])
	expect(following.items.filter((i) => i.checked).map((i) => i.title)).toEqual(['Use the setting (Original)'])
	for (const item of following.items) item.click()
	expect(chosen).toEqual([null, 'theme', 'original', 'sepia'])

	// Its own Original is checked as Original, not as the setting that happens to give the same.
	own = 'original'
	const pinned = recordingMenu()
	addLookItems(pinned.menu, host)
	expect(pinned.items.filter((i) => i.checked).map((i) => i.title)).toEqual(['Original'])
	const themed = recordingMenu()
	addLookItems(themed.menu, { ...host, settingMode: () => 'theme' })
	expect(themed.items[0].title).toBe('Use the setting (Theme colours)')
})

test('how the view scrolls: the pages kept centred, or free, the one in use checked', () => {
	const chosen: string[] = []
	const { menu, items } = recordingMenu()
	addScrollingItems(menu, { scrolling: () => 'center', setScrolling: (s) => chosen.push(s) })
	expect(items.map((i) => [i.title, i.checked])).toEqual([
		['Keep pages centred', true],
		['Move freely', false]
	])
	expect(new Set(items.map((i) => i.section))).toEqual(new Set(['scroll']))
	for (const item of items) item.click()
	expect(chosen).toEqual(['center', 'free'])
})
