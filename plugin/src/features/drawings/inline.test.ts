import { describe, expect, mock, test } from 'bun:test'
import { Transaction } from '@codemirror/state'
import { appendLines, applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import { defaultSettings } from '../../settings/settings'
import { drawingBlock, findDrawingBlocks, type ParsedDrawing } from './format'

/*
	An `oxidian-drawing` block's comments (`BlockDrawing`) go into the note holding it (`comments/hosts/note-comments.ts`):
	while the note is open in an editor, through it and outside its undo, never on disk under it nor as an
	ordinary edit; and a note this person may only read (its editor read-only, as sync binds such a share)
	refuses them, as the note host does. The editor (`mount.ts`) and the session's runes can't run here, so
	`DrawingSession` is a stand-in holding a drawing.
*/

/** An element: enough of Obsidian's DOM helpers for the block's frame; draws nothing. */
class ElementStandIn {
	style: Record<string, string> = {}
	isConnected = true
	addClass() {}
	toggleClass() {}
	toggle() {}
	empty() {}
	addEventListener() {}
	querySelector() {
		return null
	}
	createDiv() {
		return new ElementStandIn()
	}
	createEl() {
		return new ElementStandIn()
	}
}

/** The session, without runes: the host it was given, and a drawing. */
class SessionStandIn {
	drawing: ParsedDrawing = { version: 1, elements: [] }
	file: string | null = null
	path: string | null = null
	values: unknown = null
	chartContext: unknown = null
	valuesVersion = 0
	options: unknown = null
	static last: SessionStandIn | null = null
	constructor(public host: unknown) {
		SessionStandIn.last = this
	}
}

class MarkdownViewStandIn {}
const preloaded = await import('obsidian')
mock.module('obsidian', () => ({
	...preloaded,
	Component: class {},
	MarkdownRenderChild: class {
		constructor(public containerEl: unknown) {}
		registerEvent() {}
	},
	MarkdownView: MarkdownViewStandIn,
	Notice: class {},
	Scope: class {},
	setIcon: () => {},
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountDrawing: () => () => {} }))
const realSession = await import('./session.svelte')
mock.module('./session.svelte', () => ({ ...realSession, DrawingSession: SessionStandIn, registerShortcuts: () => {} }))

const { BlockDrawing } = await import('./inline')

/** An editor holding `text`: what it was asked to change, applied. */
function editorWith(text: string, readOnly: boolean) {
	const dispatched: { changes: Edit[]; annotations?: unknown; userEvent?: string }[] = []
	return {
		dispatched,
		state: { readOnly, doc: { toString: () => text } },
		dispatch(spec: { changes: Edit[]; annotations?: unknown; userEvent?: string }) {
			dispatched.push(spec)
			text = applyEdits(text, spec.changes)
		}
	}
}

/** A block in `Plan.md`, with `Plan.md` open in an editor (read-only when asked, or none when `closed`) and comments set up. */
async function blockInOpenNote(readOnly = false, closed = false) {
	const onDisk = `# Plan\n\n${drawingBlock({ version: 1, elements: [] })}\n`
	const disk = { text: onDisk, writes: 0 }
	const scopes: string[] = []
	const cm = editorWith(onDisk, readOnly)
	const file = { path: 'Plan.md', basename: 'Plan', extension: 'md' }
	const view = Object.assign(new MarkdownViewStandIn(), { file, getMode: () => 'source', editor: { cm, getValue: () => cm.state.doc.toString() } })
	const noEvents = { on: () => ({}) }
	const app = {
		vault: {
			...noEvents,
			getFileByPath: (path: string) => (path === file.path ? file : null),
			cachedRead: async () => disk.text,
			process: async (_file: unknown, change: (text: string) => string) => {
				disk.writes++
				disk.text = change(disk.text)
				return disk.text
			}
		},
		metadataCache: { ...noEvents, getFileCache: () => null },
		workspace: { ...noEvents, getLeavesOfType: (type: string) => (type === 'markdown' && !closed ? [{ view }] : []), trigger: () => {} },
		keymap: { pushScope: () => void scopes.push('pushed'), popScope() {} },
		scope: {}
	}
	const settings = { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }
	const plugin = { app, settings: { data: settings, onChange: () => () => {} }, comments: { attach: () => () => {}, gate: () => null } }
	const block = findDrawingBlocks(onDisk)[0]
	const source = onDisk.slice(block.from, block.to).split('\n').slice(1, -1).join('\n')
	const ctx = { sourcePath: 'Plan.md', getSectionInfo: () => ({ text: onDisk, lineStart: onDisk.slice(0, block.from).split('\n').length - 1 }) }
	const drawn = new BlockDrawing(plugin as never, {} as never, new ElementStandIn() as never, source, ctx as never)
	drawn.onload()
	await Bun.sleep(5)
	const session = SessionStandIn.last!
	const comments = (session.host as { comments: { write(change: unknown): Promise<void>; cannotWrite(): string | null } }).comments
	/** A block drawn in the same note with `text` between its fences (Live Preview drawing it anew). */
	const redrawn = async (text: string) => {
		new BlockDrawing(plugin as never, {} as never, new ElementStandIn() as never, text, ctx as never).onload()
		await Bun.sleep(5)
	}
	return { disk, onDisk, cm, comments, session, scopes, redrawn }
}

const thread = { type: 'thread' as const, id: 't0000001', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }

describe('a drawing block’s comments with its note open in an editor (mutant: written as an ordinary edit)', () => {
	test('go into the editor outside its undo; the note on disk is left to the editor’s own save', async () => {
		const { disk, onDisk, cm, comments } = await blockInOpenNote()
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], undoable: false })
		expect(disk.text).toBe(onDisk)
		expect(cm.dispatched).toHaveLength(1)
		expect(cm.dispatched[0].userEvent).toBe('oxidian.comments')
		expect(cm.dispatched[0].annotations).toMatchObject({ type: Transaction.addToHistory, value: false })
		expect(readLines(cm.state.doc.toString()).map((line) => line.id)).toEqual(['t0000001'])
	})

	test('a read-only note (a share this person may only read) refuses, writing nothing', async () => {
		const { disk, onDisk, cm, comments } = await blockInOpenNote(true)
		expect(comments.cannotWrite()).toBe('This note is read-only.')
		await expect(comments.write({ section: (text: string) => [appendLines(text, [thread])], undoable: false })).rejects.toThrow('read-only')
		expect(cm.dispatched).toEqual([])
		expect(disk.text).toBe(onDisk)
		expect(disk.writes).toBe(0)
	})
})

