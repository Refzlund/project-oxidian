import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import type { LiveNote } from '@oxidian/sync-client'

/*
	──────────────────────────────
	   Two devices with one note open
	──────────────────────────────
	A note's live document and awareness on each of two devices, joined by a network that takes `delayMs` each
	way: what one device's document or awareness says reaches the other that much later, as the server passes
	it on. Enough of `LiveNote` for `LiveText` and the views bound through it. Shared by the PDF's live tests.
*/

/** One device's side of the note. */
export interface DeviceNote {
	note: LiveNote
	doc: Y.Doc
	awareness: Awareness
}

/** What leaves a device and hasn't arrived yet, so a test can wait for the network to be quiet. */
interface InFlight {
	count: number
}

/** Origin of what the network brings in, as sync marks what came from the server. */
const REMOTE = Symbol('remote')

/**
 * @description Two devices with a note open, starting from `text`, joined by a network of `delayMs` each way.
 * @param level - each device's access ('read': `LiveText` sends nothing from it, as for a reader)
 */
export function twoDevices(text: string, delayMs: number, level: ['edit' | 'read', 'edit' | 'read'] = ['edit', 'edit']) {
	const inFlight: InFlight = { count: 0 }
	const sides = [0, 1].map((i) => side(text, level[i]))
	// While cut (`cut`), what either side sends waits here, delivered in order once `reconnect` is called.
	let held: (() => void)[] | null = null
	const send = (to: DeviceNote, apply: (to: DeviceNote) => void) => {
		if (held) {
			held.push(() => send(to, apply))
			return
		}
		inFlight.count++
		setTimeout(() => {
			inFlight.count--
			apply(to)
		}, delayMs)
	}
	for (const [from, to] of [
		[sides[0], sides[1]],
		[sides[1], sides[0]]
	]) {
		from.doc.on('update', (update: Uint8Array, origin: unknown) => {
			if (origin !== REMOTE) send(to, (t) => Y.applyUpdate(t.doc, update, REMOTE))
		})
		from.awareness.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
			if (origin === REMOTE) return
			const payload = encodeAwarenessUpdate(from.awareness, [...added, ...updated, ...removed])
			send(to, (t) => applyAwarenessUpdate(t.awareness, payload, REMOTE))
		})
	}
	return {
		a: sides[0],
		b: sides[1],
		/** The network goes down: nothing either side sends arrives until `reconnect` (a device offline). */
		cut(): void {
			held ??= []
		},
		/** The network is back: what was sent meanwhile goes out now, in order. */
		reconnect(): void {
			const waiting = held ?? []
			held = null
			for (const deliver of waiting) deliver()
		},
		/** Waits until nothing is on its way (and the tasks it starts have run). */
		async quiet(): Promise<void> {
			for (let i = 0; i < 200; i++) {
				await Bun.sleep(Math.max(5, delayMs))
				if (!inFlight.count) return
			}
			throw new Error('the network never went quiet')
		}
	}
}

function side(text: string, level: 'edit' | 'read'): DeviceNote {
	const doc = new Y.Doc()
	// (The same starting state on both sides: one document's update applied to the other, as the server hands it out.)
	const seed = seeded(text)
	Y.applyUpdate(doc, seed, REMOTE)
	const awareness = new Awareness(new Y.Doc())
	const note = {
		fileId: 'note',
		doc,
		get text() {
			return doc.getText('content')
		},
		segments: () => [doc.getText('content')],
		keys: () => ['note'],
		ready: () => true,
		onLayout() {},
		awareness,
		level,
		answered: true,
		onClosed() {},
		onLevel() {},
		close() {},
		release() {}
	}
	return { note: note as unknown as LiveNote, doc, awareness }
}

/** The one starting update both sides apply, so their documents share history. */
const seeds = new Map<string, Uint8Array>()
function seeded(text: string): Uint8Array {
	let seed = seeds.get(text)
	if (!seed) {
		const doc = new Y.Doc()
		doc.getText('content').insert(0, text)
		seed = Y.encodeStateAsUpdate(doc)
		seeds.set(text, seed)
	}
	return seed
}
