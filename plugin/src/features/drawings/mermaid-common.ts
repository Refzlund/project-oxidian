/*
	──────────────────────────────
	     Mermaid: shared parts
	──────────────────────────────
	What every Mermaid diagram's converter shares: the result's shape, the error for faults in the
	person's code, reading the code into lines or statements, labels (wrapped and escaped as Mermaid
	shows them), Mermaid's own settings (`settingValue`), colours, and `Shapes`, which makes the canvas
	elements with fresh ids and hands them back in drawing order.

	→ KEY: every converter returns frames first, then shapes, then lines and arrows (`Shapes.result`),
	  so frames draw behind what's in them and arrows above the shapes they join.
	→ GOTCHA: the canvas doesn't wrap a label, and shows it as Markdown: text read from Mermaid goes
	  through `wrappedLabel` (or `labelText` + `plainLabel`) so it wraps where Mermaid would and `*`,
	  `<T>` or `$` show as written.
	→ Pure: no DOM. Text is measured through a function the editor passes in (`MeasureLabel`).
*/

import { attachPoint, center, withPoints, type Point, type Rect } from './geometry'
import { unsafeFrameName } from './host-helpers'
import { newId, type BoxElement, type BoxType, type DrawingElement, type PathElement } from './model'

/** What pasting Mermaid code gives. */
export interface MermaidResult {
	/** Frames first (outer before inner, so they draw behind what's in them), then the shapes, then the arrows. */
	elements: DrawingElement[]
	/** Plain sentences, for the user, about what couldn't be carried over as it was. */
	warnings: string[]
}

/** Measures a label as the canvas would draw it: its width and height at a font size. */
export type MeasureLabel = (text: string, fontSize: number) => { w: number; h: number }

/**
 * Turns one kind of Mermaid diagram into canvas elements.
 * @param source - The whole code, header line included (a fence or front matter around it is fine).
 * @param at - Where the diagram's top-left corner goes, in drawing coordinates.
 * @param measure - Measures labels, so shapes fit their text.
 * @param random - The source of the new elements' ids.
 * @throws MermaidError for a fault in the code (nothing to draw, a line that makes no sense at all).
 */
export type DiagramConverter = (source: string, at: Point, measure: MeasureLabel, random: () => number) => MermaidResult

/** A width and height. */
export interface Size {
	w: number
	h: number
}

/** A fault in the Mermaid code itself (not a diagram the canvas can draw, nothing to draw), told to the person in its message. */
export class MermaidError extends Error {
	name = 'MermaidError'
}

/** The font size of labels, on shapes and on arrows. */
export const fontSize = 16

/*
	──────────────────────────────
	        Reading the code
	──────────────────────────────
*/

/**
 * The code's lines without what isn't the diagram: a surrounding code fence, a front-matter block
 * (`---` … `---`, Mermaid's settings) and `%%{ … }%%` directives (even over several lines). Line ends
 * are `\n` only; comment and blank lines are kept (callers that count lines need them).
 */
