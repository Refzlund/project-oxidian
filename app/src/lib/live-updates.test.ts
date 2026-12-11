import { expect, test } from 'bun:test'
import { FETCH_GAP_MS, LiveUpdates, MAX_BACKOFF_MS, PING_EVERY_MS, PONG_WITHIN_MS, type LiveSocket } from './live-updates'

/** A socket the test drives: what was sent, and whether it was closed. `dead` swallows its close event. */
class FakeSocket implements LiveSocket {
	onopen: (() => void) | null = null
	onmessage: ((event: { data: unknown }) => void) | null = null
	onclose: ((event: { code: number }) => void) | null = null
	sent: string[] = []
	closed: number | null = null
	dead = false
	constructor(readonly url: string) {}
	send(data: string) {
		this.sent.push(data)
	}
	close(code = 1000) {
		this.closed = code
		if (!this.dead) this.onclose?.({ code })
	}
}

const sub = (id = 'cal') => ({ data: JSON.stringify({ t: 'sub', id, version: 4, added: [], changed: [], removed: [] }) })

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
		/** Moves the clock, running what's due (in order). */
		async advance(ms: number) {
			const end = now + ms
			for (;;) {
				const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
				if (!next) break
				now = next.at
				next.live = false
				next.fn()
				await flush()
			}
			now = end
			await flush()
		},
		flush
	}
}

test('a change heard fetches at once; a burst of changes costs one fetch now and one at its end', async () => {
	const t = setup()
	t.live.start()
	await t.flush()
	const socket = t.sockets[0]
	socket.onopen?.()
	// Opening fetches once: whatever changed while not listening.
	expect(t.fetches()).toBe(1)
	await t.done()
	await t.advance(FETCH_GAP_MS)

	socket.onmessage?.(sub())
	expect(t.fetches()).toBe(2)
	// Typing: a change per keystroke, during the fetch and the gap after it.
	for (let i = 0; i < 25; i++) socket.onmessage?.(sub())
	await t.done()
	for (let i = 0; i < 5; i++) socket.onmessage?.(sub())
	expect(t.fetches()).toBe(2)
	await t.advance(FETCH_GAP_MS)
	expect(t.fetches()).toBe(3)
	await t.done()
	await t.advance(FETCH_GAP_MS * 5)
	expect(t.fetches()).toBe(3)
	// Anything else on the socket is not a change.
	socket.onmessage?.({ data: JSON.stringify({ t: 'head', head: 9 }) })
	socket.onmessage?.({ data: 'not json' })
	expect(t.fetches()).toBe(3)
})

test('it pings; a socket that stops answering is dropped at once, even when its close never comes', async () => {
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

	// The network died: no pong, and the close event never arrives.
	t.sockets[0].dead = true
	await t.advance(PING_EVERY_MS - PONG_WITHIN_MS)
	expect(t.sockets[0].sent).toEqual(['ping', 'ping'])
	await t.advance(PONG_WITHIN_MS)
	expect(t.sockets[0].closed).toBe(4000)
	await t.advance(1_000)
	expect(t.sockets).toHaveLength(2)
	// The old socket's messages no longer count.
	t.sockets[1].onopen?.()
	await t.done()
	await t.advance(FETCH_GAP_MS)
	const before = t.fetches()
	t.sockets[0].onmessage?.(sub())
	expect(t.fetches()).toBe(before)
})

test('a quick hide and show while the ticket comes opens one socket, not two', async () => {
	let release: ((url: string) => void) | null = null
	const t = setup({ url: () => new Promise<string>((resolve) => (release = resolve)) })
	t.live.start()
	const first = release!
	t.live.stop()
	t.live.start()
	const second = release!
	first('wss://server/socket?ticket=old')
	second('wss://server/socket?ticket=new')
	await t.flush()
	expect(t.sockets.map((s) => s.url)).toEqual(['wss://server/socket?ticket=new'])
})

test('offline retries with a growing wait; a refused ticket (a server before 0.1.26) or socket stops it; stop closes', async () => {
	let answer: 'offline' | 'forbidden' | 'ok' = 'offline'
	const t = setup({
		url: async () => {
			if (answer === 'ok') return 'wss://server/socket'
			throw new Error(`live-socket: ${answer}`)
		}
	})
	t.live.start()
	await t.flush()
	await t.advance(1_000)
	await t.advance(2_000)
	expect(t.live.running).toBe(true)
	answer = 'ok'
	await t.advance(4_000)
	expect(t.sockets).toHaveLength(1)
	expect(MAX_BACKOFF_MS).toBe(30_000)

	// The phone was removed: the server closes the socket for good.
	t.sockets[0].close(4003)
	await t.advance(60_000)
	expect(t.sockets).toHaveLength(1)
	expect(t.live.running).toBe(false)

	// An older server refuses the ticket: no more tries until started again.
	answer = 'forbidden'
	t.live.start()
	await t.flush()
	await t.advance(120_000)
	expect(t.live.running).toBe(false)
	expect(t.sockets).toHaveLength(1)

	answer = 'ok'
	t.live.start()
	await t.flush()
	expect(t.sockets).toHaveLength(2)
	t.live.stop()
	expect(t.sockets[1].closed).toBe(1000)
	await t.advance(60_000)
	expect(t.sockets).toHaveLength(2)
})
