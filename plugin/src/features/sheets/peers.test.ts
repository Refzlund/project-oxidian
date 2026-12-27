import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Doc } from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { parseRange } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { DRAFT_FIELD, PLACE_FIELD, type LiveLink } from '../../shared/live-view'
import { handClock } from '../../testing/hand-clock'
import { insertLines } from './structure'
import { gridHash } from './typing-draft'
import type { SheetPresence as Presence } from './peers.svelte'
import type { SheetSession as Session } from './session.svelte'

/*
	The real `SheetPresence` on a real `SheetSession` and a real y-protocols `Awareness`: this person's place
	goes into the awareness as the selection moves, others' places come back as `peers`, and letting go of the
	live link clears the place.
*/

let runes: CompiledRunes
let SheetPresence: new (...made: ConstructorParameters<typeof Presence>) => Presence
let SheetSession: new (host: unknown) => Session
let svelte: { flush(): void }

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['peers', 'session', 'markdown-cells'])
	SheetPresence = (await runes.load<{ SheetPresence: typeof SheetPresence }>('peers')).SheetPresence
	SheetSession = (await runes.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
	svelte = await import(Bun.resolveSync('svelte/internal/client', import.meta.dir))
})
afterAll(() => runes.remove())

/** A session on two tabs, bound to a live link over `awareness`. */
function liveSession(awareness: Awareness): Session {
	const session = new SheetSession({ openLink() {}, notify() {} })
	session.load(spreadsheetWith({ A1: '1' }, ['Other']), true)
	session.live = { awareness, changed() {}, readOnly: false, mark: () => ({ s: [1, 1] }), propertiesWait: () => null } satisfies LiveLink
	return session
}

describe('presence in a live spreadsheet (SheetPresence)', () => {
	test("this person's place goes out as the selection, the tab and typing change", () => {
		const awareness = new Awareness(new Doc())
		const session = liveSession(awareness)
		const presence = new SheetPresence(session)
		svelte.flush()
		const sent = () => awareness.getLocalState()?.[PLACE_FIELD]
		expect(sent()).toEqual({ kind: 'sheet', sheet: 's1', ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }], row: 0, col: 0, editing: false })

		session.select(parseRange('C4')!.start)
		svelte.flush()
		expect(sent()).toMatchObject({ row: 3, col: 2, editing: false })

		session.startEdit({ text: 'x' })
		svelte.flush()
		expect(sent()).toMatchObject({ row: 3, col: 2, editing: true })

		session.cancelEdit()
		session.showSheet('s2')
		svelte.flush()
		expect(sent()).toMatchObject({ sheet: 's2', row: 0, col: 0, editing: false })

		// Let go of: the place is cleared, the rest of the state (another view's cursor) kept.
		awareness.setLocalStateField('cursor', 'kept')
		session.live = null
		svelte.flush()
		expect(sent()).toBeNull()
		expect(awareness.getLocalState()?.cursor).toBe('kept')
		presence.stop()
		awareness.destroy()
	})

	test('a text committed goes as it was typed, in the grid it was typed in, though a change arrives before that is told', () => {
		const awareness = new Awareness(new Doc())
		// (Somebody else is there: nobody is sent what is typed otherwise.)
		const other = new Awareness(new Doc())
		other.setLocalStateField('user', { name: 'Ana' })
		applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		other.destroy()
		const session = liveSession(awareness)
		const presence = new SheetPresence(session)
		svelte.flush()
		session.select(parseRange('C4')!.start)
		session.startEdit({ text: 'mine' })
		svelte.flush()
		const typedIn = gridHash(session.spreadsheet, 's1')
		session.commitEdit(null)
		// (A row inserted above by someone else, taken in before anything reacted to the commit.)
		session.load(structuredClone(insertLines(session.spreadsheet, 's1', 'row', 0, 1)), false)
		svelte.flush()
		expect(awareness.getLocalState()?.[DRAFT_FIELD]).toMatchObject({ state: 'dropped', body: { row: 3, col: 2, text: 'mine', on: typedIn } })
		presence.stop()
		awareness.destroy()
	})

	test('a text typed waits for the note’s properties, as its link says, and rests with its window left', () => {
		const awareness = new Awareness(new Doc())
		const other = new Awareness(new Doc())
		other.setLocalStateField('user', { name: 'Ana' })
		applyAwarenessUpdate(awareness, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		other.destroy()
		const session = liveSession(awareness)
		let wait: 'unsent' | null = 'unsent'
		session.live = { ...session.live!, propertiesWait: () => wait }
		const clock = handClock()
		let inUse = true
		const presence = new SheetPresence(session, { sending: clock, playing: clock }, () => inUse)
		svelte.flush()
		const sent = () => awareness.getLocalState()?.[DRAFT_FIELD]
		session.startEdit({ text: 'mine' })
		svelte.flush()
		expect(sent() ?? null).toBeNull()
		wait = null
		clock.advance(200)
		expect(sent()).toMatchObject({ body: { text: 'mine' } })
		expect(sent()).not.toHaveProperty('rests')
		inUse = false
		clock.advance(200)
		expect(sent()).toMatchObject({ body: { text: 'mine' }, rests: true })
		presence.stop()
		awareness.destroy()
	})

	test("others' places come back as peers, live, and nobody once the link is gone", () => {
		const awareness = new Awareness(new Doc())
		const other = new Awareness(new Doc())
		const session = liveSession(awareness)
		const presence = new SheetPresence(session)
		svelte.flush()
		expect(presence.peers).toEqual([])

		// (What another device's state looks like once it arrives: set here as the awareness protocol would.)
		const arrive = (state: Record<string, unknown>) => {
			awareness.states.set(other.clientID, state)
			awareness.meta.set(other.clientID, { clock: (awareness.meta.get(other.clientID)?.clock ?? 0) + 1, lastUpdated: Date.now() })
			awareness.emit('change', [{ added: [], updated: [other.clientID], removed: [] }, 'remote'])
		}
		const place = { kind: 'sheet' as const, sheet: 's1', ranges: [{ r1: 1, c1: 1, r2: 2, c2: 2 }], row: 1, col: 1, editing: false }
		arrive({ user: { name: 'Ana', color: '#3949ab' }, [PLACE_FIELD]: place })
		expect(presence.peers).toEqual([{ id: other.clientID, name: 'Ana', color: '#3949ab', place }])

		arrive({ user: { name: 'Ana', color: '#3949ab' }, [PLACE_FIELD]: { ...place, sheet: 's2' } })
		expect(presence.peers[0].place).toMatchObject({ sheet: 's2' })

		session.live = null
		svelte.flush()
		expect(presence.peers).toEqual([])
		presence.stop()
		awareness.destroy()
		other.destroy()
	})
})
