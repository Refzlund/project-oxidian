import { describe, expect, test } from 'bun:test'
import { parseLine, serializeLine, type CommentLine } from '@oxidian/comments/lines'
import { applyEdits, readLines, type Edit } from '@oxidian/comments/section'
import type { CommentsUI } from '../comments/index'
import type { Draft } from '../comments/host'
import { copiedSectionEdits, copiedThreadLines, DrawingCommentHost, type CommentWriter } from './comment-host'
import type { CommentElement } from './model'
import type { PinEditing } from './session.svelte'

const thread = (id: string): CommentLine => ({ id, type: 'thread', by: 'a', name: 'Ann', at: '2026-01-01T00:00:00.000Z' })
const message = (id: string, of: string, text = 'Hi'): CommentLine => ({ id, type: 'message', thread: of, by: 'a', name: 'Ann', at: '2026-01-01T00:01:00.000Z', text })
const section = (...lines: CommentLine[]) => `Note\n\n<!-- oxidian-comments\n${lines.map(serializeLine).join('\n')}\n-->\n`

describe("copying a thread's lines for a copied pin", () => {
	test('every line is copied under a new id, pointing at the thread id the pin already has', () => {
		const lines = [thread('t1aaaaaa'), message('m1aaaaaa', 't1aaaaaa'), thread('t2aaaaaa'), message('m2aaaaaa', 't2aaaaaa')]
		const copied = copiedThreadLines(lines, new Map([['t1aaaaaa', 'newthrd1']]))
		expect(copied.map((line) => line.type)).toEqual(['thread', 'message'])
		expect(copied[0].id).toBe('newthrd1')
		expect(copied[1]).toMatchObject({ thread: 'newthrd1', text: 'Hi', by: 'a' })
		expect(copied[1].id).not.toBe('m1aaaaaa')
	})

	test('a duplicate in one file adds copies; a cut moved within it adds nothing; one moved from another file brings its lines', () => {
		const lines = [thread('t1aaaaaa'), message('m1aaaaaa', 't1aaaaaa')]
		const text = section(...lines)
		const duplicated = applyEdits(text, copiedSectionEdits(text, lines, new Map([['t1aaaaaa', 'newthrd1']]), new Set()))
		expect(readLines(duplicated).map((line) => (line.type === 'thread' ? line.id : line.thread))).toEqual(['t1aaaaaa', 't1aaaaaa', 'newthrd1', 'newthrd1'])

		expect(copiedSectionEdits(text, lines, new Map(), new Set(['t1aaaaaa']))).toEqual([])

		const other = 'Other note\n'
		const moved = applyEdits(other, copiedSectionEdits(other, lines, new Map(), new Set(['t1aaaaaa'])))
		expect(readLines(moved)).toEqual(lines)
	})
})

/** A drawing's comments over fakes: the UI, the place's writer, the editor's pins. */
function setup(text = section(thread('t1aaaaaa'), message('m1aaaaaa', 't1aaaaaa'))) {
	const calls: string[] = []
	const state = { text, refusal: null as string | null, confirmed: true, gate: null as string | null }
	const pins: CommentElement[] = []
	const editing: PinEditing = {
		spotAt: (screen) => ({ x: screen.x, y: screen.y }),
		add: (pin) => {
			calls.push(`add ${pin.thread}`)
			pins.push(pin)
		},
		move: (t, spot) => calls.push(`move ${t} ${spot.x},${spot.y}`),
		remove: (t) => calls.push(`remove ${t}`)
	}
	const session = { pins: editing as PinEditing | null, commentTarget: null as string | null, setCamera: (c: unknown) => calls.push(`camera ${JSON.stringify(c)}`), setTool: (t: string) => calls.push(`tool ${t}`) }
	const writer: CommentWriter = {
		text: () => state.text,
		cannotWrite: () => state.refusal,
		write: async (edits: (text: string) => readonly Edit[], block?: () => void) => {
			if (state.refusal) throw new Error(state.refusal)
			block?.()
			state.text = applyEdits(state.text, edits(state.text))
			calls.push(block ? 'save with block' : 'save')
		},
		onText: () => () => {}
	}
	const drafts: Draft[] = []
	const ui = {
		attach: () => () => {},
		draft: (_host: unknown, draft: Draft) => void drafts.push(draft),
		toggle: () => void calls.push('toggle'),
		reply: (_host: unknown, thread: string) => void calls.push(`reply ${thread}`),
		gate: () => state.gate
	} as unknown as CommentsUI
	const notices: string[] = []
	const host = new DrawingCommentHost({
		ui,
		owner: {},
		path: () => 'Sketch.md',
		writer,
		session: () => session as never,
		confirm: async () => state.confirmed,
		notify: (m) => void notices.push(m),
		makeId: () => 'pinid001',
		openPanel: () => void calls.push('panel')
	})
	return { host, calls, state, pins, session, drafts, notices }
}

