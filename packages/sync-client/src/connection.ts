import { decodeFrame, PING, PONG, PROTOCOL_VERSION, type Frame, type ServerMessage } from '@oxidian/protocol';
import type { Api } from './api';
import type { Clock, SocketLike } from './ports';

export interface ConnectionHandlers {
	message(msg: ServerMessage): void;
	frame(frame: Frame): void;
	state(connected: boolean): void;
}

/** The device's one WebSocket: a fresh 60-second ticket per connect, pings, and reconnecting with backoff. */
export class Connection {
	private socket: SocketLike | null = null;
	private stopped = true;
	private backoff = 500;
	private cancelPing: (() => void) | null = null;
	private cancelRetry: (() => void) | null = null;
	private cancelPongWait: (() => void) | null = null;
	connected = false;

	constructor(
		private readonly api: Api,
		private readonly open: (url: string) => SocketLike,
		private readonly clock: Clock,
		private readonly handlers: ConnectionHandlers
	) {}

	start(): void {
		if (!this.stopped) return;
		this.stopped = false;
		void this.connect();
	}

	stop(): void {
		this.stopped = true;
		this.cancelRetry?.();
		this.cancelPing?.();
		this.socket?.close(1000, 'stopped');
		this.socket = null;
		this.setConnected(false);
	}

	/**
	 * @description The network came back, or the app is in front again: a socket that's down reconnects now, with
	 *   the backoff started over (it may have grown to 30 s while the network was gone), and one that looks open is
	 *   pinged, so a socket that died while asleep is found within the 10-second pong wait rather than up to 35 s on.
	 *   A connect already under way (a ticket asked for, a socket not yet welcomed) is left to finish.
	 */
	nudge(): void {
		if (this.stopped) return;
		if (this.connected && this.socket) return this.ping(this.socket);
		if (this.connecting || this.socket) return;
		this.cancelRetry?.();
		this.cancelRetry = null;
		this.backoff = 500;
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
		if (this.stopped) return;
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
		if (this.stopped) return;
		const ws = this.open(this.api.socketUrl(ticket));
		ws.binaryType = 'arraybuffer';
		this.socket = ws;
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
			this.cancelPing?.();
			this.cancelPongWait?.();
			this.cancelPongWait = null;
			this.setConnected(false);
			// Removed devices and outdated clients don't retry.
			if (ev.code === 4003 || ev.code === 4026 || ev.code === 4001) {
				this.stopped = true;
				return;
			}
			this.retry();
		};
		ws.onerror = () => {};
	}

	private retry(): void {
		if (this.stopped) return;
		const wait = this.backoff;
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
