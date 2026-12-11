import { describe, expect, test } from 'bun:test'
import { applyBraceEdit } from './brace-pairing'
import { braceQueryAt, braceSuggestions, completeBrace, propertySources, variablesBefore, type BraceSources } from './brace-suggest'

/** The query at the `|` in `marked`. */
const queryAt = (marked: string) => braceQueryAt(marked.replace('|', ''), marked.indexOf('|'))

const sources: BraceSources = {
	calculations: true,
	variables: [
		{ name: 'total', value: '1200' },
		{ name: 'tax', value: '0.25' },
		{ name: 'subtotal', value: '960' }
	],
	properties: [
		{ name: 'Location', value: 'Copenhagen' },
		{ name: 'Location Coordinates', value: '55.67, 12.56' },
		{ name: 'status', value: 'draft' }
	]
}

/** The labels listed at the `|` in `marked`. */
function listed(marked: string, from: BraceSources = sources): string[] {
	const at = queryAt(marked)
	return at ? braceSuggestions(at, from).map((entry) => entry.label) : []
}

describe('where a `{{` is being typed', () => {
	test('after an open `{{`, closed right after the caret or not', () => {
		expect(queryAt('{{|}}')).toEqual({ start: 2, query: '', closed: true, nested: false })
		expect(queryAt('Total: {{$to|')).toEqual({ start: 9, query: '$to', closed: false, nested: false })
		expect(queryAt('Total: {{$to|}} now')).toEqual({ start: 9, query: '$to', closed: true, nested: false })
	})

	test('several braces on a line: the one the caret is in', () => {
		expect(queryAt('{{$a}} and {{Lo|}}')).toEqual({ start: 13, query: 'Lo', closed: true, nested: false })
		expect(queryAt('{{Lo|}} and {{$b}}')).toEqual({ start: 2, query: 'Lo', closed: true, nested: false })
	})

	test('nothing after a closed brace, or with the caret clicked into the middle of a finished one', () => {
		expect(queryAt('{{$total}}|')).toBeNull()
		expect(queryAt('{{$total}} |')).toBeNull()
		expect(queryAt('{{$to|tal}}')).toBeNull()
		expect(queryAt('{{|$total}}')).toBeNull()
		expect(queryAt('plain| text')).toBeNull()
	})

	test('nothing once it is a calculation, an assignment, another note’s reference or has options', () => {
		expect(queryAt('{{=SU|}}')).toBeNull()
		expect(queryAt('{{$x = |}}')).toBeNull()
		expect(queryAt('{{Budget:A|}}')).toBeNull()
		expect(queryAt('{{Budget$x|}}')).toBeNull()
		expect(queryAt('{{$x|0.0|}}')).toBeNull()
	})

	test('not across lines', () => {
		expect(queryAt('{{a\nb|}}')).toBeNull()
		expect(queryAt('{{a}}\n{{|}}')).toEqual({ start: 8, query: '', closed: true, nested: false })
	})

	test('a `{{` inside another still open on the line is nested (a reference in a calculation)', () => {
		expect(queryAt('{{=SUM({{|}})}}')?.nested).toBe(true)
		expect(queryAt('{{$a}} {{|}}')?.nested).toBe(false)
	})
})

describe('what the list offers', () => {
	test('an empty `{{`: a calculation, an assignment, the variables, then the properties', () => {
		expect(listed('{{|}}')).toEqual(['=', '$name = …', '$total', '$tax', '$subtotal', 'Location', 'Location Coordinates', 'status'])
	})

	test('each with its value, or what it does', () => {
		const entries = braceSuggestions(queryAt('{{|}}')!, sources)
		expect(entries.find((e) => e.label === '$tax')?.detail).toBe('0.25')
		expect(entries.find((e) => e.label === 'Location')?.detail).toBe('Copenhagen')
		expect(entries[0].detail).toContain('Calculation')
		expect(entries[1].detail).toContain('Assignment')
	})

	test('no calculation or assignment where the place says not (a reference inside one)', () => {
		expect(listed('{{|}}', { ...sources, calculations: false })).toEqual(['$total', '$tax', '$subtotal', 'Location', 'Location Coordinates', 'status'])
	})

	test('what’s typed narrows it: names starting with it first, then containing it; case doesn’t matter', () => {
		expect(listed('{{tot|}}')).toEqual(['$total', '$subtotal'])
		expect(listed('{{LOC|}}')).toEqual(['Location', 'Location Coordinates'])
		expect(listed('{{at|}}')).toEqual(['Location', 'Location Coordinates', 'status'])
	})

	test('after `$` only variables', () => {
		expect(listed('{{$|}}')).toEqual(['$total', '$tax', '$subtotal'])
		expect(listed('{{ $ta|}}')).toEqual(['$tax', '$total', '$subtotal'])
	})

	test('a brace typed out in full lists nothing, so Enter finishes the cell', () => {
		expect(listed('{{$total|}}')).toEqual([])
		expect(listed('{{Location|}}')).toEqual([])
	})

	test('nothing matching, nothing listed', () => {
		expect(listed('{{zzz|}}')).toEqual([])
		expect(listed('{{|}}', { calculations: true, variables: [], properties: [] })).toEqual(['=', '$name = …'])
	})

	test('at most `limit`', () => {
		const many: BraceSources = { calculations: false, variables: Array.from({ length: 20 }, (_, i) => ({ name: `v${i}`, value: String(i) })), properties: [] }
		expect(braceSuggestions(queryAt('{{v|}}')!, many)).toHaveLength(10)
	})
})

