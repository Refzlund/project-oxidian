import { afterEach, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { DRAFT_FIELD, draftOf, draftSteps, encodeSteps, maxSamples, MOTION_FIELD, motionOf, peersOf, peerOf, PLACE_FIELD, type Draft, type Motion, type PropertiesWait } from './live-view'
import {
	draftTimeoutMs,
	dropClearMs,
	dropLingerMs,
	heartbeatMs,
	lerpValues,
	packetMs,
	PeerPlayback,
	PeerTimeline,
	playoutMs,
	presencePublisher,
	restAfterMs,
	restBeatMs,
	restTimeoutMs,
	type PlaybackClock,
	type PresenceClock
} from './live-presence'

/*
	The shared presence: what one person's publisher puts into a real y-protocols awareness (one update per
	packet, every field together), and how another's timeline plays it back, on clocks the tests move by hand.
*/

const made: Awareness[] = []
const awareness = () => {
	const a = new Awareness(new Y.Doc())
	made.push(a)
	return a
}
afterEach(() => {
	for (const a of made.splice(0)) a.destroy()
})

/** A clock a test moves by hand, running timers and frames as their time comes (frames every 16 ms). */
function handClock(): PresenceClock & PlaybackClock & { advance(ms: number): void; set(ms: number): void } {
	let now = 0
	const timers: { at: number; fn: () => void; live: boolean }[] = []
	const add = (fn: () => void, ms: number) => {
		const timer = { at: now + ms, fn, live: true }
		timers.push(timer)
		return () => (timer.live = false)
	}
	return {
		now: () => now,
		later: add,
		frame: (fn) => add(fn, 16),
		advance(ms) {
			const end = now + ms
			for (;;) {
				const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
				if (!due) break
				now = due.at
				due.live = false
				due.fn()
			}
			now = end
		},
		set(ms) {
			this.advance(ms - now)
		}
	}
}

/** Somebody else comes into the note (nobody is sent a pointer or what is in hand otherwise). */
const somebodyComes = (own: Awareness) => {
	const theirs = awareness()
	theirs.setLocalStateField('user', { name: 'Basia', color: '#00897b' })
	applyAwarenessUpdate(own, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'remote')
}

/**
 * A publisher on a hand clock, its source, and every state it put into the awareness. `others`: whether somebody else is there.
 * `stillPlace`: the place leaves the pointer out where what is in hand is withheld, as a drawing's does.
 */
function publishing({ others = true, stillPlace = false } = {}) {
	const own = awareness()
	own.setLocalStateField('user', { name: 'Arthur', color: '#3949ab' })
	const theirs = awareness()
	theirs.setLocalStateField('user', { name: 'Basia', color: '#00897b' })
	/** Somebody else is heard from: there for the first time, still there, or there again (one more on their clock, as each time a device says it's there). */
	const comes = (who = theirs) => {
		who.setLocalState(who.getLocalState())
		applyAwarenessUpdate(own, encodeAwarenessUpdate(who, [who.clientID]), 'remote')
	}
	const goes = () => removeAwarenessStates(own, [theirs.clientID], 'remote')
	if (others) comes()
	const sent: Record<string, unknown>[] = []
	own.on('update', (_: unknown, origin: unknown) => {
		if (origin !== 'remote') sent.push({ ...own.getLocalState() })
	})
	const clock = handClock()
	const source = { pointer: null as number[] | null, selected: [] as string[], body: null as unknown, waitsFor: null as PropertiesWait, away: false, holds: false }
	const publisher = presencePublisher(own, { kind: 'test', place: (_, isWithheld) => ({ kind: 'test', at: stillPlace && isWithheld ? null : source.pointer, selected: source.selected }), draft: () => source.body, waitsFor: () => source.waitsFor, away: () => source.away, holds: () => source.holds }, clock)
	/** The pointer moved to `values` (as a view does: its place follows, then the sample). */
	const move = (values: number[]) => {
		source.pointer = values.slice(0, 2)
		publisher.point(values)
	}
	return { own, theirs, sent, clock, source, publisher, move, comes, goes }
}

const motions = (sent: Record<string, unknown>[]) => sent.map((s) => s[MOTION_FIELD] as Motion | null).filter((m): m is Motion => !!m)
const drafts = (sent: Record<string, unknown>[]) => sent.map((s) => s[DRAFT_FIELD] as Draft | null)

describe('sending: pointer motion', () => {
	test('a second of a pointer moving at 60 Hz goes in about 10 packets, every sample in them', () => {
		const { sent, clock, move } = publishing()
		for (let frame = 0; frame < 60; frame++) {
			move([frame, frame * 2])
			clock.advance(1000 / 60)
		}
		clock.advance(packetMs)
		expect(sent.length).toBeGreaterThanOrEqual(9)
		expect(sent.length).toBeLessThanOrEqual(11)
		const times = new Set(motions(sent).flatMap((m) => m.samples.map((s) => s[0])))
		// (Sampled at most every 16 ms, the latest always kept: about 60 a second, none lost.)
		expect(times.size).toBeGreaterThanOrEqual(55)
		const last = motions(sent).at(-1)!.samples.at(-1)!
		expect(last.slice(1)).toEqual([59, 118])
		expect(sent.at(-1)![PLACE_FIELD]).toEqual({ kind: 'test', at: [59, 118], selected: [] })
	})

	test('the first sample after a pause goes at once, the next with the packet after', () => {
		const { sent, clock, move } = publishing()
		move([1, 1])
		expect(sent).toHaveLength(1)
		clock.advance(20)
		move([2, 2])
		expect(sent).toHaveLength(1)
		clock.advance(packetMs)
		expect(sent).toHaveLength(2)
	})

	test('each packet repeats the two samples sent before it, so one lost costs nothing', () => {
		const { sent, clock, move } = publishing()
		for (let i = 0; i < 20; i++) {
			move([i, 0])
			clock.advance(20)
		}
		clock.advance(packetMs)
		const packets = motions(sent)
		for (let i = 1; i < packets.length; i++) {
			const before = packets[i - 1].samples.slice(-2).map((s) => s[0])
			expect(packets[i].samples.slice(0, before.length).map((s) => s[0])).toEqual(before)
		}
	})

	test('a still pointer sends nothing; the field is cleared with the next send', () => {
		const { sent, clock, move, publisher, source } = publishing()
		move([1, 1])
		clock.advance(5000)
		expect(sent).toHaveLength(1)
		source.selected = ['a']
		publisher.changed()
		expect(sent).toHaveLength(2)
		expect(sent[1][MOTION_FIELD]).toBeNull()
	})

	test('a changed selection goes at once, with the samples waiting', () => {
		const { sent, clock, move, publisher, source } = publishing()
		move([0, 0])
		clock.advance(30)
		move([5, 5])
		source.selected = ['a']
		publisher.changed()
		expect(sent).toHaveLength(2)
		expect(sent[1][PLACE_FIELD]).toEqual({ kind: 'test', at: [5, 5], selected: ['a'] })
		expect(motions(sent)[1].samples.at(-1)!.slice(1)).toEqual([5, 5])
	})

	test('leaving the view goes at once; coming back starts a new run of motion', () => {
		const { sent, clock, move, publisher, source } = publishing()
		move([0, 0])
		clock.advance(30)
		source.pointer = null
		publisher.point(null)
		expect(sent.at(-1)![PLACE_FIELD]).toMatchObject({ at: null })
		clock.advance(1000)
		move([3, 3])
		expect(motions(sent).at(-1)!.seq).toBe(motions(sent)[0].seq + 1)
	})

	test('a new run without leaving: what was waiting goes first, and the new samples are a run of their own', () => {
		const { sent, clock, publisher, source } = publishing()
		source.pointer = [0, 0]
		publisher.point([0, 1, 1])
		clock.advance(30)
		publisher.point([0, 5, 5])
		publisher.point([1, 5, 5], { newRun: true })
		const packets = motions(sent)
		expect(packets.at(-1)!.samples.map((s) => s.slice(1))).toEqual([
			[0, 1, 1],
			[0, 5, 5]
		])
		clock.advance(packetMs)
		const next = motions(sent).at(-1)!
		expect(next.seq).toBe(packets[0].seq + 1)
		expect(next.samples.map((s) => s.slice(1))).toEqual([[1, 5, 5]])
	})

	test('values are rounded to hundredths', () => {
		const { sent, move } = publishing()
		move([1.23456, -9.87654])
		expect(motions(sent)[0].samples[0].slice(1)).toEqual([1.23, -9.88])
	})
})

describe('sending: nobody else there', () => {
	/** Two seconds of a pointer that moves. */
	const twoSeconds = ({ move, clock }: Pick<ReturnType<typeof publishing>, 'move' | 'clock'>) => {
		for (let frame = 0; frame < 120; frame++) {
			move([frame, frame * 2])
			clock.advance(1000 / 60)
		}
		clock.advance(packetMs)
	}

	test('a pointer that moves sends nothing', () => {
		const { sent, clock, move } = publishing({ others: false })
		twoSeconds({ move, clock })
		expect(sent).toEqual([])
	})

	test('who comes is sent at once where it rests, and how it moves from then on', () => {
		const { sent, clock, move, comes } = publishing({ others: false })
		twoSeconds({ move, clock })
		comes()
		expect(sent).toHaveLength(1)
		expect(sent[0][PLACE_FIELD]).toEqual({ kind: 'test', at: [119, 238], selected: [] })
		expect(motions(sent)[0].samples.map((s) => s.slice(1))).toEqual([[119, 238]])
		twoSeconds({ move, clock })
		expect(sent.length).toBeGreaterThanOrEqual(18)
	})

	test('who comes back is sent where it rests by then', () => {
		const { own, sent, clock, move, comes, goes } = publishing()
		move([1, 1])
		clock.advance(packetMs)
		// (Their line broke; it's the same device that comes back, as after a laptop woke.)
		goes()
		move([2, 2])
		clock.advance(packetMs)
		sent.length = 0
		comes()
		clock.advance(packetMs)
		expect(motions(sent).at(-1)?.samples.map((s) => s.slice(1))).toEqual([[2, 2]])
		// (And what the awareness says again by itself, every 15 s, is that place.)
		expect(own.getLocalState()?.[PLACE_FIELD]).toEqual({ kind: 'test', at: [2, 2], selected: [] })
	})

	test('with one of two others still there, it goes as ever while the other is away; who comes back is told where it is', () => {
		const { own, sent, clock, move, comes, goes } = publishing()
		const third = awareness()
		third.setLocalStateField('user', { name: 'Cleo', color: '#8e24aa' })
		comes(third)
		goes()
		move([1, 1])
		clock.advance(packetMs)
		expect(motions(sent).at(-1)?.samples.map((s) => s.slice(1))).toEqual([[1, 1]])
		sent.length = 0
		comes()
		comes(third)
		clock.advance(packetMs)
		// (Once, for the one who is back: nothing newer to send.)
		expect(sent.map((state) => [state[PLACE_FIELD], state[MOTION_FIELD]])).toEqual([[{ kind: 'test', at: [1, 1], selected: [] }, null]])
		expect(own.getLocalState()?.[PLACE_FIELD]).toEqual({ kind: 'test', at: [1, 1], selected: [] })
	})

	test('nobody is sent a pointer that went off the view before they came', () => {
		const { sent, clock, source, publisher, move, comes } = publishing({ others: false })
		twoSeconds({ move, clock })
		source.pointer = null
		publisher.point(null)
		comes()
		clock.advance(packetMs)
		expect(motions(sent)).toEqual([])
		// (That it's off the view goes as ever, once.)
		expect(sent.map((state) => (state[PLACE_FIELD] as { at: unknown }).at)).toEqual([null])
	})

	test('once the last of them has gone, it stops again', () => {
		const { sent, clock, move, goes } = publishing()
		twoSeconds({ move, clock })
		goes()
		sent.length = 0
		twoSeconds({ move, clock })
		expect(sent).toEqual([])
	})

	test('a selection goes as ever, a pointer that moves meanwhile adds none', () => {
		const { sent, clock, source, publisher, move } = publishing({ others: false })
		move([1, 1])
		source.selected = ['a']
		publisher.changed()
		expect(sent).toHaveLength(1)
		twoSeconds({ move, clock })
		expect(sent).toHaveLength(1)
	})

	test('what is in hand sends nothing, however long, and whoever comes is sent it at once as it is then', () => {
		const { sent, clock, source, publisher, comes } = publishing({ others: false })
		publisher.changed()
		sent.length = 0
		for (const text of ['H', 'He', 'Hel']) {
			source.body = { text }
			publisher.stepped()
			clock.advance(packetMs)
		}
		clock.advance(60_000)
		expect(sent).toEqual([])
		comes()
		expect(drafts(sent)).toHaveLength(1)
		expect(drafts(sent)[0]).toMatchObject({ state: 'held', body: { text: 'Hel' } })
		// (Not what it was before they came.)
		expect(drafts(sent)[0]!.steps).toBeUndefined()
	})

	test('the last of them gone, what they were shown is taken out; one who comes back is sent it again', () => {
		const { sent, clock, source, publisher, comes, goes } = publishing()
		source.body = { text: 'x' }
		publisher.nudge()
		sent.length = 0
		goes()
		expect(drafts(sent)).toEqual([null])
		clock.advance(60_000)
		expect(sent).toHaveLength(1)
		comes()
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'x' } })
	})

	test('one who comes back is sent where the pointer rests, too', () => {
		const { sent, clock, move, comes, goes } = publishing()
		goes()
		twoSeconds({ move, clock })
		sent.length = 0
		comes()
		expect(motions(sent).at(-1)?.samples.map((sample) => sample.slice(1))).toEqual([[119, 238]])
	})

	test('somebody who comes back while a third was there all along is told again where it is and what is in hand, once; nobody new is', () => {
		const { own, theirs, sent, source, publisher, clock, comes, goes } = publishing()
		const third = awareness()
		third.setLocalStateField('user', { name: 'Cleo', color: '#6d4c41' })
		comes(third)
		source.selected = ['a']
		publisher.changed()
		goes()
		clock.advance(1000)
		sent.length = 0
		comes()
		expect(sent.map((state) => state[PLACE_FIELD])).toEqual([{ kind: 'test', at: null, selected: ['a'] }])
		theirs.setLocalStateField('user', { name: 'Basia', color: '#1e88e5' })
		comes()
		third.setLocalStateField('user', { name: 'Cleo', color: '#1e88e5' })
		comes(third)
		expect(sent).toHaveLength(1)
		expect(own.getStates().size).toBe(3)
	})

	test('a view opened while they were gone tells them, too, once they are back', () => {
		const { own, sent, publisher, clock, comes, goes } = publishing()
		goes()
		publisher.leave()
		const second = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', at: null, selected: ['b'] }), draft: () => null }, clock)
		second.changed()
		sent.length = 0
		comes()
		expect(sent.map((state) => state[PLACE_FIELD])).toEqual([{ kind: 'test', at: null, selected: ['b'] }])
		second.leave()
	})

	test('two devices whose line was down so long that each took the other for gone: once it is back, both see each other, and what is in hand', () => {
		const [one, two] = [awareness(), awareness()]
		const clock = handClock()
		const hand = { body: null as unknown }
		const publishers = [one, two].map((own, i) => presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', at: null, selected: [`${i}`] }), draft: () => (i ? null : hand.body) }, clock))
		const line = { up: true }
		for (const [from, to] of [[one, two], [two, one]]) from.on('update', (_: unknown, origin: unknown) => {
			if (line.up && origin !== 'remote') applyAwarenessUpdate(to, encodeAwarenessUpdate(from, [from.clientID]), 'remote')
		})
		for (const own of [one, two]) own.setLocalStateField('user', { name: 'x', color: '#000000' })
		for (const publisher of publishers) publisher.changed()
		const seen = (by: Awareness, of: Awareness) => by.getStates().get(of.clientID)
		expect(seen(one, two)).toBeDefined()
		line.up = false
		removeAwarenessStates(one, [two.clientID], 'timeout')
		removeAwarenessStates(two, [one.clientID], 'timeout')
		hand.body = { text: 'typed meanwhile' }
		publishers[0].stepped()
		clock.advance(1000)
		// (Only the one whose line was down says that it is there again, as sync does on opening the note.)
		line.up = true
		one.setLocalState(one.getLocalState())
		clock.advance(packetMs)
		expect(seen(one, two)).toMatchObject({ [PLACE_FIELD]: { selected: ['1'] } })
		expect(seen(two, one)).toMatchObject({ [DRAFT_FIELD]: { state: 'held', body: { text: 'typed meanwhile' } } })
	})

	test('its line was down, and the other, not heard from meanwhile, never missed it: shown again at once, not only as the other says it is there', () => {
		const { own, theirs, sent, clock, source, publisher, comes } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		clock.advance(packetMs)
		removeAwarenessStates(own, [theirs.clientID], 'timeout')
		clock.advance(1000)
		expect(drafts(sent).at(-1)).toBeNull()
		source.body = { text: 'ab' }
		publisher.nudge()
		sent.length = 0
		// (As sync does on opening the note again. The other says nothing: to it, nothing happened.)
		own.setLocalState(own.getLocalState())
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'ab' } })
		clock.advance(15_000)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'ab' } })
		comes()
		clock.advance(30_000)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'ab' } })
	})

	test('one who said they went is not taken to be there as the state is said again', () => {
		const { own, sent, clock, source, publisher, goes } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		goes()
		sent.length = 0
		own.setLocalState(own.getLocalState())
		clock.advance(1000)
		expect(drafts(sent)).toEqual([null])
	})

	test('one not heard from who really went: it stops again within a while, for good', () => {
		const { own, theirs, sent, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		removeAwarenessStates(own, [theirs.clientID], 'timeout')
		own.setLocalState(own.getLocalState())
		clock.advance(20_000)
		expect(drafts(sent).at(-1)).toBeNull()
		sent.length = 0
		for (let i = 0; i < 4; i++) {
			// (Renewed every 15 seconds.)
			own.setLocalState(own.getLocalState())
			clock.advance(15_000)
		}
		expect(drafts(sent)).toEqual([null, null, null, null])
	})

	test('a view opened beside one that writes: nothing of it goes as the state is said again', () => {
		const { own, sent, source, publisher, clock } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		const beside = presencePublisher(own, { kind: 'test', place: () => null, draft: () => ({ text: 'beside' }), waitsFor: () => 'unread' }, clock)
		sent.length = 0
		own.setLocalState(own.getLocalState())
		expect(drafts(sent)).toMatchObject([{ body: { text: 'a' } }])
		beside.leave()
		publisher.leave()
		sent.length = 0
		own.setLocalState(own.getLocalState())
		expect(sent).toHaveLength(1)
	})

	test('after it left the note, nobody who comes is sent anything', () => {
		const { sent, publisher, move, comes } = publishing({ others: false })
		move([1, 1])
		publisher.leave()
		sent.length = 0
		comes()
		expect(sent).toEqual([])
	})
})

