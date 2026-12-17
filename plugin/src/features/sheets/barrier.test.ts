import { describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import { Y } from '@oxidian/notes'
import { Barrier, isBarrierEntry, peersOf, sheetLiveField, type BarrierEntry } from './barrier'

/** An awareness whose client is `client`, with the others' states as `others` (null: present, nothing advertised). */
function awarenessWith(client: number, others: Record<number, Record<string, unknown> | null>): Awareness {
	const doc = new Y.Doc()
	doc.clientID = client
	const awareness = new Awareness(doc)
	for (const [other, state] of Object.entries(others)) awareness.states.set(Number(other), state ?? {})
	return awareness
}

describe('who takes part', () => {
	test('those advertising it and allowed to write answer; readers are left out; anyone else would race unknowingly', () => {
		const awareness = awarenessWith(1, { 2: { [sheetLiveField]: { barrier: 1, writes: true } }, 3: { [sheetLiveField]: { barrier: 1, writes: false } }, 4: null, 5: { cursor: {} } })
		expect(peersOf(awareness)).toEqual({ capable: [2], unable: [4, 5] })
	})
})

describe('the agreement', () => {
	test('an intent goes out; once each one present answered, the change may be made, and DONE goes out with it', () => {
		const barrier = new Barrier(1)
		barrier.ask('s1', [2, 3], 'x')
		expect(barrier.take()).toEqual([{ kind: 'intent', id: 'x', sheet: 's1', client: 1 }])
		expect(barrier.arrived([{ kind: 'ack', to: 'x', client: 2 }])).toEqual({ ready: false, released: false, held: false })
		// (An answer to another change, or anything else, is passed over.)
		expect(barrier.arrived([{ kind: 'ack', to: 'y', client: 3 }, { kind: 'lines' }])).toEqual({ ready: false, released: false, held: false })
		expect(barrier.arrived([{ kind: 'ack', to: 'x', client: 3 }])).toEqual({ ready: true, released: false, held: false })
		barrier.end(true)
		expect(barrier.take()).toEqual([{ kind: 'done', to: 'x' }])
		expect(barrier.mine).toBeNull()
	})

	test('one that left is not waited for', () => {
		const barrier = new Barrier(1)
		barrier.ask('s1', [2, 3], 'x')
		barrier.arrived([{ kind: 'ack', to: 'x', client: 2 }])
		expect(barrier.present([2])).toBe(true)
	})

	test("another's intent is answered, and sends are held from the send that carries the answer until its DONE or WITHDRAW", () => {
		const barrier = new Barrier(5)
		expect(barrier.arrived([{ kind: 'intent', id: 'x', sheet: 's1', client: 2 }])).toEqual({ ready: false, released: false, held: false })
		expect(barrier.take()).toEqual([{ kind: 'ack', to: 'x', client: 5 }])
		// (Not yet: the answer goes with everything typed so far, in one send.)
		expect(barrier.holding).toBe(false)
		barrier.sent()
		expect(barrier.holding).toBe(true)
		expect(barrier.arrived([{ kind: 'done', to: 'x' }])).toEqual({ ready: false, released: true, held: false })
		expect(barrier.holding).toBe(false)
		barrier.arrived([{ kind: 'intent', id: 'y', sheet: 's1', client: 2 }])
		barrier.take()
		barrier.sent()
		expect(barrier.arrived([{ kind: 'withdraw', to: 'y' }])).toEqual({ ready: false, released: true, held: false })
	})

	test('two intents at once: the lower client id goes first, and the other answers it, its own waiting for that one', () => {
		const low = new Barrier(2)
		const high = new Barrier(7)
		low.ask('s1', [7], 'a')
		high.ask('s1', [2], 'b')
		const fromLow = low.take()
		const fromHigh = high.take()
		// The lower one leaves the other's intent for later; the higher one answers.
		low.arrived(fromHigh)
		expect(low.take()).toEqual([])
		high.arrived(fromLow)
		const answer = high.take()
		expect(answer).toEqual([{ kind: 'ack', to: 'a', client: 7 }])
		high.sent()
		expect(low.arrived(answer)).toEqual({ ready: true, released: false, held: false })
		low.end(true)
		const done = low.take()
		// DONE, then the answer it owed: the other stops holding and may make its own change.
		expect(done).toEqual([{ kind: 'done', to: 'a' }, { kind: 'ack', to: 'b', client: 2 }])
		expect(high.arrived(done)).toEqual({ ready: true, released: true, held: false })
	})

	test('a device that answered a change is bound by it from the answer on, sent or not, until the change arrives', () => {
		const barrier = new Barrier(5)
		barrier.arrived([{ kind: 'intent', id: 'x', sheet: 's1', client: 2 }])
		expect(barrier.answered).toBe(true)
		barrier.take()
		barrier.sent()
		expect(barrier.answered).toBe(true)
		barrier.arrived([{ kind: 'done', to: 'x' }])
		expect(barrier.answered).toBe(false)
	})

	test('an intent from one that answered ours first waits for ours, whatever the ids', () => {
		const high = new Barrier(7)
		high.ask('s1', [2], 'b')
		high.take()
		high.arrived([{ kind: 'ack', to: 'b', client: 2 }, { kind: 'intent', id: 'a', sheet: 's1', client: 2 }])
		expect(high.take()).toEqual([])
		high.end(true)
		expect(high.take()).toEqual([{ kind: 'done', to: 'b' }, { kind: 'ack', to: 'a', client: 7 }])
	})

	test('one that did not answer in time is taken as away: not waited for again until it answers or asks', () => {
		const barrier = new Barrier(1)
		barrier.ask('s1', [2, 3], 'x')
		barrier.arrived([{ kind: 'ack', to: 'x', client: 2 }])
		expect(barrier.silence()).toEqual([3])
		expect(barrier.mine?.ready).toBe(true)
		barrier.end(true)
		barrier.ask('s1', [2, 3], 'y')
		barrier.arrived([{ kind: 'ack', to: 'y', client: 2 }])
		expect(barrier.mine?.ready).toBe(true)
		barrier.end(true)
		// It asks for a change of its own: present again, and waited for.
		barrier.arrived([{ kind: 'intent', id: 'z', sheet: 's1', client: 3 }, { kind: 'done', to: 'z' }])
		barrier.ask('s1', [2, 3], 'w')
		barrier.arrived([{ kind: 'ack', to: 'w', client: 2 }])
		expect(barrier.mine?.ready).toBe(false)
	})

	test('a send tells when holding for a change begins, so each answered change gets its full wait', () => {
		const barrier = new Barrier(5)
		barrier.arrived([{ kind: 'intent', id: 'x', sheet: 's1', client: 2 }])
		expect(barrier.sent()).toBe(true)
		expect(barrier.sent()).toBe(false)
		barrier.arrived([{ kind: 'intent', id: 'y', sheet: 's1', client: 3 }])
		expect(barrier.sent()).toBe(true)
	})

	test('an intent withdrawn before it was answered is not answered later', () => {
		const low = new Barrier(2)
		low.ask('s1', [7], 'a')
		low.arrived([{ kind: 'intent', id: 'b', sheet: 's1', client: 7 }, { kind: 'withdraw', to: 'b' }])
		low.end(false)
		expect(low.take()).toEqual([{ kind: 'intent', id: 'a', sheet: 's1', client: 2 }, { kind: 'withdraw', to: 'a' }])
	})

	test('entries are told from anything else another device sends', () => {
		const entries: BarrierEntry[] = [
			{ kind: 'intent', id: 'a', sheet: 's1', client: 1 },
			{ kind: 'ack', to: 'a', client: 2 },
			{ kind: 'done', to: 'a' },
			{ kind: 'withdraw', to: 'a' }
		]
		for (const entry of entries) expect(isBarrierEntry(entry)).toBe(true)
		for (const other of [null, 'x', { kind: 'answer', id: 'a', to: 'b' }, { kind: 'lines', sheet: 's1' }, { kind: 'ack', to: 'a' }, { kind: 'intent', id: 'a', sheet: 's1' }]) expect(isBarrierEntry(other)).toBe(false)
	})
})

describe("one device's panes of a note (one awareness, one client id)", () => {
	const intent = (id: string, client: number): BarrierEntry => ({ kind: 'intent', id, sheet: 's1', client })

	test('the first pane to answer sends the one ACK; another holds for it at once, until it arrives', () => {
		const device = new Map<string, number>()
		const first = new Barrier(5, device)
		const second = new Barrier(5, device)
		expect(first.arrived([intent('x', 2)])).toEqual({ ready: false, released: false, held: false })
		expect(second.arrived([intent('x', 2)])).toEqual({ ready: false, released: false, held: true })
		expect(first.take()).toEqual([{ kind: 'ack', to: 'x', client: 5 }])
		expect(second.take()).toEqual([])
		expect(second.holding).toBe(true)
		expect(second.arrived([{ kind: 'done', to: 'x' }])).toEqual({ ready: false, released: true, held: false })
		first.sent()
		first.arrived([{ kind: 'done', to: 'x' }])
		expect(device.size).toBe(0)
	})

	test("a pane made while another holds holds for the same change; made once it arrived, or was given up, for nothing", () => {
		const device = new Map<string, number>()
		const first = new Barrier(5, device)
		first.arrived([intent('x', 2)])
		first.take()
		first.sent()
		const later = new Barrier(5, device)
		expect(later.adopt()).toBe(true)
		expect(later.holding).toBe(true)
		// (Taken on once: nothing new the next time.)
		expect(later.adopt()).toBe(false)
		first.stopHolding()
		expect(new Barrier(5, device).adopt()).toBe(false)
	})

	test("a change asked for by another pane of the device is answered by each pane on its own, never taken on for the device", () => {
		const device = new Map<string, number>()
		const pane = new Barrier(5, device)
		expect(pane.arrived([intent('own', 5)]).held).toBe(false)
		expect(pane.take()).toEqual([{ kind: 'ack', to: 'own', client: 5 }])
		expect(device.size).toBe(0)
	})

	test('a pane whose own change goes first takes on what another pane answered meanwhile once its change was made: from the send that carries it', () => {
		const device = new Map<string, number>()
		const asking = new Barrier(2, device)
		const other = new Barrier(2, device)
		asking.ask('s1', [7], 'mine')
		asking.take()
		asking.arrived([intent('theirs', 7)])
		other.arrived([intent('theirs', 7)])
		expect(other.take()).toEqual([{ kind: 'ack', to: 'theirs', client: 2 }])
		asking.arrived([{ kind: 'ack', to: 'mine', client: 7 }])
		asking.end(true)
		// (Its DONE goes out, and no second ACK; it holds from that send on.)
		expect(asking.take()).toEqual([{ kind: 'done', to: 'mine' }])
		expect(asking.holding).toBe(false)
		expect(asking.answered).toBe(true)
		asking.sent()
		expect(asking.holding).toBe(true)
	})

	test('a pane letting go takes on what another pane answered while it waited', () => {
		const device = new Map<string, number>()
		const leaving = new Barrier(5, device)
		const staying = new Barrier(5, device)
		leaving.leave()
		expect(leaving.leaving).toBe(true)
		leaving.arrived([intent('y', 2)])
		staying.arrived([intent('y', 2)])
		expect(leaving.take()).toEqual([])
		expect(staying.take()).toEqual([{ kind: 'ack', to: 'y', client: 5 }])
		expect(leaving.adopt()).toBe(true)
		expect(leaving.arrived([{ kind: 'done', to: 'y' }]).released).toBe(true)
	})
})

test('one letting go answers no intent: neither one arriving, nor one it deferred for its own change, once that ends', () => {
	const barrier = new Barrier(5)
	barrier.ask('s1', [2, 9], 'x')
	barrier.take()
	// (Carl's comes after Barbara's own, the lower id: deferred.)
	barrier.arrived([{ kind: 'intent', id: 'y', sheet: 's1', client: 9 }])
	barrier.leave()
	barrier.arrived([{ kind: 'intent', id: 'z', sheet: 's1', client: 2 }])
	barrier.end(true)
	expect(barrier.take().map((entry) => entry.kind)).toEqual(['done'])
	expect(barrier.answered).toBe(false)
})
