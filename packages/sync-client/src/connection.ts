import { decodeFrame, PING, PONG, PROTOCOL_VERSION, type Frame, type ServerMessage } from '@oxidian/protocol';
import type { Api } from './api';
import type { Clock, SocketLike } from './ports';

export interface ConnectionHandlers {
	message(msg: ServerMessage): void;
	frame(frame: Frame): void;
	state(connected: boolean): void;
}

/**
 * When a socket counts as blocked (a proxy that lets HTTP through and nothing else): this many tries in a row whose
 * ticket came and whose welcome never did, on a connection that never had one. Each try costs the server a ticket, so it
 * is then tried this seldom.
 */
const BLOCKED_TRIES = 5;
const BLOCKED_RETRY_MS = 60 * 60_000;
/** A socket that neither opens nor closes (such a proxy holding it) is given up after this long. */
const WELCOME_MS = 30_000;

/** The device's one WebSocket: a fresh 60-second ticket per connect, pings, and reconnecting with backoff. */
export class Connection {
	private socket: SocketLike | null = null;
	private halted = true;
	private backoff = 500;
	private cancelPing: (() => void) | null = null;
	private cancelRetry: (() => void) | null = null;
	private cancelPongWait: (() => void) | null = null;
	private cancelWelcome: (() => void) | null = null;
	connected = false;
	/** Tries in a row without a welcome though the ticket came, until the first welcome (then -1: this network carries it). */
	private unwelcomed = 0;

	/** The socket doesn't get through here (`BLOCKED_TRIES`), so it's tried once an hour. Only with `giveUp`. */
	get blocked(): boolean {
		return this.giveUp && this.unwelcomed >= BLOCKED_TRIES;
	}

	/**
	 * Whether this connection won't connect again by itself: not started, stopped, or closed by the server for good
	 * (this device removed, or its Oxidian too old). Nothing else should try to reach the server for it then.
	 */
	get stopped(): boolean {
		return this.halted;
	}

	constructor(
		private readonly api: Api,
		private readonly open: (url: string) => SocketLike,
		private readonly clock: Clock,
		private readonly handlers: ConnectionHandlers,
		/** Stop trying a socket that never works, but for once an hour (`blocked`): for a client that polls cheaply without one. */
		private readonly giveUp = false
	) {}

	start(): void {
		if (!this.halted) return;
		this.halted = false;
		void this.connect();
	}

	stop(): void {
		this.halted = true;
		this.cancelRetry?.();
		this.cancelPing?.();
		this.cancelWelcome?.();
		this.socket?.close(1000, 'stopped');
		this.socket = null;
		this.setConnected(false);
	}

	/**
	 * @description The network came back, or the app is in front again: a socket that's down reconnects now, and one
	 *   that looks open is pinged, so a socket that died while asleep is found within the 10-second pong wait rather
	 *   than up to 35 s on. A connect already under way (a ticket asked for, a socket not yet welcomed) is left to
	 *   finish.
	 * @param fresh - the backoff starts over (it may have grown to 30 s while the network was gone). False when the
	 *   network is only known to carry HTTP: a socket blocked there (a proxy) then still backs off, rather than being
	 *   retried each time a request gets through.
	 */
	nudge(fresh = true): void {
		if (this.halted) return;
		if (this.connected && this.socket) return this.ping(this.socket);
		if (this.connecting || this.socket || (!fresh && this.blocked)) return;
		if (fresh && this.blocked) this.unwelcomed = 0;
		this.cancelRetry?.();
		this.cancelRetry = null;
		if (fresh) this.backoff = 500;
		void this.connect();
	}

	send(data: string | Uint8Array): boolean {
		if (!this.connected || !this.socket) return false;
		this.socket.send(data);
		return true;
	}

	/** A ticket is being asked for (see `nudge`). */
	private connecting = false;

	private async connect(): Promise<void> {
		if (this.halted) return;
		this.cancelRetry = null;
		let ticket: string;
		this.connecting = true;
		try {
			ticket = await this.api.ticket();
		} catch {
			this.retry();
			return;
		} finally {
			this.connecting = false;
		}
		if (this.halted) return;
		if (this.unwelcomed >= 0) this.unwelcomed++;
		let ws: SocketLike;
		try {
			ws = this.open(this.api.socketUrl(ticket));
		} catch (e) {
			if (!this.giveUp) throw e;
			// RECOVER: no socket to be had here (a runtime without WebSocket): the log is read over HTTP meanwhile.
			return this.retry();
		}
		ws.binaryType = 'arraybuffer';
		this.socket = ws;
		if (this.giveUp)
			this.cancelWelcome = this.clock.after(WELCOME_MS, () => {
				if (this.socket !== ws || this.connected) return;
				this.socket = null;
				ws.close(4000, 'no welcome');
				this.retry();
			});
		ws.onopen = () => {
			ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION }));
		};
		ws.onmessage = (ev) => {
			const data = ev.data;
			if (data === PONG) {
				this.cancelPongWait?.();
				this.cancelPongWait = null;
				return;
			}
			if (typeof data === 'string') {
				let msg: ServerMessage;
				try {
					msg = JSON.parse(data);
				} catch {
					return;
				}
				if (msg.t === 'welcome') {
					this.backoff = 500;
					this.unwelcomed = -1;
					this.cancelWelcome?.();
					this.setConnected(true);
					this.schedulePing();
				}
				this.handlers.message(msg);
				return;
			}
			const frame = decodeFrame(data instanceof ArrayBuffer ? data : (data as Uint8Array));
			if (frame) this.handlers.frame(frame);
		};
		ws.onclose = (ev) => {
			if (this.socket !== ws) return;
			this.socket = null;
			this.cancelWelcome?.();
			this.cancelPing?.();
			this.cancelPongWait?.();
			this.cancelPongWait = null;
			this.setConnected(false);
			// Removed devices and outdated clients don't retry.
			if (ev.code === 4003 || ev.code === 4026 || ev.code === 4001) {
				this.halted = true;
				return;
			}
			this.retry();
		};
		ws.onerror = () => {};
	}

	private retry(): void {
		if (this.halted) return;
		const wait = this.blocked ? BLOCKED_RETRY_MS : this.backoff;
		this.backoff = Math.min(this.backoff * 2, 30_000);
		this.cancelRetry = this.clock.after(wait, () => void this.connect());
	}

	private schedulePing(): void {
		this.cancelPing?.();
		this.cancelPing = this.clock.after(25_000, () => {
			const ws = this.socket;
			if (this.connected && ws) this.ping(ws);
			this.schedulePing();
		});
	}

	/** Pings `ws`: no answer in 10 seconds, and the socket is dead even if it looks open. Dropped, and reconnected. */
	private ping(ws: SocketLike): void {
		ws.send(PING);
		this.cancelPongWait ??= this.clock.after(10_000, () => {
			this.cancelPongWait = null;
			if (this.socket !== ws) return;
			this.socket = null;
			this.setConnected(false);
			ws.close(4000, 'no pong');
			this.retry();
		});
	}

	private setConnected(value: boolean): void {
		if (this.connected === value) return;
		this.connected = value;
		this.handlers.state(value);
	}
}
