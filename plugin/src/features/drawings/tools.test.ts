import { describe, expect, test } from 'bun:test'
import type { HostTool } from './session.svelte'
import { bareKey, clashingIds, clashingKeys, toolbar, toolbarWith, toolForKey, tools, toolTitle } from './tools'

/** A host tool with just what these tests look at. */
const hostTool = (id: string, key?: string, group?: string): HostTool => ({ id, icon: 'lucide-circle', label: id, key, group })

describe("the editor's tool keys and a host's", () => {
	test('each of the editor\'s tools with a bare key has its own', () => {
		const keys = tools.flatMap((t) => (t.key ? [t.key] : []))
		expect(new Set(keys).size).toBe(keys.length)
		for (const key of keys) expect(key).toMatch(/^[a-z]$/)
	})

	test("the keys the PDF view uses aren't the editor's", () => {
		// `PDFs (design).md` → Keys: Z goes back to the previous zoom (the host's own key, not a tool), held U
		// shows originals, and X, S and U pick the PDF's own tools. Read from the editor's list, not copied.
		const own = new Set(tools.map((t) => t.key))
		for (const key of ['z', 'x', 's', 'u']) expect(own.has(key)).toBe(false)
		expect(clashingKeys(['z', 'x', 's', 'u'].map((key) => hostTool(`pdf-${key}`, key)))).toEqual([])
	})

	test('C is the Comment tool and Q the Chart, in drawings and in the PDF view alike', () => {
		// (The owner's feedback, comments round 1: C as in Figma; the Chart tool moved to Q, which was free.)
		expect(toolForKey('c', [], [])).toBe('comment')
		expect(toolForKey('C', [], [])).toBe('comment')
		expect(toolForKey('q', [], [])).toBe('chart')
		expect(toolTitle(tools.find((t) => t.id === 'comment')!)).toBe('Comment (C)')
		expect(toolTitle(tools.find((t) => t.id === 'chart')!)).toBe('Chart (Q)')
		expect(clashingKeys([hostTool('pdf-comment', 'c')])).toEqual(['c'])
		// The PDF view's own keys (Z, X, S, U) still clash with neither.
		expect(clashingKeys(['z', 'x', 's', 'u'].map((key) => hostTool(`pdf-${key}`, key)))).toEqual([])
		// Where the host shows no comments the editor hides the tool, and C picks nothing.
		expect(toolForKey('c', [], ['comment'])).toBeNull()
	})

	test('Shift+C hides or shows comments and never picks the Comment tool; C alone picks it (mutant: Shift+C a tool key)', () => {
		expect(bareKey('C', true, [], [], true)).toEqual({ kind: 'toggle-comments' })
		expect(bareKey('c', true, [], [], true)).toEqual({ kind: 'toggle-comments' })
		expect(bareKey('c', false, [], [], true)).toEqual({ kind: 'tool', tool: 'comment' })
		expect(bareKey('q', false, [], [], true)).toEqual({ kind: 'tool', tool: 'chart' })
		// Without comments: Shift+C does nothing, and neither does C (the tool is hidden).
		expect(bareKey('C', true, [], ['comment'], false)).toBeNull()
		expect(bareKey('c', false, [], ['comment'], false)).toBeNull()
		// Shift with any other key picks its tool, as before.
		expect(bareKey('P', true, [], [], true)).toEqual({ kind: 'tool', tool: 'pen' })
	})

	test("a host key the editor uses clashes, in any case, and so does one two host tools share", () => {
		expect(clashingKeys([hostTool('stamp', 'P')])).toEqual(['p'])
		expect(clashingKeys([hostTool('one', 'x'), hostTool('two', 'X')])).toEqual(['x'])
		// (A tool the host hides keeps its key: the same key means the same thing wherever the editor runs.)
		expect(clashingKeys([hostTool('region', 'f')])).toEqual(['f'])
		expect(clashingKeys([hostTool('no-key')])).toEqual([])
	})

	test("a host tool can't take a built-in tool's id, or another host tool's", () => {
		expect(clashingIds([hostTool('select'), hostTool('region'), hostTool('region')])).toEqual(['select', 'region'])
	})

	test('a key picks the built-in tool first, then the host tool; a hidden tool is not picked', () => {
		const host = [hostTool('select-text', 'x'), hostTool('region', 'f')]
		expect(toolForKey('P', host, [])).toBe('pen')
		expect(toolForKey('x', host, [])).toBe('select-text')
		expect(toolForKey('f', host, [])).toBe('frame')
		expect(toolForKey('f', host, ['frame'])).toBe('region')
		expect(toolForKey('n', host, ['mindmap'])).toBeNull()
		expect(toolForKey('z', host, [])).toBeNull()
	})
})

