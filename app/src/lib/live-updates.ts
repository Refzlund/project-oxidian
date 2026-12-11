/*
	──────────────────────────────
	   Live updates while open
	──────────────────────────────
	While the app is open on screen it listens on a live connection to the server, which sends this phone's
	subscription changes the moment they happen. Each one makes the app fetch what changed, so a change on the
	computer shows in about a second instead of waiting for Google's push. Closed or in the background, the app
	relies on the push again (Android allows no lasting connection there).

	→ KEY: the socket only listens. The server closes a phone's socket that sends anything but its keep-alive
	  `ping` (answered `pong` by Cloudflare itself), and sends it nothing but its own subscriptions' changes.
	→ GOTCHA: a server before 0.1.26 refuses a phone at the ticket (`forbidden`), and one that removed the phone
	  refuses there too or closes its socket (4001/4003). Each stops the retries until the next start; the push
	  still brings every change.
	→ GOTCHA: typing in a note the phone shows sends a change per keystroke. Fetches are one at a time with at
	  least `FETCH_GAP_MS` between them, so a burst costs one fetch now and one at its end.
*/

/** What a live connection needs from the app; injected so the tests can drive it. */
export interface LiveDeps {
	/** A fresh connection address with its ticket (native `liveSocket`); rejects when it can't have one. */
	url(): Promise<string>
	/** Fetches what changed (native `refresh`). */
	refresh(): Promise<void>
	/** Opens a socket. */
	open(url: string): LiveSocket
	/** Runs `fn` after `ms`; returns a cancel. */
	after(ms: number, fn: () => void): () => void
}

/** The part of a WebSocket this uses. */
export interface LiveSocket {
	onopen: (() => void) | null
	onmessage: ((event: { data: unknown }) => void) | null
	onclose: ((event: { code: number }) => void) | null
	send(data: string): void
	close(code?: number, reason?: string): void
}

/** How often the socket is pinged, and how long a pong may take before the socket counts as dead. */
export const PING_EVERY_MS = 25_000
export const PONG_WITHIN_MS = 10_000
/** The longest wait between reconnects (doubling from 1 s). */
export const MAX_BACKOFF_MS = 30_000
/** The least time between the end of one fetch and the start of the next. */
export const FETCH_GAP_MS = 1_000

/** Close codes after which retrying can't help until the app starts listening again. */
const REFUSED_CLOSE = new Set([4001, 4003])
/** Ticket refusals (the native error's code) after which retrying can't help until the next start. */
const REFUSED_TICKET = /\b(forbidden|unauthorized|revoked|not-paired)\b/

/** One live connection, started when the app shows and stopped when it hides. */
export class LiveUpdates {
	#deps: LiveDeps
	#running = false
	/** Bumped by every start and stop, so a connect still waiting for its ticket knows it was overtaken. */
	#generation = 0
	#socket: LiveSocket | null = null
	#backoff = 1_000
	/** Cancel the pending reconnect, ping, pong wait and fetch gap. */
	#retryDue: (() => void) | null = null
	#pingDue: (() => void) | null = null
	#pongDue: (() => void) | null = null
	#gapDue: (() => void) | null = null
	#refreshing = false
	#again = false

	/** @param deps - the native calls, the socket and the timer it uses */
	constructor(deps: LiveDeps) {
		this.#deps = deps
	}

	/** Whether it is listening or trying to. */
	get running(): boolean {
		return this.#running
	}

