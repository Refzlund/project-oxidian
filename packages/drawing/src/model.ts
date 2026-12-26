/** The drawing's data: plain objects, saved one element per line (see `format.ts`). Shared by the plugin, the server and the app. */

import type { ChartDefinition } from './chart';
import type { Brush, InkPoint, WidthSource } from './ink';
import type { MindLink } from './mind';

export const drawingVersion = 1;

/**
 * The kinds of box: shapes, frames, texts, pictures, charts, plots, embeds (`embed`, a note, block, sheet or website), and the parts of PDFs a drawing can hold
 * (`pdf`, a region of a page; `quote`, a passage's text with its source). A `piece`, a part of a PDF's page moved
 * elsewhere, is only in a PDF's companion note.
 */
export const boxTypes = ['rectangle', 'ellipse', 'diamond', 'frame', 'text', 'image', 'icon', 'chart', 'plot', 'embed', 'pdf', 'quote', 'piece'] as const;
export type BoxType = (typeof boxTypes)[number];
export const pathTypes = ['line', 'arrow'] as const;
export type PathType = (typeof pathTypes)[number];
/** Every kind of element a drawing holds: what `isElement` accepts. A `comment` is a pin, not a box. */
export const elementTypes = [...boxTypes, ...pathTypes, 'stroke', 'comment'] as const;
export type ElementType = (typeof elementTypes)[number];

/** Settings of a shape that can be set to an expression instead of a number (see `bindings.ts`). */
export const bindableKeys = ['x', 'y', 'w', 'h', 'angle', 'stroke', 'fill'] as const;
export type BindableKey = (typeof bindableKeys)[number];

export type StrokeStyle = 'solid' | 'dashed' | 'dashed-short' | 'dashed-long' | 'dashed-wide' | 'dash-dot' | 'dotted' | 'dotted-wide';
/** Whether a line's ends and corners are rounded, or square: cut straight at its end points, its corners pointed. */
export type StrokeEdges = 'round' | 'square';
/** How a line's end looks (`line-style.ts`): arrows, shapes, and relationship-diagram ends. */
export type HeadType =
	| 'none'
	| 'arrow'
	| 'triangle'
	| 'triangle-open'
	| 'circle'
	| 'circle-open'
	| 'diamond'
	| 'diamond-open'
	| 'bar'
	| 'one'
	| 'many'
	| 'one-many'
	| 'zero-one'
	| 'zero-many';
/** How a line goes from end to end: through its points, in right angles, or curved. */
/** (`curved`, one arc, is no longer offered; files that have it still draw it.) */
export type Route = 'straight' | 'elbow' | 'zigzag' | 'smooth' | 'curved';
/** What's behind a line's label: a gap cut in the line, a box in the line's colour, or nothing. */
export type LabelStyle = 'cutout' | 'solid' | 'plain';
export type TextAlign = 'left' | 'center' | 'right';
export type VerticalAlign = 'top' | 'middle' | 'bottom';

interface Base {
	id: string;
	type: ElementType;
	x: number;
	y: number;
	w: number;
	h: number;
	/** Rotation around the centre, in degrees. */
	angle?: number;
	/** A colour name (see `colors.ts`) or `#rrggbb`. */
	stroke?: string;
	/** A colour name, `#rrggbb` or `none`. */
	fill?: string;
	strokeWidth?: number;
	strokeStyle?: StrokeStyle;
	/**
	 * The ends and corners of its line, when square; rounded when missing. A line's square ends stop at its end points
	 * (a round one reaches half its width further), and dots are square dots. Readers that don't know it draw them round.
	 */
	strokeEdges?: StrokeEdges;
	/** Dashes moving along the line: 1–3 for slow to fast, negative to run backwards. */
	flow?: number;
	opacity?: number;
	/** Markdown shown inside the shape (for text elements, the text itself). */
	text?: string;
	/** The colour of its text, when not its line's colour (text elements use `stroke` for theirs). */
	textColor?: string;
	fontSize?: number;
	align?: TextAlign;
	/** Where the text sits up and down in its shape (labels; a text box is as tall as its text). */
	valign?: VerticalAlign;
	/**
	 * A text box sized to its text (`true`, as new ones are): as wide as its longest line and as tall as its
	 * lines, never wrapping; `w` and `h` are kept to that size. Missing: its width is fixed and its text wraps
	 * in it (text boxes saved before this field).
	 * → GOTCHA: `w` is the editor's measure of the text as it renders it (Markdown, maths typeset, the screen's
	 *   font). Laid out any other way (its source, another font), the text is wider or narrower than `w`, so a
	 *   reader must lay it out a line per line and never wrap or cut it at `w` (the plugin's PDF copy and PDF
	 *   embeds do so). A reader that doesn't know the field wraps it at `w`: right only where it renders as the
	 *   editor does.
	 */
	autoSize?: boolean;
	/** Group ids, innermost first. Elements sharing a group are selected together. */
	groups?: string[];
	/** Settings worked out from an expression, such as `{ "h": "$a * 10" }`. */
	bind?: Partial<Record<BindableKey, string>>;
	/** Locked: it can't be selected, moved or erased until unlocked (from the right-click menu). */
	locked?: boolean;
	/** Another element's id (a shape or a frame): clicking this one's link mark shows that one. */
	linkTo?: string;
	/** Unknown fields from newer versions are kept as they are. */
	[key: string]: unknown;
}

