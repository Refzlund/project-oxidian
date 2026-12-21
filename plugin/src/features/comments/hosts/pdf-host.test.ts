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
import { commentClicks, pdfCommentsExtension, renames } from './register-pdf'
import { pinsHandedOver } from '../../drawings/comment-pins'
import { highlightAt } from '../../pdf/view/highlights'
import { markdownHighlights } from '../../pdf/tools/actions'
import { companionStandIn } from '../../pdf/core/companion'
import { BuildGate, syncBuilds, UNREGISTERED } from '../gate'
import { DrawingHistory } from '../../drawings/comment-pins'
import { giveEditorComments, extensionTargets } from '../../pdf/view/extensions'
import { saveContext } from '../../pdf/view/save-wiring'
import { serializeLine } from '@oxidian/comments/lines'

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

/**
 * A companion store in memory, as the host uses it. `saves` lists what each write carried, in order: `section`
 * (`writeComments`) and `block` (`saveChange`); `fail` makes the next write of a kind throw, writing nothing.
 */
function fakeStore(annotations: Annotation[] = [], text = 'Note\n') {
	const listeners = new Set<(c: Companion, origin: unknown) => void>()
	const textListeners = new Set<() => void>()
	const saves: string[] = []
	const fail = { section: 0, block: 0 }
	/** The companion as last saved (`saveChange`): what a pin left unsaved isn't in. */
	let saved: Companion | null = null
	const store = {
		companion: { header: { version: 1, pageMap: 3, remaps: [] }, annotations, unplaced: [], broken: [] } as Companion,
		path: 'Papers/Paper.pdf.annotations.md',
		readOnly: false,
		notesMissing: false,
		noteText: text,
		saves,
		fail,
		get saved() {
			return saved
		},
		onNoteText: (changed: () => void) => (textListeners.add(changed), () => textListeners.delete(changed)),
		subscribe: (listener: (c: Companion, origin: unknown) => void) => (listeners.add(listener), () => listeners.delete(listener)),
		change(edit: (c: Companion) => Companion, origin: unknown = null) {
			if (store.readOnly) return false
			store.companion = edit(store.companion)
			for (const listener of [...listeners]) listener(store.companion, origin)
			return true
		},
		async writeComments(section: (text: string) => readonly Edit[]) {
			if (store.readOnly) throw new Error('read-only')
			if (fail.section > 0 && fail.section--) throw new Error('EBUSY: the note is locked')
			store.noteText = applyEdits(store.noteText, section(store.noteText))
			saves.push('section')
			for (const listener of [...textListeners]) listener()
		},
		async saveChange(edit: (c: Companion) => Companion, origin: unknown = null) {
			if (!store.change(edit, origin)) throw new Error('refused')
			if (fail.block > 0 && fail.block--) throw new Error('EBUSY: the note is locked')
			saved = store.companion
			saves.push('block')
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
	const state = { gate: null as string | null, bare: false, confirmed: true, typing: false, shown: true }
	const ui = {
		attach: (host: CommentHost, owner: object) => (attached.push({ host, owner }), () => calls.push('detach')),
		draft: (_host: unknown, draft: Draft) => void drafts.push(draft),
		toggle: () => void calls.push('toggle'),
		open: (_host: unknown, thread: string) => void calls.push(`open ${thread}`),
		hover: (_host: unknown, thread: string | null) => void calls.push(`hover ${thread}`),
		shown: () => state.shown,
		gate: () => state.gate,
		authorColor: () => '#3366ff'
	} as unknown as CommentsUI
	const session = { commentTarget: null as string | null, hostSteps: 0, setTool: (id: string) => void calls.push(`tool ${id}`) }
	const current = { pdf }
	const notices: string[] = []
	let n = 0
	const owner = {}
	const host = new PdfCommentHost({
		ui: () => ui,
		owner: () => owner,
		pdf: () => current.pdf,
		embed: !!options.embed,
		goTo: (p, top) => void calls.push(`goTo ${p} ${top}`),
		session: () => session,
		side: () => 'right',
		bare: () => state.bare,
		typing: () => state.typing,
		confirm: async () => state.confirmed,
		notify: (m) => void notices.push(m),
		makeId: () => `id${String(++n).padStart(6, '0')}`
	})
	const layer = doc.createElement('div')
	const size = options.size ?? { w: 2400, h: 700 }
	Object.defineProperty(layer, 'clientWidth', { value: size.w })
	Object.defineProperty(layer, 'clientHeight', { value: size.h })
	host.mount(layer as unknown as HTMLElement)
	return { host, store, pdf, current, calls, drafts, attached, state, session, notices, owner, layer }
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

	test('placed, the tool goes back to Select; beside the pages, where nothing is, it stays', () => {
		const { host, calls } = setup({ annotations: [] })
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 20, y: 240 }, { x: 20, y: 240 })
		expect(calls).not.toContain('tool select')
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		expect(calls).toContain('tool select')
	})

	test('sending the first message writes the pin and the thread; Ctrl+Z takes both back, Ctrl+Shift+Z brings both', async () => {
		const { host, store, drafts } = setup({ annotations: [highlight('h1')] })
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		// The thread's lines first, then its pin (see 'a failed save never leaves a pin without its thread').
		expect(store.saves).toEqual(['section', 'block'])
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
		expect(store.saves).toEqual(['section', 'block', 'section'])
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

const plugin = (enabled: boolean) => ({ settings: { data: { comments: { enabled, side: 'right' } } } }) as never

describe('the view extension', () => {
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

	test('a link to a pin (`#id=`) opens its card; to anything else, nothing', () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const { host, calls } = setup({ annotations: [pin, highlight('h1')] })
		const ctx = { el: doc.createElement('div'), embed: false, pdf: null, session: {} } as unknown as PdfViewContext
		const extension = pdfCommentsExtension(plugin(true))
		const made = extension.editorComments!(ctx)!.comments as unknown as PdfCommentHost
		const opened: string[] = []
		made.openTarget = (id) => void opened.push(id)
		const off = registerPdfViewExtension(extension)
		extensionTargets({ page: 1, id: 'p1' }, ctx)
		off()
		expect(opened).toEqual(['p1'])
		host.openTarget('h1')
		host.openTarget('p1')
		expect(calls.filter((c) => c.startsWith('open'))).toEqual(['open k3a9x2m1'])
	})

	test('the editor gets the comments and the layer before it mounts (the Comment tool, Q, Shift+C)', async () => {
		const ctx = { el: doc.createElement('div'), embed: false, pdf: null, session: {} } as unknown as PdfViewContext
		const editorHost: { comments?: unknown; overlay?: unknown } = {}
		const off = registerPdfViewExtension(pdfCommentsExtension(plugin(true)))
		expect(giveEditorComments(editorHost as never, ctx)).toBe(true)
		off()
		expect(editorHost.comments).toBeInstanceOf(PdfCommentHost)
		expect(editorHost.overlay).toBe(editorHost.comments)
		// (The view hands them over before it mounts the editor, which reads them once.)
		const source = await Bun.file(join(import.meta.dir, '../../pdf/view/pdf-view.ts')).text()
		const onload = source.slice(source.indexOf('	onload(): void {'))
		expect(onload.indexOf('giveEditorComments(this.#host, this.#context)')).toBeGreaterThan(-1)
		expect(onload.indexOf('giveEditorComments(this.#host, this.#context)')).toBeLessThan(onload.indexOf('mountDrawing('))
	})

	test("Save a copy gets the threads: the view's save context asks the extension", async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 10, y: 20, w: 0, h: 0, thread: 'k3a9x2m1' }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { pdf } = setup({ annotations: [pin], text })
		const ctx = { el: doc.createElement('div'), embed: false, session: {}, password: null, app: {}, plugin: { settings: { data: { pdf: { redactColour: '#000000', redactLabel: '' } } } } } as unknown as PdfViewContext
		Object.defineProperty(ctx, 'pdf', { value: { ...pdf, file: {} } })
		const extension = pdfCommentsExtension(plugin(true))
		extension.editorComments!(ctx)
		const off = registerPdfViewExtension(extension)
		const threads = saveContext(ctx)?.comments?.() ?? []
		off()
		expect(threads.map((t) => [t.id, t.text, t.page])).toEqual([['k3a9x2m1', 'Hi', 1]])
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


describe('never a pin without its thread', () => {
	test("a failed save never leaves a pin without its thread: lines first; a pin not saved is taken back", async () => {
		const { host, store, drafts, notices } = setup({ annotations: [highlight('h1')] })
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		// The lines can't be written: nothing at all is, pin included.
		store.fail.section = 1
		await expect(host.write(start('first001', drafts[0]))).rejects.toThrow(/EBUSY/)
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual([])
		// The lines are written, the pin's save fails: the pin is taken back, the thread left detached.
		// The comment IS saved, so the write succeeds (the card closes its draft: sending again can't make it
		// twice), and the person is told its pin couldn't be placed.
		store.fail.block = 1
		await host.write(start('second02', drafts[0]))
		expect(pins(store)).toEqual([])
		expect(threadIds(store.noteText)).toEqual(['second02', 'secomsg1'])
		expect(notices.at(-1)).toMatch(/^Comment saved; its pin couldn’t be placed \(EBUSY.*Place again\.$/)
	})

	test('Delete thread whose lines can’t be taken: its pin goes back to them', async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { host, store } = setup({ annotations: [pin], text })
		store.fail.section = 1
		await expect(host.write({ section: (t) => removeLines(t, ['k3a9x2m1', 'k3a9msg1']), anchor: { kind: 'remove', thread: 'k3a9x2m1' }, undoable: true })).rejects.toThrow(/EBUSY/)
		expect(pins(store)).toEqual([pin])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
	})

	test('undo while the build gate holds is refused with a word: the pin never moves alone', async () => {
		const { host, store, drafts, state, notices } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		state.gate = 'Waiting for 1 device to update'
		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toHaveLength(1)
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
		expect(notices).toEqual(['The comment can’t be undone now: Waiting for 1 device to update'])
		// (The step is kept: once the gate opens, it is undone.)
		state.gate = null
		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([])
	})

	test("pinned shapes pasted from a drawing bring their threads' lines, under the new thread ids", async () => {
		const { host, store } = setup({ text: 'Note\n' })
		const lines = [threadLine('oldthrd1'), message('oldmsg01', 'oldthrd1', 'arthur', 'On the box')].map(serializeLine)
		host.copied({ threads: new Map([['oldthrd1', 'newthrd1']]), kept: new Set(), lines })
		await settle()
		const read = readLines(store.noteText)
		expect(read.map((line) => (line.type === 'thread' ? line.id : line.thread))).toEqual(['newthrd1', 'newthrd1'])
		expect(read[1]).toMatchObject({ type: 'message', text: 'On the box' })
	})
})

describe('what a pin is on goes and comes back', () => {
	test('deleting it takes the pin away (the thread is left detached); bringing it back brings the pin', async () => {
		const shape = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50 } as Annotation
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 150, y: 125, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.5, fy: 0.5 } }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { store } = setup({ annotations: [shape, pin], text })
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== 'r1') }), 'editor')
		await settle()
		expect(store.companion.annotations).toEqual([])
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
		store.change((c) => ({ ...c, annotations: [...c.annotations, shape] }), 'editor')
		await settle()
		expect(store.companion.annotations).toEqual([shape, pin])
	})
})

