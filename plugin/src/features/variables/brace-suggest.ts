/*
	──────────────────────────────
	   What a `{{` can hold
	──────────────────────────────
	Typing in a `{{…}}` (in a note, a drawing's text or a spreadsheet cell) lists what can go there: a
	calculation (`=`), an assignment (`$name = …`), the variables readable there and the note's
	properties, each with its value. What's typed after `{{` narrows the list. Pure: each place gives the
	names and values it can read (`brace-editor.ts` for notes and drawings, `sheets/editor-assist.svelte.ts`
	for cells), and decides where nothing is listed (code, a `'` cell).

	→ KEY: once the `{{…}}` holds `=`, `:`, `|` or a second `$`, it is a calculation or another note's
	  reference: nothing is listed, and the function help takes over.
	→ NOTE: a brace already typed out in full (`{{$total}}`, `{{Location}}`) lists nothing, so Enter
	  finishes the cell (or the line) instead of picking what is already there.
*/

import { openBracesAt, type BraceEdit } from './brace-pairing'
import { formatValue, type Result } from './expression'
import { exactVariablesProperty } from './saved-values'
import { variablesProperty } from './service'
import { drawingProperty } from '../drawings/format'
import { sheetProperty } from '../sheets/format'

/** The `{{…` being typed at the caret. */
export interface BraceQuery {
	/** Just after the `{{`. */
	start: number
	/** What is typed between the `{{` and the caret. */
	query: string
	/** Whether a `}}` already closes it right after the caret (it is added when an entry is picked otherwise). */
	closed: boolean
	/** Inside another `{{` still open on the line (a reference in a calculation, `{{=SUM({{…`). */
	nested: boolean
}

/** A name a `{{…}}` can read, with its value as text. */
export interface BraceSource {
	name: string
	value: string
}

/** What can be read where the `{{` is typed, for the list. */
export interface BraceSources {
	/** Offer `=` and `$name = …` (not where the `{{` is a reference inside a calculation). */
	calculations: boolean
	/** The variables readable there, in the order to list them. */
	variables: readonly BraceSource[]
	/** The note's own properties. */
	properties: readonly BraceSource[]
}

/** What an entry of the list is: shown differently, inserted the same way. */
export type BraceSuggestionKind = 'calculation' | 'assignment' | 'variable' | 'property'

/** One entry of the list. */
export interface BraceSuggestion {
	kind: BraceSuggestionKind
	/** What the list shows as its name. */
	label: string
	/** What replaces the typed text when picked; the caret goes after it. */
	insert: string
	/** A variable's or property's value, or what a calculation or an assignment does. */
	detail: string
}

/** What a typed query can't hold and still be a name being looked up. */
const notAName = /[{}=|:\\\n]/

/**
 * The `{{` being typed into at the caret, or null. Null when the caret isn't after an unclosed `{{` on
 * its line, when what follows the caret is more of the brace's text (the caret was clicked into a
 * finished one), and once what's typed makes it a calculation or another note's reference.
 *
 * @example braceQueryAt('Total: {{$to}}', 12) // { start: 9, query: '$to', closed: true, nested: false }
 */
export function braceQueryAt(text: string, caret: number): BraceQuery | null {
	const opened = openBracesAt(text, caret)
	const open = opened[opened.length - 1]
	if (open === undefined) return null
	const query = text.slice(open + 2, caret)
	const name = typedName(query)
	if (notAName.test(name)) return null
	// A `$` is only the variable's own, at the start: `$a$b` and `Note$x` are no name being typed here.
	if (name.indexOf('$', 1) !== -1 || (!name.startsWith('$') && name.includes('$'))) return null

	const lineEnd = text.indexOf('\n', caret)
	const rest = text.slice(caret, lineEnd === -1 ? undefined : lineEnd)
	const closed = rest.startsWith('}}')
	// Text then `}}` after the caret: the caret is inside a finished brace, not at the end of what's typed.
	const nextOpen = rest.indexOf('{{')
	if (!closed && rest.slice(0, nextOpen === -1 ? undefined : nextOpen).includes('}}')) return null
	return { start: open + 2, query, closed, nested: opened.length > 1 }
}

/** How well a name matches what's typed: 0 starts with it, 1 contains it, -1 neither. Case doesn't matter. */
function matchRank(name: string, typed: string): number {
	const lower = name.toLowerCase()
	if (lower.startsWith(typed)) return 0
	return lower.includes(typed) ? 1 : -1
}

/**
 * The entries for a query, best first, at most `limit`: names starting with what's typed before names
 * containing it; within those, the calculation and the assignment (offered only before anything is
 * typed), then variables, then properties, each in the order given. Nothing when what's typed is already
 * an entry in full (see the file's NOTE).
 */
