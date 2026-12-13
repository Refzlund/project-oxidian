import { colorNames, parseColor, strokeCss, type ColorName } from './colors'

/*
	──────────────────────────────
	   Highlights on dark paper
	──────────────────────────────
	A highlight over a PDF's page (a text highlight, a highlighter stroke) takes its colours from the paper under
	it (`drawings/paper.ts`). On light paper it is the named colour, multiplied into the page. On dark paper
	(Theme mode in a dark theme) the named colours are light, and one screened over the page's light text left
	that text at 2.2 : 1 (measured: design → Following the theme). So dark paper has its own palette.

	→ KEY: on dark paper a highlight only lightens (`lighten`): text lighter than the highlight (all of it in
	  Theme mode, which draws text in `--text-normal`) stays exactly as it was, and the paper under the
	  highlight takes the highlight's colour. That colour is the named colour mixed into the paper
	  (`darkPaperShares`): dark enough that the text on it stays readable, light enough that it stands out.
	→ KEY: the shares are set against Obsidian's default dark theme: text on every colour 5.2 : 1 (body text
	  needs 4.5 : 1), each highlight 2.3 : 1 against the paper (a yellow highlight on white paper is 2.1 : 1).
	  `highlight-colors.test.ts` computes both. A theme's own colours are mixed into its own paper the same way.
	→ NOTE: a custom colour (`#rrggbb`) is the person's choice, and is used as it is on dark paper too.
	→ NOTE: copies (export, print) keep the light values, as their paper is light: they don't use this.
*/

/** The paper under a highlight: a PDF page's, as `DrawingHost.paperAt` gives it. */
export type HighlightPaper = 'light' | 'dark'

/** How much of each named colour a highlight on dark paper is, in percent: the rest is the paper's colour. */
export const darkPaperShares: Readonly<Record<ColorName, number>> = {
	default: 31,
	muted: 39,
	accent: 63,
	red: 55,
	orange: 42,
	yellow: 31,
	green: 38,
	cyan: 34,
	blue: 60,
	purple: 47,
	pink: 38
}

/**
 * The blend a highlight mixes into the page with: `multiply` on light paper, `lighten` on dark (see the file's
 * notes). The CSS says the same for what it draws (`--oxidian-highlighter-blend` in `styles.css`).
 */
export const highlightBlend = (paper: HighlightPaper): 'multiply' | 'lighten' => (paper === 'dark' ? 'lighten' : 'multiply')

/**
 * The CSS colour of a highlight over paper: on dark paper a named colour mixed into the paper's colour
 * (`darkPaperShares`), at the value's own opacity; anywhere else, and a custom colour anywhere, the colour as
 * any ink has it (`strokeCss`).
 * @param paper - the paper under it; null beside the pages, where the app's theme applies
 * @example highlightCss('yellow', 'dark') === 'color-mix(in srgb, var(--color-yellow) 31%, var(--background-primary))'
 */
export function highlightCss(value: string | undefined, paper: HighlightPaper | null): string {
	const { base, alpha } = parseColor(value ?? '')
	if (paper !== 'dark' || !(colorNames as readonly string[]).includes(base)) return strokeCss(value)
	const mixed = `color-mix(in srgb, ${strokeCss(base)} ${darkPaperShares[base as ColorName]}%, var(--background-primary))`
	return alpha >= 100 ? mixed : `color-mix(in srgb, ${mixed} ${alpha}%, transparent)`
}
