import { describe, expect, mock, test } from 'bun:test'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { appendLines, applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import { defaultSettings } from '../../settings/settings'
import { expectRedraw } from '../comments/hosts/block-redraw'
import { drawingBlock, findDrawingBlocks, newDrawingNote, readDrawingNote, writeDrawingNote, type ParsedDrawing } from './format'
import type { DrawingElement } from './model'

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
	/** A double click on the picture drawn last: editing it begins. */
	static opens: (event: unknown) => void = () => {}
	addEventListener(type: string, listener: (event: unknown) => void) {
		if (type === 'dblclick') ElementStandIn.opens = listener
	}
	/** (In no editor's own page: a block is found by its text alone here.) */
	closest() {
		return null
	}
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
	constructor(
		public host: unknown,
		/** The block's own listener: the editor calls it with each drawing it makes. */
		public changed: (drawing: ParsedDrawing) => void = () => {}
	) {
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
	// (Keys register nowhere, so the real `registerShortcuts` runs: a module mock stays for every later test file,
	// and `pdf/view/keys.test.ts` reads the editor's keys from the real one.)
	Scope: class {
		register() {}
	},
	setIcon: () => {},
	debounce: (fn: () => void) => Object.assign(() => fn(), { cancel() {}, run() {} })
}))
mock.module('./mount', () => ({ mountDrawing: () => () => {} }))
const realSession = await import('./session.svelte')
mock.module('./session.svelte', () => ({ ...realSession, DrawingSession: SessionStandIn }))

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

/**
 * A real editor state holding `text`, as Live Preview's editor: each dispatch applied, then `landed` told the
 * new text (where the test unloads the block Live Preview would draw anew).
 */
function liveEditorWith(text: string) {
	let state = EditorState.create({ doc: text })
	const editor = {
		dispatches: 0,
		landed: (_text: string) => {},
		get state() {
			return state
		},
		dispatch(...specs: TransactionSpec[]) {
			state = state.update(...specs).state
			editor.dispatches++
			editor.landed(state.doc.toString())
		}
	}
	return editor
}

/** What sync's files on demand answer, for a note that is only its placeholder here. */
const placeholderEngine = { placeholderOf: () => ({ size: 10 }), placeholderMayChange: () => false, downloadNow: async () => false }

/**
 * A block in `Plan.md`, with `Plan.md` open in an editor (read-only when asked, or none when `closed`) and
 * comments set up; `live`: the editor a real editor state, `engine`: sync's files on demand, `editing`: it is being edited,
 * `drawing`: what the block holds, `drawingNote`: the text of a drawing note, which this block is the drawing of.
 */
async function blockInOpenNote(readOnly = false, closed = false, { live: isLive = false, engine, editing = false, drawingNote, drawing = { version: 1, elements: [] } }: { live?: boolean; engine?: typeof placeholderEngine; editing?: boolean; drawingNote?: string; drawing?: ParsedDrawing } = {}) {
	const onDisk = drawingNote ?? `# Plan\n\n${drawingBlock(drawing)}\n`
	const disk = { text: onDisk, writes: 0, takes: 0 }
	const scopes: string[] = []
	const cm = editorWith(onDisk, readOnly)
	const live = isLive ? liveEditorWith(onDisk) : null
	const shown = live ?? cm
	const file = { path: 'Plan.md', basename: 'Plan', extension: 'md' }
	const view = Object.assign(new MarkdownViewStandIn(), { containerEl: { contains: () => true }, file, getMode: () => 'source', editor: { cm: shown, getValue: () => shown.state.doc.toString() } })
	const noEvents = { on: () => ({}) }
	const app = {
		vault: {
			...noEvents,
			getFileByPath: (path: string) => (path === file.path ? file : null),
			cachedRead: async () => disk.text,
			process: async (_file: unknown, change: (text: string) => string) => {
				if (disk.takes) await Bun.sleep(disk.takes)
				disk.writes++
				disk.text = change(disk.text)
				return disk.text
			}
		},
		metadataCache: { ...noEvents, getFileCache: () => (drawingNote ? { frontmatter: { 'oxidian-drawing': true } } : null) },
		workspace: { ...noEvents, getLeavesOfType: (type: string) => (type === 'markdown' && !closed ? [{ view }] : []), trigger: () => {} },
		keymap: { pushScope: () => void scopes.push('pushed'), popScope() {} },
		scope: {}
	}
	const settings = { ...defaultSettings, variables: { ...defaultSettings.variables, enabled: false } }
	const plugin = { app, settings: { data: settings, onChange: () => () => {} }, comments: { attach: () => () => {}, gate: () => null }, sync: engine ? { engine } : undefined }
	const block = findDrawingBlocks(onDisk)[0]
	const source = onDisk.slice(block.from, block.to).split('\n').slice(1, -1).join('\n')
	const ctx = { sourcePath: 'Plan.md', getSectionInfo: () => ({ text: onDisk, lineStart: onDisk.slice(0, block.from).split('\n').length - 1 }) }
	// (As one drawn anew for its comment goes on being edited.)
	if (editing) expectRedraw('Plan.md', source, { thread: null })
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
	return { disk, onDisk, cm, comments, session, scopes, redrawn, drawn, source, live }
}

