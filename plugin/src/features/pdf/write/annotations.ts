/*
	──────────────────────────────
	   Writing annotations into a copy
	──────────────────────────────
	*Save a copy with changes* (Docs/PDFs (design).md → Saving a copy): the companion note's annotations
	written into a PDF, either as real, editable PDF annotations with appearance streams Oxidian draws
	itself (pdf-lib has no annotation API), or flattened into the page content.

	→ KEY: input is RESOLVED by the caller (`ExportItem`): user-space geometry, `#rrggbb` colours (named
	  colours already turned into their light values), strokes as the outline polygons the drawing engine
	  computes. `companionToExport` resolves the PDF feature's own kinds (highlights, comments,
	  bookmarks, covers, fields); drawing elements need the drawing engine, so the caller maps those.
	→ KEY: one appearance per item (`appearanceOf`) serves both modes: editable puts it in the
	  annotation's `/AP`, flatten draws the same operators into the page. They look the same either way.
	→ KEY: text needs a font covering what is typed. Pass `font` (a TrueType file): Obsidian's own
	  PDF.js ships Liberation Sans (`standard_fonts/LiberationSans-Regular.ttf`, SIL OFL 1.1), which
	  covers Latin, Greek, Cyrillic and common maths signs, so nothing is bundled. It is embedded as a
	  subset through fontkit (loaded on first use). Without it, Helvetica (Latin-1 only) is used, and
	  text it can't show goes to `pictureText` (a picture of the text) or, without that, is reported.
*/

import { PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString, PDFName, PDFNumber, PDFOptionList, PDFRadioGroup, PDFRef, PDFString, PDFTextField, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage } from '@cantoo/pdf-lib'
import type { BookmarkAnnotation, CoverAnnotation, FieldAnnotation, HighlightAnnotation, PageNumber, TextMarkStyle, UserPoint, UserRect } from '../core/types'
import { applyPasswordChoice, requirePasswordChoice, type PasswordChoice } from './encrypt'
import { pictureOnly, uprightMatrix } from './jpeg'
import { openForWrite } from './load'
import { readOutline, remapOutline, wrapPageContent, writeOutline, type OutlineToWrite } from './objects'
import { moveAnnotations, type StayedBehind } from './piece-annotations'
import { pieceDrawer, type PieceDrawn, type PieceItem } from './pieces'
import { latin1 } from './streams'
import { wrapLines } from './wrap'

/*
	──────────────────────────────
	           The input
	──────────────────────────────
*/

/** A line end, by the names PDF's `/LE` uses (the drawing editor's heads are mapped to these). */
export type LineEnd = 'None' | 'OpenArrow' | 'ClosedArrow' | 'Circle' | 'Square' | 'Diamond' | 'Butt'

/** Fields every item placed on a page has. */
interface Placed {
	/** Kept as the annotation's `/NM`, so a reader can tell items apart. */
	id: string
	page: PageNumber
	/** 0–1; 1 when not given. */
	opacity?: number
}

/** One companion annotation, resolved for export. */
export type ExportItem =
	| (Placed & { kind: 'markup'; style: TextMarkStyle; color: string; quads: UserRect[]; contents?: string })
	| (Placed & {
			kind: 'ink'
			color: string
			/** The pressure outline(s) to fill, as the drawing engine draws the stroke. */
			outline: UserPoint[][]
			/** Layers filled one over the other instead of `outline`, each with its own opacity (a pencil, ink that fades). */
			shades?: { outline: UserPoint[][]; opacity: number }[]
			/** The centre line(s), for the annotation's `/InkList`. */
			centre: UserPoint[][]
			width: number
			/** The highlighter pen: multiplies with the page like a highlight. */
			highlighter?: boolean
	  })
	| (Placed & {
			kind: 'shape'
			/**
			 * `polygon`: a closed line, through `points`, filled by the even-odd rule as the editor fills it.
			 * `curve`: an ellipse cut to a slice, drawn from `curve`, `points` following its outline.
			 */
			shape: 'rectangle' | 'ellipse' | 'diamond' | 'polygon' | 'curve'
			/** The unturned box (rectangle, ellipse, diamond). */
			rect: UserRect
			/** Turn around the box's middle, degrees counter-clockwise in user space. */
			angle?: number
			/**
			 * Corners, for `polygon`; for `curve`, points along its outline (the annotation's `/Vertices`, for
			 * readers that draw it again, and the box it paints).
			 */
			points?: UserPoint[]
			/** The outline of a `curve`, in user space. */
			curve?: CurvedOutline
			stroke?: string
			fill?: string
			width: number
			dash?: number[]
			/** Square ends and corners; round ones when not given. */
			square?: boolean
	  })
	| (Placed & { kind: 'line'; points: UserPoint[]; stroke: string; width: number; dash?: number[]; square?: boolean; ends?: [start: LineEnd, end: LineEnd] })
	| (Placed & {
			kind: 'text'
			rect: UserRect
			text: string
			fontSize: number
			color: string
			fill?: string
			align?: 'left' | 'center' | 'right'
			/**
			 * One line per line of `text`, never wrapped: a text box sized to its text. Its `rect` is the editor's
			 * measure of the text as rendered (another font, maths typeset), so the rect grows to hold the lines.
			 */
			unwrapped?: boolean
			/** A shape's label: its rect grows evenly up and down to hold its lines, around the shape's middle. (Any other text's grows down, as the editor's does.) */
			label?: boolean
			/** How it's turned where it's seen, degrees counter-clockwise around its box's middle: it's written upright. */
			seenTurned?: number
	  })
	| (Placed & { kind: 'comment'; at: UserPoint; text: string; time: string; author?: string; replies?: { text: string; time: string; author?: string }[]; resolved?: boolean; color?: string })
	/** `seenTurned`: as a text's. */
	| (Placed & { kind: 'image'; rect: UserRect; bytes: Uint8Array; seenTurned?: number })
	/** `of`: the moved part this covers the original of; left out when that part can't be written. */
	| (Placed & { kind: 'cover'; rect: UserRect; color: string; of?: string })
	/** A part of a page moved elsewhere (`pieces.ts`). */
	| PieceItem
	| { kind: 'bookmark'; id: string; page: PageNumber; y: number; name: string; order?: number }
	| { kind: 'field'; id: string; name: string; value: string | boolean | string[] }

/** An outline of straight pieces and cubic Bézier curves in user space: a slice of an ellipse. */
export interface CurvedOutline {
	start: UserPoint
	/** Each piece from where the one before ended: a line to one point, or a curve through two controls to the third. */
	pieces: ([UserPoint] | [UserPoint, UserPoint, UserPoint])[]
	/** True: back to `start` and fillable (a wedge); false: only the curve, never filled (an arc). */
	closed: boolean
}

/** How to write. A protected input needs `keepPassword` or `dropPassword` (`encrypt.ts`). */
export interface ExportOptions extends PasswordChoice {
	/** Real annotations a reader can edit, or everything drawn into the pages. */
	mode: 'editable' | 'flatten'
	/** Writing beside a page: grow the page to hold it, or leave it out. */
	outside?: 'grow' | 'leave-out'
	/** A TrueType/OpenType font for text (subset-embedded); Helvetica when not given. */
	font?: Uint8Array
	/**
	 * A picture of text the font can't show (PNG), for text boxes: of the size asked for, or with `maxHeight` as much
	 * taller as its lines need. Undefined when it can't be made, or its lines need more than that.
	 */
	pictureText?: (item: { text: string; fontSize: number; color: string; align?: 'left' | 'center' | 'right'; width: number; height: number; maxHeight?: number }) => Promise<Uint8Array | undefined>
	/** The input's password. */
	password?: string
	/** Who wrote the annotations (`/T`). */
	author?: string
}