describe('sending: what is in hand comes after the note’s own properties', () => {
	test.each([['unread', true], ['unread', false], ['unsent', true]] as const)('somebody comes while it waits (%s; somebody there already: %s): nothing in hand stands in what they are answered with', (wait, there) => {
		const { own, sent, clock, source, publisher, theirs } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		clock.advance(packetMs)
		// (Not heard from, and taken to be there: what is in hand goes on.)
		if (!there) {
			removeAwarenessStates(own, [theirs.clientID], 'timeout')
			own.setLocalState(own.getLocalState())
			clock.advance(packetMs)
		}
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ body: { text: 'a' } })
		source.waitsFor = wait
		/** What the answer to who came would have in it: given as `update` comes, after `change`. */
		let answer: unknown
		own.on('update', ({ added }: { added: number[] }) => added.length && (answer = own.getLocalState()![DRAFT_FIELD]))
		somebodyComes(own)
		expect(answer).toBeNull()
		sent.length = 0
		clock.advance(1000)
		expect(sent).toEqual([])
		source.waitsFor = null
		publisher.nudge()
		clock.advance(packetMs)
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ body: { text: 'a' } })
	})

	test.each(['unread', 'unsent'] as const)('the state said again while it waits (%s), before anything else asked: nothing in hand is in it', async (wait) => {
		const { own, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.nudge()
		clock.advance(packetMs)
		source.waitsFor = wait
		// (As sync says it on opening the note again: what stands in it goes out after the current task.)
		own.setLocalState(own.getLocalState())
		expect(own.getLocalState()![DRAFT_FIELD]).toBeNull()
		await Promise.resolve()
		expect(own.getLocalState()![DRAFT_FIELD]).toBeNull()
		source.waitsFor = null
		clock.advance(packetMs)
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ body: { text: 'a' } })
	})

	test('unsent: it doesn’t go, what they were sent of it is taken away, and it goes on by itself once they are there', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'a' } })
		sent.length = 0
		source.waitsFor = 'unsent'
		source.body = { text: 'ab' }
		publisher.stepped()
		clock.advance(packetMs)
		expect(drafts(sent)).toEqual([null])
		source.body = { text: 'abc' }
		publisher.stepped()
		clock.advance(3000)
		expect(sent).toHaveLength(1)
		source.waitsFor = null
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'abc' } })
		expect(JSON.stringify(sent)).not.toContain('"ab"')
	})

	test('unsent for a moment: what goes on is a draft of its own, which says that the one before was given up', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		const { seq } = drafts(sent).at(-1)!
		source.waitsFor = 'unsent'
		clock.advance(packetMs)
		source.waitsFor = null
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'a' }, last: { seq, givenUp: true } })
		expect(drafts(sent).at(-1)!.seq).not.toBe(seq)
	})

	test('unread for a moment: no packet goes, also none for the pointer, and what is in hand goes on under its number', () => {
		const { sent, clock, source, publisher, move } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		const { seq } = drafts(sent).at(-1)!
		clock.advance(packetMs)
		sent.length = 0
		source.waitsFor = 'unread'
		for (const text of ['ab', 'abc']) {
			source.body = { text }
			publisher.stepped()
			move([1, text.length])
			publisher.changed()
			clock.advance(packetMs)
		}
		expect(sent).toEqual([])
		source.waitsFor = null
		clock.advance(packetMs)
		expect(drafts(sent)).toMatchObject([{ seq, state: 'held', body: { text: 'abc' } }])
	})

	test('unread for longer: what they were sent is taken away with the first packet that goes, and it goes on once the file was read', () => {
		const { sent, clock, source, publisher, move } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		const { seq } = drafts(sent).at(-1)!
		clock.advance(packetMs)
		sent.length = 0
		source.waitsFor = 'unread'
		source.body = { text: 'ab' }
		publisher.stepped()
		for (let i = 0; i < 30; i++) {
			move([1, i])
			clock.advance(packetMs)
		}
		expect(sent.length).toBeGreaterThan(20)
		expect(drafts(sent).filter(Boolean)).toEqual([])
		source.body = { text: 'abc' }
		publisher.stepped()
		source.waitsFor = null
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'abc' } })
		expect(drafts(sent).at(-1)!.seq).not.toBe(seq)
		expect(JSON.stringify(sent)).not.toContain('"ab"')
	})

	test('unread now and then, each time for a moment: each is waited for afresh', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		for (let i = 0; i < 10; i++) {
			source.waitsFor = 'unread'
			clock.advance(packetMs)
			source.waitsFor = null
			source.body = { text: `a${i}` }
			publisher.stepped()
			clock.advance(packetMs)
		}
		expect(drafts(sent).every(Boolean)).toBe(true)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'a9' } })
	})

	test.each(['unread', 'unsent'] as const)('somebody comes back while it waits (%s): they are answered with nothing in hand, and what goes on says how the last ended', (wait) => {
		const { own, clock, source, publisher, sent, comes, goes } = publishing()
		somebodyComes(own)
		source.body = { text: 'a' }
		publisher.nudge()
		const { seq } = drafts(sent).at(-1)!
		goes()
		clock.advance(packetMs)
		source.waitsFor = wait
		let answer: unknown = 'none'
		own.on('update', ({ updated }: { updated: number[] }) => updated.some((id) => id !== own.clientID) && (answer = own.getLocalState()![DRAFT_FIELD]))
		comes()
		expect(answer).toBeNull()
		source.waitsFor = null
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'a' }, last: { seq, givenUp: true } })
	})

	test('somebody comes while it waits, right after the pointer went where nobody was known to be: nothing in hand is in the answer', () => {
		const { own, clock, source, publisher, theirs, move } = publishing()
		removeAwarenessStates(own, [theirs.clientID], 'timeout')
		own.setLocalState(own.getLocalState())
		clock.advance(30)
		source.body = { text: 'a' }
		publisher.nudge()
		// (The 18.5 s they are taken to be there run out between two packets.)
		clock.advance(18_460)
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ body: { text: 'a' } })
		source.waitsFor = 'unread'
		clock.advance(15)
		move([1, 1])
		let answer: unknown = 'none'
		own.on('update', ({ added }: { added: number[] }) => added.length && (answer = own.getLocalState()![DRAFT_FIELD]))
		somebodyComes(own)
		expect(answer).toBeNull()
	})

	for (const wait of ['unread', 'unsent'] as const) {
		test(`${wait}, and typed while nobody was there: who comes is sent nothing of it until then`, () => {
			for (const others of [false, true]) {
				const { sent, clock, source, publisher, comes, goes } = publishing({ others })
				source.body = { text: 'a' }
				publisher.stepped()
				goes()
				source.body = { text: 'ab' }
				publisher.stepped()
				source.waitsFor = wait
				source.body = { text: 'abc' }
				publisher.stepped()
				clock.advance(1000)
				sent.length = 0
				comes()
				clock.advance(3000)
				expect(drafts(sent).filter(Boolean)).toEqual([])
				source.waitsFor = null
				clock.advance(packetMs)
				expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'abc' } })
				expect(JSON.stringify(sent)).not.toContain('"ab"')
				publisher.leave()
			}
		})

		test(`${wait}, and entered just before somebody comes: they are sent nothing of it`, () => {
			const { sent, clock, source, publisher, comes } = publishing({ others: false })
			source.body = { text: 'a' }
			publisher.stepped()
			source.body = null
			publisher.drop({ text: 'ab' })
			source.waitsFor = wait
			comes()
			clock.advance(3000)
			expect(drafts(sent).filter(Boolean)).toEqual([])
		})

		test(`${wait}: not as it ended either`, () => {
			const { sent, clock, source, publisher } = publishing()
			source.body = { text: 'a' }
			publisher.stepped()
			source.waitsFor = wait
			source.body = null
			publisher.drop({ text: 'ab' })
			clock.advance(2000)
			expect(drafts(sent).at(-1)).toBeNull()
			expect(JSON.stringify(sent)).not.toContain('"ab"')
		})
	}

	test('it isn’t asked for while nobody else is there', () => {
		const own = awareness()
		let asked = 0
		const publisher = presencePublisher(own, { kind: 'test', place: () => null, draft: () => ({ n: 1 }), waitsFor: () => (asked++, null) }, handClock())
		publisher.nudge()
		expect(asked).toBe(0)
		somebodyComes(own)
		expect(asked).toBeGreaterThan(0)
	})
})