export interface BoxElement extends Base {
	type: BoxType;
	/** Corner radius of rectangles. */
	radius?: number;
	/** A frame's name, used by `![[Drawing#Name]]`. */
	name?: string;
	/**
	 * An image's file: its path in the vault. An embed's content: a web address (`https://…`), or a link to a
	 * note, a heading, a block or a sheet in the vault, written as inside `[[…]]` (`Note#^block`).
	 */
	src?: string;
	/**
	 * The part of an image that shows, as fractions of the whole picture: left, top, width, height (each 0–1).
	 * The element's box is that part; the rest is hidden, not deleted. The whole picture when missing.
	 */
	crop?: [number, number, number, number];
	/** An icon element's icon: an emoji, or Obsidian's icon id (`lucide-star`; see `icon-search.ts`). */
	icon?: string;
	/** A chart element's chart, written as everywhere else (`charts/definition.ts`). */
	chart?: ChartDefinition;
	/** A plot element's function plot: the text of an `oxidian-plot` block, as written in notes (`plots/plot-source.ts`). */
	plot?: string;
	/** Its place in a mind map, when it's one of its ideas (`mindmap.ts`); a root's holds the map's look. */
	mind?: MindLink;
	/** A `pdf` or `quote` element's source: a link to the PDF's passage or region (`[[Paper.pdf#page=3&rect=…]]`). */
	link?: string;
	/**
	 * A sticky note (a rectangle): always filled, its label shrinking to fit and the note growing taller when
	 * it can't shrink further. Readers that don't know it draw a rectangle.
	 */
	sticky?: boolean;
	/**
	 * An ellipse cut to part of itself: where the part starts, in degrees clockwise from the right (3 o'clock).
	 * Only with `arcSweep`.
	 */
	arcFrom?: number;
	/** An ellipse cut to part of itself: how far round the part goes, in degrees (0–360); the whole ellipse when missing. */
	arcSweep?: number;
	/** With `arcSweep`: `true` draws only the curve (an arc); a wedge, closed through the centre, when missing. */
	arcOpen?: boolean;
}

/**
 * A region of a PDF's page on the canvas: a box showing what `link` points at
 * (`[[Paper.pdf#page=3&rect=72,640,410,652]]`).
 */
export interface PdfElement extends BoxElement {
	type: 'pdf';
	link: string;
}

/**
 * A quote: a box showing a passage's text (`text`, Markdown) with a source line under it, from `link`
 * (`[[Paper.pdf#page=3&selection=…|Smith 2020, p. 3]]`).
 */
export interface QuoteElement extends BoxElement {
	type: 'quote';
	text: string;
	link: string;
}

/** A place on a PDF's page: the page, the page-numbering version it's counted in, and a rectangle in its user space. */
export interface PageRect {
	/** 1-based. */
	page: number;
	/** The companion note's `pageMap` version `page` is counted in. */
	map: number;
	/** Left, bottom, right, top (points, y up). */
	rect: [number, number, number, number];
}

/**
 * A part of a PDF's page moved elsewhere, in the PDF's companion note only (the plugin's `features/pdf/core/pieces.ts`).
 * It holds no picture: its box shows what the PDF draws at `from`, drawn from the PDF at the zoom in use.
 *
 * → NOTE: a reader that doesn't know the kind keeps its line as it is (`isElement` refuses it), and shows the page as
 *   it was printed.
 */
