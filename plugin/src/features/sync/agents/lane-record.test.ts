import { expect, test } from 'bun:test'
import { LaneRecord } from './lane-record'

const LANE = 'Calendar/Lanes/plan the week x7Qa/Gym.md'
/** A person's own folder, whose name ends as a lane's does. */
const OWN = 'Calendar/Lanes/Bowling club/Final.md'

/** A device's storage, and a record on it that counts its questions and changes. */
function setUp(kept: Record<string, unknown> = {}) {
	const app = { loadLocalStorage: (key: string) => structuredClone(kept[key] ?? null), saveLocalStorage: (key: string, value: unknown) => void (kept[key] = structuredClone(value)) }
	const record = new LaneRecord(app)
	const seen = { asked: 0, changes: 0 }
	record.askWith(() => seen.asked++)
	record.onChange(() => seen.changes++)
	return { kept, record, seen }
}

test('a folder with a lane’s name is one until the server has said, and a person’s own isn’t from then on', () => {
	const { kept, record, seen } = setUp()
	expect([LANE, OWN].map((path) => record.has(path))).toEqual([true, true])
	expect(seen).toEqual({ asked: 2, changes: 0 })
	record.answered(['Calendar/Lanes/plan the week x7Qa'], [], record.unknown())
	expect([LANE, OWN].map((path) => record.has(path))).toEqual([true, false])
	expect(seen).toEqual({ asked: 2, changes: 1 })
	// The same answer again changes nothing, and it's known at the next start, before sync has connected.
	record.answered(['Calendar/Lanes/plan the week x7Qa'], [], record.unknown())
	const next = setUp(kept)
	expect([LANE, OWN, OWN.toUpperCase()].map((path) => next.record.has(path))).toEqual([true, false, false])
	expect([seen.changes, next.seen.asked]).toEqual([1, 0])
})

test('a note in no such folder is never asked about, and a lane inside a person’s own folder is a lane', () => {
	const { record, seen } = setUp()
	expect(['Calendar/Lanes/Gym.md', 'Calendar/Bowling club/Gym.md', 'Calendar/Lanes/bowling/Gym.md', 'Gym.md'].map((path) => record.has(path))).toEqual([false, false, false, false])
	expect(seen.asked).toBe(0)
	record.has(OWN)
	record.answered(['Calendar/Lanes/Bowling club/Lanes/trips x7Qa'], [], record.unknown())
	expect(record.has('Calendar/Lanes/Bowling club/Lanes/trips x7Qa/a.md')).toBe(true)
})

test('a folder that came up after the question isn’t judged by its answer', () => {
	const { record } = setUp()
	const about = record.unknown()
	expect(record.has(LANE)).toBe(true)
	record.answered([], [], about)
	expect(record.has(LANE)).toBe(true)
	expect(record.unknown()).toEqual(['calendar/lanes/plan the week x7qa'])
})

test('with nobody to ask a folder is no lane, but one the server named before', () => {
	const { record, seen } = setUp()
	record.answered(['Calendar/Lanes/plan the week x7Qa'], [], [])
	expect(record.has(OWN)).toBe(true)
	seen.changes = 0
	record.askWith(null)
	expect(seen.changes).toBe(1)
	expect([LANE, OWN].map((path) => record.has(path))).toEqual([true, false])
})

test('before anybody could say, as the calendar starts before sync, a folder with a lane’s name is one; once there is somebody to ask, all look again', () => {
	const record = new LaneRecord({ loadLocalStorage: () => null, saveLocalStorage: () => {} })
	let changes = 0
	record.onChange(() => changes++)
	expect([LANE, OWN].map((path) => record.has(path))).toEqual([true, true])
	// Sync isn't set up here.
	record.askWith(null)
	expect([changes, record.has(LANE), record.has(OWN)]).toEqual([1, false, false])
	// And then it is.
	record.askWith(() => {})
	expect([changes, record.has(LANE), record.has(OWN)]).toEqual([2, true, true])
})

test('what is kept can’t be read: nothing is known', () => {
	for (const kept of ['x', 3, { lanes: 'x', others: [4] }]) expect(setUp({ 'oxidian-lane-folders': kept }).record.unknown()).toEqual([])
})