describe("the bottom bar with a host's tools", () => {
	test("with no host tools it is the editor's own bar, as it was before hosts could change it", () => {
		// (Written out, not read from `toolbar`: a tool dropped from the list must fail here.)
		const before = [
			{ group: 'pointer', label: 'Select and move', tools: ['select', 'hand'] },
			// (The sticky note and the fill tool joined their groups later.)
			{ group: 'shapes', label: 'Shapes', tools: ['rectangle', 'ellipse', 'diamond', 'sticky', 'line', 'chart', 'plot'] },
			{ tool: 'arrow' },
			{ tool: 'mindmap' },
			{ group: 'text', label: 'Text, tables, images, embeds and icons', tools: ['text', 'table', 'image', 'embed', 'web', 'mermaid', 'icon'] },
			{ group: 'pen', label: 'Pen, highlighter, eraser and fill', tools: ['pen', 'highlighter', 'eraser', 'bucket'] },
			{ tool: 'frame' }
			// (The Comment tool is the shared "Add comment" button at the bar's end, not a slot.)
		]
		expect(toolbar).toEqual(before)
		expect(toolbarWith([], [])).toEqual(before)
		// And the keys, as they were (but C and Q: the Comment tool took C, and the Chart tool moved to Q).
		expect(Object.fromEntries(tools.map((t) => [t.id, t.key]))).toEqual({
			select: 'v', hand: 'h', rectangle: 'r', ellipse: 'o', diamond: 'd', chart: 'q', plot: 'y', arrow: 'a', line: 'l',
			mindmap: 'n', text: 't', table: 'g', image: 'i', embed: 'b', web: 'w', mermaid: 'j', icon: 'k', pen: 'p', highlighter: 'm', eraser: 'e', frame: 'f', comment: 'c',
			// (Added once every letter was taken: no bare key.)
			sticky: undefined, bucket: undefined
		})
		// (With comments hidden or not, the slots are the same: the button stands for the tool.)
		expect(toolbarWith([], ['comment'])).toEqual(before)
	})

	test('host tools join their group after its own tools, or stand alone at the end', () => {
		const bar = toolbarWith([hostTool('zoom-area', 'z', 'pointer'), hostTool('clear', 'u'), hostTool('odd', undefined, 'nowhere'), hostTool('region', undefined, 'pointer')], [])
		expect(bar[0]).toEqual({ group: 'pointer', label: 'Select and move', tools: ['select', 'hand', 'zoom-area', 'region'] })
		expect(bar.slice(-2)).toEqual([{ tool: 'clear' }, { tool: 'odd' }])
	})

	test('hidden tools are left out: an emptied group goes, one left with one tool is that tool', () => {
		const hidden = ['frame', 'mindmap', 'table', 'chart', 'plot', 'rectangle', 'ellipse', 'diamond', 'sticky', 'hand']
		const bar = toolbarWith([], hidden)
		const ids = bar.flatMap((slot) => ('group' in slot ? slot.tools : [slot.tool]))
		for (const id of hidden) expect(ids).not.toContain(id)
		// (`select` and `line` are their groups' last tools: alone, each is its own button.)
		expect(bar).toContainEqual({ tool: 'select' })
		expect(bar).toContainEqual({ tool: 'line' })
		expect(bar.some((slot) => 'group' in slot && slot.group === 'shapes')).toBe(false)
	})

	test("a group of hidden tools still takes the host's tools", () => {
		const bar = toolbarWith([hostTool('highlight', 's', 'shapes'), hostTool('underline', 'u', 'shapes')], ['rectangle', 'ellipse', 'diamond', 'sticky', 'line', 'chart', 'plot'])
		expect(bar).toContainEqual({ group: 'shapes', label: 'Shapes', tools: ['highlight', 'underline'] })
	})

	test('a tool with a key shows it in its name', () => {
		expect(toolTitle({ id: 'pen', icon: '', label: 'Pen', key: 'p' })).toBe('Pen (P)')
		expect(toolTitle({ id: 'clear', icon: '', label: 'Clear area' })).toBe('Clear area')
	})
})