export interface PieceElement extends BoxElement {
	type: 'piece';
	/** The part of the page it shows. */
	from: PageRect;
	/** The paper's colour around that part when it was made (`#rrggbb`): what covers the original. */
	paper: string;
	/** The original shows too; missing, it's covered in the paper's colour. */
	original?: boolean;
	/** Parts of `from` that another piece had already taken when this was made: blank in this one while one still has them. */
	gaps?: [number, number, number, number][];
}

/** A function plot on the canvas: a box drawing the curves its `plot` text describes. */
export interface PlotElement extends BoxElement {
	type: 'plot';
	plot: string;
}

/** A chart on the canvas: a box like a rectangle's, drawing the chart its `chart` field describes. */
export interface ChartElement extends BoxElement {
	type: 'chart';
	chart: ChartDefinition;
}

/** A note, part of one, a sheet or a website on the canvas, shown live and scrollable in its box (`embed.ts`). */
export interface EmbedElement extends BoxElement {
	type: 'embed';
	src: string;
	/** How large its content is drawn, as a fraction of its normal size (`embedZooms`); 1 when missing. */
	zoom?: number;
	/** A line of text shown under the content (as `![caption](url)` / `![[Note|caption]]` give it); none when missing. */
	caption?: string;
	/** `false` draws it without its border and background (only the content); shown when missing. */
	border?: boolean;
	/** `false` hides its title bar (it shows on hover, to move it by); shown when missing. */
	header?: boolean;
}

/**
 * Where a line's end is attached: to a shape, or to another line. Without `at` (or `along`) the end sits
 * where a line from the shape's centre towards the other end leaves its outline, and moves round it as the
 * shapes move.
 */
export interface Attachment {
	id: string;
	/**
	 * A fixed place on a shape's outline: fractions of its box, unturned (`[0.5, 0]` the middle of its top,
	 * `[1, 0.45]` a little above the middle of its right side).
	 */
	at?: [number, number];
	/** On a line: how far along it, 0 to 1 by length (0.5 its middle). */
	along?: number;
}

export interface PathElement extends Base {
	type: PathType;
	/** Points relative to (x, y). */
	points: [number, number][];
	start?: Attachment;
	end?: Attachment;
	startHead?: HeadType;
	endHead?: HeadType;
	/** Straight by default. */
	route?: Route;
	/** Goes around other shapes instead of through them. */
	avoid?: boolean;
	/** Hops over the lines it crosses (see `jumps.ts`). */
	jump?: boolean;
	/** Where its label (`text`) sits along it, 0–1; the middle by default (see `line-label.ts`). */
	labelAt?: number;
	/** What's behind its label: a gap cut in the line (default), a solid box, or nothing. */
	labelStyle?: LabelStyle;
	/** A solid label's colour; the line's colour by default. */
	labelFill?: string;
	/** Closed: its last point joins its first, and it can be filled (a polygon). Never attached at either end. */
	closed?: boolean;
}

export interface StrokeElement extends Base {
	type: 'stroke';
	/** Points relative to (x, y), with their width 0–1, and a fourth value 1 at a corner (`ink.ts`). */
	points: InkPoint[];
	/** Base thickness. */
	size: number;
	/** The device gave real pressure (pen). Strokes saved before `widthBy` follow it, or speed without it. */
	pressure?: boolean;
	/** What its width follows (`ink.ts`); none is an even width. See `widthSourcesOf` for strokes saved without it. */
	widthBy?: WidthSource[];
	/** Its opacity follows the pen's pressure: faint where it hardly touches. Only with `pressure`; solid when missing. */
	fadeBy?: 'pressure';
	/** Its look; clean ink when missing. */
	brush?: Brush;
	/** The size of a screen pixel, in drawing units, where a pencil stroke was drawn: how fine the paper's grain is in it. */
	grain?: number;
	highlighter?: boolean;
}

/**
 * Where a comment's pin is attached (`Comments (design).md` → In drawings): an element, and a point on it.
 * A shape's is a point in its unrotated box, as fractions of its width and height; a line's or stroke's is
 * a fraction along its path.
 */
export interface CommentTarget {
	/** The element the pin is on. */
	id: string;
	/** Across the element's unrotated box, 0 at its left edge and 1 at its right. */
	fx?: number;
	/** Down the element's unrotated box, 0 at its top edge and 1 at its bottom. */
	fy?: number;
	/** Along a line or stroke, 0 at its start and 1 at its end. */
	t?: number;
}

