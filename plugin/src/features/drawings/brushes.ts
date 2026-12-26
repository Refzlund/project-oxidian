import type { Brush, WidthSource } from './ink'
import { colorNames, parseColor } from '../../shared/colors'

/*
	──────────────────────────────
	         Saved brushes
	──────────────────────────────
	A person's own brushes: a pen set up once (its look, what its width follows, its size and colour) and
	saved under a name, to pick again from the pen's style menu in any drawing. They live in the plugin's
	settings (`drawings.brushes`), where they are renamed and deleted.
*/

/** One saved brush: everything the pen draws with. */
export interface SavedBrush {
	/** Its own id, so renaming one doesn't lose which is which. */
	id: string
	/** What the menu and settings call it. */
	name: string
	/** Its look: clean ink, pencil or hand-drawn. */
	brush: Brush
	/** What its width follows (`ink.ts`); none for an even width. */
	widthBy: WidthSource[]
	/** What its opacity follows; missing for solid ink. */
	fadeBy?: 'pressure'
	/** Its size, in pixels on screen (as the pen's size: at 100% also drawing units). */
	size: number
	/** Its colour: a colour name (with an opacity, `red/60`) or `#rrggbb`. */
	stroke: string
}

/** The looks and width sources a saved brush may have (a newer version's are dropped, not trusted). */
const looks: readonly Brush[] = ['clean', 'pencil', 'rough']
const sources: readonly WidthSource[] = ['pressure', 'speed', 'varied', 'nib']

/** Most brushes kept; more are refused (the menu lists them all). */
export const maxBrushes = 24

/** Whether a colour is one a brush can be: a theme colour's name or `#rrggbb`, either with an opacity (`/60`). */
function isBrushColour(value: unknown): value is string {
	if (typeof value !== 'string') return false
	const { base } = parseColor(value)
	return /^#[0-9a-f]{6}$/i.test(base) || (colorNames as readonly string[]).includes(base)
}

/** Whether a value read from the settings is a saved brush this version can use. */
export function isSavedBrush(value: unknown): value is SavedBrush {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const b = value as Record<string, unknown>
	return (
		typeof b.id === 'string' &&
		!!b.id &&
		typeof b.name === 'string' &&
		looks.includes(b.brush as Brush) &&
		Array.isArray(b.widthBy) &&
		b.widthBy.every((s) => sources.includes(s as WidthSource)) &&
		(b.fadeBy === undefined || b.fadeBy === 'pressure') &&
		typeof b.size === 'number' &&
		Number.isFinite(b.size) &&
		b.size > 0 &&
		b.size <= 100 &&
		isBrushColour(b.stroke)
	)
}

/** The saved brushes a settings value holds: the ones this version can use, in order, at most `maxBrushes`. */
export function savedBrushesOf(value: unknown): SavedBrush[] {
	return Array.isArray(value) ? value.filter(isSavedBrush).slice(0, maxBrushes) : []
}

/** The pen as a brush can save it: what `SavedBrush` holds but its id and name. */
export type PenSetup = Pick<SavedBrush, 'brush' | 'widthBy' | 'fadeBy' | 'size' | 'stroke'>

/** A name for a new brush that no saved one has: `Brush 1`, `Brush 2`, … */
export function newBrushName(saved: readonly SavedBrush[]): string {
	const taken = new Set(saved.map((b) => b.name.trim().toLowerCase()))
	let n = 1
	while (taken.has(`brush ${n}`)) n++
	return `Brush ${n}`
}

/**
 * The pen saved as a brush, added after the others (or `null` when there's no room).
 * @param name - what it's called ('' gives it `newBrushName`)
 * @param random - for tests: the id's randomness
 */
export function withBrush(saved: readonly SavedBrush[], pen: PenSetup, name: string, random: () => number = Math.random): SavedBrush[] | null {
	if (saved.length >= maxBrushes) return null
	const id = `b${Math.floor(random() * 36 ** 6).toString(36)}`
	const brush: SavedBrush = { id, name: name.trim() || newBrushName(saved), brush: pen.brush, widthBy: [...pen.widthBy], ...(pen.fadeBy ? { fadeBy: pen.fadeBy } : {}), size: pen.size, stroke: pen.stroke }
	return [...saved, brush]
}

/** Whether the pen is set up exactly as a saved brush (the menu marks it as the one in use). */
export function isPenOf(brush: SavedBrush, pen: PenSetup): boolean {
	const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x))
	return brush.brush === pen.brush && brush.fadeBy === pen.fadeBy && brush.size === pen.size && brush.stroke === pen.stroke && same(brush.widthBy, pen.widthBy)
}
