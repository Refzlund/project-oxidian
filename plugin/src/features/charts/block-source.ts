/*
	──────────────────────────────
	     The `oxidian-chart` block
	──────────────────────────────
	How a chart sits in a note: an `oxidian-chart` code block holding its definition as JSON. Written a
	few lines long, title and description first, so a note read without the plugin still says what the
	chart was; typed rows go one per line, so a changed value is a one-line diff.

	→ KEY: `parseChartSource(serializeChart(d))` gives `d` back (minus `undefined` fields); unknown fields
	  are kept, after the known ones, in the order they came.
	→ GOTCHA: a backtick inside a string is written as ```, so a title holding three of them can't
	  close the code fence early.
*/

import { chartTypes, defaultChart, isChartDefinition, type ChartDefinition } from './definition'

/** The code block language of a chart in a note. */
export const chartLanguage = 'oxidian-chart'

/** What a block's text holds: a chart, or a sentence saying why it can't be read. */
export type ParsedChartSource = { definition: ChartDefinition } | { error: string }

/**
 * Reads a chart block's text.
 * @param source - the text between the fences; empty (a block nobody has set up) gives `defaultChart()`
 * @returns the definition, or an error in plain words (invalid JSON, an unknown type, no data)
 */
export function parseChartSource(source: string): ParsedChartSource {
	if (source.trim() === '') return { definition: defaultChart() }
	let parsed: unknown
	try {
		parsed = JSON.parse(source)
	} catch (error) {
		return { error: `The chart can't be read: ${(error as Error).message}` }
	}
	if (isChartDefinition(parsed)) return { definition: parsed }
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { error: 'The chart block should hold one JSON object, { … }.' }
	const def = parsed as Record<string, unknown>
	if (!chartTypes.includes(def.type as never)) {
		return { error: `Unknown chart type ${JSON.stringify(def.type ?? null)}. Use one of: ${chartTypes.join(', ')}.` }
	}
	return { error: 'The chart has no "data": use {"rows": […]}, {"table": "id"} or {"range": "{{Budget:A1:C4}}"}.' }
}

/** The fields written first, in this order; any others follow in the order they came. */
const keyOrder = ['title', 'description', 'type', 'data', 'headers', 'x', 'series', 'stacked', 'legend', 'axes', 'labels', 'height']

/**
 * A value as one line of JSON, with a space after `:` and `,` so it reads like prose.
 * @param value - any JSON value; `undefined` members of objects are left out, as `JSON.stringify` does
 */