describe('a comment on text across pages', () => {
	test("its highlights with no colour on every page go with it, and come back with it", async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		const part = (page: number) => ({ page, selection: [0, 0, 0, 5] as [number, number, number, number], quads: [[100, 600, 300, 620]] as [number, number, number, number][], quote: { exact: 'words', prefix: '', suffix: '' } })
		host.commentOn({ parts: [part(1), part(2)], text: 'words words' })
		await host.write(start('k3a9x2m1', drafts[0]))
		expect(store.companion.annotations.map((a) => [a.type, a.page, (a as HighlightAnnotation).comment ?? null])).toEqual([
			['highlight', 1, 'k3a9x2m1'],
			['highlight', 2, 'k3a9x2m1'],
			['comment', 1, null]
		])
		expect(host.undo()).toBe(true)
		await settle()
		expect(store.companion.annotations).toEqual([])
		expect(host.redo()).toBe(true)
		await settle()
		expect(store.companion.annotations).toHaveLength(3)
	})
})

describe('the spot marked on the page', () => {
	const commented = () => {
		const none: HighlightAnnotation = { ...highlight('n1', 'none'), comment: 'k3a9x2m1' }
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 620, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'n1', fx: 0, fy: 0 } }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		return setup({ annotations: [none, pin], text })
	}

	test('in the gutter, the pin and the commented text tinted; deeper while hovered; nothing while comments are hidden', () => {
		const { host, layer, state, calls } = commented()
		host.view([], { x: 0, y: 0, zoom: 1 })
		const marks = layer.querySelector('.oxidian-comments-pdf-marks')!
		const tint = marks.querySelector('.oxidian-comments-pdf-tint') as HTMLElement
		expect([tint.style.left, tint.style.top, tint.style.width, tint.style.height]).toEqual(['200px', '230px', '200px', '20px'])
		const pin = marks.querySelector('.oxidian-comments-pin') as HTMLElement
		expect([pin.textContent, pin.style.left, pin.style.top]).toEqual(['A', '200px', '206px'])
		pin.dispatchEvent(new (pin.ownerDocument.defaultView as unknown as typeof globalThis).MouseEvent('click'))
		expect(calls).toContain('open k3a9x2m1')
		host.emphasize('k3a9x2m1', 'hover')
		expect(marks.querySelector('.oxidian-comments-pdf-tint')!.className).toContain('is-hover')
		state.shown = false
		host.view([], { x: 0, y: 0, zoom: 1 })
		expect(marks.children).toHaveLength(0)
	})

	test('in an embed, only the tint: the pins mode draws the pins', () => {
		const none: HighlightAnnotation = { ...highlight('n1', 'none'), comment: 'k3a9x2m1' }
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 620, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'n1', fx: 0, fy: 0 } }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { host, layer } = setup({ annotations: [none, pin], text, embed: true })
		host.view([], { x: 0, y: 0, zoom: 1 })
		expect(layer.querySelectorAll('.oxidian-comments-pdf-tint')).toHaveLength(1)
		expect(layer.querySelectorAll('.oxidian-comments-pin')).toHaveLength(0)
	})
})

