import { expect, test } from 'bun:test'
import { colourForKey, keyedColours, maxRecent, popupColours, readColourMemory, withRecent } from './highlight-colours'
import { gap, placePopup } from './popup-place'

test('keys 1–6 pick the six named colours; other keys none', () => {
	expect(['1', '2', '6'].map(colourForKey)).toEqual(['yellow', 'green', 'orange'])
	expect(['0', '7', '12', 'a', ' '].map(colourForKey)).toEqual([null, null, null, null, null])
	expect(popupColours([]).slice(0, 6)).toEqual([...keyedColours])
})

test('custom colours are remembered newest first, once each, a few at most; named ones never crowd them out', () => {
	let recent: string[] = []
	for (const used of ['#ff0000', 'yellow', '#00FF00', '#ff0000', '#0000ff', '#123456']) recent = withRecent(recent, used)
	expect(recent).toEqual(['#123456', '#0000ff', '#ff0000'])
	expect(recent).toHaveLength(maxRecent)
	expect(popupColours(recent)).toEqual([...keyedColours, '#123456', '#0000ff', '#ff0000'])
})

test('a stored colour memory keeps only what it can use', () => {
	expect(readColourMemory(null)).toEqual({ last: 'yellow', recent: [] })
	expect(readColourMemory({ last: 'green', recent: ['#abcdef', 'nope', 3] })).toEqual({ last: 'green', recent: ['#abcdef'] })
	expect(readColourMemory({ last: 'javascript:alert(1)' }).last).toBe('yellow')
})

test('the pop-up sits centred above what it points at, below when there is no room above, and inside its pane', () => {
	const bounds = { w: 800, h: 600 }
	const size = { w: 200, h: 80 }
	expect(placePopup({ left: 300, top: 300, right: 500, bottom: 320 }, size, bounds)).toEqual({ x: 300, y: 212, below: false })
	// Too near the top: below it.
	expect(placePopup({ left: 300, top: 40, right: 500, bottom: 60 }, size, bounds)).toEqual({ x: 300, y: 68, below: true })
	// Near the left and right edges: kept 8 px inside.
	expect(placePopup({ left: 0, top: 300, right: 20, bottom: 320 }, size, bounds).x).toBe(8)
	expect(placePopup({ left: 780, top: 300, right: 800, bottom: 320 }, size, bounds).x).toBe(592)
	// A selection taller than the pane: the pop-up stays on screen.
	expect(placePopup({ left: 300, top: -100, right: 500, bottom: 900 }, size, bounds).y).toBe(512)
})

test('the pop-up’s shadow ends within its gap, so it never darkens the passage or highlight it points at', async () => {
	// (Obsidian's `--shadow-s` reaches about 45 px below: over a selected yellow highlight, it looked dark orange.)
	const css = (await Bun.file(new URL('../../../../styles.css', import.meta.url)).text()).replace(/\r\n/g, '\n')
	const at = css.indexOf('\n.oxidian-pdf-popup {\n')
	expect(at).toBeGreaterThanOrEqual(0)
	const shadow = /\n\tbox-shadow: ([^;]+);/.exec(css.slice(at, css.indexOf('\n}', at)))?.[1] ?? ''
	expect(shadow).not.toContain('var(')
	const layers = shadow.split(/,(?![^(]*\))/).map((layer) => layer.trim().split(/\s+/).slice(0, 3).map((n) => Number.parseFloat(n)))
	expect(layers.length).toBeGreaterThan(0)
	// Each layer's reach below the pop-up: its downward offset plus its blur.
	for (const [, y, blur] of layers) expect(y + blur).toBeLessThanOrEqual(gap)
})
