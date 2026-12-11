/** The drawing's data: plain objects, saved one element per line (see `format.ts`). Shared by the plugin, the server and the app. */

import type { ChartDefinition } from './chart';
import type { Brush, InkPoint, WidthSource } from './ink';
import type { MindLink } from './mind';

export const drawingVersion = 1;

export type BoxType = 'rectangle' | 'ellipse' | 'diamond' | 'frame' | 'text' | 'image' | 'icon' | 'chart' | 'plot';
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
	/** An image's file: its path in the vault. */
	src?: string;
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
	const known = ['rectangle', 'ellipse', 'diamond', 'frame', 'text', 'image', 'icon', 'chart', 'plot', 'line', 'arrow', 'stroke'];
	if (typeof el.id !== 'string' || !el.id || !known.includes(el.type as string)) return false;
	for (const key of ['x', 'y', 'w', 'h']) if (typeof el[key] !== 'number' || !Number.isFinite(el[key])) return false;
	// (A chart's definition is checked where it's drawn, so a newer kind of data still loads and moves.)
	if (el.type === 'plot' && typeof el.plot !== 'string') return false;
	if (el.type === 'chart' && (typeof el.chart !== 'object' || el.chart === null || Array.isArray(el.chart))) return false;
	if (el.type === 'line' || el.type === 'arrow' || el.type === 'stroke') {
		if (!Array.isArray(el.points) || el.points.some((p) => !Array.isArray(p) || p.some((n) => typeof n !== 'number'))) return false;
	}
	return true;
}

/** Elements with text in them, in the order they are saved. */
export const textsOf = (drawing: Drawing) => drawing.elements.filter((el) => typeof el.text === 'string' && el.text.trim() !== '');
