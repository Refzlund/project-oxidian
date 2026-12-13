import { colorNames } from '../../../shared/colors'

/*
	The selection pop-up's colours (design → Text highlights: the theme's named colours or any hex colour):
	six named colours, picked by 1–6 while text is selected, then the custom colours used lately, newest first.
	A named colour follows the paper it's drawn on (`render/page-layer.ts`); a hex colour is the same everywhere.
*/

/** The named colours, in the order keys 1–6 pick them. */
export const keyedColours = ['yellow', 'green', 'blue', 'red', 'purple', 'orange'] as const

/** How many custom colours the pop-up keeps after the named ones. */
export const maxRecent = 3

/** Whether a colour is one of the theme's named colours (`shared/colors.ts`), as opposed to `#rrggbb`. */
const isNamed = (colour: string) => (colorNames as readonly string[]).includes(colour)

/** The pop-up's colours: the keyed named colours, then the recent custom ones. */
export function popupColours(recent: readonly string[]): string[] {
	return [...keyedColours, ...recent.filter((c) => !isNamed(c)).slice(0, maxRecent)]
}

/**
 * The recent custom colours after one is used: only `#rrggbb` colours count (named ones are always offered),
 * newest first, each once, at most `maxRecent`.
 */
export function withRecent(recent: readonly string[], used: string): string[] {
	if (!/^#[0-9a-f]{6}$/i.test(used)) return [...recent]
	const colour = used.toLowerCase()
	return [colour, ...recent.filter((c) => c.toLowerCase() !== colour)].slice(0, maxRecent)
}

/** The colour a bare key picks (`1`–`6`); null for any other key. */
export function colourForKey(key: string): string | null {
	const n = Number(key)
	return Number.isInteger(n) && n >= 1 && n <= keyedColours.length && key.length === 1 ? keyedColours[n - 1] : null
}

/** What this device remembers of the colours: the last one picked (the highlight tools use it) and recent customs. */
export interface ColourMemory {
	last: string
	recent: string[]
}

/** Reads a stored colour memory, keeping what's valid. */
export function readColourMemory(value: unknown): ColourMemory {
	const { last, recent } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
	const colour = (c: unknown): c is string => typeof c === 'string' && (isNamed(c) || /^#[0-9a-f]{6}$/i.test(c))
	return { last: colour(last) ? last : keyedColours[0], recent: Array.isArray(recent) ? recent.filter(colour).slice(0, maxRecent) : [] }
}
