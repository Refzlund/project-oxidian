import { expect, test } from 'bun:test'
import { LiveUpdates, MAX_BACKOFF_MS, PING_EVERY_MS, PONG_WITHIN_MS, type LiveSocket } from './live-updates'

/** A socket the test drives: what was sent, and whether it was closed. */
class FakeSocket implements LiveSocket {
	onopen: (() => void) | null = null
	onmessage: ((event: { data: unknown }) => void) | null = null
	onclose: ((event: { code: number }) => void) | null = null
	sent: string[] = []
	closed: number | null = null
	constructor(readonly url: string) {}
	send(data: string) {
		this.sent.push(data)
	}
	close(code = 1000) {
		this.closed = code
		this.onclose?.({ code })
	}
}

/** A LiveUpdates with a manual clock, counting fetches; `refresh` resolves when the test says. */
function setup(opts: { url?: () => Promise<string> } = {}) {
	let now = 0
	const timers: { at: number; fn: () => void; live: boolean }[] = []
	const sockets: FakeSocket[] = []
	let fetches = 0
	let finish: (() => void) | null = null
	const live = new LiveUpdates({
		url: opts.url ?? (async () => `wss://server/socket?ticket=${sockets.length}`),
		refresh: () => {
			fetches++
			return new Promise<void>((resolve) => (finish = resolve))
		},
		open: (url) => {
			const socket = new FakeSocket(url)
			sockets.push(socket)
			return socket
		},
		after: (ms, fn) => {
			const timer = { at: now + ms, fn, live: true }
			timers.push(timer)
			return () => (timer.live = false)
		}
	})
	const flush = () => new Promise((r) => setTimeout(r, 0))
	return {
		live,
		sockets,
		fetches: () => fetches,
		/** Lets the running fetch finish. */
		async done() {
			finish?.()
			finish = null
			await flush()
		},
		/** Moves the clock, running what's due. */
		async advance(ms: number) {
			now += ms
			for (const t of timers.filter((t) => t.live && t.at <= now)) {
				t.live = false
				t.fn()
			}
			await flush()
		},
		flush
	}
}

test('a change heard on the socket fetches at once; changes during a fetch make exactly one more', async () => {
	const t = setup()
	t.live.start()
	await t.flush()
	const socket = t.sockets[0]
	socket.onopen?.()
	// Opening fetches once: whatever changed while not listening.
	expect(t.fetches()).toBe(1)
	await t.done()

	socket.onmessage?.({ data: JSON.stringify({ t: 'sub', id: 'cal', version: 4, added: [], changed: [], removed: [] }) })
	expect(t.fetches()).toBe(2)
	for (let i = 0; i < 3; i++) socket.onmessage?.({ data: JSON.stringify({ t: 'sub', id: 'cal' }) })
	expect(t.fetches()).toBe(2)
	await t.done()
	expect(t.fetches()).toBe(3)
	await t.done()
	expect(t.fetches()).toBe(3)
	// Anything else on the socket is not a change.
	socket.onmessage?.({ data: JSON.stringify({ t: 'head', head: 9 }) })
	socket.onmessage?.({ data: 'not json' })
	expect(t.fetches()).toBe(3)
})

test('it pings, and a socket that stops answering is replaced', async () => {
	const t = setup()
	t.live.start()
	await t.flush()
	t.sockets[0].onopen?.()
	await t.done()
	await t.advance(PING_EVERY_MS)
	expect(t.sockets[0].sent).toEqual(['ping'])
	t.sockets[0].onmessage?.({ data: 'pong' })
	await t.advance(PONG_WITHIN_MS)
	expect(t.sockets[0].closed).toBeNull()

	await t.advance(PING_EVERY_MS - PONG_WITHIN_MS)
	expect(t.sockets[0].sent).toEqual(['ping', 'ping'])
	await t.advance(PONG_WITHIN_MS)
	expect(t.sockets[0].closed).toBe(4000)
	await t.advance(1_000)
	expect(t.sockets).toHaveLength(2)
})

test('a dropped socket reconnects with a growing wait; a refusal stops it; stop closes it', async () => {
	let fail = true
	const t = setup({ url: async () => (fail ? Promise.reject(new Error('offline')) : 'wss://server/socket') })
	t.live.start()
	await t.flush()
	expect(t.sockets).toHaveLength(0)
	await t.advance(1_000)
	await t.advance(2_000)
	fail = false
	await t.advance(4_000)
	expect(t.sockets).toHaveLength(1)
	expect(MAX_BACKOFF_MS).toBe(30_000)

	// An older server (or an unpaired phone) refuses: no more tries until started again.
	t.sockets[0].close(4003)
	await t.advance(60_000)
	expect(t.sockets).toHaveLength(1)
	expect(t.live.running).toBe(false)

	t.live.start()
	await t.flush()
	expect(t.sockets).toHaveLength(2)
	t.live.stop()
	expect(t.sockets[1].closed).toBe(1000)
	await t.advance(60_000)
	expect(t.sockets).toHaveLength(2)
})