/** What came of it. */
export interface ExportResult {
	bytes: Uint8Array
	/** Pages grown to hold writing beside them, with their new box. */
	grown: Record<PageNumber, UserRect>
	/** Items left out: off their page (with `leave-out`), on a page that isn't there, or a missing field. */
	leftOut: string[]
	/** Moved parts left out because the content of the page they're from can't be read: their originals aren't covered. */
	unreadable: string[]
	/** The PDF's own fields and other annotations that stayed over the covered originals of moved parts. */
	stayed: StayedBehind[]
	/** Items whose text was drawn as a picture, or couldn't be shown (no `pictureText`). */
	pictured: string[]
	unshowable: string[]
}

/*
	──────────────────────────────
	       Resolving PDF kinds
	──────────────────────────────
*/

/**
 * A comment thread to export. Comments live in the shared comments system (thread lines in the companion
 * note's comments section), not in `core/types.ts`; the caller turns a thread on a PDF page into this.
 */
export interface ExportComment {
	id: string
	page: PageNumber
	/** Where its icon's top left goes, in user space. */
	at?: UserPoint
	/** The lines of text it is about: without `at`, the icon sits at the first line's top left. */
	anchorQuads?: UserRect[]
	/** Plain text (Markdown as typed); readers show it as it is. */
	text: string
	/** ISO time it was written. */
	time: string
	author?: string
	replies?: { text: string; time: string; author?: string }[]
	resolved?: boolean
	/** `#rrggbb`; a note yellow when not given. */
	color?: string
}

/** Where a comment's icon goes: its point, else its first anchored line's top left, else a corner. */
const commentPoint = (comment: ExportComment): UserPoint => comment.at ?? (comment.anchorQuads?.[0] ? { x: comment.anchorQuads[0][0], y: comment.anchorQuads[0][3] } : { x: 36, y: 36 })

/**
 * The PDF feature's own annotations, and the comment threads on its pages, as export items. Covers are
 * painted in their paper colour.
 *
 * @param comments - the threads to export (from the shared comments system, resolved by the caller)
 * @param color - a stored colour (a name or `#rrggbb`) as `#rrggbb`, in its light value
 */
export function companionToExport(annotations: (HighlightAnnotation | BookmarkAnnotation | CoverAnnotation | FieldAnnotation)[], comments: ExportComment[], color: (stored: string) => string): ExportItem[] {
	const items = annotations.map((a): ExportItem => {
		if (a.type === 'highlight') return { kind: 'markup', id: a.id, page: a.page, style: a.style ?? 'highlight', color: color(a.color), quads: a.quads }
		if (a.type === 'bookmark') return { kind: 'bookmark', id: a.id, page: a.page, y: a.y, name: a.name, order: a.order }
		if (a.type === 'cover') return { kind: 'cover', id: a.id, page: a.page, rect: a.rect, color: a.paper }
		return { kind: 'field', id: a.id, name: a.name, value: a.value }
	})
	const threads = comments.map((c): ExportItem => ({ kind: 'comment', id: c.id, page: c.page, at: commentPoint(c), text: c.text, time: c.time, author: c.author, replies: c.replies, resolved: c.resolved, color: c.color }))
	return [...items, ...threads]
}

/*
	──────────────────────────────
	         Appearances
	──────────────────────────────
*/

/** Content operators, the box they paint in user space, and the resources they name. */
interface Appearance {
	ops: string
	bounds: UserRect
	/** Opacity/blend states and fonts/pictures the operators name, by resource name. */
	states: Record<string, { opacity: number; multiply: boolean; blend?: string }>
	fonts: Record<string, PDFFont>
	/** Pictures, and a moved part's form. */
	images: Record<string, Pick<PDFImage, 'ref'>>
}

const num = (n: number) => String(Math.round(n * 1000) / 1000)

/** `#rrggbb` as three 0–1 numbers. */
export function rgbOf(hex: string): [number, number, number] {
	const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1] ?? '000000'
	return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255) as [number, number, number]
}
const fillColor = (hex: string) => `${rgbOf(hex).map(num).join(' ')} rg`
const strokeColor = (hex: string) => `${rgbOf(hex).map(num).join(' ')} RG`

/** The box around points, grown by `pad` on every side. */
function around(points: UserPoint[], pad = 0): UserRect {
	const xs = points.map((p) => p.x)
	const ys = points.map((p) => p.y)
	return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad]
}

const union = (a: UserRect, b: UserRect): UserRect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]

/** A closed polygon path. */
const polygon = (points: UserPoint[]) => points.map((p, i) => `${num(p.x)} ${num(p.y)} ${i ? 'l' : 'm'}`).join(' ') + ' h'

/** A curved outline's path operators: `m`, then `l` or `c` per piece, and `h` when it's closed. */
function curvePath({ start, pieces, closed }: CurvedOutline): string {
	const at = (p: UserPoint) => `${num(p.x)} ${num(p.y)}`
	const drawn = pieces.map((piece) => `${piece.map(at).join(' ')} ${piece.length === 1 ? 'l' : 'c'}`)
	return [`${at(start)} m`, ...drawn].join(' ') + (closed ? ' h' : '')
}

/** A rectangle's corners turned around its middle. */
export function turned([l, b, r, t]: UserRect, angle = 0, corners: UserPoint[] = [{ x: l, y: b }, { x: r, y: b }, { x: r, y: t }, { x: l, y: t }]): UserPoint[] {
	const cx = (l + r) / 2
	const cy = (b + t) / 2
	const c = Math.cos((angle * Math.PI) / 180)
	const s = Math.sin((angle * Math.PI) / 180)
	return corners.map((p) => ({ x: cx + (p.x - cx) * c - (p.y - cy) * s, y: cy + (p.x - cx) * s + (p.y - cy) * c }))
}

/** An ellipse as Bézier curves, through `turned` for its angle (32 points kept for its bounds). */
function ellipse(rect: UserRect, angle = 0): { path: string; points: UserPoint[] } {
	const [l, b, r, t] = rect
	const cx = (l + r) / 2
	const cy = (b + t) / 2
	const rx = (r - l) / 2
	const ry = (t - b) / 2
	const k = 0.5522847498
	const raw: UserPoint[][] = [
		[{ x: cx + rx, y: cy }, { x: cx + rx, y: cy + ry * k }, { x: cx + rx * k, y: cy + ry }, { x: cx, y: cy + ry }],
		[{ x: cx, y: cy + ry }, { x: cx - rx * k, y: cy + ry }, { x: cx - rx, y: cy + ry * k }, { x: cx - rx, y: cy }],
		[{ x: cx - rx, y: cy }, { x: cx - rx, y: cy - ry * k }, { x: cx - rx * k, y: cy - ry }, { x: cx, y: cy - ry }],
		[{ x: cx, y: cy - ry }, { x: cx + rx * k, y: cy - ry }, { x: cx + rx, y: cy - ry * k }, { x: cx + rx, y: cy }]
	]
	const quarters = raw.map((q) => turned(rect, angle, q))
	const path = `${num(quarters[0][0].x)} ${num(quarters[0][0].y)} m ` + quarters.map((q) => `${q.slice(1).map((p) => `${num(p.x)} ${num(p.y)}`).join(' ')} c`).join(' ') + ' h'
	const points = Array.from({ length: 32 }, (_, i) => {
		const a = (i / 32) * 2 * Math.PI
		return turned(rect, angle, [{ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }])[0]
	})
	return { path, points }
}

