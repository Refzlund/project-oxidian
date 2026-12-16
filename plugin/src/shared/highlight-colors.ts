import { colorNames, parseColor, strokeCss, type ColorName } from './colors'

/*
	──────────────────────────────
	   Highlights on paper
	──────────────────────────────
	A highlight over a PDF's page (a text highlight, a highlighter stroke) takes its colours from the paper under
	it (`drawings/paper.ts`), in a palette of its own so the text under it stays readable and the highlight looks
	like one. `highlight-colors.test.ts` computes the text's contrast, on each paper, for every named colour.

	→ KEY: on light paper (Original mode, Theme mode in a light theme, and Sepia) a highlight is a see-through
	  tint, as a highlighter is (2026-12-16, Arthur: "For a yellow highlight, one would expect a low opacity
	  yellow overlay"): a bright colour (`--oxidian-highlight-<name>`, `styles.css`) mixed into white by its share
	  (`lightPaperShares`), then multiplied into the page, so black text stays black. The bright colours are the
	  dark theme's named colours: the theme's own in a dark theme, Obsidian's default dark ones in a light theme.
	→ GOTCHA: not the light theme's named colours, which light paper's ink uses: they're made dark enough to read
	  as text on white, so a yellow highlight in them is gold (`#e0ac00`), and any tint of it is beige.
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
 * told apart from other light paper (`DrawingHost.highlightPaperAt`). Sepia's palette is light paper's: a
 * see-through tint leaves Sepia's brown ink readable too (`highlight-colors.test.ts`).
 */
export type HighlightPaper = 'light' | 'sepia' | 'dark'

/**
 * How much of each bright colour (`--oxidian-highlight-<name>`) a highlight on light and sepia paper is, in
 * percent: the rest is white. About half, as a highlighter's ink is; more for the palest (yellow, cyan, the
 * greys), so each reads as its colour.
 */
export const lightPaperShares: Readonly<Record<ColorName, number>> = {
	default: 60,
	muted: 50,
	accent: 45,
	red: 45,
	orange: 60,
	yellow: 75,
	green: 50,
	cyan: 60,
	blue: 40,
	purple: 45,
	pink: 55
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
const shares: Readonly<Record<HighlightPaper, Readonly<Record<ColorName, number>>>> = { light: lightPaperShares, sepia: lightPaperShares, dark: darkPaperShares }

/**
 * The blend a highlight mixes into the page with: `multiply` on light (and sepia) paper, `lighten` on dark (see
 * the file's notes). The CSS says the same for what it draws (`--oxidian-highlighter-blend` in `styles.css`).
 */
export const highlightBlend = (paper: HighlightPaper): 'multiply' | 'lighten' => (paper === 'dark' ? 'lighten' : 'multiply')

/**
 * The CSS colour of a highlight over paper, at the value's own opacity: on light and sepia paper a bright colour
 * (`--oxidian-highlight-<name>`) mixed into white by its share (`lightPaperShares`), on dark paper the named
 * colour mixed into the paper's colour (`darkPaperShares`). A custom colour, and anything beside the pages, are
 * the colour as any ink has it (`strokeCss`).
 * @param paper - the paper under it; null beside the pages, where the app's theme applies
 * @example highlightCss('yellow', 'light') === 'color-mix(in srgb, var(--oxidian-highlight-yellow) 75%, white)'
 * @example highlightCss('yellow', 'dark') === 'color-mix(in srgb, var(--color-yellow) 31%, var(--background-primary))'
 */
export function highlightCss(value: string | undefined, paper: HighlightPaper | null): string {
	const { base, alpha } = parseColor(value ?? '')
	if (!paper || !(colorNames as readonly string[]).includes(base)) return strokeCss(value)
	const share = shares[paper][base as ColorName]
	const dark = paper === 'dark'
	const colour = dark ? strokeCss(base) : `var(--oxidian-highlight-${base})`
	const mixed = share >= 100 ? colour : `color-mix(in srgb, ${colour} ${share}%, ${dark ? 'var(--background-primary)' : 'white'})`
	return alpha >= 100 ? mixed : `color-mix(in srgb, ${mixed} ${alpha}%, transparent)`
}
