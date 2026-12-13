import { expect, test } from 'bun:test'
import { fallbackPalette, hexOfCss, lightColour, lightFill } from './light-colours'

const palette = { ...fallbackPalette, red: '#ff0000' }

test('a line or text colour: the name’s light value, a hex code itself, an opacity mixed into white', () => {
	expect(lightColour('red', palette)).toBe('#ff0000')
	expect(lightColour('default', palette)).toBe('#222222')
	expect(lightColour('#ABC', palette)).toBe('#aabbcc')
	expect(lightColour('red/50', palette)).toBe('#ff8080')
	// Anything else draws in the text colour, as the editor draws it.
	expect(lightColour('nonsense', palette)).toBe('#222222')
})

test('a fill: a named colour is a light tint of it, default the secondary background, a hex code itself', () => {
	// 22% of red over white: 255 × 0.22 + 255 × 0.78, 0 × 0.22 + 255 × 0.78.
	expect(lightFill('red', palette)).toBe('#ffc7c7')
	expect(lightFill('default', palette)).toBe('#f6f6f6')
	expect(lightFill('#336699', palette)).toBe('#336699')
	expect(lightFill('#336699/50', palette)).toBe('#99b3cc')
})

test('a computed CSS colour as hex', () => {
	expect(hexOfCss('rgb(233, 49, 71)')).toBe('#e93147')
	expect(hexOfCss('rgba(8, 109, 221, 0.5)')).toBe('#086ddd')
	expect(hexOfCss('rgb(233 49 71)')).toBe('#e93147')
	expect(hexOfCss('#E0AC00')).toBe('#e0ac00')
	expect(hexOfCss('color(srgb 1 0 0)')).toBeUndefined()
})
