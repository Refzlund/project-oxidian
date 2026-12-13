import { afterAll, beforeAll, expect, test } from 'bun:test'
import { appendLines, applyEdits } from '@oxidian/comments/section'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import type { CommentsContext } from './context.svelte'
import type { AnchorView, CommentHost } from './host'
import { DRAFT } from './layout'
import type { PaneComments as Pane } from './pane.svelte'
import type { CommentsStore as Store } from './store.svelte'

/*
	One pane's comments on a fake host: which threads it draws, where, and the draft-to-thread path. The pane
	is made fresh for each state, since outside a component nothing re-reads a host's anchors on its events.
*/

let runes: CompiledRunes
let PaneComments: typeof Pane
let CommentsStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['store', 'pane'])
	PaneComments = (await runes.load<{ PaneComments: typeof Pane }>('pane')).PaneComments
	CommentsStore = (await runes.load<{ CommentsStore: typeof Store }>('store')).CommentsStore
})
afterAll(() => runes.remove())

const line = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ id, type, by: 'dev', name: 'Dev', at: `2026-12-12T10:00:0${id.at(-1)}Z`, ...extra })

/** Stands in for the element holding a pane's layers: it contains the nodes marked as inside it. */
const inside = { inPane: true } as unknown as EventTarget
const paneRoot = { contains: (node: unknown) => (node as { inPane?: boolean } | null)?.inPane === true }

/** A note with three threads (t3 resolved), anchored as `anchors` says, on a host `width` wide. */
function setup(anchors: AnchorView[], options: { width?: number; showResolved?: boolean; presentation?: 'gutter' | 'pins' } = {}) {
	let text = applyEdits('Text\n', [
		appendLines('Text\n', [
			line('thread', 'tttttt1'),
			line('message', 'mmmmmm1', { thread: 'tttttt1', text: 'one' }),
			line('thread', 'tttttt2'),
			line('message', 'mmmmmm2', { thread: 'tttttt2', text: 'two' }),
			line('thread', 'tttttt3'),
			line('message', 'mmmmmm3', { thread: 'tttttt3', text: 'three' }),
			line('resolve', 'rrrrrr3', { thread: 'tttttt3' })
		] as never)
	])
	const host: CommentHost = {
		kind: 'note',
		path: 'Note.md',
		layers: { content: { clientWidth: options.width ?? 300 } as HTMLElement, pane: { parentElement: paneRoot } as unknown as HTMLElement },
		presentation: options.presentation ?? 'gutter',
		contentToPane: (p) => ({ x: p.x + 1000, y: p.y }),
		visible: () => ({ x: 0, y: 0, w: 2000, h: 2000 }),
		text: () => text,
		anchors: () => anchors,
		subscribe: () => () => {},
		reveal: async () => true,
		cannotWrite: () => null,
		async write(change) {
			text = applyEdits(text, change.section(text))
		}
	}
	const settings = { enabled: true, side: 'right', highlight: true, showResolved: options.showResolved ?? false }
	const store = new CommentsStore({ author: () => ({ by: 'me', name: 'Me' }), gate: () => null, makeId: () => 'newthrd1' })
	store.attach(host)
	const seen = new Map<string, string>()
	const ctx = {
		store,
		settings,
		ports: { phone: false },
		gate: { reason: () => null, check: async () => {} },
		seen,
		me: () => ({ by: 'me', name: 'Me' }),
		shownIn: () => true,
		refreshPeople: async () => {},
		markSeen: (thread: string, at: string | undefined) => at && seen.set(thread, at)
	} as unknown as CommentsContext
	return { host, ctx, pane: new PaneComments(host, ctx, 'leaf-1') }
}

const at = (thread: string, y: number, extra: Partial<AnchorView> = {}): AnchorView => ({ thread, at: { x: -200, y }, look: 'text', ...extra })