describe('sending: drafts', () => {
	test('left as it is, it rests: said again only now and then, until it changes (mutant: said once alone)', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'x' }
		publisher.nudge()
		clock.advance(restAfterMs + packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', rests: true, body: { text: 'x' } })
		const sends = sent.length
		const said = drafts(sent).at(-1)!
		clock.advance(60_000)
		expect(sent.length - sends).toBeGreaterThanOrEqual(11)
		expect(sent.length - sends).toBeLessThanOrEqual(60_000 / restBeatMs)
		expect(drafts(sent).at(-1)).toMatchObject({ seq: said.seq, t: said.t, rests: true })
		expect(drafts(sent).at(-1)!.at).toBeGreaterThan(said.at)
		source.body = { text: 'xy' }
		publisher.stepped()
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ body: { text: 'xy' } })
		expect(drafts(sent).at(-1)!.rests).toBeUndefined()
	})

	test('its window left, it rests at once; back in it, it goes on', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'x' }
		publisher.nudge()
		source.away = true
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)!.rests).toBe(true)
		const sends = sent.length
		clock.advance(3000)
		expect(sent).toHaveLength(sends)
		source.away = false
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)!.rests).toBeUndefined()
	})

	test('of a view that says nothing of its window, one never rests: released versions show it, and hide what they don’t hear of for 1.5 s', () => {
		const { own, clock } = publishing()
		const sent: Draft[] = []
		own.on('update', () => sent.push(own.getLocalState()?.[DRAFT_FIELD] as Draft))
		const publisher = presencePublisher(own, { kind: 'test', place: () => null, draft: () => ({ text: 'x' }) }, clock)
		publisher.nudge()
		clock.advance(20_000)
		const held = sent.filter(Boolean)
		expect(held.filter((draft) => draft.rests)).toEqual([])
		expect(Math.max(...held.slice(1).map((draft, i) => draft.at - held[i].at))).toBeLessThan(1500)
		expect(held.at(-1)!.at - held[0].at).toBeGreaterThan(18_000)
	})

	test('a draft goes at once when it comes into hand, its changes with the packets', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'H' }
		publisher.nudge()
		expect(drafts(sent)).toHaveLength(1)
		expect(drafts(sent)[0]).toMatchObject({ kind: 'test', state: 'held', body: { text: 'H' } })
		source.body = { text: 'He' }
		clock.advance(10)
		source.body = { text: 'Hel' }
		expect(sent).toHaveLength(1)
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: { text: 'Hel' } })
		expect(drafts(sent).at(-1)!.seq).toBe(drafts(sent)[0]!.seq)
	})

	test('a draft held and unchanged is sent again every heartbeat, its `at` moving on', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'x' }
		publisher.nudge()
		clock.advance(heartbeatMs * 4 + 10)
		const held = drafts(sent)
		expect(held.length).toBeGreaterThanOrEqual(4)
		expect(held.length).toBeLessThanOrEqual(6)
		for (let i = 1; i < held.length; i++) expect(held[i]!.at).toBeGreaterThan(held[i - 1]!.at)
		// (Its content's time doesn't move: nothing changed.)
		expect(new Set(held.map((d) => d!.t)).size).toBe(1)
	})

	test('dropped: goes at once, then is taken out of the state', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { at: 1 }
		publisher.nudge()
		clock.advance(40)
		source.body = null
		publisher.drop({ at: 2 })
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'dropped', body: { at: 2 } })
		clock.advance(dropClearMs + packetMs)
		expect(drafts(sent).at(-1)).toBeNull()
		const sends = sent.length
		clock.advance(5000)
		expect(sent).toHaveLength(sends)
	})

	test('a new gesture straight after a drop is a new draft at once', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { stroke: 1 }
		publisher.nudge()
		source.body = null
		publisher.drop({ stroke: 1 })
		clock.advance(30)
		source.body = { stroke: 2 }
		publisher.nudge()
		const last = drafts(sent).at(-1)!
		expect(last).toMatchObject({ state: 'held', body: { stroke: 2 } })
		expect(last.seq).toBe(drafts(sent)[0]!.seq + 1)
	})

	test('given up: the motion that went with it goes no more, only where the pointer is, in a run of its own', () => {
		const { sent, source, clock, publisher, move } = publishing()
		source.body = { x: 1 }
		move([10, 10])
		publisher.nudge()
		clock.advance(packetMs * 2)
		move([20, 20])
		clock.advance(20)
		move([30, 30])
		source.body = null
		const before = sent.length
		publisher.cancel()
		clock.advance(packetMs * 2)
		move([40, 40])
		clock.advance(packetMs * 2)
		const after = sent.slice(before)
		expect(after[0][DRAFT_FIELD]).toBeNull()
		expect(motions(after)[0].samples.map((s) => s[1])).toEqual([30])
		expect(motions(after)[0].seq).toBeGreaterThan(motions(sent.slice(0, before)).at(-1)!.seq)
		expect(motions(after).at(-1)!.samples.at(-1)![1]).toBe(40)
	})

	/** The pointer's way as it went with nothing in hand beside it: how far across each sample was. */
	const alone = (sent: Record<string, unknown>[]) => motions(sent.filter((s) => !s[DRAFT_FIELD])).flatMap((m) => m.samples.map((s) => s[1]))
	const endings: [string, (of: ReturnType<typeof publishing>) => void][] = [
		['gone by itself', ({ source }) => void (source.body = null)],
		['given up', ({ source, publisher }) => ((source.body = null), publisher.cancel())],
		['put down', ({ source, publisher }) => ((source.body = null), publisher.drop({ x: 2 }))],
		['put down while it waits', ({ source, publisher }) => ((source.waitsFor = 'unread'), (source.body = null), publisher.drop({ x: 2 }))],
		['nobody there any more', ({ source, goes }) => (goes(), void (source.body = null))],
		['waiting for the note’s properties', ({ source }) => void (source.waitsFor = 'unsent')],
		['waiting for the file to be read, for long', ({ source }) => void (source.waitsFor = 'unread')],
		['gone by itself as it waits', ({ source }) => ((source.waitsFor = 'unsent'), void (source.body = null))],
		['gone by itself as somebody comes', ({ own, source }) => ((source.waitsFor = 'unsent'), (source.body = null), somebodyComes(own))],
		['gone by itself as the state is said again', ({ own, source }) => ((source.waitsFor = 'unsent'), (source.body = null), own.setLocalState(own.getLocalState()))]
	]
	test.each(endings)('its motion goes with it alone, however it ends (%s)', (_, end) => {
		const of = publishing()
		const { sent, source, clock, publisher, move, comes } = of
		source.body = { x: 1 }
		publisher.nudge()
		for (const x of [10, 11, 12, 13, 14]) {
			move([x, 1])
			clock.advance(30)
		}
		end(of)
		clock.advance(1000)
		comes()
		source.body = null
		source.waitsFor = null
		clock.advance(1000)
		for (const x of [40, 41]) {
			move([x, 1])
			clock.advance(30)
		}
		clock.advance(packetMs)
		// (Where it was as that ended is where the pointer is.)
		expect(alone(sent).filter((x) => x < 14)).toEqual([])
		expect(alone(sent)).toContain(41)
		publisher.leave()
	})

	// (All of it while the file is read again after the first was put down, so no packet goes meanwhile.)
	test.each(['given up', 'put down', 'gone by itself'] as const)('begun and ended right after another was put down: its motion goes with it alone, too (%s)', (how) => {
		const { sent, source, clock, publisher, move } = publishing()
		source.body = { x: 1 }
		move([1, 1])
		publisher.nudge()
		clock.advance(packetMs)
		source.body = null
		publisher.drop({ x: 1 })
		source.waitsFor = 'unread'
		source.body = { x: 2 }
		publisher.nudge()
		for (const x of [10, 11, 12, 13]) {
			move([x, 1])
			clock.advance(20)
		}
		source.body = null
		if (how === 'given up') publisher.cancel()
		if (how === 'put down') publisher.drop({ x: 2 })
		clock.advance(20)
		source.waitsFor = null
		clock.advance(1000)
		move([40, 1])
		clock.advance(packetMs * 2)
		expect(alone(sent).filter((x) => x > 1 && x < 13)).toEqual([])
		expect(alone(sent)).toContain(40)
		publisher.leave()
	})

	const between = ['with nothing before it', 'after the pointer', 'after another was put down'] as const
	const quick = (['given up', 'put down', 'gone by itself'] as const).flatMap((how) => (['unsent', 'unread', null] as const).flatMap((wait) => between.map((before) => [how, wait, before] as const)))
	test.each(quick)('begun and ended between two packets: its motion goes with it alone (%s, waiting for %s, %s)', (how, wait, before) => {
		const { sent, source, clock, publisher, move } = publishing()
		if (before === 'after another was put down') {
			source.body = { x: 1 }
			publisher.nudge()
			clock.advance(packetMs)
			source.body = null
			publisher.drop({ x: 1 })
			clock.advance(packetMs + 10)
		}
		source.waitsFor = wait
		if (before !== 'with nothing before it') {
			for (const x of [1, 2, 3, 4]) {
				move([x, 1])
				clock.advance(30)
			}
		}
		// (Pressed, there is nothing in hand yet: a stroke of one point.)
		publisher.nudge()
		for (const x of [10, 11, 12]) {
			source.body = { x }
			move([x, 1])
			clock.advance(16)
		}
		source.body = null
		if (how === 'given up') publisher.cancel()
		else if (how === 'put down') publisher.drop({ x: 12 })
		clock.advance(1000)
		for (const x of [40, 41]) {
			move([x, 1])
			clock.advance(packetMs)
		}
		expect(alone(sent).filter((x) => x === 10 || x === 11)).toEqual([])
		expect(alone(sent)).toContain(41)
		publisher.leave()
	})

	test('something in hand that has nothing to show goes as a draft without a body, its motion with it; held back, neither goes', () => {
		const { sent, source, clock, publisher, move, theirs } = publishing()
		move([1, 1])
		clock.advance(packetMs)
		source.holds = true
		for (const x of [10, 11, 12, 13, 14, 15, 16, 17]) {
			move([x, 1])
			clock.advance(30)
		}
		const held = sent.filter((s) => s[DRAFT_FIELD])
		expect(new Set(drafts(held).map((d) => d!.seq)).size).toBe(1)
		expect(drafts(held).every((d) => d!.state === 'held' && d!.body === null)).toBe(true)
		expect(motions(held).flatMap((m) => m.samples.map((s) => s[1]))).toContain(15)
		// (Whoever receives it takes it for a draft like any other.)
		expect(peerOf(theirs.clientID, held[0]).draft).toMatchObject({ state: 'held', body: null })
		source.waitsFor = 'unsent'
		const before = sent.length
		for (const x of [20, 21, 22]) {
			move([x, 1])
			clock.advance(packetMs)
		}
		expect(motions(sent.slice(before))).toEqual([])
		source.holds = false
		source.waitsFor = null
		clock.advance(packetMs)
		move([40, 1])
		clock.advance(packetMs)
		expect(alone(sent).filter((x) => x >= 10 && x < 40)).toEqual([])
		expect(alone(sent)).toContain(40)
		publisher.leave()
	})

	test('something in hand that has nothing to show makes no packet by itself: not as it begins, while it lasts or as it ends', () => {
		const { sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(1000)
		const before = sent.length
		source.holds = true
		publisher.nudge()
		clock.advance(5000)
		source.holds = false
		clock.advance(1000)
		expect(sent.length).toBe(before)
		// (What comes to be shown goes at once all the same.)
		source.holds = true
		publisher.nudge()
		clock.advance(8)
		source.body = { x: 1 }
		publisher.nudge()
		expect(drafts(sent.slice(before)).map((d) => d!.body)).toEqual([{ x: 1 }])
		publisher.leave()
	})

	test.each(['held', 'put down'] as const)('what comes to be shown after there was nothing to show is a draft of its own (%s), and says how the one shown before ended', (how) => {
		const { sent, source, clock, publisher, move } = publishing()
		source.body = { x: 0 }
		publisher.nudge()
		source.body = null
		publisher.drop({ x: 0 })
		const first = drafts(sent).at(-1)!
		source.holds = true
		for (const x of [10, 11, 12]) {
			move([x, 1])
			clock.advance(packetMs)
		}
		const bare = drafts(sent).at(-1)!
		expect(bare).toMatchObject({ state: 'held', body: null })
		if (how === 'held') {
			source.body = { x: 1 }
			publisher.nudge()
		} else {
			source.holds = false
			publisher.drop({ x: 1 })
		}
		const shown = drafts(sent).at(-1)!
		expect(shown).toMatchObject({ state: how === 'held' ? 'held' : 'dropped', body: { x: 1 }, last: { seq: first.seq } })
		expect(new Set([first.seq, bare.seq, shown.seq]).size).toBe(3)
		publisher.leave()
	})

	test('something with nothing to show, taken up and given up: the next one still says how the one shown before ended', () => {
		const { sent, source, publisher } = publishing()
		source.body = { x: 0 }
		publisher.nudge()
		source.body = null
		publisher.drop({ x: 0 })
		const first = drafts(sent).at(-1)!
		source.holds = true
		publisher.nudge()
		source.holds = false
		publisher.cancel()
		source.body = { x: 1 }
		publisher.nudge()
		expect(drafts(sent).at(-1)).toMatchObject({ body: { x: 1 }, last: { seq: first.seq } })
		publisher.leave()
	})

	test('something with nothing to show taken up as the pointer moves: its packet comes no sooner', () => {
		const { sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(30)
		move([2, 1])
		source.holds = true
		publisher.nudge()
		expect(sent).toHaveLength(1)
		clock.advance(packetMs)
		expect(sent).toHaveLength(2)
		publisher.leave()
	})

	test('what comes to be shown as the pointer moves goes with that at once, however short a time after the press', () => {
		const { sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(1000)
		const before = sent.length
		source.holds = true
		publisher.nudge()
		clock.advance(7)
		source.body = { x: 2 }
		move([2, 1])
		expect(drafts(sent.slice(before)).map((d) => d?.body)).toEqual([{ x: 2 }])
		// (And from there in the packets' rhythm.)
		for (const x of [3, 4, 5, 6]) {
			clock.advance(20)
			source.body = { x }
			move([x, 1])
		}
		expect(sent.length).toBe(before + 1)
		publisher.leave()
	})

	test('in another pane of the note, pressed without the pointer having been there: what is shown first goes at once too', () => {
		const { own, sent, clock, publisher, move } = publishing()
		const beside = { body: null as unknown, holds: false, at: null as number[] | null }
		const second = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', at: beside.at, selected: [] }), draft: () => beside.body, holds: () => beside.holds }, clock)
		move([1, 1])
		clock.advance(1000)
		beside.holds = true
		second.nudge()
		second.focus()
		clock.advance(8)
		beside.body = { x: 2 }
		beside.at = [2, 1]
		second.point([2, 1])
		expect(drafts(sent).at(-1)?.body).toEqual({ x: 2 })
		publisher.leave()
		second.leave()
	})

	test('pressed while the file is read for a moment: what is shown first goes at once after it', () => {
		const { sent, source, clock, publisher, move } = publishing({ stillPlace: true })
		move([1, 1])
		clock.advance(1000)
		source.waitsFor = 'unread'
		source.holds = true
		publisher.nudge()
		clock.advance(5)
		source.waitsFor = null
		source.body = { x: 2 }
		move([2, 1])
		expect(drafts(sent).at(-1)?.body).toEqual({ x: 2 })
		publisher.leave()
	})

	test('pressed while the pointer moves: its way goes in the packets’ rhythm, with nothing to show, with something, and while that waits', () => {
		const { sent, source, clock, publisher, move } = publishing()
		const moves = (ms: number, body?: (x: number) => unknown) => {
			const before = sent.length
			for (let x = 0; x < ms / 16; x++) {
				if (body) source.body = body(x)
				move([x, 1])
				clock.advance(16)
			}
			return sent.length - before
		}
		moves(240)
		source.holds = true
		publisher.nudge()
		expect(moves(480)).toBeLessThanOrEqual(5)
		expect(moves(480, (x) => ({ x }))).toBeLessThanOrEqual(5)
		source.waitsFor = 'unsent'
		publisher.changed()
		expect(moves(960)).toBeLessThanOrEqual(11)
		publisher.leave()
	})

	test('something put down, and a still press after it: what was put down goes out of the state as ever', () => {
		const { own, sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(1000)
		source.body = { x: 1 }
		publisher.nudge()
		source.body = null
		publisher.drop({ x: 1 })
		source.holds = true
		publisher.nudge()
		clock.advance(dropClearMs - packetMs)
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ state: 'dropped' })
		clock.advance(2 * packetMs)
		expect(own.getLocalState()![DRAFT_FIELD]).toMatchObject({ state: 'held', body: null })
		const before = sent.length
		clock.advance(2000)
		expect(sent.length).toBe(before)
		publisher.leave()
	})

	test('seen in hand before its packet, then shown and put down: the pointer’s way after it goes whole', () => {
		const { sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(20)
		source.holds = true
		move([2, 1])
		source.body = { x: 2 }
		publisher.nudge()
		source.holds = false
		source.body = null
		publisher.drop({ x: 2 })
		const before = sent.length
		for (let x = 10; x < 40; x++) {
			move([x, 1])
			clock.advance(20)
		}
		clock.advance(packetMs)
		const after = motions(sent.slice(before))
		expect([...new Set(after.flatMap((m) => m.samples.map((s) => s[1]!)))].filter((x) => x >= 10)).toEqual(Array.from({ length: 30 }, (_, i) => i + 10))
		publisher.leave()
	})

	test.each([
		['nothing to show', null],
		['something to show', { x: 1 }]
	])('held still while everybody goes, and somebody comes: where the pointer rests with it isn’t said without it (%s)', (_, body) => {
		const { own, sent, source, clock, publisher, move, comes, goes } = publishing({ stillPlace: true })
		move([1, 1])
		clock.advance(1000)
		source.holds = true
		source.body = body
		publisher.nudge()
		for (const x of [50, 60, 70]) {
			move([x, 1])
			clock.advance(packetMs)
		}
		const before = sent.length
		const isBare = () => own.getLocalState()?.[DRAFT_FIELD] == null
		const at = () => (own.getLocalState()?.[PLACE_FIELD] as { at: number[] | null }).at
		goes()
		clock.advance(3000)
		comes()
		clock.advance(packetMs)
		for (const s of sent.slice(before)) if (!s[DRAFT_FIELD]) expect([(s[PLACE_FIELD] as { at: number[] | null }).at, s[MOTION_FIELD]]).toEqual([null, null])
		expect(isBare() && at() !== null).toBe(false)
		source.holds = false
		source.body = null
		publisher.cancel()
		move([80, 1])
		clock.advance(packetMs)
		expect(at()).toEqual([80, 1])
		publisher.leave()
	})

	test('a still press right after something was put down makes no packet', () => {
		const { sent, source, clock, publisher, move } = publishing()
		move([1, 1])
		clock.advance(1000)
		source.body = { x: 1 }
		publisher.nudge()
		source.body = null
		publisher.drop({ x: 1 })
		const before = sent.length
		source.holds = true
		publisher.nudge()
		clock.advance(packetMs)
		expect(sent.length).toBe(before)
		publisher.leave()
	})

	test('what is shown and then has nothing to show any more goes from the others’ screens', () => {
		const { sent, source, clock, publisher } = publishing()
		source.holds = true
		source.body = { x: 1 }
		publisher.nudge()
		source.body = null
		clock.advance(packetMs)
		expect(drafts(sent).at(-1)).toMatchObject({ state: 'held', body: null })
		publisher.leave()
	})

	test.each(['given up', 'put down'] as const)('ended while nobody else is there: nothing is sent (%s)', (how) => {
		const { sent, source, clock, publisher, move, comes } = publishing({ others: false })
		for (const x of [10, 20, 30]) {
			source.body = { x }
			publisher.nudge()
			move([x, 1])
			move([x + 1, 1])
			clock.advance(30)
			source.body = null
			if (how === 'given up') publisher.cancel()
			else publisher.drop({ x })
			clock.advance(1000)
		}
		expect(sent).toEqual([])
		// (Who comes is sent where the pointer is, and it goes on.)
		comes()
		move([40, 1])
		clock.advance(packetMs)
		expect(alone(sent).filter((x) => x < 31)).toEqual([])
		expect(alone(sent)).toContain(40)
		publisher.leave()
	})

	test.each(['given up', 'put down', 'gone by itself'] as const)('everybody goes while the file is read, and the pointer goes on: what waited of it with something in hand never goes (%s)', (how) => {
		const { sent, source, clock, publisher, move, goes } = publishing()
		source.body = { x: 1 }
		publisher.nudge()
		source.waitsFor = 'unread'
		clock.advance(10)
		move([2, 1])
		// (Two so close that the second waits as the latest.)
		clock.advance(1)
		move([2.5, 1])
		clock.advance(50)
		goes()
		move([3, 1])
		clock.advance(50)
		source.body = null
		if (how === 'given up') publisher.cancel()
		else if (how === 'put down') publisher.drop({ x: 3 })
		source.waitsFor = null
		publisher.changed()
		clock.advance(1000)
		expect(sent.at(-1)).toMatchObject({ [PLACE_FIELD]: { at: [3, 1] }, [DRAFT_FIELD]: null })
		expect(alone(sent)).toEqual([])
		publisher.leave()
	})

	test('those not heard from are no longer taken to be there, and the pointer goes on: what waited of it with something in hand never goes', () => {
		const { own, theirs, sent, source, clock, publisher, move } = publishing()
		removeAwarenessStates(own, [theirs.clientID], 'timeout')
		own.setLocalState(own.getLocalState())
		// (18.5 seconds after it was said again.)
		clock.advance(18_450)
		source.body = { x: 1 }
		publisher.nudge()
		clock.advance(10)
		move([2, 1])
		const before = sent.length
		clock.advance(45)
		move([3, 1])
		source.body = null
		publisher.cancel()
		clock.advance(1000)
		expect(sent.length).toBeGreaterThan(before)
		expect(alone(sent)).toEqual([])
		publisher.leave()
	})

	test('while it is withheld the pointer rests, and a run of its own begins after; with nothing in hand it goes on all the while', () => {
		const { sent, source, clock, publisher, move } = publishing()
		const across = (...way: number[]) => {
			for (const x of way) {
				move([x, 1])
				clock.advance(packetMs)
			}
		}
		source.waitsFor = 'unsent'
		across(1, 2)
		expect(alone(sent)).toContain(2)
		source.body = { x: 1 }
		publisher.nudge()
		const before = sent.length
		const run = motions(sent).at(-1)!.seq
		across(10, 11, 12)
		expect(motions(sent.slice(before))).toEqual([])
		source.waitsFor = null
		across(20)
		expect(sent.at(-1)![DRAFT_FIELD]).toMatchObject({ state: 'held' })
		expect(motions(sent).at(-1)!.seq).toBeGreaterThan(run)
		expect(motions(sent).at(-1)!.samples.map((s) => s[1])).toEqual([20])
		// Withheld again, and given up by then: of its way nothing goes after either.
		source.waitsFor = 'unsent'
		across(30)
		move([31, 1])
		source.body = null
		source.waitsFor = null
		publisher.cancel()
		across(40, 41)
		expect(alone(sent).filter((x) => x >= 10 && x < 31)).toEqual([])
		expect(alone(sent)).toContain(41)
	})

	test('a place that says less while it waits is said whole by itself, once it doesn’t', () => {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		let wait: PropertiesWait = 'unsent'
		const publisher = presencePublisher(own, { kind: 'test', place: (waits) => ({ kind: 'test', selected: waits ? [] : ['a'] }), draft: () => null, waitsFor: () => wait }, clock)
		const selected = () => (own.getLocalState()![PLACE_FIELD] as { selected: string[] }).selected
		publisher.changed()
		clock.advance(1000)
		expect(selected()).toEqual([])
		wait = null
		clock.advance(packetMs)
		expect(selected()).toEqual(['a'])
		publisher.leave()
	})

	test('cancelled: cleared at once', () => {
		const { sent, source, publisher } = publishing()
		source.body = { x: 1 }
		publisher.nudge()
		source.body = null
		publisher.cancel()
		expect(drafts(sent).at(-1)).toBeNull()
	})

	test('leaving takes the place, motion and draft away in one update, keeping the rest of the state', () => {
		const { own, sent, source, publisher, move } = publishing()
		move([1, 1])
		source.body = { x: 1 }
		publisher.nudge()
		const before = sent.length
		publisher.leave()
		expect(sent).toHaveLength(before + 1)
		expect(own.getLocalState()).toMatchObject({ [PLACE_FIELD]: null, [MOTION_FIELD]: null, [DRAFT_FIELD]: null, user: { name: 'Arthur' } })
	})
})

describe('checking what arrives', () => {
	test('a draft must have a kind, a number, times, a state and a body', () => {
		const good = { kind: 'drawing', seq: 1, t: 5, at: 6, state: 'held', body: { g: 'x' } }
		expect(draftOf(good)).toEqual(good as Draft)
		for (const bad of [null, 'x', [], { ...good, kind: '' }, { ...good, seq: 'a' }, { ...good, t: Infinity }, { ...good, state: 'gone' }, { ...good, body: undefined }, { ...good, kind: 'k'.repeat(40) }])
			expect(draftOf(bad)).toBeNull()
	})

	test('motion keeps only samples of finite numbers, in time order, each time once, the latest at most', () => {
		const m = motionOf({ seq: 1, at: 10, samples: [[3, 1, 1], [1, 0, 0], ['x', 1], [2, NaN, 1], [1, 9, 9], [4], [5, ...Array(9).fill(0)]] })
		expect(m!.samples).toEqual([
			[1, 9, 9],
			[3, 1, 1]
		])
		const many = motionOf({ seq: 1, at: 10, samples: Array.from({ length: 100 }, (_, i) => [i, i, i]) })
		expect(many!.samples).toHaveLength(maxSamples)
		expect(many!.samples[0][0]).toBe(100 - maxSamples)
		expect(motionOf({ seq: 1, samples: [] })).toBeNull()
	})

	test('a peer carries its draft and motion only when they check out (an older client sends neither)', () => {
		const own = awareness()
		const other = awareness()
		other.setLocalState({ user: { name: 'Basia', color: '#ff0000' }, [PLACE_FIELD]: { kind: 'drawing' }, [DRAFT_FIELD]: { broken: true } })
		applyAwarenessUpdate(own, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		const [peer] = peersOf(own)
		expect(peer).toEqual({ id: other.clientID, name: 'Basia', color: '#ff0000', place: { kind: 'drawing' } } as never)
	})
})

/** A draft snapshot for a timeline. */
const snapshot = (seq: number, t: number, at: number, state: Draft['state'] = 'held', body: unknown = { t }): Draft => ({ kind: 'test', seq, t, at, state, body })

describe('playing back: the pointer', () => {
	test('interpolated between samples, `playoutMs` behind the sender as mapped onto this clock', () => {
		const tl = new PeerTimeline()
		// Their clock is 10,000 ms ahead of this one; the trip takes 30 ms.
		tl.take(30, { motion: { seq: 1, at: 10_000, samples: [[9_900, 0, 0], [9_950, 50, 100], [10_000, 100, 200]] } })
		// At 30 here it's 10,000 there (less the trip): the moment shown is 9,850, before the first sample.
		expect(tl.pointAt(30)).toEqual([0, 0])
		// 9,925: halfway between the first two.
		expect(tl.pointAt(30 + 75)).toEqual([25, 50])
		// Past the last: held there, never guessed beyond.
		expect(tl.pointAt(30 + playoutMs + 500)).toEqual([100, 200])
	})

	test('an uneven network moves nothing: the quickest trip sets the map', () => {
		const tl = new PeerTimeline()
		tl.take(30, { motion: { seq: 1, at: 100, samples: [[100, 0]] } })
		// This packet took 90 ms instead of 30: the map stays as the quickest says (their 100 is this side's 30).
		tl.take(290, { motion: { seq: 1, at: 200, samples: [[150, 50], [200, 100]] } })
		// Their 125, shown `playoutMs` later: halfway between the first two samples.
		expect(tl.pointAt(30 + 25 + playoutMs)).toEqual([25])
	})

	test('a new run of motion, or a long rest, jumps rather than sliding across the gap', () => {
		const tl = new PeerTimeline()
		tl.take(0, { motion: { seq: 1, at: 0, samples: [[0, 0]] } })
		tl.take(1000, { motion: { seq: 2, at: 1000, samples: [[1000, 100]] } })
		expect(tl.pointAt(500 + playoutMs)).toEqual([0])
		expect(tl.pointAt(1000 + playoutMs)).toEqual([100])
		const rest = new PeerTimeline()
		rest.take(0, { motion: { seq: 1, at: 0, samples: [[0, 0], [700, 70]] } })
		expect(rest.pointAt(350 + playoutMs)).toEqual([0])
	})

	test('values past the shorter sample come from whichever has them', () => {
		expect(lerpValues([0, 0], [10, 10, 4, 6], 0.5)).toEqual([5, 5, 4, 6])
		expect(lerpValues([0, 0, 4, 6], [10, 10], 0.5)).toEqual([5, 5, 4, 6])
	})

	test('busy while there are samples still to play, then still', () => {
		const tl = new PeerTimeline()
		tl.take(0, { motion: { seq: 1, at: 100, samples: [[0, 0], [100, 1]] } })
		expect(tl.busy(0)).toBe(true)
		expect(tl.busy(playoutMs + 1)).toBe(false)
	})
})

/** A hand that moves by 1 a ms, played back frame by frame: how far behind it is shown, less the trip. `late` says what a packet takes longer. */
function playedBack(every: number, late: (packet: number) => number) {
	const trip = 50
	const tl = new PeerTimeline()
	const packets: { at: number; motion: Motion }[] = []
	for (let k = 1, last = 0; k * every < 9000; k++) {
		const t = k * every
		packets.push({ at: (last = Math.max(last, t + trip + late(k))), motion: { seq: 1, at: t, samples: [0.75, 0.5, 0.25, 0].map((back) => [t - back * every, t - back * every]) } })
	}
	const behind: { now: number; by: number }[] = []
	let shown = -1
	for (let now = 200; now < 8900; now += 1000 / 60) {
		while (packets[0]?.at <= now) {
			const { at, motion } = packets.shift()!
			tl.take(at, { motion })
		}
		const [x] = tl.pointAt(now) ?? [0]
		expect(x).toBeGreaterThanOrEqual(shown)
		shown = x
		behind.push({ now, by: now - trip - x })
	}
	return behind
}

describe('playing back: as close as the line allows', () => {
	test('an even line: soon hardly more than a packet behind, with no jump on the way there', () => {
		for (const every of [packetMs, 60]) {
			const behind = playedBack(every, () => 0)
			for (const { now, by } of behind) if (now > 2000) expect(Math.abs(by - every - 10)).toBeLessThan(2)
			for (const [i, { by }] of behind.entries()) if (i && behind[i - 1].now > 250) expect(behind[i - 1].by - by).toBeLessThan(4)
		}
	})

	test('packets that come late now and then: far enough behind that it goes on, and close again once they don’t', () => {
		const behind = playedBack(60, (k) => (k % 10 === 0 && k < 60 ? 50 : 0))
		const [late, even] = [behind.filter(({ now }) => now > 1500 && now < 4000), behind.filter(({ now }) => now > 7000)]
		for (const { by } of late) expect(Math.abs(by - 60 - 60)).toBeLessThan(2)
		for (const { by } of even) expect(by).toBeLessThan(60 + 12)
	})

	test('their clock stood for twenty seconds, as their computer slept: smooth again soon after', () => {
		const tl = new PeerTimeline()
		const shown: number[] = []
		const every = 60
		for (let t = every, now = 0; t < 14_000; t += every) {
			const slept = t < 5000 ? 0 : 20_000
			for (; now < t + slept + 50; now += 10) {
				const at = tl.pointAt(now)
				if (now > 5000 + 20_000 + 4000) shown.push(at![0])
			}
			tl.take(now, { motion: { seq: 1, at: t, samples: [0.75, 0.5, 0.25, 0].map((back) => [t - back * every, t - back * every]) } })
		}
		expect(shown.length).toBeGreaterThan(400)
		for (const [i, x] of shown.entries()) if (i) expect(Math.abs(x - shown[i - 1] - 10)).toBeLessThan(3)
	})

	test('a bad line: as far behind as it ever was, no further', () => {
		const by = playedBack(packetMs, (k) => (k % 7 === 0 ? 180 : 0)).filter(({ now }) => now > 1500).map(({ by }) => by).sort((a, b) => a - b)
		expect(by[by.length >> 1]).toBeLessThanOrEqual(playoutMs + 1)
	})
})

describe('playing back: drafts', () => {
	test('a held draft is shown in step with the pointer, tweened between its snapshots', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		tl.take(100, { draft: snapshot(1, 100, 100) })
		expect(tl.draftsAt(100)[0].draft).toBeNull()
		const [mid] = tl.draftsAt(50 + playoutMs)
		expect(mid.draft!.t).toBe(0)
		expect(mid.next!.t).toBe(100)
		expect(mid.f).toBeCloseTo(0.5)
		expect(tl.draftsAt(200 + playoutMs)[0]).toMatchObject({ draft: { t: 100 }, next: null, lingering: false })
	})

	test('a held draft not heard of in `draftTimeoutMs` is hidden (its sender went away); heartbeats keep it', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		for (let at = heartbeatMs; at <= 3000; at += heartbeatMs) tl.take(at, { draft: snapshot(1, 0, at) })
		expect(tl.draftsAt(3000 + draftTimeoutMs - 10)).toHaveLength(1)
		expect(tl.quietUntil(3000)).toBe(3000 + draftTimeoutMs)
		expect(tl.draftsAt(3000 + draftTimeoutMs + 10)).toHaveLength(0)
		// Timed out: nothing more to wait for (no timer spins on it).
		expect(tl.quietUntil(3000 + draftTimeoutMs + 10)).toBeNull()
	})

	test('given up (the field cleared): gone at once', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		tl.take(50, {})
		expect(tl.draftsAt(50 + playoutMs)).toHaveLength(0)
	})

	test('dropped: kept, lingering, until its change is seen (`settle`), however the field changes after', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		tl.take(100, { draft: snapshot(1, 100, 100, 'dropped') })
		tl.take(400, {})
		const [frame] = tl.draftsAt(400 + playoutMs)
		expect(frame).toMatchObject({ seq: 1, lingering: true, draft: { state: 'dropped' }, newest: { state: 'dropped' } })
		tl.settle(1)
		expect(tl.draftsAt(500)).toHaveLength(0)
		// Re-sent by its sender before it cleared it: not taken in again.
		tl.take(600, { draft: snapshot(1, 100, 600, 'dropped') })
		expect(tl.draftsAt(600)).toHaveLength(0)
	})

	test('dropped and never settled: gone after `dropLingerMs`', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0, 'dropped') })
		expect(tl.draftsAt(dropLingerMs - 10)).toHaveLength(1)
		expect(tl.draftsAt(dropLingerMs + 10)).toHaveLength(0)
	})

	test('a view that waits longer for the change keeps it that long, played back too', () => {
		const tl = new PeerTimeline(10_000)
		tl.take(0, { draft: snapshot(1, 0, 0, 'dropped') })
		expect(tl.draftsAt(9990)).toHaveLength(1)
		expect(tl.draftsAt(10_010)).toHaveLength(0)

		const theirs = awareness()
		theirs.setLocalStateField('draft', { v: 1, seq: 1, at: 0, t: 0, kind: 'drawing', state: 'dropped', body: { x: 1 } })
		const ours = awareness()
		applyAwarenessUpdate(ours, encodeAwarenessUpdate(theirs, [theirs.clientID]), null)
		let now = 0
		const shown = (lingerMs?: number) => {
			now = 0
			let drafts = 0
			const playback = new PeerPlayback(ours, (frames) => (drafts = frames[0]?.drafts.length ?? 0), { now: () => now, frame: () => () => {}, later: () => () => {} }, lingerMs)
			now = 5000
			playback.render()
			playback.stop()
			return drafts
		}
		expect(shown()).toBe(0)
		expect(shown(10_000)).toBe(1)
	})

	test('a new draft while the last still lingers: both shown, each on its own', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0, 'dropped') })
		tl.take(50, { draft: snapshot(2, 50, 50) })
		expect(tl.draftsAt(50 + playoutMs).map((f) => [f.seq, f.lingering])).toEqual([
			[1, true],
			[2, false]
		])
	})

	test('a new draft with no word of how the last ended: the last is kept as dropped', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		tl.take(50, { draft: snapshot(2, 50, 50) })
		expect(tl.draftsAt(50 + playoutMs).map((f) => [f.seq, f.lingering])).toEqual([
			[1, true],
			[2, false]
		])
	})

	test('their clock going back a long way (a reload) starts afresh', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(5, 100_000, 100_000, 'dropped') })
		tl.settle(5)
		tl.take(10, { draft: snapshot(5, 20, 20) })
		expect(tl.draftsAt(10 + playoutMs)).toHaveLength(1)
	})
})

