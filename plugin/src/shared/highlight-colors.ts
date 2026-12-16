import { colorNames, parseColor, strokeCss, type ColorName } from './colors'

/*
	──────────────────────────────
	   Highlights on paper
	──────────────────────────────
	A highlight over a PDF's page (a text highlight, a highlighter stroke) takes its colours from the paper under
	it (`drawings/paper.ts`), in a palette of its own so the text under it stays readable (4.5 : 1, what body
	text needs) and the highlight still stands out from the paper (2 : 1, about what a yellow highlight gives on
	white paper: 2.1 : 1). `highlight-colors.test.ts` computes both, on each paper, for every named colour.

	→ KEY: on light paper a highlight multiplies into the page (black text stays black) in the named colour,
	  but for the ones too dark for black text on them: blue and purple (4.2 : 1 as they are), and `default` and
	  `muted` (greys), which are mixed into white (`lightPaperShares`) to about 5 : 1. Set for white paper and
	  black ink: Original mode, and Theme mode in a light theme.
	→ KEY: sepia paper (Sepia mode) is light paper too, multiplied into the same way, but its brown ink on cream
	  is only 7.5 : 1 to start with, so it has paler shares of its own (`sepiaPaperShares`): 4.8 to 5.1 : 1 for
	  the ink under every colour, 2.0 to 2.3 : 1 against the paper.
	→ KEY: on dark paper (Theme mode in a dark theme) the named colours are light, and one screened over the
	  page's light text left it at 2.2 : 1 (measured: design → Following the theme). There a highlight only
	  lightens (`lighten`): text lighter than the highlight (all of it in Theme mode, which draws text in
	  `--text-normal`) stays exactly as it was, and the paper under the highlight takes the highlight's colour:
	  the named colour mixed into the paper (`darkPaperShares`), giving 5.2 : 1 for the text and 2.3 : 1 against
	  the paper with Obsidian's default dark theme. A theme's own colours are mixed into its own paper the same way.
	→ NOTE: a custom colour (`#rrggbb`) is the person's choice, and is used as it is on either paper.
	→ NOTE: a copy's PDF annotations keep each name's light value (`save/light-colours.ts`): its colour is what
	  other PDF readers show and pick, and they draw highlights their own way.
*/

/**
 * The paper under a highlight, which picks its palette: a PDF page's (`DrawingHost.paperAt`), with sepia
 * told apart from other light paper (`DrawingHost.highlightPaperAt`).
 */
export type HighlightPaper = 'light' | 'sepia' | 'dark'

/** How much of each named colour a highlight on light paper is, in percent: the rest is white (see the file's notes). */
export const lightPaperShares: Readonly<Record<ColorName, number>> = {
	default: 59,
	muted: 80,
	accent: 100,
	red: 100,
	orange: 100,
	yellow: 100,
	green: 100,
	cyan: 100,
	blue: 90,
	purple: 90,
	pink: 100
}

/** How much of each named colour a highlight on sepia paper is, in percent: the rest is white (see the file's notes). */
export const sepiaPaperShares: Readonly<Record<ColorName, number>> = {
	default: 37,
	muted: 50,
	accent: 67,
	red: 52,
	orange: 74,
	yellow: 100,
	green: 84,
	cyan: 100,
	blue: 53,
	purple: 54,
	pink: 53
}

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

/** Each paper's shares (`highlightCss`). */
const shares: Readonly<Record<HighlightPaper, Readonly<Record<ColorName, number>>>> = { light: lightPaperShares, sepia: sepiaPaperShares, dark: darkPaperShares }

/**
 * The blend a highlight mixes into the page with: `multiply` on light (and sepia) paper, `lighten` on dark (see
 * the file's notes). The CSS says the same for what it draws (`--oxidian-highlighter-blend` in `styles.css`).
 */
export const highlightBlend = (paper: HighlightPaper): 'multiply' | 'lighten' => (paper === 'dark' ? 'lighten' : 'multiply')

/**
 * The CSS colour of a highlight over paper: a named colour mixed into what its blend leaves as it is (white
 * on light and sepia paper, the paper's colour on dark) by its paper's share (`lightPaperShares`,
 * `sepiaPaperShares`, `darkPaperShares`), at the value's own opacity. A named colour at a full share, a custom
 * colour, and anything beside the pages are the colour as any ink has it (`strokeCss`).
 * @param paper - the paper under it; null beside the pages, where the app's theme applies
 * @example highlightCss('yellow', 'dark') === 'color-mix(in srgb, var(--color-yellow) 31%, var(--background-primary))'
 */
export function highlightCss(value: string | undefined, paper: HighlightPaper | null): string {
	const { base, alpha } = parseColor(value ?? '')
	if (!paper || !(colorNames as readonly string[]).includes(base)) return strokeCss(value)
	const share = shares[paper][base as ColorName]
	if (share >= 100) return strokeCss(value)
	const mixed = `color-mix(in srgb, ${strokeCss(base)} ${share}%, ${paper === 'dark' ? 'var(--background-primary)' : 'white'})`
	return alpha >= 100 ? mixed : `color-mix(in srgb, ${mixed} ${alpha}%, transparent)`
}