/** A line end drawn at `tip`, pointing away from `from`. */
function lineEnd(kind: LineEnd, tip: UserPoint, from: UserPoint, width: number): { ops: string; points: UserPoint[] } {
	if (kind === 'None') return { ops: '', points: [] }
	const length = Math.max(6, width * 4)
	const dx = tip.x - from.x
	const dy = tip.y - from.y
	const d = Math.hypot(dx, dy) || 1
	const ux = dx / d
	const uy = dy / d
	const at = (along: number, across: number) => ({ x: tip.x - ux * along - uy * across, y: tip.y - uy * along + ux * across })
	if (kind === 'OpenArrow') {
		const points = [at(length, length / 2), tip, at(length, -length / 2)]
		return { ops: `${points.map((p, i) => `${num(p.x)} ${num(p.y)} ${i ? 'l' : 'm'}`).join(' ')} S`, points }
	}
	if (kind === 'ClosedArrow') {
		const points = [at(length, length / 2), tip, at(length, -length / 2)]
		return { ops: `${polygon(points)} B`, points }
	}
	if (kind === 'Butt') {
		const points = [at(0, length / 2), at(0, -length / 2)]
		return { ops: `${polygon(points)} S`, points }
	}
	const r = length / 2.5
	const centre = at(r, 0)
	const box: UserRect = [centre.x - r, centre.y - r, centre.x + r, centre.y + r]
	if (kind === 'Circle') return { ops: `${ellipse(box).path} B`, points: ellipse(box).points }
	if (kind === 'Square') return { ops: `${polygon(turned(box, (Math.atan2(uy, ux) * 180) / Math.PI))} B`, points: turned(box) }
	const diamond = [at(0, 0), at(r, r), at(2 * r, 0), at(r, -r)]
	return { ops: `${polygon(diamond)} B`, points: diamond }
}

/** Splits text into lines that fit `width` at `size` in a font, words too long for one cut. */
export const wrapText = (text: string, font: PDFFont, size: number, width: number): string[] => wrapLines(text, width, (line) => font.widthOfTextAtSize(line, size), true)

/**
 * A box grown to hold `width` by `height` from its top left, never shrunk: a text's room in its own font, where its
 * rect is the size the editor measured.
 */
export function grownTo([l, b, r, t]: UserRect, width: number, height: number): UserRect {
	return [l, Math.min(b, t - height), Math.max(r, l + width), t]
}

/** A box made `height` tall for the lines of a text: down from its top, or for a shape's label around its middle. */
export function tallerFor(item: ExportItem & { kind: 'text' }, [l, b, r, t]: UserRect, height: number): UserRect {
	const top = item.label ? (b + t + height) / 2 : t
	return [l, top - height, r, top]
}

/** How far apart the view sets a text's lines, as a share of its size (`line-height` in `styles.css`). */
export const viewLineHeight = 1.4

/** The code points each font can show, read once per font. */
const characterSets = new WeakMap<PDFFont, Set<number>>()

/** The code points a font can show. */
function characterSet(font: PDFFont): Set<number> {
	let set = characterSets.get(font)
	if (!set) {
		set = new Set(font.getCharacterSet())
		characterSets.set(font, set)
	}
	return set
}

/**
 * A text's words as they're written in a font: white space it lacks (a tab, a narrow or a wide space) is an ordinary
 * space, as the view shows a tab, and characters nobody sees (a soft hyphen, a joiner) are left out, but for the one that
 * makes an emoji of a letter. The font would draw a box for each, wider than it's measured. Its line breaks are `\n`.
 *
 * → KEY: whatever measures, wraps or draws a text in a font takes these words, so all of them mean the same.
 */
export function wordsIn(font: PDFFont, text: string): string {
	const set = characterSet(font)
	return text
		.replace(/\r\n/g, '\n')
		.replace(/(?!\uFE0F)\p{Default_Ignorable_Code_Point}/gu, '')
		.replace(/(?!\n)\p{White_Space}/gu, (space) => (set.has(space.codePointAt(0)!) ? space : ' '))
}

/** Whether a font can show every character of `words` (`wordsIn`), its line breaks aside. */
export function canShow(font: PDFFont, words: string): boolean {
	const set = characterSet(font)
	return [...words].every((c) => c === '\n' || set.has(c.codePointAt(0)!))
}

/**
 * How tall a picture of a text may be at a width: a letter the copy's font lacks can't be measured, so each is taken for
 * an em, an emoji for one and a half, and the lines for as far apart as the view sets them.
 */
export function tallestPicture({ text, fontSize }: ExportItem & { kind: 'text' }, width: number): number {
	const measure = (line: string) => ([...line].length + (line.match(/\p{Extended_Pictographic}/gu)?.length ?? 0) / 2) * fontSize
	return wrapLines(text, width, measure, true).length * fontSize * viewLineHeight
}

/** What drawing an item needs besides the item. */
export interface DrawContext {
	font: PDFFont
	/** A picture of a text in its rect; with `maxHeight`, as tall as its lines need, but no taller. */
	picture: (item: ExportItem & { kind: 'text' }, maxHeight?: number) => Promise<PDFImage | undefined>
	images: (bytes: Uint8Array) => Promise<PDFImage>
	/** What draws a moved part; null when its source page isn't there, or can't be read. */
	piece: (item: PieceItem) => PieceDrawn | null
	/** Called when text couldn't be shown with the font. */
	onText: (id: string, how: 'pictured' | 'unshowable') => void
}

/** Text lines drawn in a box from its top, as content operators. */
function textOps(font: PDFFont, fontName: string, lines: string[], size: number, color: string, [l, , r, t]: UserRect, align: 'left' | 'center' | 'right', pad: number) {
	const ascent = font.heightAtSize(size, { descender: false })
	const lineHeight = size * 1.2
	const parts = [`BT /${fontName} ${num(size)} Tf ${fillColor(color)}`]
	lines.forEach((line, i) => {
		const width = font.widthOfTextAtSize(line, size)
		const x = align === 'center' ? (l + r - width) / 2 : align === 'right' ? r - pad - width : l + pad
		const y = t - pad - ascent - i * lineHeight
		parts.push(`1 0 0 1 ${num(x)} ${num(y)} Tm ${font.encodeText(line).toString()} Tj`)
	})
	parts.push('ET')
	return parts.join(' ')
}

/**
 * The operators that draw one item, in user space, and what they need. Undefined for items drawn as
 * no page content (bookmarks, fields).
 */
