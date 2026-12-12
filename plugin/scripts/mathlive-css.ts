/*
	──────────────────────────────
	   MathLive's stylesheets, embedded
	──────────────────────────────
	MathLive draws maths with the KaTeX fonts it ships in `mathlive/fonts/` and loads them from a folder
	next to its script; its static renderer (`convertLatexToMarkup`) needs `mathlive-static.css`.
	Obsidian installs only `main.js`, `manifest.json` and `styles.css`, so there is no folder: this offers
	both to the plugin as `import { fontCss, staticCss } from 'virtual:mathlive-css'`:
	- `fontCss`: one `@font-face` rule per font, with the file as a `data:` URL;
	- `staticCss`: the static renderer's rules, without their `@font-face` rules (`fontCss` has them).
	The maths editor puts each in a `<style>` of each window that shows maths, on first use, so nothing is
	decoded until then.

	→ KEY: the fonts' rules are read from MathLive's own `mathlive-fonts.css`, so the families, styles and
	  weights are exactly the ones its renderer asks for, and a MathLive update that adds a font is
	  followed without editing this file.
	→ GOTCHA: Bun APIs are used only inside the functions: svelte-check loads `vite.config.ts`, and
	  with it this file, under Node.
*/

import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

/** The plugin's import name for MathLive's stylesheets. */
export const mathliveCssId = 'virtual:mathlive-css'
const resolvedId = `\0${mathliveCssId}`

/** A whole `@font-face` rule, as MathLive's minified stylesheets write them. */
const fontFaceRule = /@font-face\{[^}]*\}/g

/**
 * @description Where the installed `mathlive` package is (its folder holds `fonts/` and the stylesheets).
 * @param from - the folder whose `node_modules` to search from
 * @returns the package's folder
 * @throws Error when `mathlive` isn't installed
 */
export function mathlivePackageDir(from: string): string {
	// The package's entry sits at its root; `mathlive/package.json` itself isn't in its `exports`.
	return dirname(createRequire(join(from, 'package.json')).resolve('mathlive'))
}

/**
 * @description Builds `@font-face` rules for every font MathLive's own stylesheet declares, with each
 * `url(fonts/….woff2)` replaced by the file's bytes as a `data:font/woff2;base64,` URL.
 * @param packageDir - the installed `mathlive` package's folder
 * @returns the CSS text (only `@font-face` rules: MathLive's `:root{--ML__static-fonts:true}` is left out,
 *   because MathLive then skips its own check that the fonts are present)
 * @throws Error when a font the stylesheet names is missing, or the stylesheet declares no fonts
 */
export async function mathliveFontCss(packageDir: string): Promise<string> {
	const css = await Bun.file(join(packageDir, 'mathlive-fonts.css')).text()
	const rules = css.match(fontFaceRule) ?? []
	if (!rules.length) throw new Error(`No @font-face rules in ${join(packageDir, 'mathlive-fonts.css')}`)
	const embedded: string[] = []
	for (const rule of rules) {
		const file = /url\(([^)]+\.woff2)\)/.exec(rule)?.[1]
		if (!file) throw new Error(`A MathLive @font-face rule without a woff2 file: ${rule}`)
		const bytes = await Bun.file(join(packageDir, file)).bytes()
		const url = `data:font/woff2;base64,${Buffer.from(bytes).toString('base64')}`
		// `font-display:"swap"` (quoted) is invalid CSS and would be dropped; the bare keyword is meant.
		embedded.push(rule.replace(`url(${file})`, `url(${url})`).replace('font-display:"swap"', 'font-display:swap'))
	}
	return embedded.join('\n')
}

/**
 * @description MathLive's stylesheet for static maths (`convertLatexToMarkup`'s markup), without the
 * `@font-face` rules that point at a fonts folder (`mathliveFontCss` provides the fonts).
 * @param packageDir - the installed `mathlive` package's folder
 * @returns the CSS text
 * @throws Error when the stylesheet is missing or holds no `.ML__` rules
 */
export async function mathliveStaticCss(packageDir: string): Promise<string> {
	const css = (await Bun.file(join(packageDir, 'mathlive-static.css')).text()).replace(fontFaceRule, '')
	if (!css.includes('.ML__')) throw new Error(`No MathLive rules in ${join(packageDir, 'mathlive-static.css')}`)
	return css
}

/**
 * @description Vite plugin providing `virtual:mathlive-css`, whose named exports `fontCss` and `staticCss`
 * are the texts of `mathliveFontCss` and `mathliveStaticCss`.
 * @param root - the plugin's folder, where `mathlive` is resolved from
 */
export function mathliveCss(root: string): Plugin {
	return {
		name: 'oxidian:mathlive-css',
		resolveId(source) {
			return source === mathliveCssId ? resolvedId : null
		},
		async load(id) {
			if (id !== resolvedId) return null
			const packageDir = mathlivePackageDir(root)
			const fontCss = await mathliveFontCss(packageDir)
			const staticCss = await mathliveStaticCss(packageDir)
			return `export const fontCss = ${JSON.stringify(fontCss)}\nexport const staticCss = ${JSON.stringify(staticCss)}`
		}
	}
}
