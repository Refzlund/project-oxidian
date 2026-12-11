import { describe, expect, test } from 'bun:test'
import { ensureSyntaxTree, StreamLanguage } from '@codemirror/language'
import { EditorState, RangeSetBuilder, StateField, type Extension } from '@codemirror/state'
import { Decoration, type DecorationSet } from '@codemirror/view'
import { formulasWithoutBox, registerMathLiveCompat } from './index'

/**
 * Stands in for Obsidian's Markdown parser: `$…$` on one line is a formula, tokens named like Obsidian's.
 * Like Obsidian, a `\$` is no delimiter and a lone `$` is plain text.
 */
const obsidianLike = StreamLanguage.define<{ inMath: boolean }>({
	startState: () => ({ inMath: false }),
	token(stream, state) {
		if (state.inMath) {
			if (stream.eat('$')) {
				state.inMath = false
				return 'formatting formatting-math formatting-math-end keyword math'
			}
			stream.next()
			while (!stream.eol() && stream.peek() !== '$') stream.next()
			return 'math'
		}
		if (stream.match('\\$')) return null
		if (stream.peek() === '$' && /^\$[^$]+\$/.test(stream.string.slice(stream.pos).replace(/\\\$/g, '  '))) {
			stream.next()
			state.inMath = true
			return 'formatting formatting-math formatting-math-begin keyword math'
		}
		stream.next()
		return null
	},
	blankLine: (state) => void (state.inMath = false)
})

/** MathLive 2.9.0's way: every unescaped `$` in the whole note pairs with the next one. */
function buildDecorations(state: EditorState, _hooks: unknown): DecorationSet {
	const text = state.doc.toString()
	const builder = new RangeSetBuilder<Decoration>()
	let open = -1
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== '$' || text[i - 1] === '\\') continue
		if (open === -1) open = i
		else {
			builder.add(open, i + 1, Decoration.replace({}))
			open = -1
		}
	}
	return builder.finish()
}
const keepSelectionOutsideFormulas = (_field: unknown): Extension => []

function mathLiveField() {
	const hooks = {}
	return StateField.define<DecorationSet>({
		create(state) {
			return buildDecorations(state, hooks)
		},
		update(_old, tr) {
			return buildDecorations(tr.state, hooks)
		},
		provide(field) {
			return [keepSelectionOutsideFormulas(field)]
		}
	})
}

function setup(options: { registerLater?: boolean } = {}) {
	const field = mathLiveField()
	const settingsListeners: (() => void)[] = []
	const unloaders: (() => void)[] = []
	const workspace = {
		editorExtensions: options.registerLater ? [] : ([field] as unknown[]),
		registerEditorExtension(e: unknown) {
			this.editorExtensions.push(e)
		},
		onLayoutReady: (cb: () => void) => cb(),
		getLeavesOfType: () => []
	}
	const settings = { data: { integrations: { mathlive: true } }, onChange: (cb: () => void) => settingsListeners.push(cb) }
	const plugin = {
		// A MathLive that registers later isn't loaded yet when Obsidian's layout is ready.
		app: { workspace, plugins: { plugins: options.registerLater ? {} : { mathlive: {} } } },
		settings,
		register: (fn: () => void) => unloaders.push(fn),
		registerEditorExtension: (e: unknown) => workspace.registerEditorExtension(e)
	}
	registerMathLiveCompat(plugin as never)
	if (options.registerLater) workspace.registerEditorExtension(field)
	return {
		field,
		workspace,
		setEnabled(on: boolean) {
			settings.data.integrations.mathlive = on
			for (const cb of settingsListeners) cb()
		},
		unload: () => unloaders.forEach((fn) => fn())
	}
}

/** The editor state for `doc`, after Obsidian has parsed all of it. */
function parsed(field: StateField<DecorationSet>, doc: string): EditorState {
	const state = EditorState.create({ doc, extensions: [obsidianLike, field] })
	ensureSyntaxTree(state, state.doc.length, 5000)
	return state.update({}).state // The editor updates once parsing catches up.
}

