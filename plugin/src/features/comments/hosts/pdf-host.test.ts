import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { CommentLine } from '@oxidian/comments/lines'
import { appendLines, applyEdits, readLines, removeLines, type Edit } from '@oxidian/comments/section'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { doc } from '../../../testing/obsidian-dom'
import { displayMatrix } from '../../pdf/core/coords'
import type { Annotation, CommentAnnotation, Companion, HighlightAnnotation, PageGeometry } from '../../pdf/core/types'
import { registerPdfViewExtension, selectionItemsFor, type PdfViewContext } from '../../pdf/view/extensions'
import { selectionItemsExtension } from '../../pdf/view/selection-items'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import type { CommentHost, CommentWrite, Draft } from '../host'
import type { CommentsUI } from '../index'
import type { CommentsRegistry as Registry } from '../registry.svelte'
import { PdfCommentHost, type PdfCommentStore, type PdfOpen } from './pdf-host'
import type { PageArrangement, PdfPinSpot } from './pdf-pins'
import { pdfCommentsExtension, takeShortcuts } from './register-pdf'

/*
	The PDF view's comments host over fakes: a companion store in memory (its section writes as the real store's
	`writeComments` makes them: the block first, then the section), the shared UI, the editor's session.
*/

const at = '2026-12-13T10:00:00.000Z'
const threadLine = (id: string, by = 'arthur'): CommentLine => ({ id, type: 'thread', by, name: by, at })
const message = (id: string, thread: string, by = 'arthur', text = 'Hi'): CommentLine => ({ id, type: 'message', thread, by, name: by, at, text })
const page = (rotate: PageGeometry['rotate'] = 0): PageGeometry => ({ mediaBox: [0, 0, 600, 800], cropBox: [0, 0, 600, 800], rotate })
const highlight = (id: string, color = 'yellow'): HighlightAnnotation => ({ id, type: 'highlight', page: 1, map: 0, color, quads: [[100, 600, 300, 620]], quote: { exact: 'words', prefix: '', suffix: '' }, selection: [0, 0, 0, 5] })

/** One page at world (100, 50), turned by `rotate`. */
function arrangementOf(rotate: PageGeometry['rotate'] = 0): PageArrangement {
	const turned = rotate === 90 || rotate === 270
	const box = { x: 100, y: 50, w: turned ? 800 : 600, h: turned ? 600 : 800 }
	return { slots: [{ page: box, extent: box }], matrices: [displayMatrix(page(rotate))] }
}

/** A companion store in memory, as the host uses it; `saves` lists what each write carried, in order. */
function fakeStore(annotations: Annotation[] = [], text = 'Note\n') {
	const listeners = new Set<(c: Companion, origin: unknown) => void>()
	const textListeners = new Set<() => void>()
	const saves: string[] = []
	const store = {
		companion: { header: { version: 1, pageMap: 3, remaps: [] }, annotations, unplaced: [], broken: [] } as Companion,
		path: 'Papers/Paper.pdf.annotations.md',
		readOnly: false,
		notesMissing: false,
		noteText: text,
		saves,
		onNoteText: (changed: () => void) => (textListeners.add(changed), () => textListeners.delete(changed)),
		subscribe: (listener: (c: Companion, origin: unknown) => void) => (listeners.add(listener), () => listeners.delete(listener)),
		change(edit: (c: Companion) => Companion, origin: unknown = null) {
			if (store.readOnly) return false
			store.companion = edit(store.companion)
			for (const listener of [...listeners]) listener(store.companion, origin)
			return true
		},
		async writeComments(section: (text: string) => readonly Edit[], block?: (c: Companion) => Companion, origin: unknown = null) {
			if (store.readOnly) throw new Error('read-only')
			if (block && !store.change(block, origin)) throw new Error('refused')
			saves.push(block ? 'block' : 'flush')
			store.noteText = applyEdits(store.noteText, section(store.noteText))
			saves.push('section')
			for (const listener of [...textListeners]) listener()
		},
		/** Another device's lines arriving (sync). */
		arrive(lines: CommentLine[]) {
			store.noteText = applyEdits(store.noteText, [appendLines(store.noteText, lines)])
			for (const listener of [...textListeners]) listener()
		}
	}
	return store
}

