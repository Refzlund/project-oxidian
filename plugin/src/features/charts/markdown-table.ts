/*
	──────────────────────────────
	   Markdown tables as chart data
	──────────────────────────────
	Finds a note's Markdown tables and their block ids (`^costs`), reads their cells, and builds the
	edit that turns one into a chart. Pure text work, so it reads the open editor's unsaved text as
	well as a file's.

	→ KEY: a table's block id is a line holding only `^id` straight after the table, or after one blank
	  line; that is where Obsidian reads it, and where "Chart from this table" writes one.
	→ GOTCHA: a cell splits at every `|` not written `\|` — as in Obsidian, `[[Note|alias]]` and
	  `{{Picture|100}}` inside a table must escape theirs, and they come back unescaped here.
	→ NOTE: only top-level tables count; a table inside a callout or quote (`> | a |`) is not read.
*/

import { chartBlock } from './block-source'
import type { ChartDefinition } from './definition'

/** One Markdown table in a note. */
export interface MarkdownTable {
	/** Its first and last line, 0-based (the header row and the last body row). */
	startLine: number
	endLine: number
	/** The offset of its first character and of the end of its last line (before the line break). */
	from: number
	to: number
	/** The header row then the body rows, as written (the delimiter row left out), `\|` unescaped. */
	rows: string[][]
	/** The offset where each of `rows` starts, for working out `{{…}}` in it at its place in the note. */
	rowOffsets: number[]
	/** Its block id without the `^`, or `null`. */
	id: string | null
	/** The line holding `^id`, or `null`. */
	idLine: number | null
}

/** A delimiter row: `| --- | :-: |`, with at least one pipe or dash group. */
const delimiterRow = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
/** A line holding only a block id. */
const blockIdLine = /^\s*\^([A-Za-z0-9-]+)\s*$/

/**
 * Splits a table row into its cells.
 * @param line - one row, with or without its outer pipes
 * @returns each cell's text, trimmed, with `\|` turned back into `|`
 */
export function splitRow(line: string): string[] {
	let body = line.trim()
	if (body.startsWith('|')) body = body.slice(1)
	if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1)
	const cells: string[] = []
	let current = ''
	for (let i = 0; i < body.length; i++) {
		const c = body[i]
		if (c === '\\' && body[i + 1] === '|') {
			current += '|'
			i++
		} else if (c === '|') {
			cells.push(current.trim())
			current = ''
		} else {
			current += c
		}
	}
	cells.push(current.trim())
	return cells
}

/**
 * The top-level Markdown tables of a note, with their block ids.
 * @param text - the whole note; frontmatter and fenced code are skipped
 */
export function findTables(text: string): MarkdownTable[] {
	const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
	const starts: number[] = []
	let offset = 0
	for (const line of text.split('\n')) {
		starts.push(offset)
		offset += line.length + 1
	}

	const tables: MarkdownTable[] = []
	let fence: string | null = null
	let i = 0
	if (lines[0] === '---') {
		i = 1
		while (i < lines.length && lines[i] !== '---' && lines[i] !== '...') i++
		i++
	}
	const isRow = (line: string | undefined) => line !== undefined && line.includes('|') && line.trim() !== '' && !/^\s*>/.test(line)
	for (; i < lines.length; i++) {
		const line = lines[i]
		const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
		if (fence) {
			if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null
			continue
		}
		if (open) {
			fence = open[1]
			continue
		}
		// (A delimiter row needs a pipe: `---` alone under a line is a heading's underline, not a table.)
		const delimiter = lines[i + 1] ?? ''
		if (!isRow(line) || !delimiterRow.test(delimiter) || !delimiter.includes('-') || !delimiter.includes('|')) continue

		const startLine = i
		const rowLines = [i]
		let end = i + 1
		while (isRow(lines[end + 1]) && !delimiterRow.test(lines[end + 1])) {
			end++
			rowLines.push(end)
		}
		let id: string | null = null
		let idLine: number | null = null
		for (const at of [end + 1, end + 2]) {
			const m = blockIdLine.exec(lines[at] ?? '')
			if (m && (at === end + 1 || lines[end + 1].trim() === '')) {
				id = m[1]
				idLine = at
				break
			}
		}
		tables.push({
			startLine,
			endLine: end,
			from: starts[startLine],
			to: starts[end] + lines[end].length,
			rows: rowLines.map((n) => splitRow(lines[n])),
			rowOffsets: rowLines.map((n) => starts[n]),
			id,
			idLine
		})
		i = end
	}
	return tables
}

