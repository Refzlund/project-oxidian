/*
	──────────────────────────────
	   `{{` typed with its `}}`
	──────────────────────────────
	What a brace typed in a `{{…}}` does, the same in a note, a drawing's text and a spreadsheet cell, as
	a code editor pairs brackets: the second `{` of a `{{` brings its `}}` after the caret, `}` steps over
	a `}` that is already there, Backspace in an empty `{{|}}` takes both pairs, and `{` over selected text
	wraps it in `{…}` with the text still selected (a second `{` then makes `{{…}}`), as Obsidian's own
	bracket pairing does in a note. Pure: it works on the text (a note's line, a cell's input) and its selection, and says what
	to change (null: the key does what it always does). Wired into notes by `brace-editor.ts` and into
	cells by `sheets/grid-input.ts`.

	→ KEY: callers decide where nothing pairs (code in a note, a `'` cell kept as text); this file only
	  knows braces.
	→ NOTE: which `}` were auto-inserted isn't remembered. Braces are counted instead, nesting and all
	  (`openBracesAt`): `}` steps over a `}` while a `{{` is open at the caret and the line's closings
	  ahead are enough for every one open there, so a `{{…}}` inside a calculation (`{{=ROUND({{$a}}, 2)}}`)
	  types out without a doubled `}}`. Obsidian's own pairing steps over only the closers it inserted
	  itself, never ours.
*/

import { readBraces } from './brace'

/** One change to the text, and the selection after it (`caret` to `caretEnd`, equal for a caret). */
export interface BraceEdit {
	/** The span of the text before the change that `insert` replaces. */
	from: number
	to: number
	insert: string
	/** Offsets in the text after the change. */
	caret: number
	caretEnd: number
}

/** What a typed character, or Backspace, can be for `braceKey`. */
export type BraceKey = '{' | '}' | 'Backspace'

/**
 * What a brace key does to a line, or null when it should do what it always does. `start`/`end` is the
 * selection in the line (equal for a caret).
 * @param key - the character typed, or `Backspace`; anything else is left alone
 *
 * @example braceKey('Total {', 7, 7, '{') // { from: 7, to: 7, insert: '{}}', caret: 8, caretEnd: 8 }
 * @example braceKey('{{$x}}', 4, 4, '}') // { from: 5, to: 5, insert: '', caret: 5, caretEnd: 5 }
 */
export function braceKey(text: string, start: number, end: number, key: string): BraceEdit | null {
	if (key === '{') return start === end ? openBrace(text, start) : wrapSelection(text, start, end)
	if (start !== end) return null
	if (key === '}') return stepOver(text, start)
	if (key === 'Backspace') return deletePair(text, start)
	return null
}

/**
 * The second `{` of a `{{`: its `}}` after the caret too, unless the braces after it on the line already
 * close every `{{` open there, this one included (`{|}}` typed into: the `}}` is its own). One `}` right
 * after the caret (Obsidian's pairing of the first `{`) becomes half of the closing.
 */
function openBrace(text: string, caret: number): BraceEdit | null {
	// Only the second `{`: a lone `{` is an array's in a formula, and a third makes `{{{`, which pairs nothing.
	if (text[caret - 1] !== '{' || text[caret - 2] === '{') return null
	// (In a string, `{{` is text: `{{="{{"…`.)
	if (insideCalculationText(text, caret - 1).string) return null
	// The braces open once this one is (the ones open before its first `{`, and itself) against the closings ahead.
	const open = openBracesAt(text, caret - 1).length + 1
	if (closingsAfter(text, caret) >= open) return null
	const half = text[caret] === '}' && text[caret + 1] !== '}'
	return { from: caret, to: caret, insert: half ? '{}' : '{}}', caret: caret + 1, caretEnd: caret + 1 }
}

/** `{` over selected text: `{…}` round it, the same text still selected, as Obsidian pairs brackets. */
function wrapSelection(text: string, start: number, end: number): BraceEdit {
	return { from: start, to: end, insert: `{${text.slice(start, end)}}`, caret: start + 1, caretEnd: end + 1 }
}

