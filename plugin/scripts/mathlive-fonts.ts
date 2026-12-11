/*
	──────────────────────────────
	   MathLive's fonts, embedded
	──────────────────────────────
	MathLive draws maths with the KaTeX fonts it ships in `mathlive/fonts/` and loads them from a folder
	next to its script. Obsidian installs only `main.js`, `manifest.json` and `styles.css`, so there is no
	folder: this offers the fonts to the plugin as `import css from 'virtual:mathlive-fonts'`, one
	`@font-face` rule per font with the file as a `data:` URL. The maths editor puts that text in a
	`<style>` of each window that shows maths, on first use, so nothing is decoded until then.

	→ KEY: the rules are read from MathLive's own `mathlive-fonts.css`, so the families, styles and
	  weights are exactly the ones its renderer asks for, and a MathLive update that adds a font is
	  followed without editing this file.
	→ GOTCHA: Bun APIs are used only inside the functions: svelte-check loads `vite.config.ts`, and
	  with it this file, under Node.
*/

import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

/** The plugin's import name for the fonts' CSS. */
export const mathliveFontsId = 'virtual:mathlive-fonts'
const resolvedId = `\0${mathliveFontsId}`

/**
 * @description Where the installed `mathlive` package is (its folder holds `fonts/` and `mathlive-fonts.css`).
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
	const rules = css.match(/@font-face\{[^}]*\}/g) ?? []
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
 * @description Vite plugin providing `virtual:mathlive-fonts`: the CSS text of `mathliveFontCss` as the
 * module's default export.
 * @param root - the plugin's folder, where `mathlive` is resolved from
 */
export function mathliveFonts(root: string): Plugin {
	return {
		name: 'oxidian:mathlive-fonts',
		resolveId(source) {
			return source === mathliveFontsId ? resolvedId : null
		},
		async load(id) {
			if (id !== resolvedId) return null
			return `export default ${JSON.stringify(await mathliveFontCss(mathlivePackageDir(root)))}`
		}
	}
}
