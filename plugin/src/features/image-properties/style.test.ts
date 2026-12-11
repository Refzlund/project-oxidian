import { describe, expect, test } from 'bun:test'
import { hiddenStyleRowsCss, styleChange } from './style'

describe('hiddenStyleRowsCss', () => {
	test('hides a style row only next to its Image property, and not while focused', () => {
		const css = hiddenStyleRowsCss(
			[
				['Picture', 'Picture Style'],
				['picture', 'picture style']
			],
			'oxidian-image'
		)
		expect(css).toBe(
			'.metadata-properties:has(.metadata-property[data-property-key="picture"] .metadata-property-value[data-property-type="oxidian-image"]) ' +
				'.metadata-property[data-property-key="picture style"]:not(:focus-within) {\n' +
				'\tposition: absolute;\n\twidth: 1px;\n\theight: 1px;\n\toverflow: hidden;\n\tclip-path: inset(50%);\n\twhite-space: nowrap;\n}'
		)
	})

	test('several properties, quotes escaped, nothing to hide gives no CSS', () => {
		const css = hiddenStyleRowsCss(
			[
				['Picture', 'Picture Style'],
				['My "Pic"', 'My "Pic" Style']
			],
			'oxidian-image'
		)
		expect(css.split(',\n').length).toBe(2)
		expect(css).toContain('data-property-key="my \\"pic\\" style"')
		expect(hiddenStyleRowsCss([[' ', 'x']], 'oxidian-image')).toBe('')
	})
})

describe('styleChange', () => {
	const settings = { pictureProperty: 'Picture', styleProperty: 'Picture Style', defaultStyle: 'square' as const }

	test("uses the property's own capitals from the note", () => {
		expect(styleChange({ Cover: 'x.png' }, 'cover', 'circle', settings)).toEqual({ key: 'Cover Style', value: 'Circle' })
	})
})
