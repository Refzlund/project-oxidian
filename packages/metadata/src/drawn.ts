import { nestedTooDeep } from './json-depth';
import type { OwnLines, OwnMark } from './state';

/*
	──────────────────────────────
	 What our blocks surely show
	──────────────────────────────
	The files the plugin draws for a line of a drawing, a sheet, the notes beside a PDF or a section of comments, as it
	reads that line itself (packages/drawing model.ts and format.ts, packages/comments, the plugin's sheets/format.ts and
	pdf/core/companion.ts). Only these open a file; whatever else is named in a block is in doubt (shows.ts).

	- Drawing, a line for each element: an image its `src`, a picture's path; an embed its `src`, a vault link; a PDF's
	  region its `link`. Shapes, lines, texts and quotes show their `text` as Markdown. No other kind shows a file: not a
	  frame, an icon, a chart, a plot, a stroke, a pin or a moved part of a page, whatever `src` or `text` stands in it.
	- Notes beside a PDF: the same elements, on a page of it. Its own kinds (highlights and such) show none.
	- Sheet: a cell its `input` as Markdown, unless it's a formula, and a part of a PDF its `link`; on a tab that is there.
	- Comments: a message its `text` as Markdown, once the section is closed.
	- Any other block (a plot, a chart) shows no file.

	→ KEY: the line is whole JSON, it says all that the plugin asks of one, and the block stands where the plugin finds it.
	  Of two lines for one thing only the first is drawn (of a message, the later one), so a second is in doubt.
	→ NOTE: a new kind that shows a file is in doubt until it's here: that keeps it as closed as the note, and opens nothing.
*/

/** Reads a text's embeds as Obsidian reads them. */
export type EmbedsOf = (text: string) => Iterable<string>;
type Show = (name: string) => void;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';

/** The longest line that is read; from a longer one on, the block's lines are in doubt. (A stroke has no file, however long it is.) */
const LINE_MAX = 64 << 10;
/** Most lines whose ids are held; with more, the ones after them are in doubt. */
const SEEN_MAX = 2000;
/** Characters of an id that are held (`sign`). */
const SIGN = 3;
/** Most names of a section of comments that is still open. */
const HELD_MAX = 1000;

const STROKE = '"type":"stroke"';
/** By where a stroke has said that it's one, as the plugin writes it. */
const STROKE_BY = 64;

/** What may stand before a block's fence on its line: up to 3 spaces, the `>` of a quote and the marks of lists. */
export const LEAD = /^ {0,3}(?:(?:>|(?:[-*+]|\d{1,9}[.)])[ \t]) {0,4})*$/;
const LIST = /[-*+.)]/;

/** The strict reading of a block that opens here; undefined where the plugin finds none. */
export function newOwnLines({ c, lead }: OwnMark): OwnLines | undefined {
	if (lead === undefined || (c === '<' && !/^ {0,3}$/.test(lead))) return undefined;
	const under = lead.includes('>') ? '>' : LIST.test(lead) ? '-' : undefined;
	return { kind: null, text: '', seen: '', ...(under && { under }) };
}

/**
 * Reads one character of a block for what it surely shows; a line that is skipped (`skips`), only its line break.
 * @param ends - what closes the block
 * @param closes - at a line break: whether the line was the block's closing one
 * @returns whether more of it may be sure
 */