export function braceSuggestions(at: BraceQuery, sources: BraceSources, limit = 10): BraceSuggestion[] {
	const typed = typedName(at.query)
	const dollar = typed.startsWith('$')
	const needle = (dollar ? typed.slice(1) : typed).toLowerCase()

	const entries: BraceSuggestion[] = []
	if (sources.calculations && !typed) {
		entries.push({ kind: 'calculation', label: '=', insert: '=', detail: 'Calculation: shows the result' })
		entries.push({ kind: 'assignment', label: '$name = …', insert: '$', detail: 'Assignment: names the result' })
	}
	for (const v of sources.variables) entries.push({ kind: 'variable', label: `$${v.name}`, insert: `$${v.name}`, detail: v.value })
	if (!dollar) for (const p of sources.properties) entries.push({ kind: 'property', label: p.name, insert: p.name, detail: p.value })

	if (entries.some((entry) => entry.insert === typed && (entry.kind === 'variable' || entry.kind === 'property'))) return []
	const order: Record<BraceSuggestionKind, number> = { calculation: 0, assignment: 1, variable: 2, property: 3 }
	return entries
		.map((entry, index) => ({ entry, index, rank: entry.kind === 'variable' || entry.kind === 'property' ? matchRank(entry.insert.replace(/^\$/, ''), needle) : 0 }))
		.filter((scored) => scored.rank >= 0)
		.sort((a, b) => a.rank - b.rank || order[a.entry.kind] - order[b.entry.kind] || a.index - b.index)
		.slice(0, limit)
		.map((scored) => scored.entry)
}

/**
 * Writes a picked entry over what was typed after `{{` (spaces typed first stay), closing the brace with
 * `}}` if it wasn't. The caret goes after the entry, before the `}}`: after `$total` (finished; Enter
 * finishes the cell), after `=` (the calculation is typed next), after `$` (the new name is typed next).
 * Null outside a `{{` being typed.
 *
 * @example completeBrace('Total: {{$to}}', 12, { kind: 'variable', label: '$total', insert: '$total', detail: '' })
 * // { from: 9, to: 12, insert: '$total', caret: 15, caretEnd: 15 }
 */
export function completeBrace(text: string, caret: number, suggestion: BraceSuggestion): BraceEdit | null {
	const at = braceQueryAt(text, caret)
	if (!at) return null
	const from = at.start + (at.query.length - at.query.trimStart().length)
	// (A `\$` the note's auto-escape typed stays: there a bare `$` could start inline maths.)
	const escaped = at.query.trimStart().startsWith('\\$') && suggestion.insert.startsWith('$')
	const insert = (escaped ? '\\' : '') + suggestion.insert
	const end = from + insert.length
	return { from, to: caret, insert: insert + (at.closed ? '' : '}}'), caret: end, caretEnd: end }
}

/**
 * What's typed after `{{` as a name: without the spaces before it, and a `\$` (the note's auto-escape of
 * `$` against inline maths, which a `{{\$x}}` reads as `$x`) read as `$`.
 */
function typedName(query: string): string {
	return query.trimStart().replace(/^\\(?=\$)/, '')
}

/** A value as the list shows it: a list as `a, b`, an error as its text. */
export function shownValue(result: Result): string {
	return 'error' in result ? result.error : formatValue(result.value)
}

/** The bits of a note's evaluation (`evaluate.ts`) the list reads. */
export interface VariablesSeen {
	assignments: readonly { name: string; end: number }[]
	valueAt(name: string, position: number): Result
}

/**
 * The variables assigned ABOVE `position` (each assignment ended by then), each once, in the order first
 * assigned, with its value as seen there: what a `{{$x}}` at `position` reads. An assignment the position
 * is inside (`$y = 2 * {{|`) isn't offered: it can't read itself.
 */
export function variablesBefore(seen: VariablesSeen, position: number): BraceSource[] {
	const names = new Set<string>()
	for (const assignment of seen.assignments) if (assignment.end <= position) names.add(assignment.name)
	return [...names].map((name) => ({ name, value: shownValue(seen.valueAt(name, position)) }))
}

/** `outside`, then `own`; a name both hold is listed once, where `own` has it (assigned later, so its value counts). */
export function mergeVariables(outside: readonly BraceSource[], own: readonly BraceSource[]): BraceSource[] {
	const ownNames = new Set(own.map((v) => v.name))
	return [...outside.filter((v) => !ownNames.has(v.name)), ...own]
}

/** A property name a `{{…}}` can name on its own: `:` would name another note, `$` a variable, `|` options. */
const addressable = /^[^{}:$|\\\n]+$/

/**
 * A note's properties as a `{{…}}` reads them, from its frontmatter: each with its value as text (a list
 * as `a, b`). Left out: a spreadsheet's or drawing's own flag, the saved `variables` and `variables exact` (only other notes read those,
 * `sheets/cells-service.ts`), empty values, and names a `{{…}}` can't hold on their own.
 */
export function propertySources(frontmatter: Record<string, unknown> | null | undefined): BraceSource[] {
	if (!frontmatter) return []
	const out: BraceSource[] = []
	for (const [name, value] of Object.entries(frontmatter)) {
		const lower = name.trim().toLowerCase()
		if (name === sheetProperty || name === drawingProperty || lower === variablesProperty || lower === exactVariablesProperty) continue
		if (!addressable.test(name) || name.trim() !== name) continue
		if (value === null || value === undefined || value === '') continue
		out.push({ name, value: formatValue(value) })
	}
	return out
}
