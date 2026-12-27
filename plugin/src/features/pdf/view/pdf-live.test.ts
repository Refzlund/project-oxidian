import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { LiveText } from '@oxidian/sync-client'
import type { LivePresence } from '@oxidian/sync-client'
import { presencePublisher, PeerPlayback, type PeerFrame } from '../../../shared/live-presence'
import { propertiesWaitOf, type LiveLink, type PropertiesWait } from '../../../shared/live-view'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { DrawingElement } from '../../drawings/model'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import type { CompanionStore as Store } from '../store/companion-store.svelte'
import { fakeVault } from '../testing/fake-vault'
import { twoDevices } from '../testing/two-devices'
import { setOnDemandFiles } from '../store/on-demand'
import { PdfLive, pdfSharedSpace } from './pdf-live'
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

/** A companion store as `PdfLive` uses it, recording what it was told. */
function fakeStore(done: string[]) {
	const store = {
		reader: false,
		unread: false,
		liveFile: () => 'Paper.pdf.annotations.md',
		onLiveFile: () => () => {},
		flush: async () => void done.push('flush'),
		attachLive: (link: LiveLink | null, was?: LiveLink | null) => void done.push(link ? 'attach' : `detach:${was ? 'link' : 'none'}`),
		setReader: (_who: object, reader: boolean) => void (store.reader = reader),
		liveText: () => '',
		liveUnread: () => store.unread,
		liveIncoming: () => false,
		liveSent: () => {},
		path: 'Paper.pdf.annotations.md',
		/** What hears the store's changes, and a mark made here. */
		changed: new Set<(companion: { annotations: unknown[] }) => void>(),
		subscribe: (listener: (companion: { annotations: unknown[] }) => void) => {
			store.changed.add(listener)
			return () => store.changed.delete(listener)
		},
		mark: () => store.changed.forEach((listener) => listener({ annotations: [{}] }))
	}
	return store
}

/**
 * What `PdfLive` needs of the plugin, its editor's session and a store; and what it did to them.
 * @param presences - what each opening of the PDF's presence gives (null: sync doesn't know the PDF yet), in turn
 */
function rig(...presences: (LivePresence | null)[]) {
	return rigWith({ running: true }, ...presences)
}

/** `rig`, with sync's engine there as the PDF is shown (`running`) or not yet. */
function rigWith({ running }: { running: boolean }, ...presences: (LivePresence | null)[]) {
	const done: string[] = []
	const asked = { count: 0 }
	const engine = () => ({ openPresence: async () => presences[Math.min(asked.count++, presences.length - 1)] })
	const listeners = new Set<() => void>()
	const sync = {
		engine: engine() as ReturnType<typeof engine> | null,
		refreshViews: () => done.push('refresh'),
		onChange: (fn: () => void) => {
			listeners.add(fn)
			return () => listeners.delete(fn)
		}
	}
	const plugin = { sync }
	const session = { live: null as LiveLink | null }
	const store = fakeStore(done)
	const retries: (() => void)[] = []
	if (!running) sync.engine = null
	const live = new PdfLive(plugin as never, session as never, (fn) => void retries.push(fn))
	live.shown({ path: 'Paper.pdf' } as never, { store } as never)
	return {
		live,
		session,
		done,
		store,
		asked,
		retries,
		listeners,
		/** Sync gets a new engine, or loses the one it has; what it says on every other change too. */
		sync: {
			engine: () => sync.engine,
			starts: () => void (sync.engine = engine()),
			stops: () => void (sync.engine = null),
			says: async () => {
				for (const fn of [...listeners]) fn()
				await Bun.sleep(0)
			}
		}
	}
}

const companionLink = (readOnly: boolean): LiveLink => ({ changed: () => {}, awareness: new Awareness(new Y.Doc()), readOnly })