export async function appearanceOf(item: ExportItem, ctx: DrawContext): Promise<Appearance | undefined> {
	const states: Appearance['states'] = {}
	const fonts: Appearance['fonts'] = {}
	const images: Appearance['images'] = {}
	const opacity = 'opacity' in item ? (item.opacity ?? 1) : 1
	const state = (multiply: boolean) => {
		if (opacity >= 1 && !multiply) return ''
		states.GS0 = { opacity, multiply }
		return '/GS0 gs '
	}
	const dash = (pattern?: number[]) => (pattern?.length ? `[${pattern.map(num).join(' ')}] 0 d ` : '')

	// The editor's ends and corners (`drawings/line-style.ts` `edgeLook`), a square corner cut where SVG cuts it (a
	// miter limit of 4). Dashes end the same way: a round dot is a dash of next to nothing with round caps.
	const edges = (square: boolean | undefined, join: 0 | 1 = 1) => (square ? '0 J 0 j 4 M ' : `1 J ${join} j `)
	// (A line's heads are drawn round whichever its ends are, as in the editor: a pointed one would reach past the tip.)
	/** How far past its points a line reaches: half its width, or a sharp corner's point, up to the miter limit. */
	const reach = (width: number, square: boolean | undefined) => width * (square ? 2 : 0.5) + 1

	if (item.kind === 'markup') {
		const parts: string[] = []
		for (const [l, b, r, t] of item.quads) {
			const h = t - b
			if (item.style === 'highlight') parts.push(`${num(l)} ${num(b)} ${num(r - l)} ${num(h)} re f`)
			else if (item.style === 'underline') parts.push(`${num(l)} ${num(b + h * 0.06)} ${num(r - l)} ${num(Math.max(0.5, h * 0.07))} re f`)
			else if (item.style === 'strike') parts.push(`${num(l)} ${num(b + h * 0.46)} ${num(r - l)} ${num(Math.max(0.5, h * 0.07))} re f`)
			else {
				const step = Math.max(2, h * 0.25)
				const amplitude = Math.max(1, h * 0.08)
				const points: string[] = []
				for (let x = l, up = false; x <= r; x += step / 2, up = !up) points.push(`${num(x)} ${num(b + amplitude + (up ? amplitude : 0))} ${points.length ? 'l' : 'm'}`)
				parts.push(`${num(Math.max(0.5, h * 0.05))} w ${points.join(' ')} S`)
			}
		}
		const color = item.style === 'squiggly' ? strokeColor(item.color) : fillColor(item.color)
		return { ops: `q ${state(item.style === 'highlight')}${color} ${parts.join(' ')} Q`, bounds: item.quads.reduce(union), states, fonts, images }
	}

	if (item.kind === 'ink') {
		const all = item.outline.flat()
		if (item.shades) {
			// Faded together by the item's opacity: each layer adds what the ones under it leave of it.
			let under = 0
			const fills = item.shades.map((shade, i) => {
				const upTo = 1 - (1 - under) * (1 - shade.opacity)
				states[`GS${i}`] = { opacity: Math.min(1, 1 - (1 - opacity * upTo) / (1 - opacity * under || 1)), multiply: !!item.highlighter }
				under = upTo
				return `/GS${i} gs ${shade.outline.map(polygon).join(' ')} f`
			})
			return { ops: `q ${fillColor(item.color)} ${fills.join(' ')} Q`, bounds: around(all.length ? all : item.centre.flat(), 0.5), states, fonts, images }
		}
		return { ops: `q ${state(!!item.highlighter)}${fillColor(item.color)} ${item.outline.map(polygon).join(' ')} f Q`, bounds: around(all.length ? all : item.centre.flat(), 0.5), states, fonts, images }
	}

	if (item.kind === 'shape') {
		const outlineOf = () => {
			if (item.shape === 'ellipse') return ellipse(item.rect, item.angle)
			if (item.shape === 'curve' && item.curve) return { path: curvePath(item.curve), points: item.points?.length ? item.points : [item.curve.start] }
			const [l, b, r, t] = item.rect
			const corners = item.shape === 'polygon' ? (item.points ?? []) : item.shape === 'diamond' ? turned(item.rect, item.angle, [{ x: (l + r) / 2, y: b }, { x: r, y: (b + t) / 2 }, { x: (l + r) / 2, y: t }, { x: l, y: (b + t) / 2 }]) : turned(item.rect, item.angle)
			return { path: polygon(corners), points: corners }
		}
		const { path, points } = outlineOf()
		// (An arc, only the curve, is never filled, as the editor draws it. A closed line is filled by the
		// even-odd rule, as the editor fills it: a line crossing itself leaves holes.)
		const fill = item.shape === 'curve' && !item.curve?.closed ? undefined : item.fill
		const rule = item.shape === 'polygon' ? '*' : ''
		const paint = fill && item.stroke ? `B${rule}` : fill ? `f${rule}` : item.stroke ? 'S' : 'n'
		const colours = `${fill ? fillColor(fill) : ''} ${item.stroke ? strokeColor(item.stroke) : ''}`
		// (A rectangle's corners are square either way, as the editor draws them.)
		const ends = edges(item.square, item.shape === 'rectangle' ? 0 : 1)
		return { ops: `q ${state(false)}${colours} ${num(item.width)} w ${ends}${dash(item.dash)}${path} ${paint} Q`, bounds: around(points, reach(item.width, item.square)), states, fonts, images }
	}

	if (item.kind === 'line') {
		const [start, end] = item.ends ?? ['None', 'None']
		const pts = item.points
		const head = lineEnd(end, pts[pts.length - 1], pts[pts.length - 2] ?? pts[0], item.width)
		const tail = lineEnd(start, pts[0], pts[1] ?? pts[0], item.width)
		const line = pts.map((p, i) => `${num(p.x)} ${num(p.y)} ${i ? 'l' : 'm'}`).join(' ')
		const ops = `q ${state(false)}${strokeColor(item.stroke)} ${fillColor(item.stroke)} ${num(item.width)} w ${edges(item.square)}${dash(item.dash)}${line} S [] 0 d ${item.square ? edges(false) : ''}${tail.ops} ${head.ops} Q`
		return { ops, bounds: around([...pts, ...head.points, ...tail.points], Math.max(item.width + 1, reach(item.width, item.square))), states, fonts, images }
	}

	if (item.kind === 'text') {
		const pad = 2
		const size = item.fontSize
		const background = ([l, b, r, t]: UserRect) => (item.fill ? `${fillColor(item.fill)} ${num(l)} ${num(b)} ${num(r - l)} ${num(t - b)} re f ` : '')
		const words = wordsIn(ctx.font, item.text)
		if (!canShow(ctx.font, words)) {
			// (The font can't measure letters it lacks: an em a letter is room enough for the picture's lines.)
			const typed = item.text.split(/\r?\n/)
			const rect = item.unwrapped ? grownTo(item.rect, Math.max(...typed.map((line) => [...line].length)) * size, typed.length * size * 1.2) : item.rect
			const [l, bottom, r, t] = rect
			const maxHeight = item.unwrapped ? undefined : Math.max(t - bottom, tallestPicture(item, r - l))
			const picture = await ctx.picture({ ...item, rect }, maxHeight)
			if (picture) {
				images.Txt = picture
				ctx.onText(item.id, 'pictured')
				const pixel = (r - l) / picture.width
				const height = picture.height * pixel
				// (Pictures are whole pixels: one a part of a pixel taller holds no more lines.)
				const held = maxHeight !== undefined && height > t - bottom + pixel ? tallerFor(item, rect, Math.min(height, maxHeight)) : rect
				const [, b, , top] = held
				return { ops: `q ${state(false)}${background(held)}${num(r - l)} 0 0 ${num(top - b)} ${num(l)} ${num(b)} cm /Txt Do Q`, bounds: held, states, fonts, images }
			}
			ctx.onText(item.id, 'unshowable')
			return { ops: `q ${state(false)}${background(rect)}Q`, bounds: rect, states, fonts, images }
		}
		fonts.F0 = ctx.font
		const font = ctx.font
		const [l, b, r, t] = item.rect
		const lines = item.unwrapped ? words.split('\n') : wrapText(words.trimEnd(), font, size, r - l - pad * 2)
		const height = font.heightAtSize(size) + (lines.length - 1) * size * 1.2
		let rect = item.rect
		if (item.unwrapped) rect = grownTo(rect, Math.max(...lines.map((line) => font.widthOfTextAtSize(line, size))) + pad * 2, height + pad * 2)
		// (One as tall as its lines keeps its place, however little room is left around them.)
		else if (height > t - b) rect = tallerFor(item, rect, height + pad * 2)
		return { ops: `q ${state(false)}${background(rect)}${textOps(font, 'F0', lines, size, item.color, rect, item.align ?? 'left', pad)} Q`, bounds: rect, states, fonts, images }
	}

	if (item.kind === 'comment') {
		// A note icon: a folded square in the comment's colour, 18 points, its top left at the point.
		const { x, y } = item.at
		const color = item.color ?? '#ffd400'
		const ops = `q ${fillColor(color)} 0.3 0.3 0.3 RG 0.6 w ${num(x)} ${num(y - 18)} m ${num(x + 13)} ${num(y - 18)} l ${num(x + 18)} ${num(y - 13)} l ${num(x + 18)} ${num(y)} l ${num(x)} ${num(y)} l h B ${num(x + 3)} ${num(y - 5)} m ${num(x + 15)} ${num(y - 5)} l ${num(x + 3)} ${num(y - 9)} m ${num(x + 15)} ${num(y - 9)} l ${num(x + 3)} ${num(y - 13)} m ${num(x + 11)} ${num(y - 13)} l S Q`
		return { ops, bounds: [x, y - 18, x + 18, y], states, fonts, images }
	}

	if (item.kind === 'image') {
		images.Img = await ctx.images(item.bytes)
		// (A PDF doesn't read how a picture says it's turned, as the view does.)
		const upright = uprightMatrix(item.bytes)
		const [l, b, r, t] = item.rect
		return { ops: `q ${state(false)}${num(r - l)} 0 0 ${num(t - b)} ${num(l)} ${num(b)} cm ${upright ? `${upright.map(num).join(' ')} cm ` : ''}/Img Do Q`, bounds: item.rect, states, fonts, images }
	}

	if (item.kind === 'piece') {
		const drawn = ctx.piece(item)
		if (!drawn) return undefined
		states.GS0 = { opacity, multiply: false, blend: drawn.blend }
		states.GS1 = { opacity, multiply: false }
		images.Part = { ref: drawn.part }
		return { ops: drawn.ops, bounds: drawn.bounds, states, fonts, images }
	}

	if (item.kind === 'cover') {
		const [l, b, r, t] = item.rect
		return { ops: `q ${fillColor(item.color)} ${num(l)} ${num(b)} ${num(r - l)} ${num(t - b)} re f Q`, bounds: item.rect, states, fonts, images }
	}
	return undefined
}