describe('picking an entry', () => {
	const pick = (marked: string, label: string) => {
		const text = marked.replace('|', '')
		const caret = marked.indexOf('|')
		const entry = braceSuggestions(braceQueryAt(text, caret)!, sources).find((e) => e.label === label)!
		const edit = completeBrace(text, caret, entry)!
		const done = applyBraceEdit(text, edit)
		return `${done.slice(0, edit.caret)}|${done.slice(edit.caret)}`
	}

	test('a variable replaces what was typed; the caret after it, before `}}`', () => {
		expect(pick('{{to|}}', '$total')).toBe('{{$total|}}')
		expect(pick('Total: {{$s|}} kr', '$subtotal')).toBe('Total: {{$subtotal|}} kr')
	})

	test('a property, keeping spaces typed after `{{`', () => {
		expect(pick('{{ Lo|}}', 'Location Coordinates')).toBe('{{ Location Coordinates|}}')
	})

	test('a calculation leaves the caret after `=`, an assignment after `$`', () => {
		expect(pick('{{|}}', '=')).toBe('{{=|}}')
		expect(pick('{{|}}', '$name = …')).toBe('{{$|}}')
	})

	test('an unclosed brace is closed', () => {
		expect(pick('{{to|', '$total')).toBe('{{$total|}}')
		expect(pick('{{|', '=')).toBe('{{=|}}')
	})

	test('once picked, the list is closed (the brace is typed out in full)', () => {
		expect(listed('{{$total|}}')).toEqual([])
	})

	test('outside any brace, nothing to do', () => {
		expect(completeBrace('plain', 5, { kind: 'variable', label: '$x', insert: '$x', detail: '' })).toBeNull()
	})
})

describe('the variables a `{{` reads where it is typed', () => {
	// `$a` and `$b` above position 20, `$a` again above it, `$here` around it, `$later` after it.
	const seen = {
		assignments: [
			{ name: 'a', end: 5 },
			{ name: 'b', end: 10 },
			{ name: 'a', end: 15 },
			{ name: 'here', end: 25 },
			{ name: 'later', end: 40 }
		],
		valueAt: (name: string, position: number) => (name === 'b' ? { error: '#DIV/0!' } : { value: `${name}@${position}` })
	}

	test('only those assigned above it, each once, in the order first assigned, valued as seen there', () => {
		expect(variablesBefore(seen, 20)).toEqual([
			{ name: 'a', value: 'a@20' },
			{ name: 'b', value: '#DIV/0!' }
		])
	})

	test('not the assignment it is typed in (it can’t read itself), nor any below', () => {
		expect(variablesBefore(seen, 20).map((v) => v.name)).not.toContain('here')
		expect(variablesBefore(seen, 25).map((v) => v.name)).toEqual(['a', 'b', 'here'])
		expect(variablesBefore(seen, 0)).toEqual([])
	})
})

describe('a note’s properties as a `{{` reads them', () => {
	test('each with its value as text, as `{{…}}` shows it; lists joined, TRUE and FALSE as in Sheets', () => {
		expect(propertySources({ Location: 'Copenhagen', count: 3, tags: ['a', 'b'], done: true })).toEqual([
			{ name: 'Location', value: 'Copenhagen' },
			{ name: 'count', value: '3' },
			{ name: 'tags', value: 'a, b' },
			{ name: 'done', value: 'TRUE' }
		])
	})

	test('not a spreadsheet’s or drawing’s flag, the saved variables, empty values, or names a `{{…}}` can’t hold', () => {
		expect(propertySources({ 'oxidian-sheet': true, 'oxidian-drawing': true, variables: { x: 1 }, empty: null, blank: '', 'a:b': 1, 'a$b': 1, 'a|b': 1, ok: 1 })).toEqual([{ name: 'ok', value: '1' }])
		expect(propertySources(undefined)).toEqual([])
		// The full form saved beside `variables`, however the note spells it.
		expect(propertySources({ 'variables exact': { $x: '1/3' }, 'Variables Exact': { $x: '1/3' }, ok: 1 })).toEqual([{ name: 'ok', value: '1' }])
	})
})

describe('a `{{` inside a calculation (nesting counts)', () => {
	test('the inner one the caret is in, with the calculation’s own `}}` after it', () => {
		expect(queryAt('{{=SUM({{Bu|}})}}')).toEqual({ start: 9, query: 'Bu', closed: true, nested: true })
	})

	test('back in the calculation after a finished inner one: no list (the function help takes over)', () => {
		expect(queryAt('{{=SUM({{$a}}, |)}}')).toBeNull()
	})
})

describe('a `\\$` the note’s auto-escape typed', () => {
	test('reads as `$`: the variables are listed, and the one typed in full lists nothing', () => {
		expect(listed('{{\\$|}}')).toEqual(['$total', '$tax', '$subtotal'])
		expect(listed('{{\\$ta|}}')).toEqual(['$tax', '$total', '$subtotal'])
		expect(listed('{{\\$tax|}}')).toEqual([])
	})

	test('stays when one is picked, so the note still doesn’t read it as inline maths', () => {
		const text = 'Due: {{\\$ta}}'
		const entry = braceSuggestions(braceQueryAt(text, 11)!, sources).find((e) => e.label === '$tax')!
		const edit = completeBrace(text, 11, entry)!
		expect(applyBraceEdit(text, edit)).toBe('Due: {{\\$tax}}')
		expect(edit.caret).toBe('Due: {{\\$tax'.length)
	})
})