export function ownChar(own: OwnLines, c: string, ends: string, closes: boolean, show: Show, embedsOf: EmbedsOf): boolean {
	if (c !== '\n') {
		own.text += c;
		if (own.text.length === STROKE_BY && own.text.includes(STROKE)) own.skips = true;
		return own.skips || own.text.length <= LINE_MAX;
	}
	const { text, skips } = own;
	own.text = '';
	// (Not deleted: every character asks for it, and that would make asking slow.)
	own.skips = undefined;
	if (closes) {
		if (own.kind === 'comments' && text.trim() === ends) for (const held of own.held ?? []) show(held.slice(SIGN));
		return false;
	}
	if (skips) return true;
	if (own.kind === null) {
		own.kind = ends === '-->' ? (text.trim() ? null : 'comments') : (/^(drawing|sheet|pdf)(?:\s[^`]*)?$/i.exec(text)?.[1]!.toLowerCase() ?? null);
		return own.kind !== null;
	}
	const line = lineOf(text, own.under);
	if (line === null || own.seen.length >= SEEN_MAX * SIGN) return false;
	const value = read(line, own.kind);
	if (value) KINDS[own.kind]!(value, own, show, embedsOf);
	return true;
}

/** A line without the marks of the quote the block is in; null when it's in that no more. */
function lineOf(text: string, under: OwnLines['under']): string | null {
	if (under === '>') return /^ {0,3}>/.test(text) ? text.replace(/^[\s>]+/, '') : null;
	return under === '-' && /^\S/.test(text) ? null : text;
}

/** The blocks in which the plugin leaves a line alone that is nested too deep to be written again, as it does half a line. */
const LEFT_ALONE = new Set(['drawing', 'sheet']);

/**
 * → NOTE: facts of a note from before lines nested too deep were left alone here say what they said then, until the note is
 *   edited. Nobody writes such a line, so it isn't worth having every note read again (FACTS_READER).
 */
function read(line: string, kind: string): Json | null {
	if (!/^\s*\{/.test(line) || (LEFT_ALONE.has(kind) && nestedTooDeep(line))) return null;
	try {
		const value: unknown = JSON.parse(line);
		return isRecord(value) ? value : null;
	} catch (e) {
		// RECOVER: half a line, which the plugin leaves alone too.
		if (e instanceof SyntaxError) return null;
		throw e;
	}
}

type Reads = (value: Json, own: OwnLines, show: Show, embedsOf: EmbedsOf) => void;
const KINDS: Record<string, Reads> = { drawing: drawingLine, pdf: pdfLine, sheet: sheetLine, comments: commentLine };

/** Notes that a line stands for this. Returns whether it's the first that does. */
function isFirst(own: OwnLines, key: string): boolean {
	const by = sign(key);
	if (hasSign(own.seen, by)) return false;
	own.seen += by;
	return true;
}

function hasSign(seen: string, by: string): boolean {
	for (let i = seen.indexOf(by); i >= 0; i = seen.indexOf(by, i + 1)) if (i % SIGN === 0) return true;
	return false;
}

const SIGNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** What is held of an id: few characters, as a block can have many. (Two ids may have the same: the second is in doubt then.) */
function sign(key: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
	hash ^= hash >>> 15;
	return SIGNS[hash & 63]! + SIGNS[(hash >>> 6) & 63]! + SIGNS[(hash >>> 12) & 63]!;
}

/** The elements that show their text. */
const WITH_TEXT = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'quote', 'line', 'arrow']);
/** The pictures that a drawing shows. */
const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const WEB = /^\s*[a-z][a-z\d+.-]*:/i;

function drawingLine(value: Json, own: OwnLines, show: Show, embedsOf: EmbedsOf): void {
	if (isText(value.id) && value.id) return element(value, own, show, embedsOf);
	// A whole drawing on one line, which only the first line without an id can be.
	if (!('version' in value) || own.header) return;
	own.header = true;
	if (Array.isArray(value.elements)) for (const el of value.elements) if (isRecord(el) && isText(el.id) && el.id) element(el, own, show, embedsOf);
}

/** The kinds of line in the notes beside a PDF that are no elements of a drawing. */
const PDF_KINDS = new Set<unknown>(['highlight', 'quote', 'bookmark', 'cover', 'redaction', 'field', 'comment']);
const isCount = (value: unknown, least: number) => Number.isInteger(value) && (value as number) >= least;

function pdfLine(value: Json, own: OwnLines, show: Show, embedsOf: EmbedsOf): void {
	if (!isText(value.id) || !value.id) return;
	const isDrawn = isCount(value.page, 1) && isCount(value.map, 0) && value.unplaced === undefined && !PDF_KINDS.has(value.type);
	element(isDrawn ? value : { id: value.id }, own, show, embedsOf);
}

/** An element of a drawing: one that lacks what the plugin asks of its kind shows nothing. */
function element(el: Json, own: OwnLines, show: Show, embedsOf: EmbedsOf): void {
	if (!isFirst(own, el.id as string) || !['x', 'y', 'w', 'h'].every((key) => Number.isFinite(el[key]))) return;
	const { type, src, link, text } = el;
	if (type === 'image') {
		if (isText(src) && IMAGE.test(src) && !WEB.test(src)) show(src);
	} else if (type === 'embed') {
		if (isText(src) && !WEB.test(src) && !/[[\]|\n\r]/.test(src)) show(src.split('#', 1)[0]!.trim());
	} else if (type === 'pdf') showPdf(link, show);
	else if (isText(text) && WITH_TEXT.has(type as string)) {
		const isWhole = type === 'quote' ? isText(link) : (type !== 'line' && type !== 'arrow') || Array.isArray(el.points);
		if (isWhole) for (const name of embedsOf(text)) show(name);
	}
}

const CELL = /^\$?([A-Z]+)\$?([1-9]\d*)$/i;

function sheetLine(value: Json, own: OwnLines, show: Show, embedsOf: EmbedsOf): void {
	if (value.type === 'oxidian-sheet') return;
	const { sheet, cell, input } = value;
	const isTab = (tab: string) => hasSign(own.seen, sign(`sheet:${tab}`));
	const chart = [value.chart, value.plot, value.pdfPart].find(isText);
	if (chart !== undefined) {
		// (A part that has a chart's fields as well is left alone by the plugin.)
		const isPart = isText(value.pdfPart) && isRecord(value.anchor) && isText(value.on) && isTab(value.on) && !['chart', 'plot', 'sheet', 'definition'].some((key) => key in value);
		if (isFirst(own, `chart:${chart}`) && isPart) showPdf(value.link, show);
	} else if (isText(sheet) && isText(cell)) {
		const at = CELL.exec(cell);
		if (!at || !isFirst(own, `cell:${sheet}!${at[1]!.toUpperCase()}${at[2]}`)) return;
		if (isTab(sheet) && isText(input) && !/^\s*[=']/.test(input)) for (const name of embedsOf(input)) show(name);
	} else if (isText(sheet) && isText(value.name)) isFirst(own, `sheet:${sheet}`);
}

function commentLine(value: Json, own: OwnLines, _show: Show, embedsOf: EmbedsOf): void {
	const { type, id, text, edited } = value;
	if (type !== 'message' || !isText(text) || !['id', 'by', 'name', 'at', 'thread'].every((key) => isText(value[key])) || !(edited === undefined || isText(edited))) return;
	const by = sign(id as string);
	const held = own.held ?? [];
	// Which of two for one message is shown goes by when they were written: neither is sure.
	if (!isFirst(own, id as string)) own.held = held.filter((name) => !name.startsWith(by));
	else {
		const names = [...embedsOf(text)];
		if (names.length && held.length + names.length <= HELD_MAX) own.held = [...held, ...names.map((name) => by + name)];
	}
}

const WIKI = /^!?\[\[((?:[^\]\n]|\](?!\]))+)\]\]$/;
const MARKDOWN = /^!?\[(?:\\.|[^[\]\\\n])*\]\((?:<([^<>\n]*)>|((?:\\.|[^()\s\\]|\([^()\s]*\))*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)$/;

/** The PDF that a text links to, when it's one link and nothing else (the plugin's pdf/core/link.ts). */
function showPdf(link: unknown, show: Show): void {
	if (!isText(link)) return;
	const whole = link.trim();
	const wiki = WIKI.exec(whole)?.[1];
	const markdown = wiki === undefined ? MARKDOWN.exec(whole) : null;
	const path = wiki !== undefined ? wiki.split(/[#|]/, 1)[0]!.replace(/\\$/, '') : markdown ? decoded((markdown[1] ?? markdown[2]!).split('#', 1)[0]!) : '';
	if (/\.pdf\s*$/i.test(path) && !WEB.test(path)) show(path.trim());
}

/** A path as an address has it, `%20` and all. */
export function decoded(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch (e) {
		// RECOVER: a name with a % of its own.
		if (e instanceof URIError) return path;
		throw e;
	}
}
