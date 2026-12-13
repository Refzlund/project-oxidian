import { describe, expect, test } from 'bun:test'
import type { Editor, EditorPosition } from 'obsidian'
import { FunctionSuggest } from './function-suggest'

/** An editor holding one line, with the cursor at `ch`. */
function editorAt(line: string, ch = line.length) {
	let cursor: EditorPosition = { line: 0, ch }
	let text = line
	return {
		getCursor: () => cursor,
		getLine: () => text,
		posToOffset: (pos: EditorPosition) => pos.ch,
		/** Moves the cursor or retypes the line, as the person typing would. */
		set(next: string, at = next.length) {
			text = next
			cursor = { line: 0, ch: at }
		}
	}
}

/** The suggest with `trigger` run as Obsidian 1.15.1 runs it: ask `onTrigger`, keep its answer as `context`. */
function suggest() {
	/** Obsidian's editor-suggest manager: it closes only the suggest it holds as current. */
	const manager = { current: null as unknown, setCurrentSuggest: (next: unknown) => void (manager.current = next) }
	const plugin = { app: { workspace: { editorSuggest: manager } }, settings: { data: { math: { enabled: true } } } }
	const s = new FunctionSuggest(plugin as never)
	Object.assign(s, { app: plugin.app })
	const trigger = (editor: ReturnType<typeof editorAt>) => {
		const info = s.onTrigger(editor.getCursor(), editor as unknown as Editor)
		s.context = info ? ({ editor, file: null, ...info } as never) : null
	}
	Object.assign(s, { trigger })
	return { s, trigger, manager }
}

describe('Ctrl+Space', () => {
	test('right after `=`, the whole list opens, and stays open when Obsidian checks again at the same spot', () => {
		const { s, trigger } = suggest()
		const editor = editorAt('Total: =')
		expect(s.openHere(editor as unknown as Editor, null)).toBe(true)
		expect(s.context?.query).toBe('')
		// Obsidian checks on every editor update (focus, cursor): nothing changed, so the list stays.
		trigger(editor)
		expect(s.context?.query).toBe('')
	})

	test('typing a letter then follows normal typing; moving away ends it', () => {
		const { s, trigger } = suggest()
		const editor = editorAt('Total: =')
		s.openHere(editor as unknown as Editor, null)
		editor.set('Total: =RO')
		trigger(editor)
		expect(s.context?.query).toBe('RO')
		// Back over the letters to the bare `=` without Ctrl+Space: no list, as before.
		editor.set('Total: =', 3)
		trigger(editor)
		editor.set('Total: =')
		trigger(editor)
		expect(s.context).toBeNull()
	})

	test('once the list closes, the spot needs Ctrl+Space again', () => {
		const { s, trigger } = suggest()
		const editor = editorAt('Total: =')
		s.openHere(editor as unknown as Editor, null)
		s.close()
		trigger(editor)
		expect(s.context).toBeNull()
	})

	test('the opened list becomes the manager’s current one, so clicking away closes it', () => {
		const { s, manager } = suggest()
		s.openHere(editorAt('Total: =') as unknown as Editor, null)
		expect(manager.current).toBe(s)
	})

	test('at a line’s start it opens, and stays open while a name is typed on, though it never opens there unasked', () => {
		const { s, trigger } = suggest()
		const editor = editorAt('- ')
		expect(s.openHere(editor as unknown as Editor, null)).toBe(true)
		expect(s.context?.query).toBe('')
		editor.set('- EXA')
		trigger(editor)
		expect(s.context?.query).toBe('EXA')
		// A space ends the name, and with it what Ctrl+Space asked for.
		editor.set('- EXA ')
		trigger(editor)
		expect(s.context).toBeNull()
		editor.set('- EXA')
		trigger(editor)
		expect(s.context).toBeNull()
	})

	test('in prose it does nothing, so the key falls through', () => {
		const { s, manager } = suggest()
		expect(s.openHere(editorAt('Hello there') as unknown as Editor, null)).toBe(false)
		expect(manager.current).toBeNull()
	})
})
