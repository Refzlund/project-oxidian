/*
	──────────────────────────────
	   Finding images and their captions in a note's text
	──────────────────────────────
	Pure: works on lines of text (`LineSource`, from `marks.ts`) and a lookup of each mark's style, so it runs
	in tests and on CodeMirror's text alike.

	→ An image is an embed of an image file (`![[cell.png]]`, `![[cell.png|300]]`) or a Markdown image
	  (`![alt](cell.png)`, `![](https://…)`). Its mark, when it has one, wraps exactly its source:
	  `<o-4>![[cell.png]]</o-4>`.
	→ Its caption is the line right below it when that line holds nothing but a mark whose rule is `caption`.
	→ A `{{reference}}` that shows a picture (`{{Picture|200|circle}}`) is one too, but its text doesn't say
	  so: what it shows depends on the property's value. So it counts only when it was clicked (the editor
	  saw a picture there) or when its mark already has an image look (it was styled as one).
*/
import type { TextStyle } from '../formatting/extended'
import { findMarkSpans, lineKinds, type LineKind, type LineSource, type MarkSpan } from '../formatting/marks'
import { styleOption } from '../image-properties/parse'
import type { ImageLook, ImageShape } from './image-look'

/** Where an image's source is in a line (offsets within the line's text). */
export interface FoundImage {
	from: number
	to: number
}

