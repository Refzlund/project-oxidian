import { describe, expect, test } from 'bun:test'
import { alphaOf, fillCss, isColor, parseColor, strokeCss, withAlpha } from './colors'

describe('colour values with an opacity', () => {
	test('a value splits into its colour and opacity; without a suffix it is fully opaque and comes back whole', () => {
		expect(parseColor('red/50')).toEqual({ base: 'red', alpha: 50 })
		expect(parseColor('#ff8800/25')).toEqual({ base: '#ff8800', alpha: 25 })
		expect(parseColor('red')).toEqual({ base: 'red', alpha: 100 })
		expect(parseColor('red/0')).toEqual({ base: 'red', alpha: 0 })
		// Out of range is not an opacity: the value stays whole (and isn't a colour).
		expect(parseColor('red/150')).toEqual({ base: 'red/150', alpha: 100 })
		expect(alphaOf('blue/40')).toBe(40)
	})

	test('full opacity is written without a suffix, so untouched colours read as before', () => {
		expect(withAlpha('red', 100)).toBe('red')
		expect(withAlpha('red/50', 100)).toBe('red')
		expect(withAlpha('red', 50)).toBe('red/50')
		expect(withAlpha('red/50', 20)).toBe('red/20')
		expect(withAlpha('#ff8800', 60.4)).toBe('#ff8800/60')
		expect(withAlpha('red', 140)).toBe('red')
		expect(withAlpha('red', -5)).toBe('red/0')
		expect(withAlpha('none', 50)).toBe('none')
	})

	test('only real colours count, with or without an opacity', () => {
		expect(isColor('red/50')).toBe(true)
		expect(isColor('#abc/10')).toBe(true)
		expect(isColor('none')).toBe(true)
		expect(isColor('none/50')).toBe(false)
		expect(isColor('red/150')).toBe(false)
		expect(isColor('rouge/50')).toBe(false)
		expect(isColor('50%')).toBe(false)
	})

	test('lines and text: the theme colour (or hex) mixed with transparent at the opacity; opaque as before', () => {
		expect(strokeCss('red')).toBe('var(--color-red)')
		expect(strokeCss('red/50')).toBe('color-mix(in srgb, var(--color-red) 50%, transparent)')
		expect(strokeCss('#ff8800/25')).toBe('color-mix(in srgb, #ff8800 25%, transparent)')
		expect(strokeCss('none/50')).toBe('none')
		expect(strokeCss(undefined)).toBe('var(--text-normal)')
	})

	test('fills: the light tint scaled by the opacity in one mix; opaque fills as before', () => {
		expect(fillCss('red')).toBe('color-mix(in srgb, var(--color-red) 22%, transparent)')
		expect(fillCss('red/50')).toBe('color-mix(in srgb, var(--color-red) 11%, transparent)')
		expect(fillCss('default')).toBe('var(--background-secondary)')
		expect(fillCss('default/40')).toBe('color-mix(in srgb, var(--background-secondary) 40%, transparent)')
		expect(fillCss('#00ff00/80')).toBe('color-mix(in srgb, #00ff00 80%, transparent)')
		expect(fillCss('none')).toBe('none')
	})
})
