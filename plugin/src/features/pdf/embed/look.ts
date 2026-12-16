import type { PdfSettings, PdfThemeMode } from '../../../settings/settings'
import { cssColour, paperColour, paperFilter, paperOf, parseColour, type Paper, type ThemeColours } from '../render/paper'
import { pageMode } from '../view/view-memory'

/*
	──────────────────────────────
	    How embedded pages look
	──────────────────────────────
	Embeds show pages in the look the view does (design → Following the theme), with the same numbers
	(`render/paper.ts`): pages are rendered in their original colours and one SVG filter gives them the mode.
	The mode is the PDF's own (its companion note's, else the one chosen in its view on this device), else the
	settings' for the theme, Original by default (`chosenLook`, `pageMode`: the view's own rule).

	→ GOTCHA: the filter's numbers are sRGB (`color-interpolation-filters="sRGB"`), as in `page-layer.ts`.
*/

/** Everything that decides how an embedded page looks. */
export interface EmbedLook {
	mode: PdfThemeMode
	theme: ThemeColours
	/** Photos keep their colours in Theme mode. */
	keepPictures: boolean
}

const svgNs = 'http://www.w3.org/2000/svg'

/** The theme's two colours as concrete values (filters can't read CSS variables), read under `el`. */
export function themeColours(el: HTMLElement): ThemeColours {
	const body = el.ownerDocument.body
	const probe = el.ownerDocument.createElement('div')
	probe.style.display = 'none'
	body.appendChild(probe)
	const read = (variable: string, fallback: [number, number, number]) => {
		probe.style.color = `var(${variable})`
		return parseColour(el.ownerDocument.defaultView?.getComputedStyle(probe).color ?? '') ?? fallback
	}
	const theme: ThemeColours = { dark: body.classList.contains('theme-dark'), background: read('--background-primary', [255, 255, 255]), text: read('--text-normal', [0, 0, 0]) }
	probe.remove()
	return theme
}

/**
 * The look under the current theme and settings.
 * @param remembered - the PDF's own look (`chosenLook`), which wins
 */
export function currentLook(settings: Pick<PdfSettings, 'darkMode' | 'lightMode' | 'keepPictures'>, el: HTMLElement, remembered?: PdfThemeMode): EmbedLook {
	const theme = themeColours(el)
	return { mode: pageMode(settings, theme.dark, remembered), theme, keepPictures: settings.keepPictures }
}

/** The paper a look puts ink on: its colours and the highlighter's blend follow it. */
export const paperOfLook = (look: EmbedLook): Paper => paperOf(look.mode, look.theme.dark)

/** The paper's own colour, as CSS (under transparent parts and before a page is drawn). */
export const paperCss = (look: EmbedLook): string => cssColour(paperColour(look.mode, look.theme))

let filters = 0

/**
 * An SVG holding one filter for a look, to put in the page's DOM. `update` changes it for another look.
 * @returns the element, the filter's CSS (`url(#…)`, or `none` in Original mode) and `update`
 */
export function lookFilter(doc: Document): { el: SVGSVGElement; css: (look: EmbedLook) => string; update: (look: EmbedLook) => void } {
	const svg = doc.createElementNS(svgNs, 'svg')
	svg.setAttribute('class', 'oxidian-pdf-filters')
	svg.setAttribute('aria-hidden', 'true')
	const filter = doc.createElementNS(svgNs, 'filter')
	filter.id = `oxidian-pdf-embed-paper-${++filters}`
	filter.setAttribute('color-interpolation-filters', 'sRGB')
	svg.appendChild(filter)
	const update = (look: EmbedLook) => {
		filter.replaceChildren()
		const numbers = paperFilter(look.mode, look.theme)
		if (!numbers) return
		if (numbers.matrix) {
			const matrix = doc.createElementNS(svgNs, 'feColorMatrix')
			matrix.setAttribute('type', 'matrix')
			matrix.setAttribute('values', numbers.matrix.join(' '))
			filter.appendChild(matrix)
		}
		const transfer = doc.createElementNS(svgNs, 'feComponentTransfer')
		for (const [i, channel] of ['feFuncR', 'feFuncG', 'feFuncB'].entries()) {
			const fn = doc.createElementNS(svgNs, channel)
			fn.setAttribute('type', 'linear')
			fn.setAttribute('slope', String(numbers.slopes[i]))
			fn.setAttribute('intercept', String(numbers.intercepts[i]))
			transfer.appendChild(fn)
		}
		filter.appendChild(transfer)
	}
	return { el: svg, css: (look) => (look.mode === 'original' ? 'none' : `url(#${filter.id})`), update }
}