describe('undo, as the editor asks for it', () => {
	test("the editor's history asks the pins first, for Ctrl+Z and the toolbar's button alike", async () => {
		const { host, store, drafts, session } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		const history = new DrawingHistory(() => host)
		expect(history.canUndo).toBe(false)
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		expect(session.hostSteps).toBe(1)
		expect(history.canUndo).toBe(true)
		// The pins took it: the editor's own elements don't change.
		expect(history.undo([])).toBeNull()
		await settle()
		expect(pins(store)).toEqual([])
		expect(history.canRedo).toBe(true)
		expect(history.redo([])).toBeNull()
		await settle()
		expect(pins(store)).toHaveLength(1)
	})

	test('typing in a reply box: undo is the text’s, not the pins’', async () => {
		const { host, drafts, state } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		state.typing = true
		expect(host.undo()).toBe(false)
	})

	test('another PDF shown in the view: the steps of the one before are forgotten', async () => {
		const { host, drafts, current } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		current.pdf = { store: fakeStore() as PdfCommentStore, arrangement: arrangementOf() }
		host.pdfChanged()
		expect(host.undo()).toBe(false)
	})

	test('Delete over a pin whose thread has messages asks first; declined, the pin stays', async () => {
		const pin: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 700, w: 0, h: 0, thread: 'k3a9x2m1' }
		const text = applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])
		const { host, store, state } = setup({ annotations: [pin], text })
		state.confirmed = false
		host.emphasize('k3a9x2m1', 'hover')
		expect(host.deleteHovered()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([pin])
	})
})