export function unwrappedLines(source: string): string[] {
	const lines = source.replace(/\r\n?/g, '\n').split('\n')
	while (lines.length && !lines[0].trim()) lines.shift()
	while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
	// A fenced block pasted whole, fence and all.
	if (lines.length && /^(`{3,}|~{3,})/.test(lines[0].trim())) {
		lines.shift()
		if (lines.length && /^(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1].trim())) lines.pop()
	}
	// (Comment lines may come before the front matter; they're dropped with it, being comments.)
	const first = lines.findIndex((line) => line.trim() && !/^%%(?!\{)/.test(line.trim()))
	if (first >= 0 && lines[first].trim() === '---') {
		const close = lines.findIndex((line, i) => i > first && line.trim() === '---')
		lines.splice(0, close < 0 ? lines.length : close + 1)
	}
	// A directive (`%%{init: …}%%`) may run over several lines; it's settings, like front matter.
	const kept: string[] = []
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].trim().startsWith('%%{')) {
			kept.push(lines[i])
			continue
		}
		while (i < lines.length && !lines[i].includes('}%%')) i++
	}
	return kept
}

/** One line of a diagram whose nesting is written by indenting (mind maps, fishbones, kanban boards). */
export interface SourceLine {
	/** The line without the blank space around it. */
	text: string
	/** How far it's indented: blank characters before it, a tab counting as one (as Mermaid counts them). */
	indent: number
}

/**
 * The code's lines that say something: unwrapped (`unwrappedLines`), without blank lines and `%%`
 * comment lines, each with its indent. The header line is the first.
 */
export function sourceLines(source: string): SourceLine[] {
	return unwrappedLines(source).flatMap((line) => {
		const text = line.trim()
		if (!text || text.startsWith('%%')) return []
		return [{ text, indent: line.length - line.trimStart().length }]
	})
}

/**
 * The statements of the code, in order: split at line ends and at `;` (not inside a quoted label or a
 * bracket), without comments, blank lines, a surrounding code fence or a front-matter block. A quoted
 * label may run over several lines (Markdown strings do), and then stays one statement.
 */
export function statementsOf(source: string): string[] {
	const statements: string[] = []
	const push = (text: string) => {
		const trimmed = text.trim()
		if (trimmed) statements.push(trimmed)
	}
	let current = ''
	let quoted = false
	let depth = 0
	for (const line of unwrappedLines(source)) {
		if (!quoted && line.trim().startsWith('%%')) continue
		for (let i = 0; i < line.length; i++) {
			const c = line[i]
			if (c === '"') quoted = !quoted
			else if (!quoted) {
				if (c === '[' || c === '(' || c === '{') depth++
				else if (c === ']' || c === ')' || c === '}') depth = Math.max(0, depth - 1)
				// (Not the `;` ending a character code such as `#9829;`.)
				else if (c === ';' && depth === 0 && !/#\w+$/.test(current)) {
					push(current)
					current = ''
					continue
				} else if (c === '%' && line[i + 1] === '%' && depth === 0) break
			}
			current += c
		}
		if (quoted) {
			current += '\n'
			continue
		}
		push(current)
		current = ''
		depth = 0
	}
	push(current)
	return statements
}

/** Mermaid's `#name;` and `#123;` character codes, by name (the ones people write). */
const namedCharacters: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ', apos: "'", hash: '#' }

/**
 * A label as written (with or without its quotes) as it will be shown: Markdown, `<br>` as a new line,
 * `#quot;`-style character codes decoded. A Markdown string (`` "`**bold**`" ``) is kept as it is.
 */
export function labelText(raw: string): string {
	let text = raw.trim()
	if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1)
	const lines = (value: string) =>
		value
			.split('\n')
			.map((line) => line.trim())
			.join('\n')
			.trim()
	// A Markdown string ("`**bold**`") is Markdown already, as the canvas's text is.
	if (text.length >= 2 && text.startsWith('`') && text.endsWith('`')) return lines(text.slice(1, -1))
	const decoded = text.replace(/#(\w+);/g, (whole, code: string) => {
		if (/^\d+$/.test(code)) return String.fromCodePoint(Number(code))
		return namedCharacters[code.toLowerCase()] ?? whole
	})
	return lines(decoded.replace(/<br\s*\/?>/gi, '\n'))
}

/**
 * Text that must read as written once the canvas shows it as Markdown: the characters Markdown (or
 * Obsidian) would take as formatting are escaped, so `List<int>`, `*abstract*` or `$static` stay as they are.
 */
