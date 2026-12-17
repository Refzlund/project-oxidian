import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { gilded, goldFor, hornsMask } from './gold-logo'

const LOGO = join(import.meta.dir, '../../logo/svg')
const ASSETS = join(import.meta.dir, '../src/lib/assets')
const bull = await Bun.file(join(LOGO, 'oxidian-bull.svg')).text()

/** @description Every stop colour in an SVG's text, in order. */
const stops = (svg: string) => [...svg.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1])

describe('the gold-horned bull', () => {
	test('only the horns change: 14 facets, every other colour as drawn', () => {
		const gold = gilded(bull, 'oxidian-bull.svg')
		const before = stops(bull)
		const after = stops(gold)
		expect(after).toHaveLength(before.length)
		const changedGradients = new Set<string>()
		for (const m of gold.matchAll(/<linearGradient id="(d\d+)"[^>]*>([\s\S]*?)<\/linearGradient>/g)) {
			const original = bull.match(new RegExp(`<linearGradient id="${m[1]}"[^>]*>([\\s\\S]*?)</linearGradient>`))?.[1]
			if (original !== m[2]) changedGradients.add(m[1])
		}
		expect(changedGradients.size).toBe(14)
		// Outside the gradients nothing moves: the paths and their order are the master's.
		expect(gold.replace(/stop-color="[^"]+"/g, '')).toBe(bull.replace(/stop-color="[^"]+"/g, ''))
	})

	test('the app’s copies are what the script makes from the masters now (run it again when the logo changes)', async () => {
		expect(await Bun.file(join(ASSETS, 'oxidian-bull.svg')).text()).toBe(bull)
		expect(await Bun.file(join(ASSETS, 'oxidian-bull-gold.svg')).text()).toBe(gilded(bull, 'oxidian-bull.svg'))
		expect(await Bun.file(join(ASSETS, 'oxidian-bull-horns.svg')).text()).toBe(hornsMask(bull, 'oxidian-bull.svg'))
	})

	test('a redrawn bull is refused rather than gilded in the wrong places', () => {
		// A horn facet drawn in another colour.
		const recoloured = bull.replace('stop-color="#6735ca"', 'stop-color="#123456"')
		expect(recoloured).not.toBe(bull)
		expect(() => gilded(recoloured, 'recoloured')).toThrow(/facet 42/)
		// A facet more or less.
		const body = bull.indexOf('</defs>')
		const firstFacet = bull.indexOf('<path', body)
		const fewer = bull.slice(0, firstFacet) + bull.slice(bull.indexOf('>', firstFacet) + 1)
		expect(() => gilded(fewer, 'fewer')).toThrow(/69 facets/)
		expect(() => hornsMask(fewer, 'fewer')).toThrow(/69 facets/)
	})

	test('the shine’s mask is the horns alone, in white', () => {
		const mask = hornsMask(bull, 'oxidian-bull.svg')
		const fills = [...mask.matchAll(/<path\b[^>]*\bfill="([^"]+)"/g)].map((m) => m[1])
		expect(fills).toEqual(Array(14).fill('#fff'))
		expect(mask).not.toContain('<linearGradient')
	})

	test('a purple turns into the gold of the same lightness: dark stays dark, light stays light', () => {
		expect(goldFor('#000000')).toBe('#603a06')
		expect(goldFor('#ffffff')).toBe('#fff3c4')
		const lightness = (hex: string) => {
			const n = Number.parseInt(hex.slice(1), 16)
			const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
			return Math.max(...channels) + Math.min(...channels)
		}
		const purples = ['#3b1a83', '#6735ca', '#9164e3', '#c5abf0', '#edddfd']
		const golds = purples.map(goldFor)
		for (let i = 1; i < golds.length; i++) expect(lightness(golds[i])).toBeGreaterThan(lightness(golds[i - 1]))
	})
})
