/** The drawing's data: plain objects, saved one element per line (see `format.ts`). Shared by the plugin, the server and the app. */

import type { ChartDefinition } from './chart';
import type { Brush, InkPoint, WidthSource } from './ink';
import type { MindLink } from './mind';

export const drawingVersion = 1;

export type BoxType = 'rectangle' | 'ellipse' | 'diamond' | 'frame' | 'text' | 'image' | 'icon' | 'chart' | 'plot' | 'embed';
export type PathType = 'line' | 'arrow';
export type ElementType = BoxType | PathType | 'stroke';

/** Settings of a shape that can be set to an expression instead of a number (see `bindings.ts`). */
export const bindableKeys = ['x', 'y', 'w', 'h', 'angle', 'stroke', 'fill'] as const;
export type BindableKey = (typeof bindableKeys)[number];

export type StrokeStyle = 'solid' | 'dashed' | 'dashed-short' | 'dashed-long' | 'dashed-wide' | 'dash-dot' | 'dotted' | 'dotted-wide';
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
	/** Group ids, innermost first. Elements sharing a group are selected together. */
	groups?: string[];
	/** Settings worked out from an expression, such as `{ "h": "$a * 10" }`. */
	bind?: Partial<Record<BindableKey, string>>;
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

/** Where a line's end is attached to a shape. */
export interface Attachment {
	id: string;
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
	/** Its look; clean ink when missing. */
	brush?: Brush;
	highlighter?: boolean;
}

export type DrawingElement = BoxElement | PathElement | StrokeElement;

export interface Drawing {
	version: number;
	elements: DrawingElement[];
	/** Unknown top-level fields are kept as they are. */
	[key: string]: unknown;
}

export const emptyDrawing = (): Drawing => ({ version: drawingVersion, elements: [] });

export const isPath = (el: DrawingElement): el is PathElement => el.type === 'line' || el.type === 'arrow';
export const isStroke = (el: DrawingElement): el is StrokeElement => el.type === 'stroke';
export const isBox = (el: DrawingElement): el is BoxElement => !isPath(el) && !isStroke(el);
/** An image on the canvas (its own element, not one inside a text). */
export const isImage = (el: DrawingElement): el is BoxElement & { type: 'image' } => el.type === 'image';
/** An icon or emoji on the canvas, drawn in its line colour (`stroke`; emojis keep their own colours). */
export const isIcon = (el: DrawingElement): el is BoxElement & { type: 'icon' } => el.type === 'icon';
/** A chart on the canvas (`chart-element.ts`). */
export const isChart = (el: DrawingElement): el is ChartElement => el.type === 'chart';
/** A function plot on the canvas (`plot-element.ts`). */
export const isPlot = (el: DrawingElement): el is PlotElement => el.type === 'plot';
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

/** Checks the parts of an element the editor relies on; anything else is kept untouched. */
export function isElement(value: unknown): value is DrawingElement {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const el = value as Record<string, unknown>;
	const known = ['rectangle', 'ellipse', 'diamond', 'frame', 'text', 'image', 'icon', 'chart', 'plot', 'embed', 'line', 'arrow', 'stroke'];
	if (typeof el.id !== 'string' || !el.id || !known.includes(el.type as string)) return false;
	for (const key of ['x', 'y', 'w', 'h']) if (typeof el[key] !== 'number' || !Number.isFinite(el[key])) return false;
	// (A chart's definition is checked where it's drawn, so a newer kind of data still loads and moves.)
	if (el.type === 'plot' && typeof el.plot !== 'string') return false;
	if (el.type === 'embed' && typeof el.src !== 'string') return false;
	if (el.type === 'chart' && (typeof el.chart !== 'object' || el.chart === null || Array.isArray(el.chart))) return false;
	if (el.type === 'line' || el.type === 'arrow' || el.type === 'stroke') {
		if (!Array.isArray(el.points) || el.points.some((p) => !Array.isArray(p) || p.some((n) => typeof n !== 'number'))) return false;
	}
	return true;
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

/** An `<o-N>` or `</o-N>` mark tag (not an escaped `\<o-N>`). */
const markTag = /(?<!\\)<\/?o-\d{1,6}>/g;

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

/** Elements with text in them, in the order they are saved. */
export const textsOf = (drawing: Drawing) => drawing.elements.filter((el) => hasWords(el.text));