describe('the build gate, for a PDF with no companion note yet', () => {
	/** Sync with the PDF registered (file id `f-pdf`) and its note not made yet; `made` once a comment makes it. */
	function synced() {
		const files = new Map([['Papers/Paper.pdf', 'f-pdf']])
		const asked: string[] = []
		const engine = {
			fileIdOf: (path: string) => files.get(path) ?? null,
			willSync: () => true,
			placeholderOf: () => null,
			api: { fileBuilds: async (id: string) => (asked.push(id), { devices: 2, behind: 0 }) }
		}
		return { engine, files, asked }
	}
	const note = 'Papers/Paper.pdf.annotations.md'

	test('is asked about through the PDF, whose devices will sync the note: a first comment is never held for good', async () => {
		const { engine, asked } = synced()
		const exists = new Set<string>()
		const gate = new BuildGate(syncBuilds(() => engine, companionStandIn((path) => exists.has(path))))
		await gate.check(note)
		expect(asked).toEqual(['f-pdf'])
		expect(gate.reason(note)).toBeNull()
		// Without it, the note sync can't register until something makes it, which the refusal never lets happen.
		expect(new BuildGate(syncBuilds(() => engine, () => null)).reason(note)).toBe(UNREGISTERED)
	})

	test('once the note is made, it is asked about itself: waiting a moment for sync to register it, then its own devices', async () => {
		const { engine, files, asked } = synced()
		const exists = new Set([note])
		const gate = new BuildGate(syncBuilds(() => engine, companionStandIn((path) => exists.has(path))), Date.now, 1)
		expect(gate.reason(note)).toBe(UNREGISTERED)
		files.set(note, 'f-note')
		await gate.check(note)
		expect(asked).toEqual(['f-note'])
		expect(gate.reason(note)).toBeNull()
		gate.dispose()
		expect(companionStandIn(() => false)('Notes/Other.md')).toBeNull()
	})
})