describe("a drawing block's new comment (mutant: its pin left for Done, or written as an edit of its own)", () => {
	test('its pin goes into the note at once, with the first lines in the same write; the block drawn anew goes on editing', async () => {
		const { disk, comments, session, scopes, redrawn } = await blockInOpenNote(false, true)
		// The editor's pins, as the drawing editor gives them: each change makes the session's drawing.
		Object.assign(session, {
			pins: {
				add: (pin: { thread: string }) => (session.drawing = { ...session.drawing, elements: [...session.drawing.elements, pin as never] }),
				remove: () => {}
			}
		})
		const section = (text: string) => [appendLines(text, [thread])]
		await comments.write({ section, anchor: { kind: 'add', thread: 't0000001', draft: { at: { x: 0, y: 0 }, spot: { x: 5, y: 6 } } }, undoable: true })
		expect(disk.writes).toBe(1)
		const [block] = findDrawingBlocks(disk.text)
		const drawn = disk.text.slice(block.from, block.to)
		expect(drawn).toContain('"thread":"t0000001"')
		expect(readLines(disk.text).map((line) => line.id)).toEqual(['t0000001'])

		// Live Preview draws the block anew with its new text: that block starts editing at once.
		const pushed = scopes.length
		await redrawn(drawn.split('\n').slice(1, -1).join('\n'))
		expect(scopes.length).toBe(pushed + 1)
		// Once only: the same text drawn again later is just a picture.
		await redrawn(drawn.split('\n').slice(1, -1).join('\n'))
		expect(scopes.length).toBe(pushed + 1)
	})
})