export function plainLabel(text: string): string {
	return text
		.replace(/[\\`*_[\]<>|$~=#]/g, (c) => `\\${c}`)
		.replace(/^(\s*)([-+])(?=\s)/gm, '$1\\$2')
		.replace(/^(\s*\d+)\.(?=\s)/gm, '$1\\.')
}

/*
	──────────────────────────────
	     Labels as Mermaid shows them
	──────────────────────────────
*/

/** Whether a label is written as a Markdown string (`` "`**bold**`" ``), which is shown as Markdown. */
function isMarkdownString(raw: string): boolean {
	const unquoted = raw.trim().replace(/^"([\s\S]*)"$/, '$1')
	return unquoted.length >= 2 && unquoted.startsWith('`') && unquoted.endsWith('`')
}

/**
 * One line of text broken at blanks into lines no wider than `width` (a word wider than that keeps a
 * line of its own).
 */
function wrapLine(line: string, width: number, measure: MeasureLabel, size: number): string[] {
	const words = line.trim().split(/\s+/).filter(Boolean)
	const lines: string[] = []
	let current = ''
	for (const word of words) {
		const longer = current ? `${current} ${word}` : word
		if (current && measure(longer, size).w > width) {
			lines.push(current)
			current = word
		} else current = longer
	}
	if (current || !lines.length) lines.push(current)
	return lines
}

/**
 * A label as written in Mermaid, as the canvas will show it: quotes, `<br>` and character codes read
 * (`labelText`), long lines broken at blanks to fit `width`, and the characters Markdown would take as
 * formatting escaped (`plainLabel`), unless it was written as a Markdown string.
 * @param raw - The label as written, quotes and all.
 * @param width - The widest a line of it may be (the box's inside), at `size`.
 * @returns Markdown for a box's `text`.
 */
export function wrappedLabel(raw: string, width: number, measure: MeasureLabel, size = fontSize): string {
	const markdown = isMarkdownString(raw)
	// (Wrapped before escaping, so a line the wrap starts with `- ` or `1. ` is escaped as a list would be.)
	const wrapped = labelText(raw)
		.split('\n')
		.flatMap((line) => wrapLine(line, width, measure, size))
		.join('\n')
	return markdown ? wrapped : plainLabel(wrapped)
}

/**
 * A setting from the code's front matter (`---` … `---`) or its `%%{init: …}%%` directives, which the
 * diagram's lines (`sourceLines`) leave out: `title`, `mainBranchName`, `bitsPerRow` …, its quotes taken
 * off. Matched by its key wherever it's nested (YAML nesting isn't followed), since each converter asks
 * for keys that are Mermaid's only key of that name.
 * @param key - The setting's name, as written (case matters, and `showTitle` is not `title`).
 * @returns Its value as written (a front-matter value is the rest of its line), or undefined when it isn't set.
 */
export function settingValue(source: string, key: string): string | undefined {
	const text = source.replace(/\r\n?/g, '\n')
	const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const unquoted = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, '$2').trim()
	const frontMatter = /^\s*(?:(?:`{3,}|~{3,})[^\n]*\n)?\s*(?:%%(?!\{)[^\n]*\n\s*)*---[ \t]*\n([\s\S]*?)\n\s*---[ \t]*(?:\n|$)/.exec(text)?.[1] ?? ''
	const yaml = new RegExp(`^\\s*['"]?${escaped}['"]?\\s*:[ \\t]*(.*)$`, 'm').exec(frontMatter)
	if (yaml) return unquoted(yaml[1])
	// A directive is JSON-like: its value ends at a comma or a closing brace outside quotes.
	const directives = [...text.matchAll(/%%\{([\s\S]*?)\}%%/g)].map((found) => found[1]).join('\n')
	const json = new RegExp(`(?:^|[\\s{,])['"]?${escaped}['"]?\\s*:[ \\t]*('[^'\\n]*'|"[^"\\n]*"|[^,}\\n]*)`, 'm').exec(directives)
	return json ? unquoted(json[1]) : undefined
}

/** A short quote of a statement for a warning. */
export const quoteOf = (statement: string) => `"${statement.length > 60 ? `${statement.slice(0, 57)}…` : statement}"`

/** The colours a shape can take from Mermaid's styles. */
export interface Colours {
	fill?: string
	stroke?: string
	textColor?: string
}

/**
 * Colours from a Mermaid style list (`fill:#f9f,stroke:#333,stroke-width:4px`): fill, line (`stroke`)
 * and text (`color`) colours written as `#rgb` or `#rrggbb`, as `#rrggbb`.
 * @returns The colours, and whether anything in the list was left out.
 */
export function coloursOf(list: string): { colours: Colours; leftOut: boolean } {
	const colours: Colours = {}
	let leftOut = false
	const keys: Record<string, keyof Colours> = { fill: 'fill', stroke: 'stroke', color: 'textColor' }
	for (const part of list.replace(/;\s*$/, '').split(/(?<!\\),/)) {
		if (!part.trim()) continue
		const [key, ...rest] = part.split(':')
		const value = rest.join(':').trim().replace(/\s*!important$/, '')
		const field = keys[key.trim().toLowerCase()]
		const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
		if (!field || !hex) {
			leftOut = true
			continue
		}
		const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1]
		colours[field] = `#${digits.toLowerCase()}`
	}
	return { colours, leftOut }
}

