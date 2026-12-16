import { expect, test } from 'bun:test'
import type { App } from 'obsidian'
import { chosenLook, onModeChosen, pageMode, pageTurnsFor, readMemory, saveMemory, shownTurns, turnedPage } from './view-memory'

test("a stored view is read back, and what doesn't fit is dropped", () => {
	expect(readMemory({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })).toEqual({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, layout: 'diagonal', fit: 'snug', mode: 'neon', rotation: 45 })).toEqual({ cx: 1, cy: 2, zoom: 1 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 0 })).toBeNull()
	expect(readMemory({ cx: 'a', cy: 2, zoom: 1 })).toBeNull()
	expect(readMemory(null)).toBeNull()
})

test('the scrolling chosen is kept only as one the view knows', () => {
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, scrolling: 'free' })?.scrolling).toBe('free')
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, scrolling: 'center' })?.scrolling).toBe('center')
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, scrolling: 'sideways' })?.scrolling).toBeUndefined()
})

test('room to write is kept only as one of its widths', () => {
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, roomToWrite: 0.5 })?.roomToWrite).toBe(0.5)
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, roomToWrite: 3 })?.roomToWrite).toBeUndefined()
})

test('pages turned on their own are read back by page number; anything else is dropped', () => {
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, pageTurns: { '3': 90, '12': 270 } })?.pageTurns).toEqual({ '3': 90, '12': 270 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, pageTurns: { '0': 90, x: 90, '4': 45, '5': 0, '-1': 180 } })?.pageTurns).toBeUndefined()
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, pageTurns: [90] })?.pageTurns).toBeUndefined()
})

test("each page's turn: every page's, plus its own", () => {
	expect(pageTurnsFor(null, 3)).toEqual([0, 0, 0])
	expect(pageTurnsFor({ rotation: 90 }, 2)).toEqual([90, 90])
	expect(pageTurnsFor({ rotation: 270, pageTurns: { '2': 180 } }, 3)).toEqual([270, 90, 270])
})

test('turning one page: a quarter at a time, and dropped once it is back upright', () => {
	expect(turnedPage(undefined, 4, 90)).toEqual({ '4': 90 })
	expect(turnedPage({ '4': 90 }, 4, 90)).toEqual({ '4': 180 })
	expect(turnedPage({ '4': 90, '7': 270 }, 4, -90)).toEqual({ '7': 270 })
	expect(turnedPage({ '4': 90 }, 4, -90)).toBeUndefined()
	expect(turnedPage(undefined, 2, -90)).toEqual({ '2': 270 })
})

test("a PDF's page look is the one chosen for it, else the settings' for the theme", () => {
	const settings = { darkMode: 'theme', lightMode: 'original' } as const
	expect(pageMode(settings, true, undefined)).toBe('theme')
	expect(pageMode(settings, false, undefined)).toBe('original')
	expect(pageMode(settings, true, 'sepia')).toBe('sepia')
	expect(pageMode(settings, false, 'sepia')).toBe('sepia')
})

test("a PDF's own look: its companion note's beats this device's, which beats the settings'", () => {
	const settings = { darkMode: 'original', lightMode: 'original' } as const
	// No choice anywhere: the settings' default.
	expect(pageMode(settings, true, chosenLook(null, null))).toBe('original')
	// Chosen on this device before the PDF had a note.
	expect(pageMode(settings, true, chosenLook(null, { mode: 'sepia' }))).toBe('sepia')
	expect(pageMode(settings, true, chosenLook({ look: undefined }, { mode: 'sepia' }))).toBe('sepia')
	// The note's look, on every device, over this device's and the settings'.
	expect(pageMode(settings, true, chosenLook({ look: 'theme' }, { mode: 'sepia' }))).toBe('theme')
	expect(pageMode({ darkMode: 'theme', lightMode: 'theme' }, true, chosenLook({ look: 'original' }, null))).toBe('original')
	// A look the note holds that this version doesn't know (a newer one's, a hand edit) counts as none.
	expect(chosenLook({ look: 'neon' }, { mode: 'sepia' })).toBe('sepia')
	expect(chosenLook({ look: 3 }, null)).toBeUndefined()
})

test('a page look chosen is told to listeners; a view kept with the same look is not', () => {
	const stored = new Map<string, unknown>()
	const app = { loadLocalStorage: (key: string) => stored.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => stored.set(key, value) } as unknown as App
	const heard: string[] = []
	const stop = onModeChosen((path) => heard.push(path))
	saveMemory(app, 'A.pdf', { cx: 0, cy: 0, zoom: 1 })
	saveMemory(app, 'A.pdf', { cx: 5, cy: 9, zoom: 2 })
	expect(heard).toEqual([])
	saveMemory(app, 'A.pdf', { cx: 5, cy: 9, zoom: 2, mode: 'sepia' })
	saveMemory(app, 'A.pdf', { cx: 7, cy: 9, zoom: 2, mode: 'sepia' })
	saveMemory(app, 'B.pdf', { cx: 0, cy: 0, zoom: 1, mode: 'original' })
	expect(heard).toEqual(['A.pdf', 'B.pdf'])
	stop()
	saveMemory(app, 'A.pdf', { cx: 7, cy: 9, zoom: 2, mode: 'theme' })
	expect(heard).toHaveLength(2)
})

test('an embed edited in place shows its pages upright, whatever the view turned; the view shows its turns', () => {
	const memory = { rotation: 90, pageTurns: { '2': 180 } }
	expect(shownTurns(memory, 3, false)).toEqual([90, 270, 90])
	expect(shownTurns(memory, 3, true)).toEqual([0, 0, 0])
})