describe('round 2: every way a pin comes back asks for its thread', () => {
	const shape = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50 } as Annotation
	const onShape: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 150, y: 125, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.5, fy: 0.5 } }
	const withThread = () => applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])

	test('a target brought back after its detached thread was deleted brings no pin', async () => {
		const { host, store } = setup({ annotations: [shape, onShape], text: withThread() })
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== 'r1') }), 'editor')
		await settle()
		expect(store.companion.annotations).toEqual([])
		await host.write({ section: (t) => removeLines(t, ['k3a9x2m1', 'k3a9msg1']), anchor: { kind: 'remove', thread: 'k3a9x2m1' }, undoable: true })
		expect(threadIds(store.noteText)).toEqual([])
		store.change((c) => ({ ...c, annotations: [...c.annotations, shape] }), 'editor')
		await settle()
		expect(store.companion.annotations).toEqual([shape])
	})

	test("…nor after its lines were deleted on another device (sync)", async () => {
		const { store } = setup({ annotations: [shape, onShape], text: withThread() })
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== 'r1') }), 'editor')
		await settle()
		store.noteText = 'Note\n'
		store.change((c) => ({ ...c, annotations: [...c.annotations, shape] }), 'editor')
		await settle()
		expect(store.companion.annotations).toEqual([shape])
	})

	test('redo of a new comment whose thread is gone (deleted elsewhere) brings no pin', async () => {
		const { host, store, drafts, notices } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0], [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1'), message('k3a9msg2', 'k3a9x2m1', 'dev')]))
		expect(host.undo()).toBe(true)
		await settle()
		// (Someone else wrote in it, so undo left its lines; then they go on another device.)
		store.noteText = 'Note\n'
		expect(host.redo()).toBe(true)
		await settle()
		expect(pins(store)).toEqual([])
		expect(notices.at(-1)).toMatch(/its thread is gone/)
	})

	test("undo's rollbacks: a pin that can't be saved back is taken back; lines that can't be taken leave the pin", async () => {
		const { host, store, drafts } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await host.write(start('k3a9x2m1', drafts[0]))
		// Undo: the pin goes, then the lines can't: the pin comes back to them.
		store.fail.section = 1
		expect(host.undo()).toBe(true)
		await settle()
		expect(pins(store)).toHaveLength(1)
		expect(threadIds(store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
		// (A fresh step to try the other way: made, undone, then redo meets a locked pin save.)
		const second = setup()
		second.host.view([], { x: 0, y: 0, zoom: 1 })
		second.host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		await second.host.write(start('k3a9x2m1', second.drafts[0]))
		expect(second.host.undo()).toBe(true)
		await settle()
		second.store.fail.block = 1
		expect(second.host.redo()).toBe(true)
		await settle()
		expect(pins(second.store)).toEqual([])
		expect(threadIds(second.store.noteText)).toEqual(['k3a9x2m1', 'k3a9msg1'])
	})

	test('pasted pins: lines first, then the pins on their shapes’ pages; none for a thread without lines', async () => {
		const { host, store } = setup({ text: 'Note\n' })
		const pasted = { id: 'pz', type: 'comment', x: 300, y: 240, w: 0, h: 0, thread: 'newthrd1', on: { id: 'r9', fx: 0.5, fy: 0.5 }, page: 1, map: 3 } as never
		const orphan = { id: 'po', type: 'comment', x: 300, y: 240, w: 0, h: 0, thread: 'nolines1', page: 1, map: 3 } as never
		const lines = [threadLine('oldthrd1'), message('oldmsg01', 'oldthrd1')].map(serializeLine)
		host.copied({ threads: new Map([['oldthrd1', 'newthrd1']]), kept: new Set(), lines, pins: [pasted, orphan] })
		await settle()
		expect(store.saves).toEqual(['section', 'block'])
		expect(pins(store)).toEqual([{ id: 'pz', type: 'comment', page: 1, map: 3, x: 200, y: 610, w: 0, h: 0, thread: 'newthrd1', on: { id: 'r9', fx: 0.5, fy: 0.5 } }])
	})

	test('the editor hands copied pins to a host that keeps them, and keeps them itself for a drawing', () => {
		const made = [{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1 }, { id: 'p', type: 'comment', x: 0, y: 0, w: 0, h: 0, thread: 't' }] as never[]
		expect(pinsHandedOver(made, true)).toEqual({ elements: [made[0]], pins: [made[1]] })
		expect(pinsHandedOver(made, undefined).elements).toBe(made)
		expect(new PdfCommentHost({} as never).ownPins).toBe(true)
	})

	test("the editor's Add comment button, right-clicked, opens the comments panel through the view", () => {
		let opened = 0
		new PdfCommentHost({ openPanel: () => void opened++ } as never).openPanel()
		expect(opened).toBe(1)
		// (Without one, as in other tests, it does nothing rather than throw.)
		new PdfCommentHost({} as never).openPanel()
	})
})