/**
 * `}` with a `}` right after the caret, while a `{{` is open at the caret and the braces ahead close every
 * one open there: the caret steps over it, as over a closing it typed itself. Half way through a `}}`
 * (`{{$x}|}`) counts, the run of `}` taken whole.
 */
function stepOver(text: string, caret: number): BraceEdit | null {
	if (text[caret] !== '}' || !openBracesAt(text, caret).length) return null
	// A `}` closing an array (`{{=SUM({1,2|}}`) or typed in a string (`{{=A1&"|"}}`) is that, not the brace's.
	const inside = insideCalculationText(text, caret)
	if (inside.string || inside.arrays > 0) return null
	let run = caret
	while (text[run - 1] === '}') run--
	if (closingsAfter(text, run) < openBracesAt(text, run).length) return null
	return { from: caret + 1, to: caret + 1, insert: '', caret: caret + 1, caretEnd: caret + 1 }
}

/** Backspace in an empty `{{|}}` whose `}}` is its own (every `{{` open there is closed ahead): both pairs go. */
function deletePair(text: string, caret: number): BraceEdit | null {
	if (text.slice(caret - 2, caret) !== '{{' || !text.startsWith('}}', caret)) return null
	if (closingsAfter(text, caret) < openBracesAt(text, caret).length) return null
	return { from: caret - 2, to: caret + 2, insert: '', caret: caret - 2, caretEnd: caret - 2 }
}

/**
 * Where each `{{` still open at `caret` on its line starts, outermost first: nesting counts
 * (`{{=ROUND({{$a}}, |` has one open, the calculation's), a lone `{` or `}` (an array, half a `}}` being
 * typed) opens or closes nothing, and braces in a `"…"` string inside one are text: `findBraces`' rule
 * (`readBraces` in brace.ts). What the pairing, the `{{` list and a cell's expression help all ask, so
 * they agree with each other and with what is worked out on which brace the caret is in.
 *
 * @example openBracesAt('{{=SUM({{$a}}, ', 15) // [0]
 */
export function openBracesAt(text: string, caret: number): number[] {
	// The same rule as `findBraces` (see `readBraces`), up to the caret.
	return readBraces(text, text.lastIndexOf('\n', caret - 1) + 1, caret)
}

/**
 * What is still open at `caret` since the innermost `{{` open there: a string (`"…`, a doubled `""` being
 * a quote inside it) and how many lone `{` (a formula's array) aren't closed. Braces in a string count
 * for nothing.
 */
function insideCalculationText(text: string, caret: number): { string: boolean; arrays: number } {
	const opened = openBracesAt(text, caret)
	const innermost = opened[opened.length - 1]
	if (innermost === undefined) return { string: false, arrays: 0 }
	let string = false
	let arrays = 0
	for (let at = innermost + 2; at < caret; at++) {
		const c = text[at]
		if (c === '"') string = !string
		else if (string) continue
		// (A `{{…}}` inside adds and takes away two: only lone braces are left counted.)
		else if (c === '{') arrays++
		else if (c === '}') arrays--
	}
	return { string, arrays }
}

/** How many `}}` after `from` on its line close a `{{` opened before `from` (those closing a `{{` opened after it don't). */
function closingsAfter(text: string, from: number): number {
	const lineEnd = text.indexOf('\n', from)
	const end = lineEnd === -1 ? text.length : lineEnd
	let inner = 0
	let closings = 0
	for (let at = from; at < end; ) {
		const c = text[at]
		let run = 1
		while (at + run < end && text[at + run] === c) run++
		const pairs = Math.floor(run / 2)
		if (c === '{') inner += pairs
		else if (c === '}') {
			const ownInner = Math.min(inner, pairs)
			inner -= ownInner
			closings += pairs - ownInner
		}
		at += run
	}
	return closings
}

/** The text after an edit (for callers holding the text as a string, and for tests). */
export function applyBraceEdit(text: string, edit: BraceEdit): string {
	return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}