/** The host over fakes, its layer mounted `size` wide; `embed` makes it a pins host. */
function setup(options: { annotations?: Annotation[]; text?: string; rotate?: PageGeometry['rotate']; embed?: boolean; size?: { w: number; h: number } } = {}) {
	const store = fakeStore(options.annotations, options.text)
	const pdf: PdfOpen = { store: store as PdfCommentStore, arrangement: arrangementOf(options.rotate) }
	const calls: string[] = []
	const drafts: Draft[] = []
	const attached: { host: CommentHost; owner: object }[] = []
	const state = { gate: null as string | null, bare: false, confirmed: true }
	const ui = {
		attach: (host: CommentHost, owner: object) => (attached.push({ host, owner }), () => calls.push('detach')),
		draft: (_host: unknown, draft: Draft) => void drafts.push(draft),
		toggle: () => void calls.push('toggle'),
		gate: () => state.gate,
		authorColor: () => '#3366ff'
	} as unknown as CommentsUI
	const session = { commentTarget: null as string | null, setTool: (id: string) => void calls.push(`tool ${id}`) }
	const notices: string[] = []
	let n = 0
	const owner = {}
	const host = new PdfCommentHost({
		ui: () => ui,
		owner: () => owner,
		pdf: () => pdf,
		embed: !!options.embed,
		goTo: (p, top) => void calls.push(`goTo ${p} ${top}`),
		session: () => session,
		side: () => 'right',
		bare: () => state.bare,
		confirm: async () => state.confirmed,
		notify: (m) => void notices.push(m),
		makeId: () => `id${String(++n).padStart(6, '0')}`
	})
	const layer = doc.createElement('div')
	const size = options.size ?? { w: 2400, h: 700 }
	Object.defineProperty(layer, 'clientWidth', { value: size.w })
	Object.defineProperty(layer, 'clientHeight', { value: size.h })
	host.mount(layer as unknown as HTMLElement)
	return { host, store, pdf, calls, drafts, attached, state, session, notices, owner, layer }
}

/** A new thread's write as the comments store makes it (`FileThreads.start`). */
const start = (thread: string, draft: Draft, lines = [threadLine(thread), message(`${thread.slice(0, 4)}msg1`, thread)]): CommentWrite => ({ section: (text) => [appendLines(text, lines)], anchor: { kind: 'add', thread, draft }, undoable: true })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const pins = (store: { companion: Companion }) => store.companion.annotations.filter((a): a is CommentAnnotation => a.type === 'comment')
const threadIds = (text: string) => readLines(text).map((line) => line.id)

describe('anchors: pins from page user space to the screen', () => {
	test('a pin on a turned page lands where the page shows it, through the camera, in the gutter column', () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const { host } = setup({ annotations: [pin], rotate: 90 })
		host.view([], { x: 10, y: 20, zoom: 2 })
		// World (800, 150) (`pdf-pins.test.ts`) → screen (1610, 320). The pages end at (100 + 800) × 2 + 10 = 1810,
		// so the gutter column starts 24 px after: content x = 1610 − 1834.
		expect(host.anchors()).toEqual([{ thread: 'k3a9x2m1', at: { x: -224, y: 320 }, look: 'pin' }])
		expect(host.contentToPane(host.anchors()[0].at)).toEqual({ x: 1610, y: 320 })
		expect(host.contentWidth()).toBe(2400 - 12 - 1834)
		expect(host.layers.content).not.toBe(host.layers.pane)
	})

	test('in an embed, pins on their spots: the content layer is the pane layer', () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const { host } = setup({ annotations: [pin], rotate: 90, embed: true })
		host.view([], { x: 10, y: 20, zoom: 2 })
		expect(host.presentation).toBe('pins')
		expect(host.anchors()).toEqual([{ thread: 'k3a9x2m1', at: { x: 1610, y: 320 }, look: 'pin' }])
		expect(host.layers.content).toBe(host.layers.pane)
	})

	test('a pin on a page that is not placed is offscreen; the camera moving notifies layout', () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 4, map: 0, x: 1, y: 1, w: 0, h: 0, thread: 'k3a9x2m1' }
		const { host } = setup({ annotations: [pin] })
		const heard: string[] = []
		host.subscribe((what) => heard.push(what))
		host.view([], { x: 0, y: 0, zoom: 1 })
		expect(host.anchors()[0].offscreen).toBe(true)
		expect(heard).toEqual(['layout'])
	})

	test('attached once under the companion note path, the kind `pdf`, with the pane its owner', () => {
		const { host, attached, owner } = setup()
		expect(attached).toEqual([{ host, owner }])
		expect(host.kind).toBe('pdf')
		expect(host.path).toBe('Papers/Paper.pdf.annotations.md')
	})
})

