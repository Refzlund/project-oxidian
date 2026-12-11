import { describe, expect, test } from 'bun:test'
import { applyBraceEdit, braceKey, openBracesAt } from './brace-pairing'

/** A key pressed at the `|` in `marked` (or over the `[…]` selection), and the result marked the same way; null: typed as usual. */
function press(marked: string, key: string): string | null {
	const selection = /\[(.*)\]/.exec(marked)
	const start = selection ? selection.index : marked.indexOf('|')
	const text = selection ? marked.replace('[', '').replace(']', '') : marked.replace('|', '')
	const edit = braceKey(text, start, selection ? start + selection[1].length : start, key)
	if (!edit) return null
	const next = applyBraceEdit(text, edit)
	if (edit.caret === edit.caretEnd) return `${next.slice(0, edit.caret)}|${next.slice(edit.caret)}`
	return `${next.slice(0, edit.caret)}[${next.slice(edit.caret, edit.caretEnd)}]${next.slice(edit.caretEnd)}`
}

describe('typing `{{`', () => {
	test('the second `{` brings its `}}`, the caret between', () => {
		expect(press('{|', '{')).toBe('{{|}}')
		expect(press('Total: {|', '{')).toBe('Total: {{|}}')
		expect(press('={|', '{')).toBe('={{|}}')
		// Mid-text too: the rest stays after the closing.
		expect(press('a {| b', '{')).toBe('a {{|}} b')
	})

	test('a first `{` types as usual (an array in a formula), and a third pairs nothing', () => {
		expect(press('|', '{')).toBeNull()
		expect(press('=SUM(|', '{')).toBeNull()
		expect(press('{{|}}', '{')).toBeNull()
	})

	test('only the `}` not already there are added (Obsidian pairs a single `{` itself in a note)', () => {
		expect(press('{|}}', '{')).toBeNull()
		expect(press('{|}', '{')).toBe('{{|}}')
	})

	test('several braces in one text: each pairs on its own', () => {
		expect(press('{{$a}} and {|', '{')).toBe('{{$a}} and {{|}}')
		expect(press('{{$a}} {| {{$b}}', '{')).toBe('{{$a}} {{|}} {{$b}}')
	})

	test('a `{{` typed inside a closed `{{…}}` (a reference in a calculation) pairs too', () => {
		expect(press('{{=SUM({|)}}', '{')).toBe('{{=SUM({{|}})}}')
	})
})

describe('typing `}` in a brace', () => {
	test('steps over the `}` already there instead of adding one', () => {
		expect(press('{{$x|}}', '}')).toBe('{{$x}|}')
		expect(press('{{$x}|}', '}')).toBe('{{$x}}|')
		expect(press('Total {{=1+1|}} now', '}')).toBe('Total {{=1+1}|} now')
	})

	test('types as usual after a closed brace, with nothing ahead, or outside any brace', () => {
		expect(press('{{$x}}|', '}')).toBeNull()
		expect(press('{{$x}}|}', '}')).toBeNull()
		expect(press('{{$x|', '}')).toBeNull()
		expect(press('a|}', '}')).toBeNull()
		// An open `{{` on an earlier line doesn't count.
		expect(press('{{a\nb|}', '}')).toBeNull()
	})
})

describe('Backspace in a brace', () => {
	test('in an empty `{{|}}` takes both pairs', () => {
		expect(press('{{|}}', 'Backspace')).toBe('|')
		expect(press('Total: {{|}} now', 'Backspace')).toBe('Total: | now')
	})

	test('anywhere else, as usual', () => {
		expect(press('{{$|}}', 'Backspace')).toBeNull()
		expect(press('{{|$x}}', 'Backspace')).toBeNull()
		expect(press('{{|', 'Backspace')).toBeNull()
		expect(press('{{[x]}}', 'Backspace')).toBeNull()
	})
})

describe('`{` over a selection, as Obsidian pairs brackets in a note', () => {
	test('wraps it in `{…}`, keeping it selected; a second `{` makes `{{…}}`', () => {
		const once = press('Total: [$sum]', '{')
		expect(once).toBe('Total: {[$sum]}')
		expect(press(once!, '{')).toBe('Total: {{[$sum]}}')
		expect(press('[Location] here', '{')).toBe('{[Location]} here')
	})

	test('`}` or Backspace over a selection types as usual', () => {
		expect(press('[x]', '}')).toBeNull()
		expect(press('[x]', 'Backspace')).toBeNull()
	})
})

test('other keys type as usual', () => {
	expect(press('{|', 'a')).toBeNull()
	expect(press('{{|}}', 'Delete')).toBeNull()
	// (A whole text typed at once, as a paste or a script's own insert, is no key.)
	expect(press('{|', '{}}')).toBeNull()
})

/**
 * Types `keys` one by one at the `|` in `marked`, as an editor does with `braceKey` in front: a key it
 * answers, it answers; else the key types as usual, or (`obsidian`) as Obsidian's own bracket pairing
 * does in a note: closing `(` and a single `{`, and stepping over a closer only where it put that closer
 * itself (it remembers which). `<` is Backspace.
 */