const thread = { type: 'thread' as const, id: 't0000001', by: 'p1', name: 'Ann', at: '2026-12-01T10:00:00Z' }

// Mutant killed: the block's editor given no colour host (its colour menus would lose their tabs and My Palette).
test("a drawing block's colour menus keep My Palette in the plugin's settings", async () => {
	const { session } = await blockInOpenNote()
	const colors = (session.host as { colors?: { palette(): readonly string[] } }).colors
	expect(colors?.palette()).toBe(defaultSettings.colors.palette)
})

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

describe("a drawing block's new comment (mutant: its pin left for Done; one undo step with an editor: note-comments.test.ts)", () => {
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

/** Gives the session the editor's pins: each change makes the session's drawing and tells the block, as the editor does. */
function editorPins(session: SessionStandIn) {
	Object.assign(session, {
		pins: {
			add: (pin: { thread: string }) => session.changed({ ...session.drawing, elements: [...session.drawing.elements, pin as never] }),
			remove: () => {}
		}
	})
}

const newPin = { kind: 'add', thread: 't0000001', draft: { at: { x: 0, y: 0 }, spot: { x: 5, y: 6 } } }

// Mutants killed: what she has on the page written, without his that came in with the save before; that save not waited for.
test.each(['is through', 'is under way'])('a drawing block’s new comment, once Done has joined what others drew and she has gone on, as that save %s: his is in the note still', async (when) => {
	const { disk, comments, session, scopes } = await blockInOpenNote(false, true, { editing: true })
	expect(scopes).toEqual(['pushed'])
	editorPins(session)
	const shape = (id: string) => ({ id, type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }) as never
	const adds = (id: string) => session.changed({ ...session.drawing, elements: [...session.drawing.elements, shape(id)] })
	adds('hers1')
	const [block] = findDrawingBlocks(disk.text)
	disk.text = disk.text.slice(0, block.from) + drawingBlock({ version: 1, elements: [shape('his1')] }) + disk.text.slice(block.to)
	disk.takes = 10
	;(session.host as unknown as { done(): void }).done()
	adds('hers2')
	await Bun.sleep(when === 'is through' ? 30 : 2)
	await comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: newPin, undoable: true })
	await Bun.sleep(30)
	for (const part of ['his1', 'hers1', 'hers2', '"thread":"t0000001"']) expect(disk.text).toContain(part)
})