describe('a drawing as a comments host', () => {
	test('anchors are the pins through the camera, in reading order', () => {
		const { host } = setup()
		host.view(
			[
				{ id: 'p2', thread: 'b', world: { x: 0, y: 50 } },
				{ id: 'p1', thread: 'a', world: { x: 10, y: 20 }, target: 'r', box: { x: 0, y: 0, w: 100, h: 50 } },
				{ id: 'p3', thread: 'c', world: { x: 0, y: 0 }, hidden: true }
			],
			{ x: 5, y: -10, zoom: 2 }
		)
		expect(host.anchors()).toEqual([
			{ thread: 'c', at: { x: 5, y: -10 }, look: 'pin', offscreen: true },
			{ thread: 'a', at: { x: 25, y: 30 }, look: 'pin', box: { x: 5, y: -10, w: 200, h: 100 } },
			{ thread: 'b', at: { x: 5, y: 90 }, look: 'pin' }
		])
		expect(host.contentToPane({ x: 3, y: 4 })).toEqual({ x: 3, y: 4 })
	})

	test('the Comment tool opens a draft; "Place again" takes the next click instead', async () => {
		const { host, drafts, calls } = setup()
		host.place({ x: 1, y: 2 }, { x: 10, y: 20 })
		expect(drafts).toEqual([{ at: { x: 10, y: 20 }, spot: { x: 1, y: 2 } }])
		const picked = host.pick()
		expect(calls).toContain('tool comment')
		host.place({ x: 3, y: 4, on: { id: 'r', fx: 0, fy: 0 } }, { x: 30, y: 40 })
		expect(await picked).toEqual({ at: { x: 30, y: 40 }, spot: { x: 3, y: 4, on: { id: 'r', fx: 0, fy: 0 } } })
		expect(drafts).toHaveLength(1)
	})

	test('the "Add comment" button\'s right-click opens the comments panel through the place (mutant: nothing opens)', () => {
		const { host, calls } = setup()
		host.openPanel()
		expect(calls).toEqual(['panel'])
	})

	test('placing a draft, or a thread placed again, puts the tool back to Select (mutant: the Comment tool stays)', async () => {
		const { host, calls } = setup()
		host.place({ x: 1, y: 2 }, { x: 10, y: 20 })
		expect(calls).toEqual(['tool select'])
		const picked = host.pick()
		host.place({ x: 3, y: 4 }, { x: 30, y: 40 })
		await picked
		expect(calls).toEqual(['tool select', 'tool comment', 'tool select'])
	})

	test('a new thread adds its pin through the editor and its lines in the same save', async () => {
		const { host, calls, pins, state } = setup()
		await host.write({ section: (text) => [{ from: text.length, to: text.length, insert: 'x' }], anchor: { kind: 'add', thread: 'newthrd1', draft: { at: { x: 0, y: 0 }, spot: { x: 7, y: 8, on: { id: 'r', fx: 0.5, fy: 0.5 } } } }, undoable: true })
		expect(calls).toEqual(['add newthrd1', 'save with block'])
		expect(pins).toEqual([{ id: 'pinid001', type: 'comment', x: 7, y: 8, w: 0, h: 0, thread: 'newthrd1', on: { id: 'r', fx: 0.5, fy: 0.5 } }])
		expect(state.text.endsWith('x')).toBe(true)
	})

	test('a reply is a section write alone; deleting a thread takes its pin away with it', async () => {
		const { host, calls } = setup()
		await host.write({ section: () => [], undoable: false })
		await host.write({ section: () => [], anchor: { kind: 'remove', thread: 't1aaaaaa' }, undoable: true })
		expect(calls).toEqual(['save', 'remove t1aaaaaa', 'save with block'])
	})

	test('refused (an unclosed block): nothing is written, no pin added', async () => {
		const { host, calls, state } = setup()
		state.refusal = 'not closed'
		expect(host.cannotWrite()).toBe('not closed')
		await expect(host.write({ section: () => [], anchor: { kind: 'add', thread: 'n', draft: { at: { x: 0, y: 0 }, spot: { x: 0, y: 0 } } }, undoable: true })).rejects.toThrow('not closed')
		expect(calls).toEqual([])
		expect(host.writable()).toBe(false)
	})

	test('placing needs the editor; replies don’t', async () => {
		const { host, session } = setup()
		session.pins = null
		await expect(host.write({ section: () => [], anchor: { kind: 'remove', thread: 't' }, undoable: true })).rejects.toThrow()
		await host.write({ section: () => [], undoable: false })
	})

	test('a hovered pin deleted alone asks first when its thread has messages, and keeps its lines', async () => {
		const { host, calls, state } = setup()
		host.view([{ id: 'p1', thread: 't1aaaaaa', world: { x: 0, y: 0 } }], { x: 0, y: 0, zoom: 1 })
		expect(host.deleteHovered()).toBe(false)
		host.emphasize('t1aaaaaa', 'hover')
		state.confirmed = false
		expect(host.deleteHovered()).toBe(true)
		await Bun.sleep(0)
		expect(calls).toEqual([])
		state.confirmed = true
		host.deleteHovered()
		await Bun.sleep(0)
		expect(calls).toEqual(['remove t1aaaaaa'])
	})

	test('hover and open outline the element the pin is on', () => {
		const { host, session } = setup()
		host.view([{ id: 'p1', thread: 'a', world: { x: 0, y: 0 }, target: 'r' }], { x: 0, y: 0, zoom: 1 })
		host.emphasize('a', 'open')
		expect(session.commentTarget).toBe('r')
		host.emphasize(null, 'open')
		expect(session.commentTarget).toBeNull()
	})

	test('a dragged pin is pinned again where it’s dropped', () => {
		const { host, calls } = setup()
		host.movePin('a', { x: 3, y: 4 })
		expect(calls).toEqual(['move a 3,4'])
	})

	test('a dropped pin is moved through the editor (an undo step, saved as any edit); outside editing nothing moves', () => {
		const { host, calls, session, state } = setup()
		const before = state.text
		host.movePin('t1aaaaaa', { x: 30, y: 40 })
		// (The editor's own save path writes the moved pin: no comments-section write, so the thread's lines stay.)
		expect(calls).toEqual(['move t1aaaaaa 30,40'])
		expect(state.text).toBe(before)
		session.pins = null
		host.movePin('t1aaaaaa', { x: 50, y: 60 })
		expect(calls).toEqual(['move t1aaaaaa 30,40'])
	})

	test('copies of pins write their threads’ lines; the clipboard’s lines when given', async () => {
		const { host, state } = setup()
		expect(host.linesOf(['t1aaaaaa']).map((raw) => parseLine(raw)?.id)).toEqual(['t1aaaaaa', 'm1aaaaaa'])
		host.copied({ threads: new Map([['t1aaaaaa', 'copythr1']]), kept: new Set() })
		await Bun.sleep(0)
		expect(readLines(state.text).filter((line) => line.type === 'thread').map((line) => line.id)).toEqual(['t1aaaaaa', 'copythr1'])
		host.copied({ threads: new Map(), kept: new Set(['frmother']), lines: [serializeLine(thread('frmother'))] })
		await Bun.sleep(0)
		expect(host.anchored().size).toBe(0)
		expect(readLines(state.text).map((line) => line.id)).toContain('frmother')
	})

	test('the build gate holding writes back: no lines are copied, and the user is told', async () => {
		const { host, state, notices } = setup()
		state.gate = 'Waiting for 1 device to update'
		const before = state.text
		host.copied({ threads: new Map([['t1aaaaaa', 'copythr1']]), kept: new Set() })
		await Bun.sleep(0)
		expect(state.text).toBe(before)
		expect(notices[0]).toContain('Waiting for 1 device')
		expect(host.writable()).toBe(false)
	})

	test('reveal brings a pin outside the view to its middle', async () => {
		const { host, calls } = setup()
		host.view([{ id: 'p1', thread: 'a', world: { x: 1000, y: 0 } }], { x: 0, y: 0, zoom: 1 })
		expect(await host.reveal('a')).toBe(true)
		// (The layer's size is 0 here, with no editor: the pin is put at its middle, 0,0.)
		expect(calls).toEqual(['camera {"zoom":1,"x":-1000,"y":0}'])
		expect(await host.reveal('missing')).toBe(false)
	})
})

