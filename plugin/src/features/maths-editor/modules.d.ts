/** MathLive's stylesheets, built by `scripts/mathlive-css.ts`. */
declare module 'virtual:mathlive-css' {
	/** The KaTeX fonts as `@font-face` rules with `data:` URLs. */
	export const fontCss: string
	/** The static renderer's rules (`convertLatexToMarkup`), without `@font-face`. */
	export const staticCss: string
}