test('drawn: on-screen anchors whose thread has lines, each once; resolved ones only when shown', () => {
	const anchors = [at('tttttt2', 10), at('tttttt1', 40), at('tttttt1', 90), at('tttttt3', 60), at('gone0000', 70), at('tttttt1', 5, { offscreen: true })]
	expect(setup(anchors).pane.drawn.map((d) => d.thread.id)).toEqual(['tttttt2', 'tttttt1'])
	expect(setup(anchors, { showResolved: true }).pane.drawn.map((d) => d.thread.id)).toEqual(['tttttt2', 'tttttt1', 'tttttt3'])
})

test('a wide gutter places cards at x 0, unread ones marked; a narrow one becomes margin pins', () => {
	const { pane } = setup([at('tttttt1', 10), at('tttttt2', 12)])
	expect(pane.mode).toBe('gutter')
	expect(pane.placed.map((p) => [p.id, p.x, p.y, p.unread])).toEqual([
		['tttttt1', 0, 10, true],
		['tttttt2', 0, 10 + 56 + 8, true]
	])
	expect(setup([at('tttttt1', 10)], { width: 200 }).pane.mode).toBe('margin')
})

test('opening a card marks it seen; < and > step through open threads in reading order, wrapping', async () => {
	const { pane, ctx } = setup([at('tttttt2', 10), at('tttttt3', 20), at('tttttt1', 40)])
	expect(pane.stepOrder).toEqual(['tttttt2', 'tttttt1'])
	pane.openCard('tttttt2')
	expect(ctx.seen.get('tttttt2')).toBe('2026-12-12T10:00:02Z')
	await pane.step(1)
	expect(pane.open).toBe('tttttt1')
	await pane.step(1)
	expect(pane.open).toBe('tttttt2')
	await pane.step(-1)
	expect(pane.open).toBe('tttttt1')
})

test('a draft gets its own open card in the gutter; sending writes the thread and opens it', async () => {
	const { pane } = setup([at('tttttt1', 100)])
	pane.startDraft({ at: { x: -200, y: 104 }, spot: null })
	const draftCard = pane.placed.find((p) => p.id === DRAFT)
	expect(draftCard?.y).toBe(104)
	expect(await pane.send('Hello')).toBe(true)
	expect(pane.draft).toBeNull()
	expect(pane.open).toBe('newthrd1')
	expect(pane.file?.byId.get('newthrd1')?.messages.map((m) => m.text)).toEqual(['Hello'])
})

test('closing a draft leaves nothing behind', () => {
	const { pane, host } = setup([])
	const before = host.text()
	pane.startDraft({ at: { x: 0, y: 0 }, spot: null })
	pane.close()
	expect([pane.draft, host.text()]).toEqual([null, before])
})

test("a failed save is shown in the card and reported, and nothing else changes", async () => {
	const { pane, host } = setup([at('tttttt1', 10)])
	host.write = async () => {
		throw new Error('the block is not closed')
	}
	const error = console.error
	console.error = () => {}
	try {
		pane.openCard('tttttt1')
		expect(await pane.send('Reply')).toBe(false)
	} finally {
		console.error = error
	}
	expect(pane.problem).toBe("Couldn't save: the block is not closed")
	expect(pane.open).toBe('tttttt1')
})

test('pins: a pop-over points at the open pin\'s tip, in pane coordinates', () => {
	const { pane } = setup([at('tttttt1', 50, { at: { x: 30, y: 50 } })], { presentation: 'pins' })
	pane.openCard('tttttt1')
	expect(pane.popoverTarget).toEqual({ x: 1030, y: 50 })
})

test('Escape closes the open card wherever focus is, but not while a menu, modal or suggestion list has it', () => {
	const { pane } = setup([at('tttttt1', 10)])
	const outside = (selector: string | null) => ({ closest: (s: string) => (selector && s.includes(selector) ? {} : null) }) as unknown as EventTarget
	expect(pane.escape(outside(null))).toBe(false)

	pane.openCard('tttttt1')
	expect(pane.escape(outside('.menu'))).toBe(false)
	expect(pane.open).toBe('tttttt1')
	// Focus still in the comments panel, where the card was opened from.
	expect(pane.escape(outside(null))).toBe(true)
	expect(pane.open).toBeNull()

	pane.startDraft({ at: { x: 0, y: 0 }, spot: null })
	expect(pane.escape(null)).toBe(true)
	expect(pane.draft).toBeNull()
})

