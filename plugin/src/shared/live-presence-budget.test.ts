import { afterAll, beforeAll, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { online, until, World, type TestDevice } from '../../../server/tests/harness'
import { presencePublisher, type PresencePublisher } from './live-presence'

/*
	What live presence costs against the request budget, measured on the REAL sync server's meter (the one
	`server/tests/e2e-budget.test.ts` measures typing with): each socket message counts 1/20 of a Durable Object
	request, and a person's hour of live editing is budgeted 3,500 requests. Presence writes no rows (the server
	passes the awareness on and stores nothing), so only requests are measured.

	→ KEY: before the pointer was sampled and packed (`shared/live-presence.ts`), a drawing's pointer went out at
	  most every 120 ms: 8.3 messages a second, 1,500 requests an hour of non-stop motion. The design keeps motion
	  at about 1.2x that (a packet every 100 ms), whatever the sample rate, and a still pointer at nothing.
*/

let world: World
let laptop: TestDevice
let basia: TestDevice

beforeAll(async () => {
	world = new World()
	// The plugin's own timings: the awareness goes out at most every `LIMITS.awarenessMs`, as in the field.
	world.liveBatchMs = LIMITS.liveBatchMs
	laptop = await world.setup('Arthur')
	await online(laptop)
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia')
	await online(basia)
	await until(() => laptop.engine.connected && basia.engine.connected)
	laptop.fs.put('Drawing.md', 'A drawing\n')
	await world.settle()
}, 30_000)
afterAll(() => world.stop())

/** Before the change: a moving pointer at most every 120 ms, as requests an hour (socket messages count 1/20). */
const before = Math.round(((1000 / 120) * 3600) / 20)
/** One person's hour of live editing. */
const budget = 3500
const SECONDS = 8

/** One person in the note: their publisher, and what it reads (their pointer's x, what's in hand). */
interface Person {
	publisher: PresencePublisher
	source: { x: number; body: unknown }
}

/** @description `act` runs about 60 times a second for `SECONDS` with both people in the note; returns the requests an hour it cost. */
async function measure(name: string, act: (people: Person[], ms: number) => void, movers = 1) {
	const notes = await Promise.all([laptop.engine.openNote('Drawing.md'), basia.engine.openNote('Drawing.md')])
	const people: Person[] = notes.map((n) => {
		const source = { x: 0, body: null as unknown }
		const publisher = presencePublisher(n!.awareness, { kind: 'drawing', place: () => ({ kind: 'drawing', x: source.x, y: 0, selected: [] }), draft: () => source.body })
		return { publisher, source }
	})
	await Bun.sleep(500)
	const core = world.server.core(world.vault)
	const start = core.meter.report(1)[0]
	const started = performance.now()
	while (performance.now() - started < SECONDS * 1000) {
		act(people.slice(0, movers), performance.now() - started)
		await Bun.sleep(1000 / 60)
	}
	const elapsed = (performance.now() - started) / 1000
	const end = core.meter.report(1)[0]
	const messages = end.messages - start.messages
	const perHour = Math.round(((end.requests - start.requests + messages / 20) * 3600) / elapsed)
	console.log(`${name}: ${messages} messages in ${elapsed.toFixed(1)} s (${(messages / elapsed).toFixed(1)} a second) → ${perHour} requests an hour (before: ${before} for a moving pointer)`)
	for (const person of people) person.publisher.leave()
	for (const n of notes) n!.close()
	await world.settle()
	return perHour
}

/** A pointer moving: what `onPointerMove` hands the publisher. */
const move = ({ publisher, source }: Person) => {
	source.x++
	publisher.point([source.x, Math.random() * 500])
}

test('one person moving the pointer for an hour: about 1.2x what it cost before, well within the budget', async () => {
	const perHour = await measure('pointer moving', ([person]) => move(person))
	expect(perHour).toBeLessThanOrEqual(Math.round(before * 1.3))
	expect(perHour).toBeLessThan(budget)
}, 30_000)

test('one person drawing (the pointer and a stroke growing with it) costs no more than the pointer alone', async () => {
	const perHour = await measure('drawing strokes', ([person], ms) => {
		// Strokes of two seconds, each a draft growing with the pointer, then dropped.
		const points = Math.floor((ms % 2000) / 16)
		if (points === 0 && person.source.body) {
			const final = person.source.body
			person.source.body = null
			person.publisher.drop(final)
		}
		person.source.body = { g: 'stroke', put: [{ id: `s${Math.floor(ms / 2000)}`, type: 'stroke', x: 0, y: 0, w: 1, h: 1, size: 4, points: Array.from({ length: points + 2 }, (_, i) => [i, i, 0.5, 0]) }], gone: [] }
		if (points === 0) person.publisher.nudge()
		move(person)
	})
	expect(perHour).toBeLessThanOrEqual(Math.round(before * 1.3))
}, 30_000)

test('one person typing into a text, the pointer still: within what a moving pointer costs', async () => {
	let typed = 0
	const perHour = await measure('typing a text', ([person], ms) => {
		// Eight keys a second: fast typing.
		if (Math.floor(ms / 125) <= typed) return
		typed++
		person.source.body = { g: 'text', put: [{ id: 't', type: 'text', x: 0, y: 0, w: 10, h: 10, text: 'x'.repeat(typed) }], gone: [] }
		person.publisher.nudge()
	})
	expect(perHour).toBeLessThanOrEqual(Math.round(before * 1.3))
}, 30_000)

test('a gesture held still: only its heartbeat', async () => {
	let started = false
	const perHour = await measure('holding still mid-gesture', ([person]) => {
		if (started) return
		started = true
		person.source.body = { g: 'resize', put: [], gone: [] }
		person.publisher.nudge()
	})
	expect(perHour).toBeLessThanOrEqual(Math.round(before * 0.3))
}, 30_000)

test('two people moving at once: each within their own share', async () => {
	const perHour = await measure('two pointers moving', (people) => people.forEach(move), 2)
	expect(perHour).toBeLessThanOrEqual(2 * Math.round(before * 1.3))
}, 30_000)