describe('a drawing note open as Markdown, with two lines of one shape that people changed at the same moment', () => {
	const rect = (id: string, text: string) => ({ id, type: 'rectangle', x: 0, y: 0, w: 1, h: 1, text }) as DrawingElement
	const written = writeDrawingNote(newDrawingNote(), { version: 1, elements: [rect('r1', 'One'), rect('s1', 'Other')] })
	const drawingNote = written.replace('\n{"id":"s1"', `\n${JSON.stringify(rect('r1', 'Two'))}\n{"id":"s1"`)
	const blockOf = (text: string) => {
		const [{ from, to }] = findDrawingBlocks(text)
		return text.slice(from, to).split('\n').slice(1, -1).join('\n')
	}

	test('a comment: both lines stay, and the block drawn anew goes on editing', async () => {
		const { disk, comments, session, scopes, redrawn } = await blockInOpenNote(false, true, { drawingNote })
		session.drawing = readDrawingNote(drawingNote).drawing
		editorPins(session)
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: newPin, undoable: true })
		expect(disk.text).toContain('"text":"Two"')
		const pushed = scopes.length
		await redrawn(blockOf(disk.text))
		expect(scopes.length).toBe(pushed + 1)
	})

	test('changed and saved again and again, it is found each time', async () => {
		const { disk, session } = await blockInOpenNote(false, true, { drawingNote })
		for (const x of [10, 20, 30]) {
			ElementStandIn.opens({ preventDefault() {}, stopPropagation() {} })
			await Bun.sleep(5)
			session.changed({ ...session.drawing, elements: session.drawing.elements.map((el) => (el.id === 's1' ? { ...el, x } : el)) })
			;(session.host as { done(): void }).done()
			await Bun.sleep(5)
			expect(readDrawingNote(disk.text).drawing.elements[1].x).toBe(x)
			expect(disk.text).toContain('"text":"Two"')
		}
	})
})

describe("a drawing block's new comment with its note open in Live Preview (mutant: the block still unsaved when it goes)", () => {
	test('one editor step carries its pin and lines; the old block, unloaded while that lands, saves nothing on its way out', async () => {
		const { disk, onDisk, comments, session, drawn, live } = await blockInOpenNote(false, false, { live: true })
		editorPins(session)
		const blockOf = (text: string) => {
			const [block] = findDrawingBlocks(text)
			return text.slice(block.from, block.to)
		}
		// Live Preview: the change that rewrites the block destroys the old one while it lands.
		let unloaded = false
		live!.landed = (text) => {
			if (unloaded || blockOf(text) === blockOf(onDisk)) return
			unloaded = true
			drawn.onunload()
		}
		await comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: newPin, undoable: true })
		await Bun.sleep(5)

		expect(unloaded).toBe(true)
		// Nothing on disk: the old block's way out would write the drawing there, then merged into the editor.
		expect([disk.writes, disk.text]).toEqual([0, onDisk])
		const text = live!.state.doc.toString()
		expect(findDrawingBlocks(text)).toHaveLength(1)
		expect(text).toContain('"thread":"t0000001"')
		expect(readLines(text).map((line) => line.id)).toEqual(['t0000001'])
	})
})

describe("a drawing block's comment into a note that is only sync's placeholder (mutant: the block's own guard dropped)", () => {
	test('refuses before the pin is placed, so the block has nothing to save into the placeholder when it goes', async () => {
		const { disk, onDisk, comments, session, drawn } = await blockInOpenNote(false, true, { engine: placeholderEngine })
		editorPins(session)
		const before = session.drawing
		await expect(comments.write({ section: (text: string) => [appendLines(text, [thread])], anchor: newPin, undoable: true })).rejects.toMatchObject({ name: 'NotOnDevice' })
		expect(session.drawing).toBe(before)
		drawn.onunload()
		await Bun.sleep(5)
		expect([disk.writes, disk.text]).toEqual([0, onDisk])
	})
})

test('a block with a line nested too deep to be written again: what is drawn in it is saved, and the line stays as it is (mutant: the line taken for a shape)', async () => {
	const deep = `{"id":"deep","type":"rectangle","x":0,"y":0,"w":9,"h":9,"more":${'['.repeat(50_000)}${']'.repeat(50_000)}}`
	const { disk, session } = await blockInOpenNote(false, true, { editing: true, drawing: { version: 1, elements: [], broken: [deep] } })
	session.changed({ ...session.drawing, elements: [...session.drawing.elements, { id: 'mine', type: 'ellipse', x: 0, y: 0, w: 1, h: 1 }] })
	;(session.host as unknown as { done(): void }).done()
	await Bun.sleep(5)
	expect(disk.text).toBe(`# Plan\n\n\`\`\`oxidian-drawing\n{"version":1}\n{"id":"mine","type":"ellipse","x":0,"y":0,"w":1,"h":1}\n${deep}\n\`\`\`\n`)
})
