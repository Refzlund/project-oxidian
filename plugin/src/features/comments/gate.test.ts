import { expect, test } from 'bun:test'
import type { FileBuilds } from '@oxidian/protocol'
import { BuildGate, gateReason } from './gate'

test("the message names how many devices haven't updated", () => {
	expect(gateReason(null)).toBeNull()
	expect(gateReason({ devices: 3, behind: 0 })).toBeNull()
	expect(gateReason({ devices: 3, behind: 1 })).toBe('Waiting for 1 device to update')
	expect(gateReason({ devices: 3, behind: 2 })).toBe('Waiting for 2 devices to update')
})

test('without sync, or for a file sync has never seen, there is nobody to wait for', async () => {
	expect(new BuildGate(null).reason('a.md')).toBeNull()
	const gate = new BuildGate({ synced: () => false, builds: () => Promise.reject(new Error('never asked')) })
	await gate.check('a.md')
	expect(gate.reason('a.md')).toBeNull()
})

test('a synced file waits for the first answer, then follows it; a fresh answer is not asked again', async () => {
	let answer: FileBuilds = { devices: 2, behind: 1 }
	let asked = 0
	let now = 0
	const gate = new BuildGate({ synced: () => true, builds: async () => (asked++, answer) }, () => now)
	expect(gate.reason('a.md')).toMatch(/^Checking/)

	await Promise.all([gate.check('a.md'), gate.check('a.md')])
	expect(asked).toBe(1)
	expect(gate.reason('a.md')).toBe('Waiting for 1 device to update')

	answer = { devices: 2, behind: 0 }
	await gate.check('a.md')
	expect(asked).toBe(1)
	now = 10 * 60 * 1000
	await gate.check('a.md')
	expect(gate.reason('a.md')).toBeNull()
})

test('an unreachable server keeps a known answer, and refuses when there is none', async () => {
	let fail = false
	let now = 0
	const gate = new BuildGate({ synced: () => true, builds: async () => {
		if (fail) throw new Error('offline')
		return { devices: 1, behind: 0 }
	} }, () => now)
	const warn = console.warn
	console.warn = () => {}
	try {
		fail = true
		await gate.check('b.md')
		expect(gate.reason('b.md')).toMatch(/^Can't reach/)

		fail = false
		await gate.check('b.md')
		expect(gate.reason('b.md')).toBeNull()

		fail = true
		now = 10 * 60 * 1000
		await gate.check('b.md')
		expect(gate.reason('b.md')).toBeNull()
	} finally {
		console.warn = warn
	}
})
