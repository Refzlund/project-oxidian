import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { allowMarkTags, isAnchorElement, isMarkElement, renderedMarks, renderStyledText, styleRenderedMarks, type Purifier } from './reading-view'

function render(html: string): string {
	const window = new Window()
	Object.assign(globalThis, { NodeFilter: window.NodeFilter })
	const root = window.document.createElement('div')
	root.innerHTML = html
	renderStyledText(root as unknown as HTMLElement)
	return root.innerHTML
}

describe('renderStyledText', () => {
	test('wraps the text and removes the markers', () => {
		expect(render('<p>Fun - ~={purple}but to what end=~? Yes</p>')).toBe(
			'<p>Fun - <span class="oxidian-styled oxidian-color-purple">but to what end</span>? Yes</p>'
		)
	})

	test('around other formatting', () => {
		expect(render('<p>~={red}a <strong>bold</strong> b=~ c</p>')).toBe(
			'<p><span class="oxidian-styled oxidian-color-red">a <strong>bold</strong> b</span> c</p>'
		)
	})

	test('nested and with a hex colour', () => {
		expect(render('<p>~={#f80}a ~={underline}b=~=~</p>')).toBe(
			'<p><span class="oxidian-styled" style="color: #f80;">a <span class="oxidian-styled oxidian-underline">b</span></span></p>'
		)
	})

	test('not in code, and not across blocks', () => {
		expect(render('<p><code>~={red}a=~</code></p>')).toBe('<p><code>~={red}a=~</code></p>')
		expect(render('<ul><li>~={red}a<ul><li>b=~</li></ul></li></ul>')).toBe('<ul><li>~={red}a<ul><li>b=~</li></ul></li></ul>')
	})
})

describe('marks in rendered Markdown', () => {
	function marks(html: string) {
		const window = new Window()
		const root = window.document.createElement('div')
		root.innerHTML = html
		return { root, found: renderedMarks(root as unknown as HTMLElement) }
	}

	test('found by tag, and styled by number; a mark without a rule is left plain', () => {
		const { root, found } = marks('<p>a <o-1>red</o-1> <o-2>x</o-2> <span>no</span> <o-3>bg</o-3></p>')
		expect(found.length).toBe(3)
		const styles = new Map([
			[1, { color: 'red', underline: 'underline' as const }],
			// (A background with a strength is a CSS `color-mix()`, which happy-dom drops; Obsidian's Chromium doesn't.)
			[3, { background: 'blue' }]
		])
		styleRenderedMarks(found, (id) => styles.get(id))
		expect(root.innerHTML).toBe(
			'<p>a <o-1 class="oxidian-styled oxidian-color-red oxidian-underline">red</o-1> <o-2>x</o-2> <span>no</span> ' +
				'<o-3 class="oxidian-styled" style="background-color: var(--color-blue);">bg</o-3></p>'
		)
	})

	test('restyling replaces the earlier look', () => {
		const { root, found } = marks('<p><o-1>a</o-1></p>')
		styleRenderedMarks(found, () => ({ color: '#ff0000' }))
		styleRenderedMarks(found, () => ({ highlight: 'yellow' }))
		expect(root.innerHTML).toBe('<p><o-1 class="oxidian-styled oxidian-highlight oxidian-highlight-yellow">a</o-1></p>')
		styleRenderedMarks(found, () => undefined)
		expect(root.innerHTML).toBe('<p><o-1>a</o-1></p>')
	})

	test("the sanitiser hook lets marks' tags through, only while it's on", () => {
		const hooks: ((node: Node, data: { tagName: string; allowedTags: Record<string, boolean> }) => void)[] = []
		const purifier: Purifier = {
			addHook: (_entry, hook) => void hooks.push(hook),
			removeHook: (_entry, hook) => hooks.splice(hooks.indexOf(hook as (typeof hooks)[number]), 1)
		}
		const undo = allowMarkTags(purifier)
		const allowed: Record<string, boolean> = {}
		for (const tagName of ['o-1', 'o-123456', 'o-x', 'oc-k3a9x2m1', 'oc-short', 'oc-k3a9x2m1x', 'object', 'script']) hooks.forEach((h) => h({} as Node, { tagName, allowedTags: allowed }))
		expect(allowed).toEqual({ 'o-1': true, 'o-123456': true, 'oc-k3a9x2m1': true })
		undo()
		expect(hooks.length).toBe(0)
	})
	test('a comment anchor is an anchor element, not a mark (it has no number to style it by)', () => {
		const doc = new Window().document
		const anchor = doc.createElement('oc-k3a9x2m1') as unknown as Element
		const mark = doc.createElement('o-1') as unknown as Element
		expect([isAnchorElement(anchor), isMarkElement(anchor)]).toEqual([true, false])
		expect([isAnchorElement(mark), isMarkElement(mark)]).toEqual([false, true])
		const root = doc.createElement('p')
		root.innerHTML = '<oc-k3a9x2m1><o-1>a</o-1></oc-k3a9x2m1>'
		expect(renderedMarks(root as unknown as Element).map((el) => el.localName)).toEqual(['o-1'])
	})
})