/*
	──────────────────────────────
	         Writing them
	──────────────────────────────
*/

/** The resource dictionary an appearance names, registered in the document. */
function resourcesFor(doc: PDFDocument, appearance: Appearance, prefix: string): { dict: PDFDict; rename: (ops: string) => string } {
	const ext: Record<string, PDFDict> = {}
	const fonts: Record<string, PDFRef> = {}
	const xobjects: Record<string, PDFRef> = {}
	const names = new Map<string, string>()
	for (const [name, s] of Object.entries(appearance.states)) {
		names.set(name, `${prefix}${name}`)
		ext[`${prefix}${name}`] = dictOf(doc, { Type: 'ExtGState', CA: s.opacity, ca: s.opacity, ...(s.multiply ? { BM: 'Multiply' } : s.blend ? { BM: s.blend } : {}) })
	}
	for (const [name, font] of Object.entries(appearance.fonts)) (names.set(name, `${prefix}${name}`), (fonts[`${prefix}${name}`] = font.ref))
	for (const [name, image] of Object.entries(appearance.images)) (names.set(name, `${prefix}${name}`), (xobjects[`${prefix}${name}`] = image.ref))
	const dict = dictOf(doc, { ExtGState: ext, Font: fonts, XObject: xobjects })
	const rename = (ops: string) => ops.replace(/\/(GS\d+|F0|Txt|Img|Part)\b/g, (whole, name: string) => (names.has(name) ? `/${names.get(name)}` : whole))
	return { dict, rename }
}

/** Whether a page's content stream is one that draws a moved part (each item drawn into a page has its own), by the name `resourcesFor` gives its form. */
export const drawsPart = (content: Uint8Array): boolean => /\/Ox\d+_Part Do\b/.test(latin1(content))

/** Hands out resource-name prefixes (`Ox0_`, `Ox1_`…) that no name in the page's resources starts with. */
function freePrefixes(page: PDFPage): () => string {
	const taken = new Set<string>()
	for (const [, group] of page.node.Resources()?.entries() ?? []) {
		const dict = page.doc.context.lookup(group)
		if (dict instanceof PDFDict) for (const key of dict.keys()) taken.add(key.decodeText())
	}
	let next = 0
	return () => {
		while ([...taken].some((name) => name.startsWith(`Ox${next}_`))) next++
		return `Ox${next++}_`
	}
}

/** Merges a resource dictionary's groups into a page's resources. */
function addToPageResources(page: PDFPage, extra: PDFDict) {
	const resources = page.node.Resources() ?? dictOf(page.doc, {})
	page.node.set(PDFName.of('Resources'), resources)
	for (const [group, entries] of extra.entries()) {
		if (!(entries instanceof PDFDict)) continue
		let target = resources.lookupMaybe(group, PDFDict)
		if (!target) {
			target = dictOf(page.doc, {})
			resources.set(group, target)
		}
		for (const [key, value] of entries.entries()) target.set(key, value)
	}
}

/** The PDF name of a markup style. */
const markupSubtype: Record<TextMarkStyle, string> = { highlight: 'Highlight', underline: 'Underline', strike: 'StrikeOut', squiggly: 'Squiggly' }

/** A PDF date string for an ISO time (`D:YYYYMMDDHHmmSS`), or now. */
export function pdfDate(iso?: string): string {
	const date = iso ? new Date(iso) : new Date()
	const valid = Number.isNaN(date.getTime()) ? new Date() : date
	const pad = (n: number) => String(n).padStart(2, '0')
	return `D:${valid.getUTCFullYear()}${pad(valid.getUTCMonth() + 1)}${pad(valid.getUTCDate())}${pad(valid.getUTCHours())}${pad(valid.getUTCMinutes())}${pad(valid.getUTCSeconds())}Z`
}

/** A dictionary from a literal (pdf-lib's `obj` types nested literals poorly, so it is cast once here). */
const dictOf = (doc: PDFDocument, literal: Record<string, unknown>) => doc.context.obj(literal as never) as unknown as PDFDict

/** Adds an annotation dictionary to a page, returning its reference. */
function addAnnotation(page: PDFPage, dict: PDFDict): PDFRef {
	const ref = page.doc.context.register(dict)
	let annots = page.node.Annots()
	if (!annots) {
		annots = page.doc.context.obj([]) as PDFArray
		page.node.set(PDFName.of('Annots'), annots)
	}
	annots.push(ref)
	return ref
}

/**
 * The name the copy's form fonts (`/AcroForm /DR /Font`, where a viewer looks up a `/DA` font) give the font text
 * boxes are drawn in: added once, under a name no other font there has (an earlier export's is never taken over).
 *
 * → GOTCHA: through the catalog, never `doc.getForm()`: pdf-lib's form strips a PDF's XFA data on first use.
 */