describe('playing back everyone in a note', () => {
	test('frames come on every frame while something moves, and stop when all is still', () => {
		const own = awareness()
		const other = awareness()
		const clock = handClock()
		const frames: number[][] = []
		const playback = new PeerPlayback(own, (all) => frames.push(all.map((f) => f.point?.[0] ?? -1)), clock)
		const arrive = () => applyAwarenessUpdate(own, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		other.setLocalState({ user: { name: 'Basia', color: '#00ff00' }, [MOTION_FIELD]: { seq: 1, at: 0, samples: [[0, 0], [100, 100]] } })
		arrive()
		const before = frames.length
		clock.advance(playoutMs + 200)
		const played = frames.slice(before).map((f) => f[0])
		// About a frame each 16 ms, rising smoothly to the last sample, then nothing.
		expect(played.length).toBeGreaterThan(10)
		expect(played.at(-1)).toBe(100)
		for (let i = 1; i < played.length; i++) expect(played[i]).toBeGreaterThanOrEqual(played[i - 1])
		const settled = frames.length
		clock.advance(2000)
		expect(frames).toHaveLength(settled)
		playback.stop()
	})

	test('a peer gone mid-gesture: a frame comes when its draft times out, without it', () => {
		const own = awareness()
		const other = awareness()
		const clock = handClock()
		let last: number[] = []
		const playback = new PeerPlayback(own, (all) => (last = all.flatMap((f) => f.drafts.map((d) => d.seq))), clock)
		other.setLocalState({ user: { name: 'Basia', color: '#00ff00' }, [DRAFT_FIELD]: snapshot(3, 0, 0) })
		applyAwarenessUpdate(own, encodeAwarenessUpdate(other, [other.clientID]), 'remote')
		clock.advance(playoutMs + 50)
		expect(last).toEqual([3])
		clock.advance(draftTimeoutMs)
		expect(last).toEqual([])
		playback.stop()
	})
})

describe('the review’s findings, fixed', () => {
	test('a second publisher on the same awareness (another pane, a rebind, a level change): its drafts show after the first’s finished', () => {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		const states: Draft[] = []
		own.on('update', () => {
			const d = own.getLocalState()?.[DRAFT_FIELD] as Draft | null
			if (d) states.push(d)
		})
		const body = { value: null as unknown }
		const source = { kind: 'test', place: () => null, draft: () => body.value }
		const first = presencePublisher(own, source, clock)
		body.value = { n: 1 }
		first.nudge()
		body.value = null
		first.drop({ n: 1 })
		const tl = new PeerTimeline()
		tl.take(0, { draft: states.at(-1)! })
		tl.settle(states.at(-1)!.seq)
		first.leave()
		const second = presencePublisher(own, source, clock)
		body.value = { n: 2 }
		second.nudge()
		tl.take(10, { draft: states.at(-1)! })
		expect(tl.draftsAt(10 + playoutMs + 50).map((f) => f.newest.body)).toEqual([{ n: 2 }])
		second.leave()
	})

	test('a held draft hidden by a network stall shows again when its sender is heard from again', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		expect(tl.draftsAt(draftTimeoutMs + 100)).toHaveLength(0)
		tl.take(draftTimeoutMs + 200, { draft: snapshot(1, draftTimeoutMs + 200, draftTimeoutMs + 200) })
		expect(tl.draftsAt(draftTimeoutMs + 200 + playoutMs + 10)).toHaveLength(1)
	})

	test('a draft at rest stays longer without a word, each word of its person keeping it', () => {
		const tl = new PeerTimeline()
		const resting: Draft = { ...snapshot(1, 0, restAfterMs), rests: true }
		tl.take(0, { draft: resting })
		expect(tl.draftsAt(restTimeoutMs - 10)).toHaveLength(1)
		expect(tl.quietUntil(10)).toBe(restTimeoutMs)
		// (One of two words missed, the next still keeps it.)
		expect(restTimeoutMs).toBeGreaterThan(2 * restBeatMs + draftTimeoutMs)
		tl.take(2 * restBeatMs, { draft: resting })
		expect(tl.draftsAt(restTimeoutMs + 10)).toHaveLength(1)
		expect(tl.draftsAt(2 * restBeatMs + restTimeoutMs + 10)).toHaveLength(0)
	})

	test('a draft timed out and then replaced by a new one is not kept as dropped (no ghost from the stall)', () => {
		const tl = new PeerTimeline()
		tl.take(0, { draft: snapshot(1, 0, 0) })
		expect(tl.draftsAt(draftTimeoutMs + 100)).toHaveLength(0)
		tl.take(draftTimeoutMs + 200, { draft: snapshot(2, draftTimeoutMs + 200, draftTimeoutMs + 200) })
		expect(tl.draftsAt(draftTimeoutMs + 200 + playoutMs + 10).map((f) => f.seq)).toEqual([2])
	})

	test('one peer whose state throws when read freezes no one else’s playback', () => {
		const own = awareness()
		const good = awareness()
		const bad = awareness()
		const clock = handClock()
		let last: number[] = []
		const playback = new PeerPlayback(
			own,
			(frames) => {
				for (const f of frames) if (f.peer.name === 'Bad' && f.drafts.length) throw new Error('a view choked on a body')
				last = frames.filter((f) => f.point).map((f) => f.point![0])
			},
			clock
		)
		const errors: unknown[] = []
		const log = console.error
		console.error = (...args: unknown[]) => errors.push(args)
		try {
			bad.setLocalState({ user: { name: 'Bad', color: '#000000' }, [DRAFT_FIELD]: snapshot(1, 0, 0) })
			applyAwarenessUpdate(own, encodeAwarenessUpdate(bad, [bad.clientID]), 'remote')
			good.setLocalState({ user: { name: 'Good', color: '#00ff00' }, [MOTION_FIELD]: { seq: 1, at: 0, samples: [[0, 0], [100, 100]] } })
			applyAwarenessUpdate(own, encodeAwarenessUpdate(good, [good.clientID]), 'remote')
			clock.advance(playoutMs + 200)
		} finally {
			console.error = log
		}
		expect(errors.length).toBeGreaterThan(0)
		expect(last).toEqual([100])
		playback.stop()
	})
})