export function compactJson(value: unknown): string {
	if (value === null || typeof value !== 'object') {
		const text = JSON.stringify(value ?? null)
		return typeof value === 'string' ? text.replace(/`/g, '\\u0060') : text
	}
	if (Array.isArray(value)) return `[${value.map((v) => compactJson(v === undefined ? null : v)).join(', ')}]`
	const parts = Object.entries(value)
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `${compactJson(k)}: ${compactJson(v)}`)
	return `{${parts.join(', ')}}`
}

/**
 * The text of a chart block (without its fences): one field per line, typed rows and series one per line.
 * @param definition - the chart; fields that are `undefined` are left out
 */
export function serializeChart(definition: ChartDefinition): string {
	const record = definition as Record<string, unknown>
	const keys = [...keyOrder.filter((k) => k in record), ...Object.keys(record).filter((k) => !keyOrder.includes(k))]
	const lines: string[] = []
	for (const key of keys) {
		const value = record[key]
		if (value === undefined) continue
		lines.push(`\t${compactJson(key)}: ${fieldText(key, value)}`)
	}
	return `{\n${lines.join(',\n')}\n}`
}

/** One field's value: lists of rows and series a line each, everything else on one line. */
function fieldText(key: string, value: unknown): string {
	if (key === 'data' && isRowsOnly(value)) return `{"rows": ${listText(value.rows, '\t')}}`
	if (key === 'series' && Array.isArray(value)) return listText(value, '\t')
	return compactJson(value)
}

/** Whether a data source holds rows and nothing else (other shapes are written on one line). */
function isRowsOnly(value: unknown): value is { rows: unknown[] } {
	if (typeof value !== 'object' || value === null) return false
	const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined)
	return keys.length === 1 && keys[0] === 'rows' && Array.isArray((value as { rows: unknown }).rows)
}

/** A list with one item per line, indented one step deeper than `indent`. */
function listText(items: unknown[], indent: string): string {
	if (items.length === 0) return '[]'
	return `[\n${items.map((item) => `${indent}\t${compactJson(item)}`).join(',\n')}\n${indent}]`
}

/** A whole fenced block for a chart, ready to put into a note. */
export const chartBlock = (definition: ChartDefinition) => `\`\`\`${chartLanguage}\n${serializeChart(definition)}\n\`\`\``

/** Where one chart block sits in a note's text. */
export interface ChartBlockSpan {
	/** The start of its opening fence line. */
	from: number
	/** The end of its closing fence line (before the line break), or the end of the text when unclosed. */
	to: number
	/** The text between the fences. */
	source: string
	/** Where `source` starts. */
	contentFrom: number
	/** Whether it has a closing fence (an unclosed one runs to the end of the note and isn't written back). */
	closed: boolean
}

/**
 * Finds the `oxidian-chart` blocks of a note, as Obsidian does: top-level fences only, so a block inside a
 * callout, quote or list (`> ```…`) is not found, and so isn't written back.
 * @param text - the whole note; its frontmatter is skipped
 */
export function findChartBlocks(text: string): ChartBlockSpan[] {
	const blocks: ChartBlockSpan[] = []
	let offset = 0
	let index = 0
	let inFrontmatter = false
	let fence: { marker: string; language: string; from: number; contentFrom: number } | null = null

	for (const line of text.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		const content = line.replace(/\r$/, '')
		if (index++ === 0 && content === '---') {
			inFrontmatter = true
			continue
		}
		if (inFrontmatter) {
			if (content === '---' || content === '...') inFrontmatter = false
			continue
		}
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`)
			if (!close.test(content)) continue
			if (fence.language === chartLanguage) {
				blocks.push({
					from: fence.from,
					to: lineStart + content.length,
					source: text.slice(fence.contentFrom, Math.max(fence.contentFrom, lineStart - 1)),
					contentFrom: fence.contentFrom,
					closed: true
				})
			}
			fence = null
			continue
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content)
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), from: lineStart, contentFrom: Math.min(offset, text.length) }
	}
	if (fence?.language === chartLanguage) {
		blocks.push({ from: fence.from, to: text.length, source: text.slice(fence.contentFrom), contentFrom: fence.contentFrom, closed: false })
	}
	return blocks
}

/**
 * The block whose text is `source`, nearest `near` when several hold the same text.
 * @param near - an offset in the note (from Obsidian's section info); without it, only a unique match counts
 * @returns the block, or `null` when none (or, without `near`, more than one) matches
 */
export function locateChartBlock(text: string, source: string, near?: number): ChartBlockSpan | null {
	const wanted = source.replace(/\r/g, '').trim()
	const matches = findChartBlocks(text).filter((b) => b.source.replace(/\r/g, '').trim() === wanted)
	if (!matches.length) return null
	if (near === undefined) return matches.length === 1 ? matches[0] : null
	return matches.reduce((best, b) => (Math.abs(b.from - near) < Math.abs(best.from - near) ? b : best))
}

/** The default height of a chart in a note, in px, when its definition gives none. */
export const defaultChartHeight = 300
/** Below this width a chart in a note shrinks its height too, keeping its shape. */
export const fullChartWidth = 600
/** The least height a shrinking chart keeps, so its labels still fit. */
export const minChartHeight = 140

/**
 * The size of a chart (or a function plot) drawn in a note.
 * @param definition - its `height` (px, 80–2000) is the height at full width; absent or unusable: 300
 * @param width - the width the note gives it, in px
 * @returns the box to draw in: `width` wide; narrower than `fullChartWidth`, proportionally shorter
 */
export function chartBlockSize(definition: ChartDefinition | { height?: number }, width: number): { width: number; height: number } {
	const written = definition.height
	const height = typeof written === 'number' && Number.isFinite(written) && written >= 80 && written <= 2000 ? written : defaultChartHeight
	const scaled = width < fullChartWidth ? Math.max(minChartHeight, Math.round((height * width) / fullChartWidth)) : height
	return { width: Math.max(0, Math.floor(width)), height: Math.min(height, scaled) }
}