const imageExtension = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i
const embedPattern = /!\[\[([^\[\]|#^]+)(?:[#^][^\[\]|]*)?(?:\|[^\[\]]*)?\]\]/g
const markdownImagePattern = /!\[[^\[\]]*\]\(\s*(?:<[^<>]*>|[^\s()]*)(?:\s+"[^"]*")?\s*\)/g
const referencePattern = /\{\{(?!\{)([^{}\n]+)\}\}/g

/** Stretches of inline code (`` `…` ``) and comments on one line (`%%…%%`), where nothing is an image. */
function codeStretches(text: string): [number, number][] {
	const stretches: [number, number][] = []
	for (const m of text.matchAll(/(`+)[^`]*?\1|%%.*?%%/g)) stretches.push([m.index, m.index + m[0].length])
	return stretches
}

/**
 * The images in one line, in order: embeds of image files and Markdown images (any address; an image
 * that turns out not to load is still one). Not inside inline code, and not escaped (`\![[…]]`).
 */
export function findImages(text: string): FoundImage[] {
	if (!text.includes('![')) return []
	const code = codeStretches(text)
	const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b)
	const found: FoundImage[] = []
	for (const m of text.matchAll(embedPattern)) {
		if (imageExtension.test(m[1].trim())) found.push({ from: m.index, to: m.index + m[0].length })
	}
	for (const m of text.matchAll(markdownImagePattern)) found.push({ from: m.index, to: m.index + m[0].length })
	return found
		.filter((image) => !inCode(image.from) && text[image.from - 1] !== '\\')
		.sort((a, b) => a.from - b.from)
}

/** The `{{…}}` references in one line, whatever they show: not inside inline code, and not escaped (`\{{…}}`). */
export function findReferences(text: string): FoundImage[] {
	if (!text.includes('{{')) return []
	const code = codeStretches(text)
	const found: FoundImage[] = []
	for (const m of text.matchAll(referencePattern)) {
		if (text[m.index - 1] === '\\' || code.some(([a, b]) => m.index >= a && m.index < b)) continue
		found.push({ from: m.index, to: m.index + m[0].length })
	}
	return found
}

/** A mark found in a line, in document positions. */
export interface PlacedMark {
	id: number
	/** The opening tag's start. */
	from: number
	/** The opening tag's end. */
	openTo: number
	/** The closing tag's start. */
	closeFrom: number
	/** The closing tag's end. */
	to: number
	style: TextStyle
}

/** An image the image bar can work on, in document positions. */
export interface ImageTarget {
	/** The image's source (`![[cell.png]]`). */
	from: number
	to: number
	/**
	 * The mark wrapping exactly its source, when it has one (even one with no image rule: an edit then gives
	 * that mark a new number rather than wrapping a second mark around it).
	 */
	mark: PlacedMark | null
	/** Its look (empty: as Obsidian shows it). */
	look: ImageLook
	/** Its caption line, when it has one. */
	caption: PlacedMark | null
	/** The number of the line the image is on (1-based). */
	line: number
	/**
	 * For a picture shown by a `{{reference}}`: its text between the braces, and the shape its own options give
	 * it (`{{Picture|circle}}`), which the bar changes there rather than in the mark. Null for an image.
	 */
	reference: { raw: string; shape: ImageShape | undefined } | null
}

const placed = (span: MarkSpan, offset: number): PlacedMark => ({
	id: span.id,
	from: span.from + offset,
	openTo: span.openTo + offset,
	closeFrom: span.closeFrom + offset,
	to: span.to + offset,
	style: span.style
})

/** A note's lines, as the functions below read them. */
export interface NoteLines {
	source: LineSource
	/** Each mark's style (missing: a mark without a rule). */
	styleOf: (id: number) => TextStyle | undefined
	/**
	 * Each line's kind (`lineKinds`, 1-based): only `text` lines hold images and captions, so `![[a.png]]`
	 * in a code block, maths, frontmatter or a comment is left alone.
	 */
	kinds: readonly LineKind[]
}

/** The note's lines with their kinds worked out once. */
export function noteLines(source: LineSource, styleOf: (id: number) => TextStyle | undefined): NoteLines {
	return { source, styleOf, kinds: lineKinds(source) }
}

const isText = (note: NoteLines, n: number) => n >= 1 && n <= note.source.lines && (note.kinds[n] ?? 'text') === 'text'

/** Marks on a line, not counting tags inside inline code. */
function marksOn(text: string, styleOf: (id: number) => TextStyle | undefined): MarkSpan[] {
	const code = codeStretches(text)
	return findMarkSpans(text, styleOf, (i) => code.some(([a, b]) => i >= a && i < b))
}

/**
 * What goes before a line's text (quote marks, a list's marker, indentation), so a caption's line can be
 * written in the same block. A list's marker becomes spaces, continuing the item.
 */
export function linePrefix(text: string): string {
	const m = /^(\s*(?:>\s*)*)((?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?/.exec(text)!
	return m[1] + ' '.repeat(m[2]?.length ?? 0)
}

/** Whether a line is a table row (a caption can't go under an image in a table). */
export const isTableRow = (text: string) => /^\s*(?:>\s*)*\|/.test(text)

/**
 * The caption on line `n`: the line holds nothing but one mark (after its quote marks or indentation)
 * whose style is a caption. Null otherwise.
 */
export function captionOn(note: NoteLines, n: number): PlacedMark | null {
	if (!isText(note, n)) return null
	const { text, from } = note.source.line(n)
	const start = /^\s*(?:>\s*)*/.exec(text)![0].length
	const end = text.trimEnd().length
	const outer = marksOn(text, note.styleOf).find((s) => s.from === start && s.to === end)
	return outer?.style.caption ? placed(outer, from) : null
}

/**
 * The images on line `n`, each with its mark, look and caption.
 * @param clicked - where a clicked picture's source (or its mark) starts: a reference there is a picture
 */
export function imagesOn(note: NoteLines, n: number, clicked?: number): ImageTarget[] {
	if (!isText(note, n)) return []
	const { text, from } = note.source.line(n)
	const embeds = findImages(text)
	const references = findReferences(text)
	if (!embeds.length && !references.length) return []
	const marks = marksOn(text, note.styleOf)
	const markOf = (image: FoundImage) => marks.find((m) => m.openTo === image.from && m.closeFrom === image.to)
	const pictures = references.filter((reference) => {
		const mark = markOf(reference)
		return !!mark?.style.image || (clicked !== undefined && (reference.from + from === clicked || (mark && mark.from + from === clicked)))
	})
	const images = [...embeds.map((image) => ({ ...image, isReference: false })), ...pictures.map((image) => ({ ...image, isReference: true }))].sort(
		(a, b) => a.from - b.from
	)
	if (!images.length) return []
	// The caption belongs to the line's image only when it's the line's one image.
	const caption = images.length === 1 ? captionOn(note, n + 1) : null
	return images.map((image) => {
		const mark = markOf(image)
		const raw = text.slice(image.from + 2, image.to - 2)
		return {
			from: image.from + from,
			to: image.to + from,
			mark: mark ? placed(mark, from) : null,
			look: mark?.style.image ?? {},
			caption,
			line: n,
			reference: image.isReference ? { raw, shape: shapeOf(raw) } : null
		}
	})
}

/** The shape a reference's own options give its picture (the last one written wins, as when it's drawn). */
function shapeOf(raw: string): ImageShape | undefined {
	let shape: ImageShape | undefined
	for (const option of raw.split(/\\?\|/).slice(1)) shape = styleOption(option) ?? shape
	return shape
}

/**
 * The image at document position `pos` on line `n`: one whose source (with its mark's tags) holds or
 * touches `pos`, or the only image on a line when `pos` is anywhere in that line, or the image right
 * above when line `n` is its caption.
 */
export function imageAt(note: NoteLines, n: number, pos: number, clicked?: number): ImageTarget | null {
	const images = imagesOn(note, n, clicked)
	const touching = images.find((image) => (image.mark?.from ?? image.from) <= pos && pos <= (image.mark?.to ?? image.to))
	if (touching) return touching
	if (images.length === 1) return images[0]
	if (images.length) return null
	if (!captionOn(note, n)) return null
	const above = imagesOn(note, n - 1)
	return above.length === 1 && above[0].caption ? above[0] : null
}