describe('round 2: a click on commented text', () => {
	const none: HighlightAnnotation = { ...highlight('n1', 'none'), comment: 'k3a9x2m1' }
	const pinOn: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 620, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'n1', fx: 0, fy: 0 } }
	const text = () => applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1')])])

	test("isn't a highlight's: the highlighter finds nothing there, a coloured highlight still is", () => {
		expect(highlightAt([none], 1, { x: 200, y: 610 })).toBeNull()
		expect(highlightAt([none, highlight('y1')], 1, { x: 200, y: 610 })?.id).toBe('y1')
	})

	test("opens the comment's card, with the tools that select; not with a pen", () => {
		const { host, calls } = setup({ annotations: [none, pinOn], text: text() })
		host.view([], { x: 0, y: 0, zoom: 1 })
		const session = { activeTool: 'select' }
		const handler = commentClicks({ session } as never, host)
		const click = (x: number, y: number) => handler.click!({} as MouseEvent, { x, y })
		expect(handler.hover!({} as PointerEvent, { x: 300, y: 240 })).toBe(true)
		expect(click(300, 240)).toBe(true)
		expect(calls).toContain('open k3a9x2m1')
		expect(click(300, 400)).toBe(false)
		session.activeTool = 'pen'
		expect(click(300, 240)).toBe(false)
	})
})

describe('round 2: wires', () => {
	test("the app's gate gets the companion stand-in (round 1's first comment on an unannotated PDF)", async () => {
		const source = await Bun.file(join(import.meta.dir, '../index.ts')).text()
		expect(source).toMatch(/builds: syncBuilds\(\s*\(\) => plugin\.sync\?\.engine \?\? null,\s*companionStandIn\(\(path\) => !!app\.vault\.getAbstractFileByPath\(path\)\)\s*\)/)
	})

	test("the view tells extensions a link's place (`#id=` opening a pin's card)", async () => {
		const source = await Bun.file(join(import.meta.dir, '../../pdf/view/pdf-view.ts')).text()
		const goTo = source.slice(source.indexOf('	goToTarget(target: PdfTarget): void {'))
		expect(goTo.slice(0, goTo.indexOf('\n	}'))).toContain('extensionTargets(target, this.#context)')
	})

	test('PDF to Markdown writes the highlights people see, never a comment’s', () => {
		const companion = { header: { version: 1, pageMap: 0, remaps: [] }, annotations: [{ ...highlight('n1', 'none'), comment: 't' }, highlight('y1')], unplaced: [], broken: [] } as Companion
		expect(markdownHighlights(companion).map((h) => h.id)).toEqual(['y1'])
	})
})

