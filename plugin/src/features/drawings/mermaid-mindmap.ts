/*
	──────────────────────────────
	   Mermaid mind maps to a map
	──────────────────────────────
	Reads a Mermaid `mindmap` (an indented outline) into the canvas's own mind map (`mindmap.ts`): a root
	and its ideas, linked by `mind.parent`, laid out and sized by the map itself, so the result can be
	edited, folded and re-styled like any map drawn on the canvas.

	→ KEY: the ideas are made with `newRoot` / `addIdea`, so they're the shapes and look a map drawn
	  by hand would have (the default look). Mermaid's per-node shapes (square, circle, cloud, bang,
	  hexagon) give way to the map's look, with a warning; icons and classes are left out.
	→ NOTE: as in Mermaid, an idea's parent is the nearest line above it indented less; a line indented
	  no more than the root becomes one of the root's ideas, with a warning.
*/

import type { Point } from './geometry'
import { labelText, MermaidError, Shapes, sourceLines, type MeasureLabel, type MermaidResult, type SourceLine } from './mermaid-common'
import { addIdea, newRoot, settleMindMaps, type MeasureText } from './mindmap'
import type { BoxElement, DrawingElement } from './model'

/** One idea as read from the code. */
interface Idea {
	/** Its text (Markdown). */
	text: string
	/** How far its line was indented. */
	indent: number
	/** The idea it branches from, as an index into the list read; none for the root. */
	parent?: number
	/** Whether a shape other than the default was asked for. */
	shaped: boolean
}

/** A node's shape brackets (opening, closing), longest first so `((` is tried before `(`. */
const brackets: [string, string][] = [
	['((', '))'],
	['))', '(('],
	['{{', '}}'],
	['(', ')'],
	[')', '('],
	['[', ']']
]

/**
 * An idea's text from its line: `id[text]`, `id((text))`, `id))text((` and the other shapes give their
 * text; a line with no shape is its own text.
 */
function ideaText(line: string): { text: string; shaped: boolean } {
	for (const [open, close] of brackets) {
		const at = line.indexOf(open)
		// (The id before the shape has no blank space or brackets in it.)
		if (at < 0 || !line.endsWith(close) || line.length < at + open.length + close.length || /[\s()[\]{}]/.test(line.slice(0, at))) continue
		return { text: labelText(line.slice(at + open.length, line.length - close.length)), shaped: open !== '[' && open !== '(' }
	}
	return { text: labelText(line), shaped: false }
}

/**
 * The lines of the outline joined where a quoted label runs over several (a Markdown string), each
 * kept with the indent of its first line.
 */
function joinedLines(lines: SourceLine[]): SourceLine[] {
	const joined: SourceLine[] = []
	let open: SourceLine | null = null
	for (const line of lines) {
		if (open) {
			open.text += `\n${line.text}`
			if ((line.text.match(/"/g)?.length ?? 0) % 2 === 1) open = null
			continue
		}
		const copy = { ...line }
		joined.push(copy)
		if ((line.text.match(/"/g)?.length ?? 0) % 2 === 1) open = copy
	}
	return joined
}

/**
 * Reads the outline into ideas, the root first.
 * @param warnings - Gets a sentence for each kind of thing left out.
 * @throws MermaidError when there's no root.
 */
function readIdeas(source: string, warnings: Set<string>): Idea[] {
	const lines = joinedLines(sourceLines(source).slice(1))
	const ideas: Idea[] = []
	for (const line of lines) {
		if (line.text.startsWith('::icon(')) {
			warnings.add('Icons on mind map ideas (::icon) were left out.')
			continue
		}
		if (line.text.startsWith(':::')) {
			warnings.add('Classes on mind map ideas (:::) were left out.')
			continue
		}
		const { text, shaped } = ideaText(line.text)
		const idea: Idea = { text, indent: line.indent, shaped }
		if (ideas.length) {
			// The nearest line above indented less is the parent (Mermaid's rule for uneven indents too).
			let parent = ideas.length - 1
			while (parent > 0 && ideas[parent].indent >= line.indent) parent--
			if (parent === 0 && line.indent <= ideas[0].indent) warnings.add('A mind map has one root: lines indented as little as the root became its ideas.')
			idea.parent = parent
		}
		ideas.push(idea)
	}
	if (!ideas.length) throw new MermaidError('This mind map has no ideas to draw.')
	return ideas
}

/**
 * The canvas's mind map for Mermaid `mindmap` code: a root and its ideas, laid out by the map.
 * @param at - Where the map's top-left corner goes.
 * @param measure - Measures text; the map uses each line's width.
 * @throws MermaidError when the code has no ideas.
 */
export function mindmapToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const shapes = new Shapes(random)
	const ideas = readIdeas(source, shapes.warnings)
	// (Not the root's: the map's centre is drawn in a shape of its own anyway.)
	if (ideas.slice(1).some((idea) => idea.shaped)) shapes.warnings.add('Mind map ideas take the map’s look, so the shapes Mermaid gives some (circles, clouds, bangs, hexagons) were left out.')
	const width: MeasureText = (text, size) => measure(text, size).w

	const ids = ideas.map(() => shapes.freshId())
	const withText = (elements: DrawingElement[], id: string, text: string) => elements.map((el) => (el.id === id ? { ...el, text } : el))
	let elements: DrawingElement[] = [{ ...newRoot(ids[0], { x: 0, y: 0 }, width), text: ideas[0].text }]
	// Each idea is added under its parent in the order written, its text set before the next is placed.
	for (let i = 1; i < ideas.length; i++) {
		const added = addIdea(elements, ids[ideas[i].parent!], ids[i], width)
		if (!added) throw new Error(`The parent of mind map idea ${i} wasn't on the map`)
		elements = withText(added, ids[i], ideas[i].text)
	}
	elements = settleMindMaps(elements, width)

	const left = Math.min(...elements.map((el) => el.x))
	const top = Math.min(...elements.map((el) => el.y))
	for (const el of elements) shapes.boxes.push({ ...(el as BoxElement), x: el.x - left, y: el.y - top })
	return shapes.result(at, 'This mind map has no ideas to draw.')
}