function formFontName(doc: PDFDocument, font: PDFFont): string {
	const child = (parent: PDFDict, key: string) => {
		const found = parent.lookupMaybe(PDFName.of(key), PDFDict)
		if (found) return found
		const made = doc.context.obj({}) as PDFDict
		parent.set(PDFName.of(key), made)
		return made
	}
	const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict) ?? doc.context.obj({ Fields: [] })
	doc.catalog.set(PDFName.of('AcroForm'), form)
	const fonts = child(child(form, 'DR'), 'Font')
	for (const [key, value] of fonts.entries()) if (value === font.ref) return key.decodeText()
	let name = 'OxF0'
	for (let n = 2; fonts.has(PDFName.of(name)); n++) name = `OxF0_${n}`
	fonts.set(PDFName.of(name), font.ref)
	return name
}

/**
 * The annotation dictionary (without `/AP`) an item becomes in editable mode.
 *
 * → KEY: a text box is a FreeText whose `/DA` names the font its appearance draws with (`textFont`), at its size
 *   and colour, so a viewer that sets it again from `/DA` sets it as drawn. One drawn as a picture (a script the
 *   font lacks), or not drawn at all, is a Stamp: no font in the copy could set its words, so no `/DA` could be
 *   true; its words stay in `/Contents`.
 * @param bounds - the box its appearance paints, which becomes `/Rect`
 * @param textFont - a text box drawn in the copy's font: that font's name in the form's fonts (`formFontName`);
 *   null when it isn't drawn as text
 */
function annotationDict(doc: PDFDocument, item: ExportItem, bounds: UserRect, page: PDFPage, author: string | undefined, textFont: string | null): PDFDict | undefined {
	const common: Record<string, unknown> = { Type: 'Annot', Rect: bounds, P: page.ref, NM: PDFHexString.fromText(item.id), M: PDFString.of(pdfDate()), F: 4 }
	if (author) common.T = PDFHexString.fromText(author)
	const opacity = 'opacity' in item && item.opacity !== undefined && item.opacity < 1 ? { CA: item.opacity } : {}
	const border = (width: number, dash?: number[]) => ({ BS: { W: width, S: dash?.length ? 'D' : 'S', ...(dash?.length ? { D: dash } : {}) } })
	if (item.kind === 'markup') {
		const quads = item.quads.flatMap(([l, b, r, t]) => [l, t, r, t, l, b, r, b])
		return dictOf(doc, { ...common, ...opacity, Subtype: markupSubtype[item.style], C: rgbOf(item.color), QuadPoints: quads, ...(item.contents ? { Contents: PDFHexString.fromText(item.contents) } : {}) })
	}
	if (item.kind === 'ink') {
		return dictOf(doc, { ...common, ...opacity, Subtype: 'Ink', C: rgbOf(item.color), InkList: item.centre.map((line) => line.flatMap((p) => [p.x, p.y])), ...border(item.width) })
	}
	if (item.kind === 'shape') {
		const straight = !item.angle || item.angle % 360 === 0
		const colours = { ...(item.stroke ? { C: rgbOf(item.stroke) } : { C: [] }), ...(item.fill ? { IC: rgbOf(item.fill) } : {}) }
		if (straight && (item.shape === 'rectangle' || item.shape === 'ellipse')) {
			const pad = item.width / 2
			const [l, b, r, t] = item.rect
			return dictOf(doc, { ...common, ...opacity, ...colours, ...border(item.width, item.dash), Subtype: item.shape === 'rectangle' ? 'Square' : 'Circle', Rect: [l - pad, b - pad, r + pad, t + pad] })
		}
		// (A reader drawing it again from its points: an arc is a polyline, never filled.)
		if (item.shape === 'curve' && !item.curve?.closed) {
			return dictOf(doc, { ...common, ...opacity, C: item.stroke ? rgbOf(item.stroke) : [], ...border(item.width, item.dash), Subtype: 'PolyLine', Vertices: (item.points ?? []).flatMap((p) => [p.x, p.y]) })
		}
		const [l, b, r, t] = item.rect
		const corners = item.shape === 'polygon' || item.shape === 'curve' ? (item.points ?? []) : item.shape === 'diamond' ? turned(item.rect, item.angle, [{ x: (l + r) / 2, y: b }, { x: r, y: (b + t) / 2 }, { x: (l + r) / 2, y: t }, { x: l, y: (b + t) / 2 }]) : item.shape === 'ellipse' ? ellipse(item.rect, item.angle).points : turned(item.rect, item.angle)
		return dictOf(doc, { ...common, ...opacity, ...colours, ...border(item.width, item.dash), Subtype: 'Polygon', Vertices: corners.flatMap((p) => [p.x, p.y]) })
	}
	if (item.kind === 'line') {
		const ends = item.ends ?? ['None', 'None']
		const base = { ...common, ...opacity, C: rgbOf(item.stroke), IC: rgbOf(item.stroke), ...border(item.width, item.dash), LE: ends }
		if (item.points.length === 2) {
			const [a, b] = item.points
			return dictOf(doc, { ...base, Subtype: 'Line', L: [a.x, a.y, b.x, b.y] })
		}
		return dictOf(doc, { ...base, Subtype: 'PolyLine', Vertices: item.points.flatMap((p) => [p.x, p.y]) })
	}
	if (item.kind === 'text') {
		if (!textFont) return dictOf(doc, { ...common, ...opacity, Subtype: 'Stamp', Contents: PDFHexString.fromText(item.text) })
		const [r, g, b] = rgbOf(item.color)
		return dictOf(doc, {
			...common,
			...opacity,
			Subtype: 'FreeText',
			Contents: PDFHexString.fromText(item.text),
			DA: PDFString.of(`/${textFont} ${num(item.fontSize)} Tf ${num(r)} ${num(g)} ${num(b)} rg`),
			Q: item.align === 'center' ? 1 : item.align === 'right' ? 2 : 0,
			...(item.fill ? { IC: rgbOf(item.fill) } : {}),
			BS: { W: 0 }
		})
	}
	return undefined
}

/**
 * Writes a comment as a `/Text` annotation with its `/Popup`, each reply as a `/Text` replying to it
 * (`/IRT`), and a resolved thread as a review state reply (`/StateModel /Review /State /Completed`).
 */
function writeComment(doc: PDFDocument, page: PDFPage, item: ExportItem & { kind: 'comment' }, appearance: PDFRef, author: string | undefined) {
	const { x, y } = item.at
	const rect = [x, y - 18, x + 18, y]
	const name = (who?: string) => (who ?? author ? { T: PDFHexString.fromText((who ?? author)!) } : {})
	const note = (text: string, time: string, who: string | undefined, extra: Record<string, unknown>) =>
		dictOf(doc, { Type: 'Annot', Subtype: 'Text', Rect: rect, P: page.ref, Contents: PDFHexString.fromText(text), M: PDFString.of(pdfDate(time)), Name: 'Comment', Open: false, F: 4, C: rgbOf(item.color ?? '#ffd400'), ...name(who), ...extra })
	const main = note(item.text, item.time, item.author, { NM: PDFHexString.fromText(item.id), AP: { N: appearance } })
	const mainRef = addAnnotation(page, main)
	const popup = addAnnotation(page, dictOf(doc, { Type: 'Annot', Subtype: 'Popup', Rect: [x + 20, y - 120, x + 220, y], Parent: mainRef, Open: false, P: page.ref }))
	main.set(PDFName.of('Popup'), popup)
	// Replies have no icon of their own (F 32: NoView would hide them from lists): they share the rect.
	for (const reply of item.replies ?? []) addAnnotation(page, note(reply.text, reply.time, reply.author, { IRT: mainRef, RT: 'R', AP: { N: appearance } }))
	if (item.resolved) addAnnotation(page, note('Resolved', item.time, undefined, { IRT: mainRef, StateModel: 'Review', State: 'Completed', AP: { N: appearance } }))
}