/** The sentence said when Mermaid styling other than plain colours was left out. */
export const styleLeftOutWarning = 'Only fill, line and text colours written as #rgb or #rrggbb were carried over from Mermaid’s styles.'

/*
	──────────────────────────────
	        Making elements
	──────────────────────────────
*/

/** Settings a new box may take beyond its kind, place and text (colours, radius, alignment, font size, …). */
export type BoxLook = Partial<
	Pick<BoxElement, 'radius' | 'fill' | 'stroke' | 'textColor' | 'fontSize' | 'align' | 'valign' | 'strokeWidth' | 'strokeStyle' | 'opacity' | 'angle' | 'groups' | 'name' | 'icon' | 'chart' | 'mind'>
>

/** Settings a new line or arrow may take beyond its points and ends (heads, dashes, width, label, …). */
export type LineLook = Partial<
	Pick<PathElement, 'startHead' | 'endHead' | 'strokeStyle' | 'strokeWidth' | 'stroke' | 'opacity' | 'text' | 'textColor' | 'fontSize' | 'route' | 'labelAt' | 'labelStyle' | 'labelFill' | 'groups'>
>

/**
 * Collects a diagram's elements as they're made, each with an id no other has, and hands them back in
 * drawing order (`result`). Coordinates are the diagram's own, from its top-left; `result` moves
 * everything to where it goes.
 */
export class Shapes {
	/** Frames, in the order made: make outer frames before the frames inside them. */
	readonly frames: BoxElement[] = []
	/** Shapes and text boxes, in the order made. */
	readonly boxes: BoxElement[] = []
	/** Lines and arrows, in the order made. */
	readonly lines: PathElement[] = []
	/** Distinct sentences for the user (see `MermaidResult.warnings`). */
	readonly warnings = new Set<string>()
	/** Ids given out so far. */
	#used = new Set<string>()

	/** @param random - The source of the new elements' ids (`Math.random` unless a test passes its own). */
	constructor(private readonly random: () => number) {}