describe('placing a comment', () => {
	test('the Comment tool on a highlight: a draft on it; with Alt, on the bare page; beside the pages, nothing', () => {
		const { host, drafts, notices, state } = setup({ annotations: [highlight('h1')] })
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		expect(drafts[0].spot).toEqual({ page: 1, x: 200, y: 610, on: { id: 'h1', fx: 0.5, fy: 0.5 } })
		state.bare = true
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		expect((drafts[1].spot as PdfPinSpot).on).toBeUndefined()
		host.place({ x: 20, y: 240 }, { x: 20, y: 240 })
		expect(drafts).toHaveLength(2)
		expect(notices).toEqual(['A comment goes on a page.'])
	})

	test('sending the first message writes the pin and the thread; Ctrl+Z takes both back, Ctrl+Shift+Z brings both', async () => {
		const { host, store, drafts } = setup({ annotations: [highlight('h1')] })
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		expect(store.saves).toEqual(['block', 'section'])
		expect(pins(store)).toEqual([{ id: 'id000001', type: 'comment', page: 1, map: 3, x: 200, y: 610, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'h1', fx: 0.5, fy: 0.5 } }])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])

		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual([])
		expect(host.undo()).toBe(false)

		expect(host.redo()).toBe(true)
		await settle()
		expect(pins(store).map((p) => p.thread)).toEqual(['k3a9x2m1'])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
	})

	test('a reply is never a step: with someone else in the thread, undo takes the pin and leaves the thread, detached', async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		await host.write({ section: (text) => [appendLines(text, [message('replyaaa', 'k3a9x2m1', 'dev')])], undoable: false })
		expect(store.saves).toEqual(['block', 'section', 'flush', 'section'])
		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1', 'replyaaa'])
		// (Nothing left to take back: the reply was never a step.)
		expect(host.undo()).toBe(false)
	})

	test('any other change to the annotations ends undo: Ctrl+Z goes on to the editor', async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		store.change((c) => ({ ...c, annotations: [...c.annotations, highlight('h9')] }), 'editor')
		expect(host.undo()).toBe(false)
		expect(pins(store)).toHaveLength(1)
	})

	test('Delete thread takes its pin and lines as one step; undo brings back both', async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { host, store } = setup({ annotations: [pin], text })
		await host.write({ section: (t) => removeLines(t, ['k3a9x2m1', 'k3a9msg1']), anchor: { kind: 'remove', thread: 'k3a9x2m1' }, undoable: true })
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual([])
		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([pin])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
	})

	test("the selection pop-up's Comment: the text becomes a highlight with no colour when it's sent, the pin on it", async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		const selection: PdfTextSelection = { parts: [{ page: 1, selection: [0, 0, 0, 5], quads: [[100, 600, 300, 620]], quote: { exact: 'words', prefix: '', suffix: '' } }], text: 'words' }
		host.commentOn(selection)
		expect(store.companion.annotations).toEqual([])
		expect(drafts[0].at).toEqual({ x: 200 - (700 + 24), y: 230 })
		await host.write(start('k3a9x2m1', drafts[0]))
		const [made, pin] = store.companion.annotations
		expect(made).toMatchObject({ type: 'highlight', color: 'none', quads: [[100, 600, 300, 620]] })
		expect(pin).toMatchObject({ type: 'comment', thread: 'k3a9x2m1', on: { id: made.id, fx: 0, fy: 0 } })
		expect(host.undo()).toBe(true)
		await settle()
		expect(store.companion.annotations).toEqual([])
	})

	test('refused while the annotations are read-only, and when the PDF has gone: nothing written', async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		store.readOnly = true
		expect(host.cannotWrite()).toMatch(/wait for the PDF/)
		await expect(host.write(start('k3a9x2m1', drafts[0]))).rejects.toThrow(/wait for the PDF/)
		expect(store.saves).toEqual([])
		store.notesMissing = true
		expect(host.cannotWrite()).toMatch(/aren’t on this device/)
	})

	test("Shift+C (the editor's) toggles the pane's comments; Delete over a pin deletes the pin alone", async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { host, store, calls } = setup({ annotations: [pin], text })
		host.toggle()
		expect(calls).toContain('toggle')
		host.emphasize('k3a9x2m1', 'hover')
		expect(host.deleteHovered()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
	})

	test('reveal goes to the pin’s page, a little above it', async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const { host, calls } = setup({ annotations: [pin] })
		expect(await host.reveal('k3a9x2m1')).toBe(true)
		expect(calls).toContain('goTo 1 772')
		expect(await host.reveal('nothere1')).toBe(false)
	})
})