describe('two views of one note on this device (one awareness)', () => {
	/** Two publishers on one awareness, each with its own place. */
	function twoViews() {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		const place = (name: string) => ({ kind: 'test', name })
		const first = presencePublisher(own, { kind: 'test', place: () => place('first'), draft: () => null }, clock)
		const second = presencePublisher(own, { kind: 'test', place: () => place('second'), draft: () => null }, clock)
		const placeNow = () => (own.getLocalState()?.[PLACE_FIELD] as { name?: string } | null)?.name ?? null
		return { own, clock, first, second, placeNow }
	}

	test('only the one in use writes this person’s place; focusing the other hands over at once', () => {
		const { clock, first, second, placeNow } = twoViews()
		// (The first is in use: a second one opened, or restored after it, takes nothing over.)
		second.changed()
		expect(placeNow()).toBeNull()
		first.changed()
		expect(placeNow()).toBe('first')
		second.focus()
		expect(placeNow()).toBe('second')
		first.changed()
		clock.advance(packetMs * 3)
		expect(placeNow()).toBe('second')
		first.leave()
		second.leave()
	})

	test('the pointer over a view, or something coming into hand in it, makes it the one in use; the pointer leaving it does not', () => {
		const { clock, own, first, second, placeNow } = twoViews()
		first.changed()
		second.point(null)
		expect(placeNow()).toBe('first')
		second.point([1, 1])
		expect(placeNow()).toBe('second')
		first.nudge()
		first.changed()
		expect(placeNow()).toBe('first')
		// Back over the second, whose pointer never left it: a run of its own, newer than any before it.
		const runs = () => (own.getLocalState()?.[MOTION_FIELD] as { seq: number } | null)?.seq
		first.point([2, 2])
		clock.advance(packetMs)
		const before = runs()!
		second.point([3, 3])
		clock.advance(packetMs)
		expect(placeNow()).toBe('second')
		expect(runs()).toBeGreaterThan(before)
		first.leave()
		second.leave()
	})

	test('with something in hand as the other takes over, the motion of it that was waiting never goes', () => {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		let body: unknown = { x: 1 }
		const first = presencePublisher(own, { kind: 'test', place: () => null, draft: () => body }, clock)
		const second = presencePublisher(own, { kind: 'test', place: () => null, draft: () => null }, clock)
		first.nudge()
		for (const x of [10, 11, 12]) {
			first.point([x, 1])
			clock.advance(30)
		}
		const sent: Record<string, unknown>[] = []
		own.on('update', () => sent.push({ ...own.getLocalState() }))
		second.point([20, 1])
		body = null
		clock.advance(packetMs)
		first.focus()
		clock.advance(packetMs)
		first.point([30, 1])
		clock.advance(packetMs)
		expect(motions(sent).flatMap((m) => m.samples.map((s) => s[1]))).toEqual([20, 30])
		first.leave()
		second.leave()
	})

	test('a view closing that isn’t in use takes nothing away; the one in use closing hands over to the other', () => {
		const { first, second, placeNow, own } = twoViews()
		second.focus()
		first.leave()
		expect(placeNow()).toBe('second')
		const third = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', name: 'third' }), draft: () => null }, handClock())
		third.focus()
		expect(placeNow()).toBe('third')
		third.leave()
		expect(placeNow()).toBe('second')
		second.leave()
		expect(placeNow()).toBeNull()
	})

	test('a draft cleared when its view closes, while another view of the note stays', () => {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		const body = { value: { x: 1 } as unknown }
		const keeps = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', name: 'stays' }), draft: () => null }, clock)
		const closes = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', name: 'closes' }), draft: () => body.value }, clock)
		closes.focus()
		expect(own.getLocalState()?.[DRAFT_FIELD]).not.toBeNull()
		closes.leave()
		expect(own.getLocalState()?.[DRAFT_FIELD]).toBeNull()
		expect((own.getLocalState()?.[PLACE_FIELD] as { name: string }).name).toBe('stays')
		keeps.leave()
	})

	test('one not in use, with something in hand, waits for nothing: no timer runs until it is in use again', () => {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		let set = 0
		const counting = { ...clock, now: () => clock.now(), later: (run: () => void, ms: number) => (set++, clock.later(run, ms)) }
		const first = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test' }), draft: () => ({ x: 1 }) }, counting)
		first.nudge()
		const second = presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test' }), draft: () => null }, clock)
		second.focus()
		clock.advance(packetMs * 2)
		set = 0
		clock.advance(10_000)
		first.changed()
		first.stepped()
		expect(set).toBe(0)
		first.focus()
		expect(set).toBeGreaterThan(0)
		first.leave()
		second.leave()
	})
})