/**
 * Sets a field's value through pdf-lib's form API; false when the field isn't there or won't take it.
 *
 * → GOTCHA: field kinds are told apart with `instanceof`, never `constructor.name`: the release build is minified,
 *   and its classes are named `lU` and the like, so a name check matched nothing and no value was written.
 */
function setField(doc: PDFDocument, name: string, value: string | boolean | string[]): boolean {
	const field = doc.getForm().getFieldMaybe(name)
	if (!field) return false
	try {
		if (field instanceof PDFTextField) field.setText(Array.isArray(value) ? value.join(', ') : String(value))
		else if (field instanceof PDFCheckBox) return setCheckBox(field, value)
		else if (field instanceof PDFDropdown || field instanceof PDFOptionList) return setChoice(doc, field, Array.isArray(value) ? value : [String(value)])
		else if (field instanceof PDFRadioGroup) {
			const option = radioOption(field, String(value))
			if (option === null) return false
			field.select(option)
		} else return false
		return true
	} catch {
		// An option that isn't in the field: the value is reported as not written, never guessed.
		return false
	}
}

/**
 * Sets a check box field to a kept value: its state name (`values.ts` keeps the ticked box's own on state, or
 * `Off`), or a boolean kept before on states were (`true` is the field's first on state, as it always was).
 *
 * → GOTCHA: pdf-lib's `check()` and `acroField.setValue` only know the FIRST widget's on state, so boxes of one
 *   field that differ in their on state (`/1` Yes, `/2` No) are set here: `/V`, and each widget's `/AS`.
 * @returns false when the value is none of the field's states (reported, never guessed)
 */
function setCheckBox(box: PDFCheckBox, value: string | boolean | string[]): boolean {
	if (value === true || value === 'true') box.check()
	else if (value === false || value === 'false' || value === 'Off') box.uncheck()
	else {
		const widgets = box.acroField.getWidgets()
		const state = widgets.map((widget) => widget.getOnValue()).find((on) => on?.decodeText() === value)
		if (!state) return false
		box.doc.getForm().markFieldAsDirty(box.ref)
		box.acroField.dict.set(PDFName.of('V'), state)
		// (pdf-lib's names are interned: one `PDFName` per name.)
		for (const widget of widgets) widget.setAppearanceState(widget.getOnValue() === state ? state : PDFName.of('Off'))
	}
	return true
}

/**
 * Selects a choice's kept options. PDF.js keeps a choice's EXPORT values; pdf-lib selects by the DISPLAY text,
 * and writes that text as the value. So each kept value is matched to an option by its export value (then by its
 * text, for an option that has no pair), selected by its text so the appearance shows the text, and the export
 * values are written as the field's value after the appearance is drawn.
 * @param wanted - the kept value(s): one for a drop-down or a list allowing one
 * @returns false when an option isn't in a field that can't take a typed one (reported, never guessed)
 */
function setChoice(doc: PDFDocument, field: PDFDropdown | PDFOptionList, wanted: string[]): boolean {
	const options = field.acroField.getOptions().map(({ value, display }) => ({ value: value.decodeText(), display: (display ?? value).decodeText() }))
	const chosen = wanted.map((v) => options.find((o) => o.value === v) ?? options.find((o) => o.display === v))
	// pdf-lib would add an unknown option; a value the field doesn't offer is reported instead.
	const editable = field instanceof PDFDropdown && field.isEditable()
	if (!editable && chosen.some((o) => !o)) return false
	const shown = chosen.map((o, i) => o?.display ?? wanted[i])
	field.select(shown.length === 1 ? shown[0] : shown)
	const exported = chosen.map((o, i) => o?.value ?? wanted[i])
	if (exported.every((v, i) => v === shown[i])) return true
	field.updateAppearances(doc.getForm().getDefaultFont())
	field.acroField.dict.set(PDFName.of('V'), exported.length === 1 ? PDFHexString.fromText(exported[0]) : doc.context.obj(exported.map((v) => PDFHexString.fromText(v))))
	return true
}

/**
 * The option a radio value names. PDF.js (the form filled in the view) names a radio button by its "on" state,
 * which is the option itself unless the group lists its options in `/Opt`: then the states are `0`, `1`, … and
 * the option is the one at that state's place.
 *
 * → GOTCHA: the state is tried FIRST. pdf-lib lists every group it makes in `/Opt`, so a 1–5 rating has options
 *   `1`…`5` and states `0`…`4`: read as an option name, the state `2` (option "3") picked the button "2".
 * @returns null when the value names neither a state nor an option
 */
function radioOption(group: PDFRadioGroup, value: string): string | null {
	const options = group.getOptions()
	const index = group.acroField.getOnValues().findIndex((state) => state.decodeText() === value)
	if (index >= 0) return options[index] ?? null
	return options.includes(value) ? value : null
}

/** Appends bookmarks to the outline: at its top level, or under a "Bookmarks" entry when it had one. */
function writeBookmarks(doc: PDFDocument, bookmarks: (ExportItem & { kind: 'bookmark' })[]) {
	if (!bookmarks.length) return
	const pages = doc.getPages()
	const sorted = [...bookmarks].sort((a, b) => (a.order ?? a.page) - (b.order ?? b.page) || a.page - b.page)
	const items: OutlineToWrite[] = sorted.map((b) => ({ title: b.name, page: b.page - 1, view: [PDFName.of('XYZ'), PDFNumber.of(pages[b.page - 1].getCropBox().x), PDFNumber.of(b.y), PDFNumber.of(0)], children: [] }))
	const existing = remapOutline(readOutline(doc), (index) => index)
	writeOutline(doc, existing.length ? [...existing, { title: 'Bookmarks', page: items[0].page, view: items[0].view, children: items, open: true }] : items)
}

/**
 * Loads fontkit and embeds a font as a subset, or Helvetica without one.
 *
 * @param font - a TrueType/OpenType file (Liberation Sans, from Obsidian's PDF.js)
 */
export async function loadFont(doc: PDFDocument, font: Uint8Array | undefined): Promise<PDFFont> {
	if (!font) return doc.embedFont(StandardFonts.Helvetica)
	// fontkit (376 KB minified) is evaluated only when a font is given.
	const { default: fontkit } = await import('@cantoo/fontkit')
	doc.registerFontkit(fontkit)
	return doc.embedFont(font, { subset: true })
}

/**
 * Writes annotations into a copy of a PDF.
 *
 * @param bytes - the original; never changed
 * @param items - the annotations, resolved (`ExportItem`)
 * @example const { bytes: copy } = await exportAnnotations(bytes, items, { mode: 'editable', outside: 'grow', font })
 */
