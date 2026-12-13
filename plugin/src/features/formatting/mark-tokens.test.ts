import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureSyntaxTree, StringStream } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { wrapMarkTokens, type TokenParser } from './mark-tokens'

const { hasRealOverlay, hasRealParser, realEditorState, realMarkdownMode, realOverlayEditorState, realOverlayMode } = await import('./real-parser')
const { formattingOf } = await import('./spans')

/** Each token as `text:classes` (classes sorted), for a one-line note. */
function tokens(state: EditorState): string[] {
	const out: string[] = []
	ensureSyntaxTree(state, state.doc.length, 5000)!.iterate({
		enter: (n) => {
			if (n.from < n.to && n.name !== 'Document') out.push(`${state.doc.sliceString(n.from, n.to)}:${n.name}`)
		}
	})
	return out
}

describe.skipIf(!hasRealParser)("marks with Obsidian's own Markdown parser", () => {
	let undo: (() => void) | null = null
	beforeAll(() => {
		undo = wrapMarkTokens(realMarkdownMode as TokenParser)
	})
	afterAll(() => undo?.())

	test('the wrapper takes', () => {
		expect(undo).not.toBeNull()
	})

	test('a mark tag is its own token, and Markdown inside it is read as Markdown', () => {
		const state = realEditorState('a <o-1>red **b**</o-1> c', [], true)
		const t = tokens(state)
		expect(t).toContain('<o-1>:oxidian-mark')
		expect(t.some((x) => x.startsWith('b:') && x.includes('strong'))).toBe(true)
		expect(formattingOf(state, 0, state.doc.length).native.bold).toEqual([{ from: 11, openTo: 13, closeFrom: 14, to: 16 }])
	})

	test('a comment anchor is a tag like a mark: `<oc-x>**b**</oc-x>` reads as Markdown', () => {
		const state = realEditorState('a <oc-k3a9x2m1>**b**</oc-k3a9x2m1> c', [], true)
		const t = tokens(state)
		expect(t).toContain('<oc-k3a9x2m1>:oxidian-mark')
		expect(t.some((x) => x.startsWith('b:') && x.includes('strong'))).toBe(true)
		expect(formattingOf(state, 0, state.doc.length).anchors.map((s) => [s.thread, s.from, s.to])).toEqual([['k3a9x2m1', 2, 34]])
	})

	test('a line that starts with a mark, and the lines after it, read as Markdown', () => {
		const state = realEditorState('<o-1>*whole* line</o-1>\n# Heading\n- item', [], true)
		const t = tokens(state)
		expect(t).toContain('<o-1>:oxidian-mark')
		expect(t.some((x) => x.startsWith('whole:') && x.includes('em'))).toBe(true)
		expect(t.some((x) => x.startsWith('Heading:') && x.includes('header'))).toBe(true)
		expect(t.some((x) => x.startsWith('- :') && x.includes('formatting-list'))).toBe(true)
	})

	test('other HTML stays HTML, and a mark inside it is left as Obsidian reads it', () => {
		const state = realEditorState('x <span>s **b**</span> <span><o-1>m</o-1></span>', [], true)
		const t = tokens(state)
		expect(t.some((x) => x.startsWith('b:') && x.includes('strong'))).toBe(false)
		expect(t.some((x) => x.includes('oxidian-mark'))).toBe(false)
	})

	test('not in code', () => {
		const state = realEditorState('`<o-1>a</o-1>` and\n```\n<o-1>b</o-1>\n```', [], true)
		expect(tokens(state).some((x) => x.includes('oxidian-mark'))).toBe(false)
	})

	test('once undone, mark tags are HTML again', () => {
		undo?.()
		const t = tokens(realEditorState('a <o-1>red **b**</o-1> c', [], true))
		expect(t.some((x) => x.includes('oxidian-mark'))).toBe(false)
		undo = wrapMarkTokens(realMarkdownMode as TokenParser)
	})
})