/**
 * A comment's pin: where a thread is anchored in the drawing. The thread's messages live in the note's
 * comments section, not here. A pin has no size (`w` and `h` are 0) and is never a shape: no selection,
 * snapping, arrow, export or text section takes it in (`canvasElements` in the plugin's `edit.ts`).
 *
 * → NOTE: `x`/`y` are kept up to date even when `on` names an element, so a reader that doesn't follow
 *   `on` still places it roughly right.
 */
export interface CommentElement extends Base {
	type: 'comment';
	/** The thread's id, as in the comments section's lines. */
	thread: string;
	/** The element it's pinned on; on the bare canvas without one. */
	on?: CommentTarget;
	/** A PDF's page it's on, in a PDF's companion note. */
	page?: number;
}

export type DrawingElement = BoxElement | PathElement | StrokeElement | CommentElement;

export interface Drawing {
	version: number;
	elements: DrawingElement[];
	/** Unknown top-level fields are kept as they are. */
	[key: string]: unknown;
}

export const emptyDrawing = (): Drawing => ({ version: drawingVersion, elements: [] });

export const isPath = (el: DrawingElement): el is PathElement => el.type === 'line' || el.type === 'arrow';
export const isStroke = (el: DrawingElement): el is StrokeElement => el.type === 'stroke';
/** A comment's pin (`CommentElement`): kept and merged like any element, but never treated as a shape. */
export const isComment = (el: DrawingElement): el is CommentElement => el.type === 'comment';
export const isBox = (el: DrawingElement): el is BoxElement => !isPath(el) && !isStroke(el) && !isComment(el);
/** An image on the canvas (its own element, not one inside a text). */
export const isImage = (el: DrawingElement): el is BoxElement & { type: 'image' } => el.type === 'image';
/** An icon or emoji on the canvas, drawn in its line colour (`stroke`; emojis keep their own colours). */
export const isIcon = (el: DrawingElement): el is BoxElement & { type: 'icon' } => el.type === 'icon';
/** A chart on the canvas (`chart-element.ts`). */
export const isChart = (el: DrawingElement): el is ChartElement => el.type === 'chart';
/** A function plot on the canvas (`plot-element.ts`). */
export const isPlot = (el: DrawingElement): el is PlotElement => el.type === 'plot';
/** A region of a PDF's page on the canvas. */
export const isPdf = (el: DrawingElement): el is PdfElement => el.type === 'pdf';
/** A quote from a PDF, with its source. */
export const isQuote = (el: DrawingElement): el is QuoteElement => el.type === 'quote';
/** A part of a PDF's page moved elsewhere (a PDF's companion note only). */
export const isPiece = (el: { type: unknown }): el is PieceElement => el.type === 'piece';
/** A note, block, sheet or website shown on the canvas. */
export const isEmbed = (el: DrawingElement): el is EmbedElement => el.type === 'embed';
/** Shapes that arrows attach to (images, icons and charts too). */
export const isAttachable = (el: DrawingElement) => isBox(el) && el.type !== 'frame';

const idChars = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function newId(random: () => number = Math.random): string {
	let id = '';
	for (let i = 0; i < 8; i++) id += idChars[Math.floor(random() * idChars.length)];
	return id;
}

/**
 * Checks the parts of an element the editor relies on; anything else is kept untouched. So fields another
 * format adds stay with the element: a PDF's companion note stores drawing elements with their `page` and
 * `map`, and accepts them with this check as they are.
 */
export function isElement(value: unknown): value is DrawingElement {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const el = value as Record<string, unknown>;
	if (typeof el.id !== 'string' || !el.id || !(elementTypes as readonly string[]).includes(el.type as string)) return false;
	for (const key of ['x', 'y', 'w', 'h']) if (typeof el[key] !== 'number' || !Number.isFinite(el[key])) return false;
	// (A chart's definition is checked where it's drawn, so a newer kind of data still loads and moves.)
	if (el.type === 'plot' && typeof el.plot !== 'string') return false;
	if (el.type === 'embed' && typeof el.src !== 'string') return false;
	if (el.type === 'chart' && (typeof el.chart !== 'object' || el.chart === null || Array.isArray(el.chart))) return false;
	// (What a PDF part shows comes from its link; a quote's words are its own, kept for when the PDF is away.)
	if ((el.type === 'pdf' || el.type === 'quote') && typeof el.link !== 'string') return false;
	if (el.type === 'quote' && typeof el.text !== 'string') return false;
	if (el.type === 'comment' && !isCommentShape(el)) return false;
	if (el.type === 'piece' && !isPieceShape(el)) return false;
	if (el.type === 'line' || el.type === 'arrow' || el.type === 'stroke') {
		if (!Array.isArray(el.points) || el.points.some((p) => !Array.isArray(p) || p.some((n) => typeof n !== 'number'))) return false;
	}
	return true;
}