describe('the text, and the threads for a copy', () => {
	test("text changes are told as 'text'; the companion's as 'layout'", () => {
		const { host, store } = setup()
		const heard: string[] = []
		host.subscribe((what) => heard.push(what))
		store.arrive([threadLine('k3a9x2m1')])
		store.change((c) => c, 'x')
		expect(heard).toEqual(['text', 'layout'])
		expect(host.text()).toBe(store.noteText)
	})

	test('threads with a pin become a copy’s notes: the first message, the rest as replies, at the pin', () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 0, y: 0, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'h1', fx: 0, fy: 0 } }
		const lines = [threadLine('k3a9x2m1'), message('m1aaaaaa', 'k3a9x2m1', 'arthur', 'See @[Dev](oxidian-person:dev)'), message('m2aaaaaa', 'k3a9x2m1', 'dev', 'Done'), threadLine('detached'), message('m3aaaaaa', 'detached')]
		const { host } = setup({ annotations: [highlight('h1'), pin], text: applyEdits('Note\n', [appendLines('Note\n', lines)]) })
		expect(host.exported()).toEqual([
			{ id: 'k3a9x2m1', page: 1, at: { x: 100, y: 620 }, text: 'See @Dev', time: at, author: 'arthur', resolved: false, replies: [{ text: 'Done', time: at, author: 'dev' }], color: '#3366ff' }
		])
	})
})

describe('the view extension', () => {
	const plugin = (enabled: boolean) => ({ settings: { data: { comments: { enabled, side: 'right' } } } }) as never
	const selection: PdfTextSelection = { parts: [{ page: 1, quads: [[0, 0, 1, 1]], quote: { exact: 'a', prefix: '', suffix: '' } }], text: 'a' }

	test("with the Comments setting off, the pop-up offers no Comment; on, it does, at the view's order 10", () => {
		const removeItems = registerPdfViewExtension(selectionItemsExtension)
		const off = registerPdfViewExtension(pdfCommentsExtension(plugin(false)))
		expect(selectionItemsFor(selection, {} as PdfViewContext).map((item) => item.id)).not.toContain('comment')
		off()
		const on = registerPdfViewExtension(pdfCommentsExtension(plugin(true)))
		const items = selectionItemsFor(selection, {} as PdfViewContext)
		expect(items[0]).toMatchObject({ id: 'comment', order: 10 })
		on()
		removeItems()
	})

	test("it gives the editor its comments and layer (the editor's own Comment tool, Q, follows the setting)", () => {
		const el = doc.createElement('div') as unknown as HTMLElement
		const made = pdfCommentsExtension(plugin(true)).editorComments!({ el, embed: false, pdf: null, session: {} } as unknown as PdfViewContext)
		expect(made?.comments).toBeInstanceOf(PdfCommentHost)
		expect(made?.overlay).toBe(made?.comments as unknown as PdfCommentHost)
	})

	test("Ctrl+Z is offered to the pins first, then to the editor's own handler, which the editor may set again", () => {
		const heard: string[] = []
		const session = { handleShortcut: ((key: string) => (heard.push(`editor ${key}`), true)) as ((key: string, shift: boolean) => boolean) | null }
		let pinsTake = true
		const restore = takeShortcuts(session, (key) => (heard.push(`pins ${key}`), pinsTake))
		expect(session.handleShortcut!('z', false)).toBe(true)
		pinsTake = false
		session.handleShortcut!('z', false)
		session.handleShortcut = (key) => (heard.push(`again ${key}`), true)
		session.handleShortcut!('y', false)
		expect(heard).toEqual(['pins z', 'pins z', 'editor z', 'pins y', 'again y'])
		restore()
		session.handleShortcut!('z', false)
		expect(heard.at(-1)).toBe('again z')
	})
})

describe('the inbox finds the PDF view by its companion note', () => {
	let runes: CompiledRunes
	let CommentsRegistry: typeof Registry
	beforeAll(async () => {
		runes = await compileRunes(join(import.meta.dir, '..'), ['registry'])
		CommentsRegistry = (await runes.load<{ CommentsRegistry: typeof Registry }>('registry')).CommentsRegistry
	})
	afterAll(() => runes.remove())

	test('opening `X.pdf.annotations.md` looks the path up and finds this host', async () => {
		const registry = new CommentsRegistry<object>({ inMainArea: () => true, mode: () => null })
		const { host, attached } = setup()
		for (const { host: h, owner } of attached) registry.register(owner, h)
		expect(registry.hostsOf('Papers/Paper.pdf.annotations.md').map((found) => found.host)).toEqual([host])
		expect(await registry.whenShown('Papers/Paper.pdf.annotations.md', 10)).toHaveLength(1)
		expect(registry.hostsOf('Papers/Paper.pdf')).toEqual([])
	})
})