/** The table a line (0-based) is part of, the header, delimiter and body rows all counting. */
export function tableAtLine(tables: readonly MarkdownTable[], line: number): MarkdownTable | null {
	return tables.find((t) => line >= t.startLine && line <= t.endLine) ?? null
}

/** The block ids a note's tables carry, in order. */
export const tableIds = (tables: readonly MarkdownTable[]) => tables.flatMap((t) => (t.id ? [t.id] : []))

/** The first `chart-data-N` id (N from 1) that the note doesn't use anywhere yet. */
export function nextTableId(text: string): string {
	for (let n = 1; ; n++) {
		const id = `chart-data-${n}`
		if (!new RegExp(`\\^${id}(?![A-Za-z0-9-])`).test(text)) return id
	}
}

/** Strips the wrapping that doesn't change a cell's meaning: bold, italics and inline code markers. */
function unwrap(text: string): string {
	let out = text.trim()
	for (;;) {
		const m = /^(\*\*|__|\*|_|`)(.+)\1$/.exec(out)
		if (!m) return out
		out = m[2].trim()
	}
}

/** Currency signs and codes that may stand before or after a number (`$5`, `5 €`, `DKK 120`, `120 kr.`). */
const currency = '(?:[$€£¥₹₩₽¢]|kr\\.?|(?:USD|EUR|GBP|DKK|SEK|NOK|CHF|JPY)\\b)'
const looseNumber = new RegExp(`^([-+−]?)\\s*${currency}?\\s*([-+−]?)\\s*((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)\\s*(%?)\\s*${currency}?$`, 'i')

/**
 * A cell's text as a number, the way people write numbers in tables.
 * @param text - `1,234.5`, `12%` (→ 12, so the chart reads like the table), `$5`, `\$5`, `5 €`, `(12)` (→ −12), `**7**`
 * @returns the number, or `null` when the text isn't one (labels, dates, `1.234,5`)
 */
export function readLooseNumber(text: string): number | null {
	let body = unwrap(text).replace(/\\(.)/g, '$1')
	let sign = 1
	const accounting = /^\((.+)\)$/.exec(body)
	if (accounting) {
		body = accounting[1]
		sign = -1
	}
	const m = looseNumber.exec(body.trim())
	if (!m) return null
	const negative = (m[1] === '-' || m[1] === '−') !== (m[2] === '-' || m[2] === '−')
	const value = Number(m[3].replace(/,/g, ''))
	if (!Number.isFinite(value)) return null
	return sign * (negative ? -value : value)
}

/** Whether a table cell may hold a number once worked out: a plain number, or a variable or `{{…}}`. */
const mayBeNumber = (cell: string) => readLooseNumber(cell) !== null || /\{\{|\\?\$[\p{L}_]/u.test(cell)

/**
 * A chart of a table: its first column as the labels, every other column holding numbers as a series.
 * @param table - the table, header row first
 * @param id - the block id the chart will read it by
 */
export function chartForTable(table: Pick<MarkdownTable, 'rows'>, id: string): ChartDefinition {
	const [header = [], ...body] = table.rows
	const width = Math.max(header.length, ...body.map((r) => r.length))
	const series: { column: number }[] = []
	for (let column = 1; column < width; column++) {
		if (body.some((row) => mayBeNumber(row[column] ?? ''))) series.push({ column })
	}
	const only = series.length === 1 ? unwrap(header[series[0].column] ?? '') : ''
	return {
		type: 'column',
		title: only || 'Chart',
		data: { table: id },
		x: 0,
		...(series.length ? { series } : {})
	}
}

/**
 * The one edit that turns a table into a chart: a block id for the table when it has none, then a
 * chart block reading it, under the table.
 * @param text - the note
 * @param table - one of `findTables(text)`
 * @returns where to insert what (nothing is replaced), and the table's id
 */
export function chartFromTableEdit(text: string, table: MarkdownTable): { at: number; insert: string; id: string } {
	const lines = text.split('\n')
	const lineEnd = (line: number) => {
		let offset = 0
		for (let n = 0; n < line; n++) offset += lines[n].length + 1
		return offset + lines[line].replace(/\r$/, '').length
	}
	const id = table.id ?? nextTableId(text)
	const after = table.idLine ?? table.endLine
	const at = lineEnd(after)
	const next = lines[after + 1]
	const tail = next !== undefined && next.trim() !== '' ? '\n' : ''
	const block = chartBlock(chartForTable(table, id))
	const insert = table.id ? `\n\n${block}${tail}` : `\n^${id}\n\n${block}${tail}`
	return { at, insert, id }
}
