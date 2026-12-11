/**
 * For tests: a small stand-in for Obsidian's Markdown parser. Like Obsidian's, it's a stream parser whose
 * tokens carry sorted, space-separated classes, which become node names joined with `_`
 * (`formatting_formatting-strong_strong`). Only what the formatting code reads is modelled.
 */
import { StreamLanguage, type StringStream } from '@codemirror/language'
import { EditorSelection, EditorState, Transaction, type Extension, type TransactionSpec } from '@codemirror/state'
import { Tag } from '@lezer/highlight'

interface LineState {
	strong: boolean
	em: boolean
	strike: boolean
	highlight: boolean
	code: boolean
}

const classNames = [
	'formatting',
	'formatting-strong',
	'formatting-strong-end',
	'strong',
	'formatting-em',
	'formatting-em-end',
	'em',
	'formatting-strikethrough',
	'formatting-strikethrough-end',
	'strikethrough',
	'formatting-highlight',
	'formatting-highlight-end',
	'highlight',
	'formatting-code',
	'formatting-code-end',
	'inline-code',
	'formatting-header',
	'header',
	'formatting-quote',
	'formatting-quote-1',
	'quote',
	'quote-1',
	'comment'
]

const tokenTable = Object.fromEntries(classNames.map((c) => [c, Tag.define()]))

const classes = (...list: (string | false)[]) => list.filter(Boolean).sort().join(' ')

const active = (s: LineState) =>
	classes(s.strong && 'strong', s.em && 'em', s.strike && 'strikethrough', s.highlight && 'highlight') || null

/** Whether `marker` at the stream's position has a matching closer later on the line. */
function closes(stream: StringStream, marker: string): boolean {
	const rest = stream.string.slice(stream.pos + marker.length)
	return rest.length > 0 && !rest.startsWith(marker) && rest.includes(marker)
}

const markdown = StreamLanguage.define<LineState>({
	startState: () => ({ strong: false, em: false, strike: false, highlight: false, code: false }),
	copyState: (s) => ({ ...s }),
	tokenTable,
	token(stream, state) {
		if (stream.sol()) Object.assign(state, { strong: false, em: false, strike: false, highlight: false, code: false })
		if (stream.sol() && stream.match(/^\s*> ?/)) return classes('formatting', 'formatting-quote', 'formatting-quote-1', 'quote', 'quote-1')
		if (stream.sol() && stream.match(/^#{1,6} /)) return classes('formatting', 'formatting-header', 'header')
		if (state.code) {
			if (stream.eat('`')) {
				state.code = false
				return classes('formatting', 'formatting-code', 'formatting-code-end', 'inline-code')
			}
			stream.eatWhile(/[^`]/)
			return 'inline-code'
		}
		// An Obsidian %% comment, closed on the same line (the whole comment is one token here).
		if (stream.match(/^%%.*?%%/)) return 'comment'
		if (stream.peek() === '`' && closes(stream, '`')) {
			stream.next()
			state.code = true
			return classes('formatting', 'formatting-code', 'inline-code')
		}
		const pairs: [string, keyof LineState, string, string][] = [
			['**', 'strong', 'formatting-strong', 'strong'],
			['~~', 'strike', 'formatting-strikethrough', 'strikethrough'],
			['==', 'highlight', 'formatting-highlight', 'highlight'],
			['*', 'em', 'formatting-em', 'em']
		]
		for (const [marker, key, cls, content] of pairs) {
			if (!stream.string.startsWith(marker, stream.pos)) continue
			if (state[key]) {
				stream.pos += marker.length
				const token = classes('formatting', cls, `${cls}-end`, content, active(state) ?? false)
				state[key] = false
				return token
			}
			if (closes(stream, marker)) {
				stream.pos += marker.length
				state[key] = true
				return classes('formatting', cls, content, active(state) ?? false)
			}
		}
		stream.next()
		stream.eatWhile(/[^*~=`%]/)
		return active(state)
	}
})

/**
 * A state for `doc`, written with `|` for the cursor or `[` `]` around the selection. With a `|`,
 * brackets are text (`> [!tip]|`); `raw`: no cursor or selection marks at all.
 */
export function editorState(doc: string, extensions: Extension = [], raw = false): EditorState {
	if (raw) return EditorState.create({ doc, extensions: [markdown, extensions] })
	const cursor = doc.includes('|')
	const a = doc.search(cursor ? /\|/ : /[|[]/)
	const text = doc.replace(cursor ? /\|/g : /[|[\]]/g, '')
	const b = cursor ? a : doc.indexOf(']') - 1
	return EditorState.create({
		doc: text,
		selection: a < 0 ? undefined : EditorSelection.range(a, b),
		extensions: [markdown, extensions]
	})
}

/** The document written the same way. */
export function written(state: EditorState): string {
	const { from, to, empty } = state.selection.main
	const doc = state.doc.toString()
	if (empty) return doc.slice(0, from) + '|' + doc.slice(from)
	return doc.slice(0, from) + '[' + doc.slice(from, to) + ']' + doc.slice(to)
}

/** Enough of an EditorView for commands: a state, dispatch and focus. */
export class FakeView {
	constructor(public state: EditorState) {}
	dispatch(...specs: (Transaction | TransactionSpec)[]) {
		const [first] = specs
		this.state = (first instanceof Transaction ? first : this.state.update(...(specs as TransactionSpec[]))).state
	}
	focus() {}
	get hasFocus() {
		return true
	}
}