function typeOut(marked: string, keys: string, obsidian: boolean): string {
	let text = marked.replace('|', '')
	let caret = marked.indexOf('|')
	/** Where the closers Obsidian put are, moved along with every change before them. */
	let own: number[] = []
	const change = (from: number, removed: number, inserted: number) => {
		own = own.filter((at) => at < from || at >= from + removed).map((at) => (at >= from + removed ? at - removed + inserted : at))
	}
	for (const key of keys) {
		const pressed = key === '<' ? 'Backspace' : key
		const edit = braceKey(text, caret, caret, pressed)
		if (edit) {
			change(edit.from, edit.to - edit.from, edit.insert.length)
			text = applyBraceEdit(text, edit)
			caret = edit.caret
		} else if (pressed === 'Backspace') {
			change(caret - 1, 1, 0)
			text = text.slice(0, caret - 1) + text.slice(caret)
			caret--
		} else if (obsidian && own.includes(caret) && text[caret] === key) {
			own = own.filter((at) => at !== caret)
			caret++
		} else {
			const closer = obsidian ? ({ '(': ')', '{': '}' } as Record<string, string>)[key] ?? '' : ''
			change(caret, 0, key.length + closer.length)
			text = text.slice(0, caret) + key + closer + text.slice(caret)
			if (closer) own.push(caret + 1)
			caret++
		}
	}
	return `${text.slice(0, caret)}|${text.slice(caret)}`
}

describe('a `{{…}}` inside a calculation, typed out key by key', () => {
	test('in a note, with Obsidian pairing `(` and `{` too: no doubled `}}`', () => {
		expect(typeOut('|', '{{=ROUND({{$a}}, 2)}}', true)).toBe('{{=ROUND({{$a}}, 2)}}|')
		expect(typeOut('Total: |', '{{=SUM({{Budget', true)).toBe('Total: {{=SUM({{Budget|}})}}')
	})

	test('in a cell, where nothing else pairs: the inner `{{` gets its own `}}`', () => {
		expect(typeOut('|', '{{=SUM(', false)).toBe('{{=SUM(|}}')
		expect(typeOut('|', '{{=SUM({{', false)).toBe('{{=SUM({{|}}}}')
		expect(typeOut('|', '{{=ROUND({{$a}}, 2)}}', false)).toBe('{{=ROUND({{$a}}, 2)}}|')
	})

	test('a `}` closing an array, or typed in a string, is typed, never stepped over', () => {
		// (Half way: the array's `}` is typed, the brace's `}}` still whole after it.)
		expect(typeOut('|', '{{=SUM({1,2}', false)).toBe('{{=SUM({1,2}|}}')
		expect(typeOut('|', '{{=A1&"}', false)).toBe('{{=A1&"}|}}')
		expect(typeOut('|', '{{=A1&"}', true)).toBe('{{=A1&"}|}}')
		expect(typeOut('|', '{{=SUM({1,2})}}', false)).toBe('{{=SUM({1,2})}}|')
		expect(typeOut('|', '{{=SUM({1,2})}}', true)).toBe('{{=SUM({1,2})}}|')
		expect(typeOut('|', '{{=A1&"}"}}', false)).toBe('{{=A1&"}"}}|')
		expect(typeOut('|', '{{=A1&"}"}}', true)).toBe('{{=A1&"}"}}|')
		// (A doubled `""` is a quote inside the string, which goes on.)
		expect(typeOut('|', '{{=A1&"a""}"}}', false)).toBe('{{=A1&"a""}"}}|')
	})

	test('a `{{` typed in a string is text: nothing pairs', () => {
		expect(press('{{="{|"}}', '{')).toBeNull()
	})

	test('Backspace in the inner empty `{{|}}` takes its own pairs, not the calculation’s', () => {
		expect(typeOut('{{=SUM({{|}}}}', '<', false)).toBe('{{=SUM(|}}')
		expect(typeOut('{{=SUM({{|}})}}', '<', true)).toBe('{{=SUM(|)}}')
		// (Its `}}` missing, the `}}` after it is the calculation's: one `{` goes, as usual.)
		expect(press('{{=SUM({{|}}', 'Backspace')).toBeNull()
	})

	test('`}` steps over only when the closings ahead are enough for every `{{` open', () => {
		expect(press('{{=SUM({{$a|}})}}', '}')).toBe('{{=SUM({{$a}|})}}')
		expect(press('{{=SUM({{$a}|})}}', '}')).toBe('{{=SUM({{$a}}|)}}')
		// (One `}}` for two open: it is the inner one's to type.)
		expect(press('{{=SUM({{$a|}}', '}')).toBeNull()
	})
})

describe('the braces open at the caret', () => {
	test('nesting counts; closed ones and a lone brace don’t', () => {
		expect(openBracesAt('{{=SUM({{$a}}, ', 15)).toEqual([0])
		expect(openBracesAt('{{=SUM({{$a', 11)).toEqual([0, 7])
		expect(openBracesAt('{{$x}', 5)).toEqual([0])
		expect(openBracesAt('{{$x}}', 6)).toEqual([])
		expect(openBracesAt('={1,2}+{{', 9)).toEqual([7])
		expect(openBracesAt('{{{a', 4)).toEqual([1])
	})

	test('only on the caret’s line', () => {
		expect(openBracesAt('{{a\nb', 5)).toEqual([])
		expect(openBracesAt('x\n{{b', 5)).toEqual([2])
	})
})