/** The text MathLive's decorations cover in `doc`. */
function covered(field: StateField<DecorationSet>, doc: string): string[] {
	const state = parsed(field, doc)
	const out: string[] = []
	state.field(field).between(0, state.doc.length, (from, to) => void out.push(state.sliceDoc(from, to)))
	return out
}

const texts = (state: EditorState, formulas: readonly { from: number; to: number }[]) =>
	formulas.map((f) => state.sliceDoc(f.from, f.to))

const note = ['Real maths: $a^2$ here.', '', '**$variable = 3**, see below.', '', '**$test = $variable + 5**'].join('\n')
const unpatched = ['$a^2$', '$variable = 3**, see below.\n\n**$']

describe('MathLive compatibility', () => {
	test('without the patch, MathLive pairs $ across paragraphs', () => {
		expect(covered(mathLiveField(), note)).toEqual(unpatched)
	})

	test('keeps only formulas Obsidian shows', () => {
		const { field } = setup()
		expect(covered(field, note)).toEqual(['$a^2$'])
		expect(covered(field, 'a $x$ and $y+1$')).toEqual(['$x$', '$y+1$'])
		expect(covered(field, 'escaped \\$a and \\$b, then $c$')).toEqual(['$c$'])
	})

	test('a formula after a stray $ loses its MathLive editor (MathLive pairs it wrongly)', () => {
		const { field } = setup()
		// MathLive pairs `$x` with the first `$` of `$b$`, and the second with the end of `$c$`.
		const state = parsed(field, '$x alone\n\n$b$ and $c$')
		expect(state.field(field).size).toBe(0)
		// They're recorded, so Obsidian's own drawing of them is shown again despite MathLive's CSS.
		expect(texts(state, formulasWithoutBox(state))).toEqual(['$b$', '$c$'])
	})

	test('formulas MathLive boxes correctly are not recorded as lost', () => {
		const { field } = setup()
		const state = parsed(field, note)
		// `$test = $` is what Obsidian draws as a formula (the escaping in Variables avoids that).
		expect(texts(state, formulasWithoutBox(state))).toEqual(['$test = $'])
		expect(formulasWithoutBox(parsed(field, 'a $x$ b'))).toEqual([])
	})

	test('turned off, nothing is recorded as lost', () => {
		const t = setup()
		t.setEnabled(false)
		expect(formulasWithoutBox(parsed(t.field, '$x alone\n\n$b$ and $c$'))).toEqual([])
	})

	test('a field MathLive registers after Oxidian is patched too', () => {
		const { field } = setup({ registerLater: true })
		expect(covered(field, note)).toEqual(['$a^2$'])
	})

	test('turned off, MathLive works as before; on again, it is filtered again', () => {
		const t = setup()
		t.setEnabled(false)
		expect(covered(t.field, note)).toEqual(unpatched)
		t.setEnabled(true)
		expect(covered(t.field, note)).toEqual(['$a^2$'])
	})

	test('unloading restores MathLive and Workspace', () => {
		const t = setup({ registerLater: true })
		t.unload()
		expect(covered(t.field, note)).toEqual(unpatched)
		expect(Object.prototype.hasOwnProperty.call(t.workspace, 'registerEditorExtension')).toBe(true)
		expect(t.workspace.registerEditorExtension.toString()).toContain('this.editorExtensions.push(e)')
	})

	test('leaves other state fields alone', () => {
		const other = StateField.define<DecorationSet>({
			create: (state) => buildDecorations(state, null),
			update: (_old, tr) => buildDecorations(tr.state, null)
		})
		const { workspace } = setup()
		workspace.editorExtensions.push(other)
		registerMathLiveCompat({
			app: { workspace, plugins: { plugins: {} } },
			settings: { data: { integrations: { mathlive: true } }, onChange() {} },
			register() {},
			registerEditorExtension() {}
		} as never)
		expect(covered(other, note)).toEqual(unpatched)
	})
})