	/** An id no element made here has yet. */
	freshId(): string {
		let id = newId(this.random)
		for (let tries = 0; this.#used.has(id); tries++) id = tries < 20 ? newId(this.random) : `${newId(this.random)}${this.#used.size}`
		this.#used.add(id)
		return id
	}

	/**
	 * A frame: a named area drawn behind what's inside it, which moves with it. Its name is drawn just above it,
 * without the characters a frame's name can't have (`unsafeFrameName`).
	 * @param rect - The frame's own box (its name sits above `rect.y`).
	 */
	frame(rect: Rect, name: string, look: BoxLook = {}): BoxElement {
		// A name with `|`, `#`, `^` or brackets couldn't be embedded (`![[Drawing#Name]]`), so those go.
		const embeddable = name.replace(new RegExp(unsafeFrameName.source, 'g'), '').replace(/\s+/g, ' ').trim()
		const frame: BoxElement = { id: this.freshId(), type: 'frame', ...roundedRect(rect), name: embeddable, ...look }
		this.frames.push(frame)
		return frame
	}

	/**
	 * A shape (or a text box) with a label, its text at the shared font size unless `look` says otherwise.
	 * @param text - Markdown; left out when empty.
	 */
	box(type: Exclude<BoxType, 'frame'>, rect: Rect, text = '', look: BoxLook = {}): BoxElement {
		const box: BoxElement = { id: this.freshId(), type, ...roundedRect(rect), ...(text ? { text, fontSize } : {}), ...look }
		this.boxes.push(box)
		return box
	}

	/** A text box: words with no outline, `rect` as big as they are. */
	text(rect: Rect, text: string, look: BoxLook = {}): BoxElement {
		return this.box('text', rect, text, look)
	}

	/**
	 * An arrow (or a line, when it has no heads) attached to two shapes, straight from outline to
	 * outline; the editor routes it again whenever either moves. From a shape to itself, it loops out of
	 * its right side and back in.
	 * @param look - Heads, dashes, label …; without `startHead`/`endHead` it's a plain line.
	 */
	connect(from: BoxElement, to: BoxElement, look: LineLook = {}): PathElement {
		const points = from === to ? loopPoints(from) : [attachPoint(from, center(to)), attachPoint(to, center(from))]
		return this.#path(points, look, { start: { id: from.id }, end: { id: to.id } })
	}

	/**
	 * A line or arrow through `points`, attached to nothing unless `ends` says so (an attached end is moved
	 * onto its shape's outline whenever the editor routes it).
	 * @param look - Heads, dashes, label …; without `startHead`/`endHead` it's a plain line.
	 */
	path(points: Point[], look: LineLook = {}, ends: { start?: BoxElement; end?: BoxElement } = {}): PathElement {
		return this.#path(points, look, { ...(ends.start ? { start: { id: ends.start.id } } : {}), ...(ends.end ? { end: { id: ends.end.id } } : {}) })
	}

	/** Makes and keeps a path: an arrow when it has a head, else a line. */
	#path(points: Point[], look: LineLook, ends: Pick<PathElement, 'start' | 'end'>): PathElement {
		const headed = (look.startHead !== undefined && look.startHead !== 'none') || (look.endHead !== undefined && look.endHead !== 'none')
		const clean: LineLook = { ...look }
		if (clean.startHead === 'none') delete clean.startHead
		if (clean.endHead === 'none') delete clean.endHead
		if (clean.text) clean.fontSize ??= fontSize
		const line = withPoints({ id: this.freshId(), type: headed ? 'arrow' : 'line', x: 0, y: 0, w: 0, h: 0, points: [], ...ends, ...clean } as PathElement, points)
		this.lines.push(line)
		return line
	}

	/**
	 * Everything made, moved so the diagram's top-left is at `at`: frames, then shapes, then lines.
	 * @param warnings - More sentences for the user, after the ones collected here.
	 * @throws MermaidError with `empty` when nothing at all was made.
	 */
	result(at: Point, empty: string, warnings: Iterable<string> = []): MermaidResult {
		const elements: DrawingElement[] = [...this.frames, ...this.boxes, ...this.lines]
		if (!this.boxes.length && !this.lines.length) throw new MermaidError(empty)
		const moved = elements.map((el) => ({ ...el, x: el.x + at.x, y: el.y + at.y }))
		return { elements: moved, warnings: [...this.warnings, ...warnings] }
	}
}

/** A box with whole-number corners (the canvas doesn't need fractions, and files stay short). */
function roundedRect(rect: Rect): Rect {
	return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) }
}

/** The points of a link from a shape back to itself: out of its right side and back in, a little lower. */
function loopPoints(shape: BoxElement): Point[] {
	const right = shape.x + shape.w + 32
	const middle = shape.y + shape.h / 2
	const out = { x: right, y: middle - 14 }
	const back = { x: right, y: middle + 14 }
	return [attachPoint(shape, out), out, back, attachPoint(shape, back)]
}

/**
 * The size a box needs for its label with room around it, never smaller than `least`.
 * @param pad - Room left and right of the text, and above and below it.
 */
export function fitText(text: string, measure: MeasureLabel, least: Size = { w: 0, h: 0 }, pad: Size = { w: 20, h: 12 }, size = fontSize): Size {
	const label = text ? measure(text, size) : { w: 0, h: 0 }
	return { w: Math.ceil(Math.max(least.w, label.w + 2 * pad.w)), h: Math.ceil(Math.max(least.h, label.h + 2 * pad.h)) }
}
