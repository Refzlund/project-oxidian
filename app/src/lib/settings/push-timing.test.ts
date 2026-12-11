import { expect, test } from 'bun:test'
import { lastWakeText } from './push-timing'

test('says how long Google and the phone each took', () => {
	expect(lastWakeText({ at: 1, deliveryMs: 640, fetchMs: 1180, ok: true })).toBe('Last update: Google took 0.6 s to deliver it, this phone 1.2 s to fetch it and redraw.')
})

test('without the relay’s time, and when the fetch failed', () => {
	expect(lastWakeText({ at: 1, deliveryMs: null, fetchMs: 8000, ok: false })).toBe('Last update: this phone’s fetch didn’t finish (8.0 s).')
	expect(lastWakeText(null)).toBeNull()
})
