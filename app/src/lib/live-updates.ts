/*
	──────────────────────────────
	   Live updates while open
	──────────────────────────────
	While the app is open on screen it listens on a live connection to the server, which sends this phone's
	subscription changes the moment they happen. Each one makes the app fetch what changed (one quick request),
	so a change on the computer shows in about a second instead of waiting for Google's push. Closed or in the
	background, the app relies on the push again (Android allows no lasting connection there).

	→ KEY: the socket only listens. The server closes a phone's socket that sends anything but its keep-alive
	  `ping` (answered `pong` by Cloudflare itself), and sends it nothing but its own subscriptions' changes.
	→ GOTCHA: a server before 0.1.26 refuses a phone's socket (close code 4003), as does one that unpaired it
	  (4001). Those stop the retries until the next start; the push still brings every change.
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

/** Close codes after which retrying can't help until the app starts listening again. */
const REFUSED = new Set([4001, 4003])

/** One live connection, started when the app shows and stopped when it hides. */
export class LiveUpdates {
	#deps: LiveDeps
	#running = false
	#socket: LiveSocket | null = null
	#backoff = 1_000
	/** Cancels the pending reconnect. */
	#retryDue: (() => void) | null = null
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
		this.#backoff = 1_000
		void this.#connect()
	}

	/** @description Stops listening and closes the socket. */
	stop(): void {
		this.#running = false
		this.#clearTimers()
		const socket = this.#socket
		this.#socket = null
		socket?.close(1000, 'hidden')
	}

	async #connect(): Promise<void> {
		if (!this.#running) return
		let url: string
		try {
			url = await this.#deps.url()
		} catch (e) {
			// RECOVER: offline, or the server can't be reached; try again later (the push still works).
			console.warn('[oxidian-companion] no live connection yet', e)
			this.#retry()
			return
		}
		if (!this.#running) return
		const socket = this.#deps.open(url)
		this.#socket = socket
		socket.onopen = () => {
			this.#backoff = 1_000
			this.#ping(socket)
			// Anything that changed while not connected.
			this.#fetch()
		}
		socket.onmessage = (event) => this.#heard(socket, event.data)
		socket.onclose = (event) => {
			if (this.#socket !== socket) return
			this.#socket = null
			this.#clearTimers()
			if (REFUSED.has(event.code)) {
				// RECOVER: this server doesn't let a phone listen (or unpaired it); the push brings changes.
				console.warn(`[oxidian-companion] live connection refused (${event.code}); using pushes`)
				this.#running = false
				return
			}
			this.#retry()
		}
	}

	#heard(socket: LiveSocket, data: unknown): void {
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
		if (message.t === 'sub' && this.#socket === socket) this.#fetch()
	}

	/** Cancels the dead-socket timer once the pong comes. */
	#pongDue: (() => void) | null = null

	/** Cancels the next ping. */
	#pingDue: (() => void) | null = null

	#ping(socket: LiveSocket): void {
		this.#pingDue = this.#deps.after(PING_EVERY_MS, () => {
			if (this.#socket !== socket) return
			socket.send('ping')
			this.#pongDue?.()
			this.#pongDue = this.#deps.after(PONG_WITHIN_MS, () => {
				// No answer: the connection died without closing (a phone changing networks). Start again.
				if (this.#socket === socket) socket.close(4000, 'no pong')
			})
			this.#ping(socket)
		})
	}

	/** One fetch at a time; changes that come during it make exactly one more. */
	#fetch(): void {
		if (this.#refreshing) {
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
				if (this.#again) {
					this.#again = false
					this.#fetch()
				}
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

	#clearTimers(): void {
		this.#retryDue?.()
		this.#retryDue = null
		this.#pingDue?.()
		this.#pingDue = null
		this.#pongDue?.()
		this.#pongDue = null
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