describe.skipIf(!hasRealParser)('under an outer layer like HyperMD', () => {
	/**
	 * Obsidian wraps the Markdown mode in HyperMD, which adds `hmd-html-begin` to the token that starts HTML
	 * (Live Preview's HTML widget keys on it). This stands in for that layer, around the real Markdown mode.
	 */
	function hyperMd() {
		const md = realMarkdownMode as TokenParser
		return {
			startState: (...args: unknown[]) => md.startState(...args),
			token(stream: any, state: Record<string, unknown>) {
				const wasHtml = state.htmlState != null
				const style = md.token(stream, state) ?? ''
				return state.htmlState != null && !wasHtml ? `${style} hmd-html-begin` : style
			}
		}
	}
	/** Each token of one line as `text:style`. */
	function tokensOf(parser: TokenParser, line: string): string[] {
		const state = parser.startState() as Record<string, unknown>
		const stream = new StringStream(line, 4, 4) as any
		stream.lookAhead = () => null
		const out: string[] = []
		while (!stream.eol()) {
			stream.start = stream.pos
			const style = parser.token(stream, state)
			out.push(`${line.slice(stream.start, stream.pos)}:${style ?? ''}`)
		}
		return out
	}

	test('the outer layer marks a mark tag as starting HTML; wrapped, it is a mark and the text after it Markdown', () => {
		const outer = hyperMd()
		expect(tokensOf(outer, 'a <o-1>red **b**</o-1>').some((t) => t.includes('hmd-html-begin'))).toBe(true)
		const undo = wrapMarkTokens(outer)!
		const wrapped = tokensOf(outer, 'a <o-1>red **b**</o-1>')
		expect(wrapped.some((t) => t.includes('hmd-html-begin'))).toBe(false)
		expect(wrapped).toContain('<o-1>:oxidian-mark')
		expect(wrapped.some((t) => t.startsWith('b:') && t.includes('strong'))).toBe(true)
		undo()
	})
})

describe('wrapMarkTokens without a Markdown mode', () => {
	test('a parser whose state it does not know is left alone', () => {
		const token = () => null
		const parser: TokenParser = { token, startState: () => ({}) }
		expect(wrapMarkTokens(parser)).toBeNull()
		expect(parser.token).toBe(token)
	})
})

describe.skipIf(!hasRealOverlay)("marks with Obsidian's parser under an overlay, as Obsidian's editor runs it", () => {
	let undo: (() => void) | null = null
	beforeAll(() => {
		undo = wrapMarkTokens(realOverlayMode as TokenParser)
	})
	afterAll(() => undo?.())

	test('the wrapper takes', () => {
		expect(undo).not.toBeNull()
	})

	test('a mark tag is its own token, and Markdown inside it is read as Markdown', () => {
		const state = realOverlayEditorState('a <o-1>red **b** ![[pic.png]]</o-1> c')
		const t = tokens(state)
		expect(t.filter((x) => x.includes('oxidian-mark')).map((x) => x.split(':')[0]).join('')).toBe('<o-1>')
		expect(t.some((x) => x.includes('html'))).toBe(false)
		expect(formattingOf(state, 0, state.doc.length).native.bold).toEqual([{ from: 11, openTo: 13, closeFrom: 14, to: 16 }])
		expect(t.some((x) => x.startsWith('red:') && x.includes('overlay'))).toBe(true)
	})

	test('a comment anchor reads as a tag too, Markdown inside it as Markdown', () => {
		const state = realOverlayEditorState('a <oc-k3a9x2m1>**b**</oc-k3a9x2m1> c')
		const t = tokens(state)
		expect(t.filter((x) => x.includes('oxidian-mark')).map((x) => x.split(':')[0]).join('')).toBe('<oc-k3a9x2m1>')
		expect(t.some((x) => x.includes('html'))).toBe(false)
		expect(formattingOf(state, 0, state.doc.length).native.bold).toEqual([{ from: 15, openTo: 17, closeFrom: 18, to: 20 }])
	})

	test('the lines after a mark read as Markdown', () => {
		const t = tokens(realOverlayEditorState('<o-1>*whole* line</o-1>\n# Heading'))
		expect(t.some((x) => x.startsWith('whole:') && x.includes('em'))).toBe(true)
		expect(t.some((x) => x.startsWith('Heading:') && x.includes('header'))).toBe(true)
	})

	test('other HTML stays HTML', () => {
		const t = tokens(realOverlayEditorState('x <span>s **b**</span>'))
		expect(t.some((x) => x.startsWith('b:') && x.includes('strong'))).toBe(false)
	})
})