describe('the link the editor gets', () => {
	test('the PDF’s presence once the server answered it, before then the companion note’s while it’s bound', async () => {
		const room = fakePresence()
		const { live, session } = rig(room.presence)
		await Bun.sleep(0)
		// Not answered yet (an older server never does): nothing, or the companion note's awareness.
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

	test('what is in hand waits for the annotations note’s properties while that is bound, and without one only while its file isn’t read', async () => {
		const room = fakePresence()
		const { live, session, store } = rig(room.presence)
		await Bun.sleep(0)
		room.answer()
		expect(propertiesWaitOf(session.live!)).toBeNull()
		let wait: PropertiesWait = 'unsent'
		live.liveAttach({ ...companionLink(false), propertiesWait: () => wait })
		expect(propertiesWaitOf(session.live!)).toBe('unsent')
		wait = null
		expect(propertiesWaitOf(session.live!)).toBeNull()
		// (One that can't say is taken to wait.)
		live.liveAttach(companionLink(false))
		expect(propertiesWaitOf(session.live!)).toBe('unsent')
		live.liveAttach(null)
		expect(propertiesWaitOf(session.live!)).toBeNull()
		// (Let go of because its file changed, or not bound yet as it does.)
		store.unread = true
		expect(propertiesWaitOf(session.live!)).toBe('unread')
		store.unread = false
		expect(propertiesWaitOf(session.live!)).toBeNull()
	})

	describe('what is in hand waits for the properties of the notes that aren’t bound, too', () => {
		const note = (path: string, more = '') => ({ path, text: `---\noxidian-pdf: "[[Paper.pdf]]"\n${more}---\nwords` })

		/** An editor whose PDF has `unbound` notes, and a server that has `there` as they are here; `known`: those that sync has a record of. */
		async function unbound(...unbound: { path: string; text: string }[]) {
			const room = fakePresence()
			const at = { there: new Set<string>(), known: new Set(unbound.map(({ path }) => path)), asked: 0 }
			const { live, session, store, sync } = rig(room.presence)
			const notes = { link: null as LiveLink | null, unbound }
			Object.assign(store, { notes })
			Object.assign(sync.engine()!, {
				fileIdOf: (path: string) => (at.known.has(path) ? path : null),
				atServer: async (paths: string[]) => (at.asked++, new Map(paths.map((path) => [path, { state: at.there.has(path) ? 'synced' : 'waiting' }])))
			})
			await Bun.sleep(0)
			room.answer()
			/** What waits once the server was asked again, if anything does. */
			const waits = async () => {
				const { asked } = at
				for (let i = 0; i < 100 && at.asked === asked && propertiesWaitOf(session.live!); i++) await Bun.sleep(20)
				await Bun.sleep(0)
				return propertiesWaitOf(session.live!)
			}
			return { live, session, store, notes, at, waits }
		}

		test('asked about by their files, all of them: an embed’s, those of one in parts, and one about to be bound', async () => {
			const [main, part] = [note('Paper.pdf.annotations.md'), note('Paper.pdf.annotations 51-100.md')]
			const { session, notes, at, waits } = await unbound(main, part)
			// (Not known yet.)
			expect(propertiesWaitOf(session.live!)).toBe('unsent')
			at.there.add(main.path)
			expect(await waits()).toBe('unsent')
			at.there.add(part.path)
			expect(await waits()).toBeNull()
			const { asked } = at
			expect(await waits()).toBeNull()
			expect(at.asked).toBe(asked)
			notes.unbound[1] = note(part.path, 'tag: a\n')
			at.there.delete(part.path)
			expect(await waits()).toBe('unsent')
			at.there.add(part.path)
			expect(await waits()).toBeNull()
		})

		test('one made just now waits for nothing while its properties say only which PDF it is of, nor once the server has it', async () => {
			const { session, notes, at, waits } = await unbound(note('Paper.pdf.annotations.md'))
			at.known.clear()
			expect(propertiesWaitOf(session.live!)).toBeNull()
			at.known.add('Paper.pdf.annotations.md')
			expect(propertiesWaitOf(session.live!)).toBeNull()
			expect(at.asked).toBe(0)
			at.known.clear()
			notes.unbound[0] = note('Paper.pdf.annotations.md', 'tag: a\n')
			expect(propertiesWaitOf(session.live!)).toBe('unsent')
			expect(await waits()).toBe('unsent')
			// (One that sync never sends says so to nobody, whatever is in it.)
			notes.unbound[0] = note('Kept.pdf.annotations.md')
			setOnDemandFiles(() => ({ willSync: () => false }) as never)
			try {
				expect(await waits()).toBe('unsent')
			} finally {
				setOnDemandFiles(() => null)
			}
		})

		test('another pane has the main note bound: it says so for this one', async () => {
			const { session, notes, at, waits } = await unbound(note('Paper.pdf.annotations 51-100.md'))
			at.there.add('Paper.pdf.annotations 51-100.md')
			let wait: PropertiesWait = 'unread'
			notes.link = { ...companionLink(false), propertiesWait: () => wait }
			expect(propertiesWaitOf(session.live!)).toBe('unread')
			wait = null
			expect(await waits()).toBeNull()
			notes.link = companionLink(false)
			expect(propertiesWaitOf(session.live!)).toBe('unsent')
		})
	})

	test('the annotations note’s file changed and isn’t read yet: said as the store says it', async () => {
		const { live, store } = rig(null)
		expect(live.liveUnread()).toBe(false)
		store.unread = true
		expect(live.liveUnread()).toBe(true)
		await live.closed()
		expect(live.liveUnread()).toBe(false)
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

	test('the store refuses changes for someone the PDF says may only read, while its note isn’t bound', async () => {
		const room = fakePresence('read')
		const { live, store } = rig(room.presence)
		await Bun.sleep(0)
		expect(store.reader).toBe(false)
		room.answer()
		expect(store.reader).toBe(true)
		// Bound, the note's own level is the store's (it may be edited where the PDF may only be read).
		live.liveAttach(companionLink(false))
		expect(store.reader).toBe(false)
		live.liveAttach(null)
		expect(store.reader).toBe(true)
		await live.closed()
		expect(store.reader).toBe(false)
	})

	test('a PDF shown again in the pane while still bound: the new store is bound with the link the pane has', async () => {
		const { live, done } = rig(null)
		live.liveAttach(companionLink(false))
		done.length = 0
		const next = fakeStore(done)
		live.shown({ path: 'Paper.pdf' } as never, { store: next } as never)
		expect(done[0]).toBe('attach')
	})

	test('a PDF sync doesn’t know yet is asked for its presence again while it’s shown, and opens once known', async () => {
		const room = fakePresence()
		const { session, asked, retries } = rig(null, null, room.presence)
		await Bun.sleep(0)
		expect(asked.count).toBe(1)
		retries.shift()!()
		await Bun.sleep(0)
		retries.shift()!()
		await Bun.sleep(0)
		expect(asked.count).toBe(3)
		room.answer()
		expect(session.live!.awareness).toBe(room.presence.awareness)
		expect(retries).toHaveLength(0)
	})

	test('no retry once the PDF is let go of', async () => {
		const { live, asked, retries } = rig(null)
		await Bun.sleep(0)
		await live.closed()
		retries.shift()!()
		await Bun.sleep(0)
		expect(asked.count).toBe(1)
	})

	test('a PDF on screen as Obsidian starts, before sync has an engine: its presence opens once sync starts, and once only', async () => {
		const room = fakePresence()
		const { session, asked, sync } = rigWith({ running: false }, room.presence)
		await sync.says()
		expect(asked.count).toBe(0)
		sync.starts()
		await sync.says()
		room.answer()
		expect(session.live!.awareness).toBe(room.presence.awareness)
		// (Sync says it changed many times a minute.)
		await sync.says()
		await sync.says()
		expect(asked.count).toBe(1)
	})

	test('this device stops syncing and joins again: the old presence closes, the new engine’s opens', async () => {
		const [before, after] = [fakePresence(), fakePresence()]
		const { session, asked, sync } = rig(before.presence, after.presence)
		await Bun.sleep(0)
		before.answer()
		sync.stops()
		await sync.says()
		expect(before.closed()).toBe(true)
		expect(session.live).toBe(null)
		sync.starts()
		await sync.says()
		after.answer()
		expect(session.live!.awareness).toBe(after.presence.awareness)
		expect(asked.count).toBe(2)
	})

	test('an engine replaced while its presence was opening: that one is closed as it arrives', async () => {
		const [before, after] = [fakePresence(), fakePresence()]
		const { session, sync } = rig(before.presence, after.presence)
		sync.starts()
		await sync.says()
		expect(before.closed()).toBe(true)
		after.answer()
		expect(session.live!.awareness).toBe(after.presence.awareness)
	})

	test('a PDF sync didn’t know through every retry (a long upload) is asked for again as sync changes', async () => {
		const room = fakePresence()
		const { session, asked, retries, sync } = rig(...Array.from({ length: 101 }, () => null), room.presence)
		await Bun.sleep(0)
		// (While it is retrying, sync's changes start no second round of asking.)
		await sync.says()
		expect(retries).toHaveLength(1)
		while (retries.length) {
			retries.shift()!()
			await Bun.sleep(0)
		}
		expect(asked.count).toBe(101)
		await sync.says()
		room.answer()
		expect(session.live!.awareness).toBe(room.presence.awareness)
	})

	test('let go of, the PDF hears sync no more; shown again, it hears it once', async () => {
		const { live, asked, listeners, sync, store } = rigWith({ running: false }, fakePresence().presence)
		live.shown({ path: 'Other.pdf' } as never, { store } as never)
		expect(listeners.size).toBe(1)
		await live.closed()
		expect(listeners.size).toBe(0)
		sync.starts()
		await sync.says()
		expect(asked.count).toBe(0)
	})

	test('without sync there is no presence, and nothing fails', async () => {
		const done: string[] = []
		const session = { live: null as LiveLink | null }
		new PdfLive({ sync: null } as never, session as never).shown({ path: 'Paper.pdf' } as never, { store: fakeStore(done) } as never)
		await Bun.sleep(0)
		expect(session.live).toBe(null)
	})
})

test('what is in hand is kept here while sync never sends the PDF’s note, asked anew as sync’s settings change', () => {
	let isSent = false
	const space = pdfSharedSpace(() => ({ store: { path: 'Paper.pdf.annotations.md' } }) as never)
	expect(space.keepsMarks?.()).toBe(false)
	setOnDemandFiles(() => ({ willSync: (path: string) => isSent || path !== 'Paper.pdf.annotations.md' }) as never)
	try {
		expect(space.keepsMarks?.()).toBe(true)
		isSent = true
		expect(space.keepsMarks?.()).toBe(false)
	} finally {
		setOnDemandFiles(() => null)
	}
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
		// (Somebody else is there: nobody is sent what is in hand otherwise.)
		net.b.awareness.setLocalState({ user: { name: 'Other', color: '#00897b' } })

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

describe('a PDF’s first marks, made with others there', () => {
	/** A PDF somebody else has open too, one mark made in it; what the person is told, and what sync knows. */
	async function marked({ others = 1, connected = true, synced = false } = {}) {
		const awareness = new Awareness(new Y.Doc())
		for (let id = 1; id <= others; id++) awareness.states.set(awareness.clientID + id, {})
		const presence = { answered: true, level: 'edit', awareness, onAnswer: () => {}, onClosed: () => {}, close: () => {} } as unknown as LivePresence
		const told: string[] = []
		const engine = { openPresence: async () => presence, connected, fileIdOf: () => (synced ? 'id' : null) }
		const later: (() => void)[] = []
		const live = new PdfLive({ sync: { engine, refreshViews: () => {}, onChange: () => () => {} } } as never, { live: null } as never, (fn) => void later.push(fn))
		const store = fakeStore([])
		live.shown({ path: 'Paper.pdf', name: 'Paper.pdf' } as never, { store, source: { say: (message: string) => told.push(message) } } as never)
		await Bun.sleep(0)
		store.mark()
		return { live, store, told, later, engine, awareness }
	}

	test('others count as there only while they are', async () => {
		const { live, awareness } = await marked()
		expect(live.othersHere()).toBe(true)
		awareness.states.delete(awareness.clientID + 1)
		expect(live.othersHere()).toBe(false)
		await live.closed()
		expect(live.othersHere()).toBe(false)
	})

	test('a mark that isn’t with the server by the time the others stop seeing it is said, once', async () => {
		const { store, told, later } = await marked()
		store.mark()
		expect(later).toHaveLength(1)
		later[0]()
		expect(told).toEqual([expect.stringContaining('The others don’t have your marks in “Paper.pdf” yet')])
		store.mark()
		expect(later).toHaveLength(1)
	})

	test('nothing is said of one that got there, without a connection, or of a PDF closed since', async () => {
		const arrived = await marked()
		arrived.engine.fileIdOf = () => 'id'
		arrived.later[0]()
		const offline = await marked()
		offline.engine.connected = false
		offline.later[0]()
		const closed = await marked()
		await closed.live.closed()
		closed.later[0]()
		expect([arrived.told, offline.told, closed.told]).toEqual([[], [], []])
	})

	test('nobody is watched for with nobody there, or once the PDF has a note with the server', async () => {
		expect((await marked({ others: 0 })).later).toEqual([])
		expect((await marked({ synced: true })).later).toEqual([])
	})
})