describe('the PDF session’s review: guards graded', () => {
	const shape = { id: 'r1', type: 'rectangle', page: 1, map: 0, x: 100, y: 100, w: 100, h: 50 } as Annotation
	const onShape: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 150, y: 125, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r1', fx: 0.5, fy: 0.5 } }
	const withThread = (resolved = false) =>
		applyEdits('Note\n', [appendLines('Note\n', [threadLine('k3a9x2m1'), message('k3a9msg1', 'k3a9x2m1'), ...(resolved ? [{ id: 'res00001', type: 'resolve', thread: 'k3a9x2m1', by: 'arthur', name: 'arthur', at } as CommentLine] : [])])])

	test("pins taken away with their target in one PDF never come back into another shown after it (a copy, ids kept)", async () => {
		const { host, store, current } = setup({ annotations: [shape, onShape], text: withThread() })
		store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== 'r1') }), 'editor')
		await settle()
		expect(pins(store)).toEqual([])
		// Its compressed copy: the same shape id, the same thread's lines, no pin taken.
		const copy = fakeStore([shape], withThread())
		current.pdf = { store: copy as PdfCommentStore, arrangement: arrangementOf() }
		host.pdfChanged()
		copy.change((c) => ({ ...c }), 'editor')
		await settle()
		expect(pins(copy)).toEqual([])
	})

	test('Save a copy leaves out a pin whose page was deleted (it would land on whatever page has its number now)', () => {
		const lost: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 10, y: 20, w: 0, h: 0, thread: 'k3a9x2m1', unplaced: 'page-deleted' }
		const { host } = setup({ annotations: [lost], text: withThread() })
		expect(host.exported()).toEqual([])
	})

	test("a click on a resolved comment's text opens nothing (no mark is drawn there)", () => {
		const none: HighlightAnnotation = { ...highlight('n1', 'none'), comment: 'k3a9x2m1' }
		const pinOn: CommentAnnotation = { id: 'p1', type: 'comment', page: 1, map: 0, x: 100, y: 620, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'n1', fx: 0, fy: 0 } }
		const open = setup({ annotations: [none, pinOn], text: withThread() })
		open.host.view([], { x: 0, y: 0, zoom: 1 })
		expect(open.host.commentAt({ x: 300, y: 240 })).toBe('k3a9x2m1')
		const resolved = setup({ annotations: [none, pinOn], text: withThread(true) })
		resolved.host.view([], { x: 0, y: 0, zoom: 1 })
		expect(resolved.host.commentAt({ x: 300, y: 240 })).toBeNull()
	})

	test('a pin save refused because the note left this device says the pin waits for it, not "Place again"', async () => {
		const { host, store, drafts, notices } = setup()
		host.view([], { x: 0, y: 0, zoom: 1 })
		host.place({ x: 300, y: 240 }, { x: 300, y: 240 })
		// (The pin's save fails as the note is evicted: the store turns read-only, so it can't be taken back.)
		store.saveChange = async (edit, origin) => {
			store.change(edit, origin)
			store.readOnly = true
			throw new Error('Paper.pdf.annotations.md isn’t on this device yet (sync on demand)')
		}
		await host.write(start('k3a9x2m1', drafts[0]))
		expect(notices.at(-1)).toMatch(/pin will be saved once this PDF’s notes are back/)
	})

	test('only a rename of the note or its PDF re-attaches the host (a folder renamed sends one event per file)', () => {
		const note = 'Papers/Paper.pdf.annotations.md'
		expect(renames(note, 'Papers/Paper.pdf', 'Archive/Paper.pdf.annotations.md', note)).toBe(true)
		expect(renames(note, 'Papers/Paper.pdf', 'Archive/Paper.pdf', 'Papers/Paper.pdf')).toBe(true)
		expect(renames(note, 'Papers/Paper.pdf', 'Archive/Other.md', 'Papers/Other.md')).toBe(false)
	})
})
