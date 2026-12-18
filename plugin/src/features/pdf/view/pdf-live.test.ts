import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { LiveText } from '@oxidian/sync-client'
import type { LivePresence } from '@oxidian/sync-client'
import { presencePublisher, PeerPlayback, type PeerFrame } from '../../../shared/live-presence'
import type { LiveLink } from '../../../shared/live-view'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { DrawingElement } from '../../drawings/model'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices } from '../testing/two-devices'
import { PdfLive } from './pdf-live'
import { pdfKind } from './shared-space'

/*
	The PDF editor's live side (`pdf-live.ts`): which link the editor gets (the PDF's own presence once answered, the
	companion note's otherwise), who is read-only, a PDF let go of with its last change sent first; and, end to end
	over two devices, a dragged annotation's preview still shown on the other device when its commit arrives there,
	so nothing snaps back.
*/

/** A presence as sync opens it, answered when the test says. */
function fakePresence(level: 'read' | 'edit' = 'edit') {
	const awareness = new Awareness(new Y.Doc())
	const answers: (() => void)[] = []
	let answered = false
	let closed = false
	const presence: LivePresence = {
		fileId: 'pdf',
		awareness,
		get level() {
			return level
		},
		get answered() {
			return answered
		},
		onAnswer: (fn) => void answers.push(fn),
		onClosed: () => {},
		close: () => void (closed = true)
	}
	return {
		presence,
		answer: () => {
			answered = true
			for (const fn of answers) fn()
		},
		closed: () => closed
	}
}

/** What `PdfLive` needs of the plugin, its editor's session and a store; and what it did to them. */
function rig(presence: LivePresence | null) {
	const done: string[] = []
	const plugin = { sync: { engine: { openPresence: async () => presence }, refreshViews: () => done.push('refresh') } }
	const session = { live: null as LiveLink | null }
	const store = {
		liveFile: () => 'Paper.pdf.annotations.md',
		onLiveFile: () => () => {},
		flush: async () => void done.push('flush'),
		attachLive: (link: LiveLink | null, was?: LiveLink | null) => void done.push(link ? 'attach' : `detach:${was ? 'link' : 'none'}`),
		liveText: () => '',
		liveIncoming: () => false,
		liveSent: () => {}
	}
	const live = new PdfLive(plugin as never, session as never)
	live.shown({ path: 'Paper.pdf' } as never, { store } as never)
	return { live, session, done }
}

const companionLink = (readOnly: boolean): LiveLink => ({ changed: () => {}, awareness: new Awareness(new Y.Doc()), readOnly })

describe('the link the editor gets', () => {
	test('the PDF’s presence once the server answered it, before then the companion note’s while it’s bound', async () => {
		const room = fakePresence()
		const { live, session } = rig(room.presence)
		await Bun.sleep(0)
		// Not answered yet (a server before 0.1.35 never does): nothing, or the companion note's awareness.
		expect(session.live).toBe(null)
		const note = companionLink(false)
		live.liveAttach(note)
		expect(session.live).toBe(note)
		room.answer()
		expect(session.live!.awareness).toBe(room.presence.awareness)
		expect(session.live!.readOnly).toBe(false)
		// Let go of the note: still the PDF's presence (there with or without a note).
		live.liveAttach(null)
		expect(session.live!.awareness).toBe(room.presence.awareness)
	})

	test('read-only: the companion note’s level while bound, the PDF’s otherwise', async () => {
		const room = fakePresence('read')
		const { live, session } = rig(room.presence)
		await Bun.sleep(0)
		room.answer()
		expect(session.live!.readOnly).toBe(true)
		live.liveAttach(companionLink(false))
		expect(session.live!.readOnly).toBe(false)
		live.liveAttach(companionLink(true))
		expect(session.live!.readOnly).toBe(true)
	})

	test('a PDF let go of: its presence closes, and its last changes are saved and sent before the note is let go', async () => {
		const room = fakePresence()
		const { live, session, done } = rig(room.presence)
		await Bun.sleep(0)
		room.answer()
		live.liveAttach(companionLink(false))
		done.length = 0
		await live.closed()
		expect(room.closed()).toBe(true)
		expect(done).toEqual(['flush', 'detach:link', 'refresh'])
		// (Bound still: the companion note's link, until sync lets it go.)
		expect(session.live!.awareness).not.toBe(room.presence.awareness)
		expect(live.liveFile()).toBe(null)
	})

	test('without sync there is no presence, and nothing fails', async () => {
		const { session } = rig(null)
		await Bun.sleep(0)
		expect(session.live).toBe(null)
	})
})

