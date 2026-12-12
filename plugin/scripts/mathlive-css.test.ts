import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { mathliveFontCss, mathlivePackageDir, mathliveStaticCss } from './mathlive-css'

const packageDir = mathlivePackageDir(join(import.meta.dirname, '..'))

/** The families MathLive's `loadFonts` checks for in `document.fonts` before it would fetch its own (mathlive.mjs, `loadFonts`). */
const familiesMathLiveNeeds = [
	'KaTeX_Main',
	'KaTeX_Math',
	'KaTeX_AMS',
	'KaTeX_Caligraphic',
	'KaTeX_Fraktur',
	'KaTeX_SansSerif',
	'KaTeX_Script',
	'KaTeX_Typewriter',
	'KaTeX_Size1',
	'KaTeX_Size2',
	'KaTeX_Size3',
	'KaTeX_Size4'
]

describe('MathLive fonts as data URLs', () => {
	test('every font file in the package becomes one rule, and no rule loads from a URL', async () => {
		const css = await mathliveFontCss(packageDir)
		const files = [...new Bun.Glob('*.woff2').scanSync(join(packageDir, 'fonts'))]
		const rules = css.match(/@font-face\{[^}]*\}/g) ?? []
		expect(rules.length).toBe(files.length)
		expect(rules.length).toBe(20)
		for (const rule of rules) expect(rule).toMatch(/src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\)/)
		expect(css).not.toContain('url(fonts/')
		expect(css).not.toContain('font-display:"swap"')
		expect(css).not.toContain('--ML__static-fonts')
	})

	test('the families cover the ones MathLive checks for', async () => {
		const css = await mathliveFontCss(packageDir)
		const families = new Set([...css.matchAll(/font-family:"?([A-Za-z0-9_]+)"?/g)].map((m) => m[1]))
		for (const family of familiesMathLiveNeeds) expect(families.has(family)).toBe(true)
	})

	test('a data URL holds the file’s exact bytes', async () => {
		const css = await mathliveFontCss(packageDir)
		const main = /font-family:KaTeX_Main;font-style:normal;font-weight:400;src:url\(data:font\/woff2;base64,([^)]+)\)/.exec(css)
		expect(main).not.toBeNull()
		const file = await Bun.file(join(packageDir, 'fonts', 'KaTeX_Main-Regular.woff2')).bytes()
		expect(Buffer.from(main![1], 'base64').equals(Buffer.from(file))).toBe(true)
	})

	test('the static renderer’s stylesheet keeps its rules and loses its font folder', async () => {
		const css = await mathliveStaticCss(packageDir)
		expect(css).toContain('.ML__')
		expect(css).not.toContain('@font-face')
		expect(css).not.toContain('url(fonts/')
	})
})
