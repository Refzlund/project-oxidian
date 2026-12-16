import { expect, test } from 'bun:test'
import type { Menu, MenuItem } from 'obsidian'
import { addScrollingItems, addTurnItems } from './display-menu'

/** A menu that records its items: their title, icon, section and what a click does. */
function recordingMenu() {
	const items: { title: string; icon: string; section: string; checked?: boolean; click: () => void }[] = []
	const menu = {
		addItem(build: (item: MenuItem) => void) {
			const entry: (typeof items)[number] = { title: '', icon: '', section: '', click: () => {} }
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