	/** @description Starts listening (no-op while running). */
	start(): void {
		if (this.#running) return
		this.#running = true
		this.#generation++
		this.#backoff = 1_000
		void this.#connect()
	}

	/** @description Stops listening and closes the socket. */
	stop(): void {
		this.#running = false
		this.#generation++
		this.#again = false
		const socket = this.#socket
		this.#drop()
		socket?.close(1000, 'hidden')
	}

	async #connect(): Promise<void> {
		if (!this.#running) return
		const generation = this.#generation
		let url: string
		try {
			url = await this.#deps.url()
		} catch (e) {
			if (generation !== this.#generation) return
			if (REFUSED_TICKET.test(String(e))) {
				// RECOVER: this server doesn't let a phone listen (before 0.1.26), or no longer knows it; pushes work.
				console.warn('[oxidian-companion] live connection refused at the ticket; using pushes', e)
				this.#running = false
				return
			}
			// RECOVER: offline, or the server can't be reached; try again later (the push still works).
			console.warn('[oxidian-companion] no live connection yet', e)
			this.#retry()
			return
		}
		// Stopped, or stopped and started again, while the ticket came: that connect is someone else's now.
		if (generation !== this.#generation || !this.#running) return
		const socket = this.#deps.open(url)
		this.#socket = socket
		socket.onopen = () => {
			if (this.#socket !== socket) return
			this.#backoff = 1_000
			this.#ping(socket)
			// Anything that changed while not connected.
			this.#fetch()
		}
		socket.onmessage = (event) => this.#heard(socket, event.data)
		socket.onclose = (event) => {
			if (this.#socket !== socket) return
			this.#drop()
			if (REFUSED_CLOSE.has(event.code)) {
				// RECOVER: the server closed it for good (the phone was removed); the push brings changes.
				console.warn(`[oxidian-companion] live connection refused (${event.code}); using pushes`)
				this.#running = false
				return
			}
			this.#retry()
		}
	}

	#heard(socket: LiveSocket, data: unknown): void {
		if (this.#socket !== socket) return
		if (data === 'pong') {
			this.#pongDue?.()
			this.#pongDue = null
			return
		}
		if (typeof data !== 'string') return
		let message: { t?: unknown }
		try {
			message = JSON.parse(data)
		} catch {
			// RECOVER: not ours to read; the next change still arrives.
			console.warn('[oxidian-companion] unreadable live message')
			return
		}
		if (message.t === 'sub') this.#fetch()
	}

	#ping(socket: LiveSocket): void {
		this.#pingDue = this.#deps.after(PING_EVERY_MS, () => {
			if (this.#socket !== socket) return
			socket.send('ping')
			this.#pongDue?.()
			this.#pongDue = this.#deps.after(PONG_WITHIN_MS, () => {
				if (this.#socket !== socket) return
				// No answer: the connection died without closing (a phone changing networks). Drop it now rather
				// than wait for a close event a dead network may deliver late, and connect again.
				this.#drop()
				socket.close(4000, 'no pong')
				this.#retry()
			})
			this.#ping(socket)
		})
	}

	/** Forgets the current socket and its timers (its close, if one comes, is then ignored). */
	#drop(): void {
		this.#socket = null
		for (const cancel of [this.#retryDue, this.#pingDue, this.#pongDue, this.#gapDue]) cancel?.()
		this.#retryDue = null
		this.#pingDue = null
		this.#pongDue = null
		this.#gapDue = null
	}

	/** One fetch at a time, `FETCH_GAP_MS` apart; changes meanwhile make exactly one more. */
	#fetch(): void {
		if (this.#refreshing || this.#gapDue) {
			this.#again = true
			return
		}
		this.#refreshing = true
		this.#deps
			.refresh()
			.catch((e) => {
				// RECOVER: the fetch reports its own error to the status; the next change or push tries again.
				console.warn('[oxidian-companion] live fetch failed', e)
			})
			.finally(() => {
				this.#refreshing = false
				if (!this.#running) return
				this.#gapDue = this.#deps.after(FETCH_GAP_MS, () => {
					this.#gapDue = null
					if (!this.#again) return
					this.#again = false
					this.#fetch()
				})
			})
	}

	#retry(): void {
		if (!this.#running) return
		const wait = this.#backoff
		this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF_MS)
		this.#retryDue = this.#deps.after(wait, () => {
			this.#retryDue = null
			void this.#connect()
		})
	}
}

/** @description A browser WebSocket as a `LiveSocket` (the handlers are set after it opens its connection). */
export function browserSocket(url: string): LiveSocket {
	const ws = new WebSocket(url)
	const socket: LiveSocket = {
		onopen: null,
		onmessage: null,
		onclose: null,
		send: (data) => ws.send(data),
		close: (code, reason) => ws.close(code, reason)
	}
	ws.onopen = () => socket.onopen?.()
	ws.onmessage = (event) => socket.onmessage?.(event)
	ws.onclose = (event) => socket.onclose?.(event)
	return socket
}
