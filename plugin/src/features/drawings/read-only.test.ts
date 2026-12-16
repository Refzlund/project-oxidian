import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { drawingNotice, looksOnly, readOnlyHidden, readOnlyNotice } from './read-only'
import { bareKey, toolbarWith, tools } from './tools'

/*
	A drawing bound live for someone who may only read it (`read-only.ts`). What's offered is checked through
	the editor's own pure parts (`toolbarWith`, `bareKey`). Nothing mounts the editor in tests (as
	`drawn-hook.test.ts` says), so the rest reads `Drawing.svelte`'s source: each way a change starts is turned
	away while `readOnly`, ahead of whatever it would do, and `commit`, `remember` and `save` turn away anything
	that got past. It sees each guard where it stands, not the editor running.
*/

/** The tools a toolbar offers, flattened. */
const offered = (hidden: readonly string[]) => toolbarWith([], hidden).flatMap((slot) => ('group' in slot ? slot.tools : [slot.tool]))

describe('what a read-only person is offered', () => {
	test('the bottom bar holds Select and Move the view, and nothing else', () => {
		expect(offered(readOnlyHidden)).toEqual(['select', 'hand'])
		// (Every other tool of the editor's is one that changes the drawing.)
		expect(offered([]).length).toBeGreaterThan(2)
	})

	test('only V and H pick a tool; Shift+C still hides or shows comments', () => {
		const picked = tools.flatMap((t) => (t.key ? [bareKey(t.key, false, [], readOnlyHidden, true)] : [])).filter((a) => a !== null)
		expect(picked).toEqual([
			{ kind: 'tool', tool: 'select' },
			{ kind: 'tool', tool: 'hand' }
		])
		expect(bareKey('c', true, [], readOnlyHidden, true)).toEqual({ kind: 'toggle-comments' })
	})

	test('Select and Move the view may stay picked; any other tool goes back to Select', () => {
		expect(looksOnly('select')).toBe(true)
		expect(looksOnly('hand')).toBe(true)
		for (const tool of ['pen', 'eraser', 'text', 'comment', 'pdf-highlight']) expect(looksOnly(tool)).toBe(false)
	})

	test('"Read only" shows at the top, unless sync needs attention there', () => {
		const offline = { icon: 'lucide-cloud-off', label: 'Offline', detail: 'Offline' }
		expect(drawingNotice(null, true)).toBe(readOnlyNotice)
		expect(drawingNotice(offline, true)).toBe(offline)
		expect(drawingNotice(null, false)).toBeNull()
		expect(readOnlyNotice.label).toBe('Read only')
	})
})