/* ── The drop, end to end ──────────────────────────────────────────────── */

let runes: CompiledRunes
let CompanionStore: typeof Store

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir + '/../store', ['companion-store'])
	;({ CompanionStore } = await runes.load<{ CompanionStore: typeof Store }>('companion-store'))
})
afterAll(() => runes.remove())

const notePath = 'Paper.pdf.annotations.md'
const source = { say: () => {}, fingerprint: async () => ({ sha256: 'abc', size: 100 }), pageCount: () => 2, texts: () => null }
const box = (x: number): Annotation => ({ id: 'box', type: 'rectangle', page: 1, map: 0, x, y: 500, w: 40, h: 40 }) as Annotation

describe('a dropped drag, on the other device', () => {
	test('its preview is still shown when the commit arrives, so it never snaps back to where it started', async () => {
		const text = writeCompanionNote(null, { ...emptyCompanion(), header: { ...emptyCompanion().header, sha256: 'abc', size: 100, pages: 2 }, annotations: [box(100)] }, 'Paper.pdf')
		const net = twoDevices(text, 40)
		const devices = []
		for (const side of [net.a, net.b]) {
			const vault = fakeVault()
			const pdf = vault.pdf('Paper.pdf')
			vault.put(notePath, text)
			const store = CompanionStore.open(vault.app as never, pdf as never, source)
			await store.ready
			let binding: LiveText | null = null
			store.attachLive({ changed: () => binding?.changed(), awareness: side.awareness, readOnly: false })
			binding = new LiveText(side.note, { text: () => store.liveText(), incoming: (t) => store.liveIncoming(t), sent: (t) => store.liveSent(t) })
			devices.push(store)
		}
		const [laptop, other] = devices
		net.a.awareness.setLocalState({ user: { name: 'Laptop', color: '#3366ff' } })

		// The other device plays the laptop back; each frame, is the drag's preview still shown there?
		let frames: PeerFrame[] = []
		// (Frames every 16 ms on timers: bun has no display to time them by.)
		const later = (fn: () => void, ms: number) => {
			const timer = setTimeout(fn, ms)
			return () => clearTimeout(timer)
		}
		const playback = new PeerPlayback(net.b.awareness, (all) => (frames = all), { now: () => performance.now(), frame: (fn) => later(fn, 16), later })
		const previewShown = () => frames.some((f) => f.peer.name === 'Laptop' && f.drafts.length > 0)
		let body: unknown = null
		const publisher = presencePublisher(net.a.awareness, { kind: pdfKind, place: () => ({ kind: pdfKind, at: null, selected: [] }), draft: () => body })
		for (let i = 1; i <= 10; i++) {
			body = { g: 'move', put: [{ ...box(100 + i * 10) } as unknown as DrawingElement], gone: [] }
			if (i === 1) publisher.nudge()
			await Bun.sleep(16)
		}
		await Bun.sleep(300)
		expect(previewShown()).toBe(true)

		// The drop: the editor commits (the store saves at once, bound live) and sends the draft as dropped.
		body = null
		publisher.drop({ g: 'move', put: [box(200)], gone: [] })
		laptop.update('box', { x: 200 } as Partial<Annotation>)
		let shownWhenArrived: boolean | null = null
		const start = performance.now()
		while (performance.now() - start < 3000) {
			if (other.companion.annotations[0].x === 200) {
				shownWhenArrived = previewShown()
				break
			}
			await Bun.sleep(1)
		}
		expect(shownWhenArrived).toBe(true)
		// Seen arrived, the editor settles it (`live-drafts.ts` does this per frame): then it's gone.
		const dropped = frames.find((f) => f.peer.name === 'Laptop')!.drafts[0]
		playback.settle(net.a.awareness.clientID, dropped.seq)
		playback.render()
		expect(previewShown()).toBe(false)
		playback.stop()
		publisher.leave()
		await net.quiet()
		await laptop.close(source)
		await other.close(source)
	})
})