describe('keys typed: every one at its own moment, still one packet every 100 ms', () => {
	/** Each packet's draft as a receiver checks it, with its steps rebuilt. */
	const drafts = (sent: Record<string, unknown>[]) =>
		sent.map((state) => draftOf(state[DRAFT_FIELD])).filter((d): d is Draft => !!d)

	test('a packet carries each state typed since the last as a step, each a diff about its own size (mutant: latest only)', () => {
		const { sent, clock, source, publisher } = publishing()
		const typed = 'x'.repeat(2000)
		source.body = { g: 'text', text: `${typed}a` }
		publisher.stepped()
		// Three more keys within the packet: 20, 40 and 60 ms in.
		for (const [ms, text] of [[20, 'ab'], [40, 'abc'], [60, 'abcd']] as const) {
			clock.set(ms)
			source.body = { g: 'text', text: `${typed}${text}` }
			publisher.stepped()
		}
		expect(drafts(sent)).toHaveLength(1)
		clock.set(100)
		const [first, packet] = drafts(sent)
		expect([first.t, (first.body as { text: string }).text.slice(-1)]).toEqual([0, 'a'])
		expect((packet.body as { text: string }).text.endsWith('abcd')).toBe(true)
		// ('a' went as the first packet's body: not a step again.)
		expect(draftSteps(packet).map((s) => [s.t, (s.body as { text: string }).text.slice(2000)])).toEqual([
			[20, 'ab'],
			[40, 'abc']
		])
		// Each step is the key it lost against the state after it, not the 2,000 characters before.
		expect(packet.steps!.every((step) => step[3].length <= 1)).toBe(true)
		expect(sent).toHaveLength(2)
	})

	test('a change read with `nudge` (a drag) is the packet’s latest only: no steps', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { at: 0 }
		publisher.nudge()
		for (const ms of [20, 40, 60]) {
			clock.set(ms)
			source.body = { at: ms }
			publisher.nudge()
		}
		clock.set(100)
		expect(drafts(sent).map((d) => d.steps)).toEqual([undefined, undefined])
	})

	test('the last keys before a commit, not yet sent, go with the drop as steps', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'h' }
		publisher.stepped()
		clock.set(30)
		source.body = { text: 'hi' }
		publisher.stepped()
		clock.set(50)
		publisher.drop({ text: 'hi!' })
		const dropped = drafts(sent).at(-1)!
		expect(dropped.state).toBe('dropped')
		expect(draftSteps(dropped).map((s) => s.body)).toEqual([{ text: 'hi' }])
	})

	test('played back: each step shown at its own time, `playoutMs` behind, in order', () => {
		const tl = new PeerTimeline()
		const body = (text: string) => ({ text })
		const draft: Draft = { kind: 'test', seq: 1, t: 100, at: 100, state: 'held', body: body('abcd') }
		draft.steps = encodeSteps([{ t: 25, json: JSON.stringify(body('a')) }, { t: 50, json: JSON.stringify(body('ab')) }, { t: 75, json: JSON.stringify(body('abc')) }], JSON.stringify(draft.body))
		tl.take(100, { draft: draftOf(JSON.parse(JSON.stringify(draft)))! })
		const shown = [30, 55, 80, 105].map((t) => (tl.draftsAt(t + playoutMs)[0]?.draft?.body as { text: string } | undefined)?.text)
		expect(shown).toEqual(['a', 'ab', 'abc', 'abcd'])
	})

	test('steps too long all together, or nested too deep to read, are left out, the draft kept', () => {
		const body = { text: 'x'.repeat(100_000) }
		const draft = (steps: unknown[], of: unknown = body) => draftOf({ kind: 'test', seq: 1, t: 1000, at: 1000, state: 'held', body: of, steps })!
		const same = (n: number) => Array.from({ length: n }, (_, i) => [i + 1, 50_000, 50_000, ''])
		expect(draftSteps(draft(same(2)))).toHaveLength(2)
		expect(draftSteps(draft(same(3)))).toEqual([])
		const deep = `${'['.repeat(59_000)}${']'.repeat(59_000)}`
		expect(() => draftSteps(draft([[1, 0, 0, deep]], { a: 1 }))).not.toThrow()
		// (The draft itself: reading JSON goes deeper than writing it does. Bun takes a second and a half to find that out.)
		const nested = draft([[1, 0, 0, '']], JSON.parse('['.repeat(100_000) + ']'.repeat(100_000)))
		expect(() => new PeerTimeline().take(0, { draft: nested })).not.toThrow()
	}, 30_000)

	test('steps that don’t check out are left out, the draft kept; ones that don’t rebuild into JSON show nothing extra', () => {
		const base = { kind: 'test', seq: 1, t: 100, at: 100, state: 'held', body: { text: 'abc' } }
		for (const steps of [[[50, 0, 0]], [[150, 0, 0, '']], [[60, 0, 0, ''], [50, 0, 0, '']], [[50, -1, 0, '']], Array.from({ length: 40 }, (_, i) => [i, 0, 0, ''])]) {
			const d = draftOf({ ...base, steps })
			expect([steps.length, d?.body, d?.steps]).toEqual([steps.length, { text: 'abc' }, undefined])
		}
		expect(draftSteps(draftOf({ ...base, steps: [[50, 3, 0, '{{']] })!)).toEqual([])
		expect(draftSteps(draftOf({ ...base, steps: [[50, 99, 99, '']] })!)).toEqual([])
	})

	test('written against the state after: any texts rebuild exactly', () => {
		let seed = 7
		const random = () => (seed = (seed * 9301 + 49297) % 233280) / 233280
		const word = () => Array.from({ length: Math.floor(random() * 12) }, () => 'ab"\\é{}'[Math.floor(random() * 7)]).join('')
		for (let run = 0; run < 200; run++) {
			const states = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => ({ t: i * 10, json: JSON.stringify({ text: word() }) }))
			const newest = { text: word() }
			const draft = draftOf({ kind: 'test', seq: 1, t: 1000, at: 1000, state: 'held', body: newest, steps: encodeSteps(states, JSON.stringify(newest)) })!
			expect(draftSteps(draft).map((s) => JSON.stringify(s.body))).toEqual(states.map((s) => s.json))
		}
	})
})