/** Whether a value is a rectangle: four finite numbers. */
const isRect = (value: unknown) => Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

/**
 * What a moved part of a page needs beyond any element's fields: a place with some size to show, and a paper colour.
 * All of it is read the moment one arrives (another person's, still in hand), so all of it is checked here.
 */
function isPieceShape(el: Record<string, unknown>): boolean {
	const from = el.from as Record<string, unknown> | null;
	if (typeof from !== 'object' || from === null || !isRect(from.rect)) return false;
	if (!Number.isInteger(from.page) || (from.page as number) < 1 || !Number.isInteger(from.map) || (from.map as number) < 0) return false;
	const [left, bottom, right, top] = from.rect as number[];
	if (right <= left || top <= bottom || !((el.w as number) > 0) || !((el.h as number) > 0)) return false;
	if (typeof el.paper !== 'string' || !/^#[0-9a-f]{6}$/i.test(el.paper)) return false;
	return el.gaps === undefined || (Array.isArray(el.gaps) && el.gaps.every(isRect));
}

/**
 * What a pin needs beyond any element's fields: no size, a thread to belong to, and, when it's on an
 * element, that element's id. Anything else (`fx`, a newer field) is kept as it is.
 */
function isCommentShape(el: Record<string, unknown>): boolean {
	if (el.w !== 0 || el.h !== 0) return false;
	if (typeof el.thread !== 'string' || !el.thread) return false;
	if (el.on === undefined) return true;
	const on = el.on as Record<string, unknown> | null;
	return typeof on === 'object' && on !== null && !Array.isArray(on) && typeof on.id === 'string';
}

/*
	A text box's own rules: its table cells' looks (`<o-N>` marks) keep their rules in a section at the end of
	its own text, as a note keeps its own (the plugin's `marks.ts` `findSection` reads both).
*/

/**
 * The rules section ending a text: a `<!-- oxidian-format` line (up to 3 spaces before it, any after) up to
 * the first `-->` line after it, with only blank space after that. As `findSection` reads a note's: an
 * example written earlier (in a code block, say) isn't it. Line breaks may be `\r\n`.
 */
const ownRulesAtEnd = /(?:^|\n) {0,3}<!-- oxidian-format[ \t]*\r?\n(?:(?![ \t]*-->[ \t]*\r?\n)(?!.*<!-- oxidian-format)[^\n]*\n)*?[ \t]*-->[ \t]*\s*$/;

/**
 * An `<o-N>` or `</o-N>` mark tag, or a comment's `<oc-id>` or `</oc-id>` (the thread's id, 8 characters
 * as `@oxidian/comments` makes them); not an escaped `\<o-N>`.
 */
const markTag = /(?<!\\)<\/?(?:o-\d{1,6}|oc-[a-z0-9]{8})>/g;

/**
 * A text split into its words and the rules section ending it (see `ownRulesAtEnd`), the blank lines before
 * the section going with it. `rules` is empty when there's none; `body + rules` is the text.
 */
export function splitOwnRules(text: string): { body: string; rules: string } {
	const found = ownRulesAtEnd.exec(text);
	if (!found) return { body: text, rules: '' };
	let start = found.index;
	while (start > 0 && (text[start - 1] === '\n' || text[start - 1] === '\r')) start--;
	return { body: text.slice(0, start), rules: text.slice(start) };
}

/**
 * A text without its formatting, for where only its words count (the text section, a copy for a note, a
 * mind map's sizes and lists): its `<o-N>` marks and the rules section ending it. Escaped, those rules would
 * show as text in a note; as they are, they'd decide what the note's own marks look like.
 */
export function withoutFormatting(text: string): string {
	return splitOwnRules(text).body.replace(markTag, '');
}

/** Whether a text has words in it: more than blank space and a rules section (an emptied table's, say). */
export const hasWords = (text: unknown): text is string => typeof text === 'string' && splitOwnRules(text).body.trim() !== '';

/**
 * Elements with text in them, in the order they are saved: what Variables scans. Not quotes: their words
 * are a source's, never a calculation (the text section still lists them, `sectionTexts`). Not pins: a
 * thread's words live in the comments section, and a `text` field on a pin is nobody's calculation.
 */
export const textsOf = (drawing: Drawing) => drawing.elements.filter((el) => el.type !== 'quote' && !isComment(el) && hasWords(el.text));