/*
	A thread's lines follow its pin through the drawing's own undo and redo (`thread-undo.ts`): the editor tells
	`travelled` just before an undo or redo changes the pins, and `view` once they have changed.
*/
describe('undo and redo of a thread made or deleted here (mutant: only the pin is undone)', () => {
	const author = (by: string) => ({ by, name: by === 'a' ? 'Ann' : 'Bo' })
	const reply = (id: string, of: string, by: string): CommentLine => ({ id, type: 'message', thread: of, by, name: author(by).name, at: '2026-01-01T00:02:00.000Z', text: 'Reply' })
	const newThread = { section: (text: string) => [{ from: text.indexOf('-->'), to: text.indexOf('-->'), insert: `${serializeLine(thread('newthrd1'))}\n${serializeLine(message('mnew0001', 'newthrd1'))}\n` }] }
	const draft = { at: { x: 0, y: 0 }, spot: { x: 1, y: 1 } }
	const pinOf = (t: string) => ({ id: `p${t}`, thread: t, world: { x: 0, y: 0 } })
	const camera = { x: 0, y: 0, zoom: 1 }
	/** The ids of the threads with lines in the text. */
	const threadsIn = (text: string) => readLines(text).flatMap((line) => (line.type === 'thread' ? [line.id] : []))

	/** A host with a thread `newthrd1` just started here (its pin shown). */
	async function started() {
		const made = setup()
		await made.host.write({ ...newThread, anchor: { kind: 'add', thread: 'newthrd1', draft }, undoable: true })
		made.host.view([pinOf('t1aaaaaa'), pinOf('newthrd1')], camera)
		return made
	}

	test('undoing a new comment takes its lines away too; redoing it puts them back', async () => {
		const { host, state } = await started()
		host.travelled(['newthrd1'], [])
		host.view([pinOf('t1aaaaaa')], camera)
		await Bun.sleep(0)
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa'])
		host.travelled([], ['newthrd1'])
		host.view([pinOf('t1aaaaaa'), pinOf('newthrd1')], camera)
		await Bun.sleep(0)
		expect(readLines(state.text).map((line) => line.id)).toEqual(['t1aaaaaa', 'm1aaaaaa', 'newthrd1', 'mnew0001'])
	})

	test('one someone else replied to stays, detached, with their reply', async () => {
		const { host, state } = await started()
		state.text = applyEdits(state.text, [{ from: state.text.indexOf('-->'), to: state.text.indexOf('-->'), insert: `${serializeLine(reply('mtheirs1', 'newthrd1', 'b'))}\n` }])
		host.travelled(['newthrd1'], [])
		await Bun.sleep(0)
		expect(readLines(state.text).map((line) => line.id)).toContain('mtheirs1')
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa', 'newthrd1'])
	})

	test('undoing Delete thread brings its messages back with its pin, never a pin with no thread', async () => {
		const { host, state } = setup()
		host.view([pinOf('t1aaaaaa')], camera)
		await host.write({ section: (text) => [{ from: text.indexOf('{"id":"t1aaaaaa"'), to: text.indexOf('-->'), insert: '' }], anchor: { kind: 'remove', thread: 't1aaaaaa' }, undoable: true })
		host.view([], camera)
		expect(threadsIn(state.text)).toEqual([])
		host.travelled([], ['t1aaaaaa'])
		host.view([pinOf('t1aaaaaa')], camera)
		await Bun.sleep(0)
		expect(readLines(state.text).map((line) => line.id)).toEqual(['t1aaaaaa', 'm1aaaaaa'])
	})

	test('a pin taken away by anything else (deleted alone, gone with its shape) leaves the thread to undo alone', async () => {
		const { host, state } = await started()
		// Deleted alone: no undo or redo was taking it away.
		host.view([pinOf('t1aaaaaa')], camera)
		host.travelled([], ['newthrd1'])
		host.view([pinOf('t1aaaaaa'), pinOf('newthrd1')], camera)
		host.travelled(['newthrd1'], [])
		host.view([pinOf('t1aaaaaa')], camera)
		await Bun.sleep(0)
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa', 'newthrd1'])
	})

	test("the editor's own undo and redo tell the host (`DrawingHistory`), so the lines follow without anyone calling `travelled`", async () => {
		const { host, state } = await started()
		const { DrawingHistory } = await import('./comment-pins')
		const history = new DrawingHistory(() => host)
		const pinEl = (t: string) => ({ id: `p${t}`, type: 'comment' as const, x: 0, y: 0, w: 0, h: 0, thread: t })
		const before = [pinEl('t1aaaaaa')]
		const after = [pinEl('t1aaaaaa'), pinEl('newthrd1')]
		history.push(before)
		expect(history.undo(after)).toEqual(before)
		host.view([pinOf('t1aaaaaa')], camera)
		await Bun.sleep(0)
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa'])
		expect(history.redo(before)).toEqual(after)
		host.view([pinOf('t1aaaaaa'), pinOf('newthrd1')], camera)
		await Bun.sleep(0)
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa', 'newthrd1'])
		// The editor keeps its history in one: a plain `History` there would undo pins alone.
		expect(await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).toContain('const history = new DrawingHistory(() => host.comments)')
	})

	test('a thread placed again (its lines were there) is never taken away by an undo', async () => {
		const { host, state } = setup()
		await host.write({ section: () => [], anchor: { kind: 'add', thread: 't1aaaaaa', draft }, undoable: true })
		host.view([pinOf('t1aaaaaa')], camera)
		host.travelled(['t1aaaaaa'], [])
		await Bun.sleep(0)
		expect(threadsIn(state.text)).toEqual(['t1aaaaaa'])
	})
})

describe('a block drawn anew after its comment opens the card to reply (mutant: asked before the editor mounted, and lost)', () => {
	test('asked before the UI is attached: the card opens once it is; asked after: at once', () => {
		const { host, calls } = setup()
		host.openToReply('t1aaaaaa')
		expect(calls).not.toContain('reply t1aaaaaa')
		host.mount({} as HTMLElement)
		expect(calls.filter((call) => call.startsWith('reply'))).toEqual(['reply t1aaaaaa'])
		host.openToReply('t1aaaaaa')
		expect(calls.filter((call) => call.startsWith('reply'))).toEqual(['reply t1aaaaaa', 'reply t1aaaaaa'])
	})
})
