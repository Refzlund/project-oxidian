import { expect, test } from 'bun:test'
import { opacitySection } from './picker-swatches'

test('the opacity row offers the steps from opaque to faint, rings the current one, and picks a percent', () => {
	let alpha = 60
	const picked: number[] = []
	const s = opacitySection((a) => `color-mix(in srgb, red ${a}%, transparent)`, () => alpha, (a) => picked.push(a))
	expect(s.options.map((o) => o.label)).toEqual(['100% opacity', '80% opacity', '60% opacity', '40% opacity', '20% opacity'])
	expect(s.options.filter((o) => s.isOn(o.value)).map((o) => o.value)).toEqual([60])
	s.pick(20)
	expect(picked).toEqual([20])
	alpha = 100
	expect(s.options.filter((o) => s.isOn(o.value)).map((o) => o.value)).toEqual([100])
})

test('a swatch colour from a note cannot add declarations or fetch a URL; real colours pass', async () => {
	const { swatchFill } = await import('./picker-swatches')
	expect(swatchFill('x; filter: url(https://e.example/b)')).toBe('none')
	// Each sample carries ONE thing that must be refused, so letting any one of them through fails here.
	for (const css of ['red; opacity 0', 'red:hover', 'url(b)', 'red"', "red'", 'r\\65 d', 'red /* x */']) expect(swatchFill(css)).toBe('none')
	for (const css of ['#4f6bed', 'rebeccapurple', 'rgb(1, 2, 3)', 'var(--color-red)', 'color-mix(in srgb, #f00 40%, transparent)', 'rgb(0 0 0 / 50%)', 'hsl(120 50% 50% / 0.3)'])
		expect(swatchFill(css)).toBe(css)
})

test('the swatch drawn for a hostile colour gets no declarations of its own', async () => {
	const { Window } = await import('happy-dom')
	const { drawSwatch } = await import('./picker-swatches')
	const window = new Window()
	const host = globalThis as { document?: unknown }
	const before = host.document
	// `svgEl` makes its elements with the global document.
	host.document = window.document
	try {
		const g = window.document.createElementNS('http://www.w3.org/2000/svg', 'g') as unknown as SVGGElement
		drawSwatch(g, 30, 30, { value: '#x', label: 'From a note', css: 'red; filter: url(https://e.example/b)' })
		drawSwatch(g, 30, 30, { value: '#y', label: 'Half black', css: 'rgb(0 0 0 / 50%)' })
		const fills = [...g.querySelectorAll('.oxidian-picker-swatch')].map((el) => el.getAttribute('style'))
		expect(fills).toEqual(['fill: none', 'fill: rgb(0 0 0 / 50%)'])
	} finally {
		host.document = before
	}
})

// Mutant killed: the pipette drawn as a colour (an empty disc, `css: ''`), so My Palette shows a blank swatch.
test('the pipette swatch is drawn as a pipette (the tool glyph), not as a colour', async () => {
	const { Window } = await import('happy-dom')
	const { drawSwatch } = await import('./picker-swatches')
	const window = new Window()
	const host = globalThis as { document?: unknown }
	const before = host.document
	host.document = window.document
	try {
		const g = window.document.createElementNS('http://www.w3.org/2000/svg', 'g') as unknown as SVGGElement
		drawSwatch(g, 30, 30, { value: 'pipette', label: 'Pick a colour from the screen', css: '' })
		expect(g.querySelectorAll('.oxidian-picker-tool-glyph path')).toHaveLength(3)
		expect(g.querySelector('.oxidian-picker-swatch')).toBeNull()
	} finally {
		host.document = before
	}
})