describe('one draft straight after another: how the last ended goes with the next', () => {
	/** The latest draft in the awareness, as a receiver checks it. */
	const latest = (sent: Record<string, unknown>[]) => draftOf(sent.at(-1)![DRAFT_FIELD])!

	test('dropped with a mark, then another at once: the next carries the mark, and the receiver keeps the last with it', () => {
		const { sent, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		const first = latest(sent)
		publisher.drop({ text: 'a' }, { seg: [7, 3] })
		source.body = { text: 'b' }
		publisher.stepped()
		const next = latest(sent)
		expect(next.last).toEqual({ seq: first.seq, mark: { seg: [7, 3] } })

		// (Only the latest state arrives: the drop itself never does.)
		const tl = new PeerTimeline()
		tl.take(0, { draft: first })
		tl.take(20, { draft: next })
		const kept = tl.draftsAt(30).find((frame) => frame.seq === first.seq)!
		expect([kept.lingering, kept.newest.mark]).toEqual([true, { seg: [7, 3] }])
	})

	test('given up, then another at once: the last is gone, not kept as dropped (mutant: `last` not read)', () => {
		const { sent, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		const first = latest(sent)
		publisher.cancel()
		source.body = { text: 'b' }
		publisher.stepped()
		const next = latest(sent)
		expect(next.last).toEqual({ seq: first.seq, givenUp: true })
		const tl = new PeerTimeline()
		tl.take(0, { draft: first })
		tl.take(20, { draft: next })
		expect(tl.draftsAt(30).map((frame) => frame.seq)).toEqual([next.seq])
	})

	/** Two publishers on one awareness, the text in hand in each, and the draft in the state now. */
	function twoPanes() {
		const own = awareness()
		somebodyComes(own)
		const clock = handClock()
		const hand: Record<'a' | 'b', unknown> = { a: null, b: null }
		const pane = (name: 'a' | 'b') => presencePublisher(own, { kind: 'test', place: () => ({ kind: 'test', name }), draft: () => hand[name] }, clock)
		return { own, clock, hand, pane, now: () => draftOf(own.getLocalState()?.[DRAFT_FIELD]) }
	}

	test('its view is given its link again with the text still in hand: a new draft, which says the last is gone', () => {
		const { hand, pane, now } = twoPanes()
		hand.a = { text: 'hel' }
		const a = pane('a')
		a.stepped()
		const first = now()!
		a.leave()
		const again = pane('a')
		again.stepped()
		const next = now()!
		expect(next.last).toEqual({ seq: first.seq, givenUp: true })
		// (Both ends of it in one packet: the state without a draft never arrives.)
		const tl = new PeerTimeline()
		tl.take(0, { draft: first })
		tl.take(20, { draft: next })
		expect(tl.draftsAt(30).map((frame) => frame.seq)).toEqual([next.seq])
		again.leave()
	})

	test('another view of the note is used, then the first again, its text still in hand: it shows again', () => {
		const { clock, hand, pane, now } = twoPanes()
		const [a, b] = [pane('a'), pane('b')]
		const tl = new PeerTimeline()
		const seen = () => {
			tl.take(clock.now(), { draft: now() ?? undefined })
			clock.advance(playoutMs)
			return tl.draftsAt(clock.now()).map((frame) => (frame.draft?.body as { text: string }).text)
		}
		hand.a = { text: 'hel' }
		a.stepped()
		expect(seen()).toEqual(['hel'])
		b.focus()
		expect(seen()).toEqual([])
		a.focus()
		expect(seen()).toEqual(['hel'])
		hand.a = { text: 'hello' }
		a.stepped()
		clock.advance(packetMs)
		expect(seen()).toEqual(['hello'])
		a.leave()
		b.leave()
	})

	test('text in hand in the other view as this one takes over: it follows on what ended here', () => {
		const { hand, pane, now } = twoPanes()
		const [a, b] = [pane('a'), pane('b')]
		hand.b = { text: 'other' }
		b.stepped()
		hand.a = { text: 'hel' }
		a.stepped()
		const first = now()!
		b.focus()
		expect([now()!.body, now()!.last]).toEqual([{ text: 'other' }, { seq: first.seq, givenUp: true }])
		a.leave()
		b.leave()
	})

	test('committed in a view that isn’t the one in use: nothing is sent, then or when it is used again', () => {
		const { hand, pane, now } = twoPanes()
		const [a, b] = [pane('a'), pane('b')]
		hand.a = { text: 'hel' }
		a.stepped()
		const first = now()!
		b.focus()
		hand.a = null
		a.drop({ text: 'hel' }, { seg: [7, 3] })
		expect(now()).toBeNull()
		a.focus()
		expect(now()).toBeNull()
		hand.a = { text: 'x' }
		a.stepped()
		expect(now()!.last).toEqual({ seq: first.seq, givenUp: true })
		a.leave()
		b.leave()
	})

	test('given up in a view that isn’t the one in use: nobody was sent it, and nothing is said of it', () => {
		const { hand, pane, now } = twoPanes()
		const [a, b] = [pane('a'), pane('b')]
		hand.a = { text: 'hel' }
		a.stepped()
		const first = now()!
		a.cancel()
		hand.b = { text: 'other' }
		b.stepped()
		b.cancel()
		a.stepped()
		expect(now()!.last).toEqual({ seq: first.seq, givenUp: true })
		a.leave()
		b.leave()
	})

	test('long after the last ended, nothing is said of it; a malformed word of it is left out', () => {
		const { sent, clock, source, publisher } = publishing()
		source.body = { text: 'a' }
		publisher.stepped()
		publisher.cancel()
		source.body = null
		clock.advance(dropLingerMs)
		source.body = { text: 'b' }
		publisher.stepped()
		expect(latest(sent).last).toBeUndefined()
		for (const last of [7, { seq: 'x' }, { seq: NaN }]) expect(draftOf({ ...latest(sent), last })!.last).toBeUndefined()
		expect(draftOf({ ...latest(sent), last: { seq: 1, mark: 'no' } })!.last).toEqual({ seq: 1 })
	})
})