export async function exportAnnotations(bytes: Uint8Array, items: ExportItem[], options: ExportOptions): Promise<ExportResult> {
	const { doc, encryption } = await openForWrite(bytes, options.password)
	requirePasswordChoice(encryption, options)
	const pages = doc.getPages()
	const font = await loadFont(doc, options.font)
	const result: Omit<ExportResult, 'bytes'> = { grown: {}, leftOut: [], unreadable: [], stayed: [], pictured: [], unshowable: [] }
	const imageCache = new Map<Uint8Array, PDFImage>()
	const ctx: DrawContext = {
		font,
		images: async (data) => {
			let image = imageCache.get(data)
			if (!image) {
				image = data[0] === 0x89 ? await doc.embedPng(data) : await doc.embedJpg(pictureOnly(data))
				imageCache.set(data, image)
			}
			return image
		},
		picture: async (item, maxHeight) => {
			const [l, b, r, t] = item.rect
			const png = await options.pictureText?.({ text: item.text, fontSize: item.fontSize, color: item.color, align: item.align, width: r - l, height: t - b, maxHeight })
			return png ? doc.embedPng(png) : undefined
		},
		piece: pieceDrawer(doc, pages),
		onText: (id, how) => (how === 'pictured' ? result.pictured : result.unshowable).push(id)
	}

	// Appearances first: their bounds decide growing and leaving out.
	const drawn: { item: ExportItem & { page: PageNumber }; appearance: Appearance }[] = []
	for (const item of items) {
		if (item.kind === 'field' || item.kind === 'bookmark') continue
		if (!pages[item.page - 1]) {
			result.leftOut.push(item.id)
			continue
		}
		const appearance = await appearanceOf(item, ctx)
		if (appearance) drawn.push({ item, appearance })
		else if (item.kind === 'piece') result.unreadable.push(item.id)
	}

	// Writing beside pages: grow them, or leave such items out.
	const needed = new Map<number, UserRect>()
	const placed = drawn.filter(({ item, appearance }) => {
		const page = pages[item.page - 1]
		const { x, y, width, height } = page.getCropBox()
		const crop: UserRect = [x, y, x + width, y + height]
		const inside = appearance.bounds[0] >= crop[0] && appearance.bounds[1] >= crop[1] && appearance.bounds[2] <= crop[2] && appearance.bounds[3] <= crop[3]
		if (inside) return true
		if (options.outside === 'grow') {
			needed.set(item.page, union(needed.get(item.page) ?? crop, appearance.bounds))
			return true
		}
		// (A moved part left out leaves its original as it was, below: it can't be nowhere.)
		const touches = appearance.bounds[2] > crop[0] && appearance.bounds[0] < crop[2] && appearance.bounds[3] > crop[1] && appearance.bounds[1] < crop[3]
		if (!touches) result.leftOut.push(item.id)
		return touches
	})
	// Covers go on the page itself, under everything drawn on it: a box written on a cleared area is over it, and a part
	// moved there too. The original of a part that isn't written stays uncovered.
	const missing = new Set([...result.leftOut, ...result.unreadable])
	const covers = placed.filter(({ item }) => item.kind === 'cover' && !(item.of && missing.has(item.of)))
	const kept = [...covers, ...placed.filter(({ item }) => item.kind !== 'cover')]
	for (const [number, box] of needed) {
		const page = pages[number - 1]
		const margin = 4
		const grown: UserRect = [box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin]
		const media = page.getMediaBox()
		const full = union(grown, [media.x, media.y, media.x + media.width, media.y + media.height])
		page.setMediaBox(full[0], full[1], full[2] - full[0], full[3] - full[1])
		page.setCropBox(grown[0], grown[1], grown[2] - grown[0], grown[3] - grown[1])
		result.grown[number] = grown
	}

	// The PDF's own annotations on moved parts go with them (before ours are added: those are placed already).
	const parts = kept.flatMap(({ item }) => (item.kind === 'piece' ? [item] : []))
	const moved = new Set(covers.flatMap(({ item }) => (item.kind === 'cover' && item.of ? [item.of] : [])))
	result.stayed = moveAnnotations(doc, pages, parts, moved)

	// Each item: an annotation with its appearance, or drawn into the page.
	const prefixes = new Map<PDFPage, () => string>()
	kept.forEach(({ item, appearance }) => {
		const page = pages[item.page - 1]
		const flatten = options.mode === 'flatten' || item.kind === 'image' || item.kind === 'cover' || item.kind === 'piece'
		// Flattened items name their resources in the page's own: never a name the page already uses
		// (an earlier export's would be overwritten, changing how its drawing looks).
		if (!prefixes.has(page)) prefixes.set(page, freePrefixes(page))
		const { dict: resources, rename } = resourcesFor(doc, appearance, flatten ? prefixes.get(page)!() : 'Ox')
		if (flatten) {
			// The page's own content may leave its graphics state changed: wrap it before drawing after it.
			wrapPageContent(page)
			addToPageResources(page, resources)
			page.node.addContentStream(doc.context.register(doc.context.flateStream(rename(appearance.ops))))
			if (item.kind === 'comment') drawCommentText(page, item, font, ctx)
			return
		}
		const stream = doc.context.register(doc.context.flateStream(rename(appearance.ops), { Type: 'XObject', Subtype: 'Form', BBox: appearance.bounds, Resources: resources }))
		if (item.kind === 'comment') return writeComment(doc, page, item, stream, options.author)
		// (A text box drawn as text draws with the copy’s one font, as `F0`: `appearanceOf`.)
		const textFont = item.kind === 'text' && appearance.fonts.F0 ? formFontName(doc, font) : null
		const dict = annotationDict(doc, item, appearance.bounds, page, options.author, textFont)
		if (!dict) return
		dict.set(PDFName.of('Rect'), doc.context.obj(appearance.bounds))
		dict.set(PDFName.of('AP'), dictOf(doc, { N: stream }))
		addAnnotation(page, dict)
	})

	// Bookmarks become outline entries; field values go into the form.
	writeBookmarks(doc, items.filter((i): i is ExportItem & { kind: 'bookmark' } => i.kind === 'bookmark' && !!pages[i.page - 1]))
	const fields = items.filter((i): i is ExportItem & { kind: 'field' } => i.kind === 'field')
	for (const field of fields) if (!setField(doc, field.name, field.value)) result.leftOut.push(field.id)
	if (fields.length) {
		const form = doc.getForm()
		form.updateFieldAppearances()
		if (options.mode === 'flatten') form.flatten()
	}

	return { bytes: await applyPasswordChoice(bytes, await doc.save(), encryption, options), ...result }
}

/** The size of a flattened comment's words. */
export const commentSize = 8

/** A flattened comment's words, in lines, and the box beside its icon they go in; `isWhole` when the font has all their letters. */
export function commentWords(item: ExportItem & { kind: 'comment' }, font: PDFFont): { lines: string[]; box: UserRect; isWhole: boolean } {
	const thread = wordsIn(font, [item.text, ...(item.replies ?? []).map((r) => `> ${r.text}`)].join('\n'))
	const isWhole = canShow(font, thread)
	const lines = wrapText(isWhole ? thread : thread.replace(/[^\x20-\x7e\n]/g, '?'), font, commentSize, 170)
	const { x, y } = item.at
	return { lines, box: [x + 22, y - 6 - lines.length * commentSize * 1.2, x + 202, y], isWhole }
}

/** A flattened comment's words, in a small box beside its icon. */
function drawCommentText(page: PDFPage, item: ExportItem & { kind: 'comment' }, font: PDFFont, ctx: DrawContext) {
	const size = commentSize
	const { lines, box, isWhole } = commentWords(item, font)
	if (!isWhole) ctx.onText(item.id, 'unshowable')
	page.drawRectangle({ x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], color: rgb(1, 0.98, 0.85), borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 })
	lines.forEach((line, i) => page.drawText(line, { x: item.at.x + 26, y: item.at.y - 3 - (i + 1) * size * 1.2 + 2, size, font }))
}