test('a hover preview ends once the pointer leaves the pane, and stays while it is inside', () => {
	const { pane } = setup([at('tttttt1', 10)])
	pane.setHover('tttttt1')
	pane.pointerOver(inside)
	expect(pane.hover).toBe('tttttt1')
	// Onto the comments panel, in the sidebar.
	pane.pointerOver({ inPane: false } as unknown as EventTarget)
	expect(pane.hover).toBeNull()
})

test("a pin pressed opens its card with the reply box focused (typing goes on there); pressed again it closes", async () => {
	const { pane } = setup([at('tttttt1', 10), at('tttttt2', 40)], { presentation: 'pins' })
	pane.pinPressed('tttttt1')
	expect([pane.open, pane.focusReply]).toEqual(['tttttt1', true])
	pane.pinPressed('tttttt2')
	expect([pane.open, pane.focusReply]).toEqual(['tttttt2', true])
	pane.pinPressed('tttttt2')
	expect(pane.open).toBeNull()
	// A finger's tap (a phone): the card opens to read, without raising the keyboard.
	pane.pinPressed('tttttt2', 'touch')
	expect([pane.open, pane.focusReply]).toEqual(['tttttt2', false])
	pane.pinPressed('tttttt1', 'pen')
	expect([pane.open, pane.focusReply]).toEqual(['tttttt1', true])
	// Opened any other way (the panel, < and >), the focus stays where it is.
	pane.openCard('tttttt1')
	expect(pane.focusReply).toBe(false)
	// A first comment sent: its thread's box keeps the focus, for a reply at once.
	pane.startDraft({ at: { x: 0, y: 0 }, spot: null })
	expect(await pane.send('Hello')).toBe(true)
	expect(pane.focusReply).toBe(true)
})

