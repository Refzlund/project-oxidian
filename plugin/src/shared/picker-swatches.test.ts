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
	expect(swatchFill('url(b)')).toBe('none')
	expect(swatchFill('red"; x')).toBe('none')
	for (const css of ['#4f6bed', 'rebeccapurple', 'rgb(1, 2, 3)', 'var(--color-red)', 'color-mix(in srgb, #f00 40%, transparent)']) expect(swatchFill(css)).toBe(css)
})