describe("the editor turns every change away while read-only (Drawing.svelte's source)", async () => {
	const source = (await Bun.file(join(import.meta.dir, 'Drawing.svelte')).text()).replace(/\r\n/g, '\n')

	/** The body of the editor's function `name`, from its first line to its closing brace (one tab in). */
	const body = (name: string) => {
		const start = source.indexOf(`\tfunction ${name}(`)
		expect(start).toBeGreaterThan(-1)
		return source.slice(start, source.indexOf('\n\t}\n', start))
	}
	/** Where `text` first is in `within` (it must be there). */
	const at = (within: string, text: string) => {
		const i = within.indexOf(text)
		expect({ text, found: i > -1 }).toEqual({ text, found: true })
		return i
	}

	test('it is read-only exactly when the live link says so', () => {
		expect(source).toContain("const readOnly = $derived(mode === 'edit' && !!session.live?.readOnly)")
	})

	test('commit, remember, undo and redo do nothing; save takes back what is shown and saves nothing', () => {
		for (const name of ['commit', 'remember', 'undo', 'redo']) {
			expect({ name, first: body(name).split('\n')[1].trim() }).toEqual({ name, first: 'if (readOnly) return' })
		}
		const save = body('save')
		expect(save).toMatch(/if \(readOnly\) \{\s*elements = lastSaved\.elements\s*return\s*\}/)
		expect(at(save, 'if (readOnly)')).toBeLessThan(at(save, 'session.onChange'))
	})

	test('a press only selects or draws a marquee (panning stays)', () => {
		const down = body('onPointerDown')
		const guard = at(down, 'if (readOnly) {')
		// After the pan and zoom gestures, before anything that erases, a host's tool or any tool of the editor.
		expect(at(down, "kind: 'pan'")).toBeLessThan(guard)
		for (const later of ["kind: 'erase'", 'hostTool.down', 'switch (tool)']) expect(guard).toBeLessThan(at(down, later))
		expect(down.slice(guard, down.indexOf('}', guard))).toMatch(/pressToLook\(e, world, tolerance\)\s*return/)
		// The press itself sets a selection or a marquee, and calls nothing that changes the drawing.
		const press = body('pressToLook')
		expect(press.match(/kind: '\w+'/g)).toEqual(["kind: 'marquee'"])
		for (const change of ['commit(', 'remember(', 'startEditing(', 'tickTask(', 'toggleFold(', 'addIdeaTo(', 'elements =']) expect({ change, in: press.includes(change) }).toEqual({ change, in: false })
	})

	test('a tool that changes things cannot be picked, by its button, its key or the host', () => {
		const pick = body('pickTool')
		expect(at(pick, 'if (readOnly && !looksOnly(next)) return')).toBeLessThan(at(pick, 'tool = next'))
		expect(source).toMatch(/const hiddenTools: readonly string\[\] = \$derived\(\[.*\.\.\.\(readOnly \? readOnlyHidden : \[\]\)\]\)/)
		expect(source).toContain('const toolbar = $derived(toolbarWith(shownHostTools, hiddenTools))')
		expect(source).toContain('const shownHostTools = $derived(readOnly ? [] : hostTools)')
	})

	test('keys: only select all and copying; Delete, Enter, the arrows and the rest do nothing', () => {
		const shortcut = body('shortcut')
		expect(at(shortcut, "if (readOnly && key.toLowerCase() !== 'a' && key.toLowerCase() !== 'c') return true")).toBeLessThan(at(shortcut, 'switch (key.toLowerCase())'))
		const keys = body('onKeyDown')
		const guard = at(keys, "} else if (readOnly && e.key !== 'Escape') {")
		for (const later of ["e.key === 'Delete'", 'onIdeaKey(', "e.key === 'Enter'", "e.key.startsWith('Arrow')"]) expect(guard).toBeLessThan(at(keys, later))
	})

	test('double-click, the menu, cut, paste and drops are turned away', () => {
		const firstGuard = (name: string) => body(name).split('\n').find((line) => line.trim().startsWith('if ('))!
		for (const name of ['onDoubleClick', 'onCut', 'onPaste', 'onDragOver', 'onDrop']) expect({ name, guarded: firstGuard(name).includes('readOnly') }).toEqual({ name, guarded: true })
		const menu = body('onContextMenu')
		expect(at(menu, "if (mode !== 'edit' || readOnly) return")).toBeLessThan(at(menu, 'cancelGesture'))
	})

	test('turning read-only puts down what was in hand and picks Select', () => {
		const effect = source.slice(at(source, '\t$effect(() => {\n\t\tif (!readOnly) return'))
		const block = effect.slice(0, effect.indexOf('\n\t})\n'))
		for (const step of ['cancelGesture()', 'finishEditing()', 'closeChartEditor()', 'closePlotEditor()', "if (!looksOnly(tool)) tool = 'select'"]) expect({ step, in: block.includes(step) }).toEqual({ step, in: true })
	})

	test('no style bar, handles, undo or Add comment; "Read only" at the top', () => {
		expect(source).toMatch(/const styleContext = \$derived\(!readOnly && /)
		expect(source).toContain("{#if tool === 'select' && !ideasOnly && !readOnly}")
		expect(source).toContain('aria-label="Undo" disabled={readOnly ||')
		expect(source).toContain('aria-label="Redo" disabled={readOnly ||')
		expect(source).toContain('{#if commenting && !readOnly}')
		expect(source).toContain('<SyncNotice notice={drawingNotice(session.syncNotice, readOnly)} />')
	})
})