test('the pins call the pane on a press, and the open card focuses its reply box as the pane says', async () => {
	const read = (name: string) => Bun.file(new URL(`./components/${name}`, import.meta.url)).text()
	expect(await read('PinLayer.svelte')).toContain('onopen={(pointer) => pane.pinPressed(placed.id, pointer)}')
	expect(await read('Pin.svelte')).toContain('.pointerType ?? ')
	expect(await read('ThreadCard.svelte')).toContain('focus={!thread || pane.focusReply}')
	expect(await read('Popover.svelte')).toMatch(/\{#key pane\.draft \? null : pane\.open\}\s*<ThreadCard/)
})

test("pins never read the content layer's width (a drawing pans without a layout read per frame)", () => {
	const { pane, host } = setup([at('tttttt1', 10)], { presentation: 'pins' })
	let reads = 0
	Object.defineProperty(host.layers.content, 'clientWidth', { get: () => (reads++, 300) })
	expect(pane.mode).toBe('pins')
	expect(pane.placed.map((p) => p.id)).toEqual(['tttttt1'])
	expect(reads).toBe(0)
})

test('> opens the next thread\'s card beside THAT thread, even when revealing it moved the view without a layout event', async () => {
	// A drawing: the second pin is off to the side; revealing it pans the view, so every pin's place changes.
	let anchors = [at('tttttt1', 100, { at: { x: 30, y: 100 }, look: 'pin' }), at('tttttt2', 900, { at: { x: 30, y: 900 }, look: 'pin' })]
	const { pane, host } = setup([], { presentation: 'pins' })
	host.anchors = () => anchors
	host.reveal = async (thread) => {
		if (thread === 'tttttt2') anchors = anchors.map((a) => ({ ...a, at: { x: a.at.x, y: a.at.y - 600 } }))
		return true
	}
	pane.openCard('tttttt1')
	expect(pane.popoverTarget).toEqual({ x: 1030, y: 100 })

	await pane.step(1)
	expect(pane.open).toBe('tttttt2')
	// Pointing at the pin's place after the pan (900 - 600), not before it, nor where the first card was.
	expect(pane.popoverTarget).toEqual({ x: 1030, y: 300 })
})

test('< and > skip a thread the host cannot bring into view, rather than doing nothing', async () => {
	const { pane, host } = setup([at('tttttt1', 10), at('tttttt2', 40)])
	host.reveal = async (thread) => thread !== 'tttttt2'
	pane.openCard('tttttt1')
	await pane.step(1)
	// Only one thread can be shown: the card stays on it.
	expect(pane.open).toBe('tttttt1')
})

test('a hovered card never moves under the pointer: a re-layout holds it, and lets go once the pointer leaves', async () => {
	const { pane, host } = setup([at('tttttt1', 10), at('tttttt2', 12)])
	const yOf = (id: string) => pane.placed.find((p) => p.id === id)!.y
	const before = yOf('tttttt2')

	pane.setHover('tttttt2')
	expect(yOf('tttttt2')).toBe(before)
	// A reply arrives in the card above while the pointer is on this one: it is measured taller.
	// (`cardHeights` is a plain Map under bun, so the reply's own change is what re-lays the column out here.)
	pane.cardHeights.set('tttttt1', 200)
	expect((await pane.file!.reply(host, 'tttttt1', 'A longer reply')).ok).toBe(true)
	expect(yOf('tttttt2')).toBe(before)
	expect(yOf('tttttt1')).toBe(before - 8 - 200)

	pane.setHover(null)
	expect(yOf('tttttt2')).toBe(10 + 200 + 8)
})

test('dragging a pin moves its place, the open card and the preview live; the drop moves its spot once', () => {
	const { pane, host } = setup([at('tttttt1', 100, { at: { x: 30, y: 100 }, look: 'pin' }), at('tttttt2', 300, { at: { x: 30, y: 300 }, look: 'pin' })], {
		presentation: 'pins'
	})
	const moves: [string, { x: number; y: number }][] = []
	host.movePin = (thread, spot) => void moves.push([thread, spot])

	pane.openCard('tttttt1')
	pane.dragPin('tttttt1', 40, -20)
	expect(pane.placed.find((p) => p.id === 'tttttt1')).toMatchObject({ x: 70, y: 80 - 24, at: { x: 70, y: 80 } })
	expect(pane.popoverTarget).toEqual({ x: 1070, y: 80 })
	// No preview opens while a pin is dragged (the pointer is over the pin it drags).
	pane.setHover('tttttt2')
	expect(pane.preview).toBeNull()

	pane.dropPin('tttttt1')
	expect(moves).toEqual([['tttttt1', { x: 70, y: 80 }]])
	expect(pane.dragging).toBeNull()
	expect(pane.preview?.thread.id).toBe('tttttt2')

	// A drag given up puts the pin back, and moves nothing.
	pane.dragPin('tttttt2', 5, 5)
	pane.cancelDrag()
	expect(pane.placed.find((p) => p.id === 'tttttt2')?.at).toEqual({ x: 30, y: 300 })
	pane.dropPin('tttttt2')
	expect(moves).toHaveLength(1)
})

test('a hover left over from before > is cleared: no preview opens for a pin the pointer is not on', async () => {
	const { pane } = setup([at('tttttt1', 100, { at: { x: 30, y: 100 }, look: 'pin' }), at('tttttt2', 300, { at: { x: 30, y: 300 }, look: 'pin' })], { presentation: 'pins' })
	pane.setHover('tttttt2')
	pane.openCard('tttttt1')
	await pane.step(1)
	pane.close()
	expect(pane.preview).toBeNull()
})

test('a drag whose pin went away (comments hidden, its thread deleted elsewhere) holds back no preview', () => {
	const { pane } = setup([at('tttttt1', 100, { at: { x: 30, y: 100 }, look: 'pin' })], { presentation: 'pins' })
	pane.dragPin('gone0000', 10, 10)
	pane.setHover('tttttt1')
	expect(pane.preview?.thread.id).toBe('tttttt1')
})
