import { DurableObject } from 'cloudflare:workers';
import { PING, PONG, type Principal } from '@oxidian/protocol';
import { CALLS_SAVED_AFTER_MS } from '../core/agents';
import { callCore, type RpcReply } from '../core/rpc';
import type { Sql, SqlValue } from '../core/sql';
import { RelayClient, relayAddress, relaySettingProblem } from '../core/push';
import { VaultCore, type Conn } from '../core/vault';

interface Attachment {
	principal: Principal;
	open: string[];
}

interface Env {
	CHUNKS: R2Bucket;
	/** The push relay (`relayAddress`): unset for Uidini's, `off` for none, or another relay's address. */
	PUSH_RELAY?: string;
}

/**
 * One vault. A shell around VaultCore: SQLite from the Durable Object's storage, and hibernating WebSockets whose
 * open notes live in each socket's attachment, so they survive the object sleeping.
 */
export class VaultRoom extends DurableObject<Env> {
	private readonly core: VaultCore;
	private readonly conns = new WeakMap<WebSocket, Conn>();
	/** Until what was counted is written down (`saveCountsSoon`). */
	private saving: ReturnType<typeof setTimeout> | undefined;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const storage = ctx.storage;
		let depth = 0;
		const sql: Sql = {
			all: <T>(query: string, ...params: SqlValue[]) => storage.sql.exec(query, ...params).toArray() as T[],
			run: (query: string, ...params: SqlValue[]) => {
				const cursor = storage.sql.exec(query, ...params);
				cursor.toArray();
				return cursor.rowsWritten;
			},
			tx<T>(fn: () => T): T {
				if (depth > 0) return fn();
				depth++;
				try {
					return storage.transactionSync(fn);
				} finally {
					depth--;
				}
			}
		};
		const relayProblem = relaySettingProblem(env.PUSH_RELAY);
		// REPORT: a mistyped setting turns push off; saying so once per start is how the operator finds out.
		if (relayProblem) console.error(`[oxidian-server] ${relayProblem}`);
		const relayUrl = relayAddress(env.PUSH_RELAY);
		const relay = relayUrl ? new RelayClient(sql, relayUrl) : null;
		this.core = new VaultCore(sql, {
			conns: () => ctx.getWebSockets().map((ws) => this.wrap(ws)),
			// After the response, so a slow relay never holds up a request.
			push: relay ? (device, token) => ctx.waitUntil(relay.wake(device, token)) : undefined
		});
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
	}

	/** Every HTTP call from the Worker comes through here, limited to the methods in RPC_METHODS. */
	async call(method: string, args: unknown[]): Promise<RpcReply> {
		const reply = callCore(this.core, method, args);
		await this.schedule();
		return reply;
	}

	/** The 30-second waits end here, even when nobody is connected. */
	async alarm(): Promise<void> {
		// An alarm is billed as a request too.
		this.core.meter.request();
		this.core.tick();
		this.core.tidy();
		// The daily clean-up: the vault picks the chunks, storage deletes them, the vault forgets them.
		const vault = this.core.gcDue() ? this.core.vaultId() : null;
		if (vault) {
			const hashes = this.core.collectGarbage();
			for (let i = 0; i < hashes.length; i += 1000) {
				const batch = hashes.slice(i, i + 1000);
				await this.env.CHUNKS.delete(batch.map((h) => `${vault}/${h}`));
				this.core.chunksDeleted(batch);
			}
		}
		await this.schedule();
	}

	/**
	 * Agents' requests and the rows written are counted in memory, which a sleep forgets: a moment after the last request the
	 * counts are written. By a timer rather than the alarm, which is billed as a write and a request each time; the object sleeps
	 * no sooner than ten seconds after a request anyway, and never with a timer waiting.
	 */
	private saveCountsSoon(): void {
		if (!this.core.countsUnsaved()) return;
		clearTimeout(this.saving);
		this.saving = setTimeout(() => this.core.saveCounts(), CALLS_SAVED_AFTER_MS);
	}

	/** After every request, message and alarm: when the vault next has work by itself. */
	private async schedule(): Promise<void> {
		this.saveCountsSoon();
		const due = this.core.nextDue();
		if (due === null) return;
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > due) {
			await this.ctx.storage.setAlarm(due);
			// Setting an alarm is billed as a row written.
			this.core.meter.write();
		}
	}

	/** A socket the Worker already checked the ticket for. */
	async fetch(request: Request): Promise<Response> {
		const principal = JSON.parse(new URL(request.url).searchParams.get('principal') ?? 'null') as Principal | null;
		if (!principal) return new Response('no principal', { status: 400 });
		this.core.meter.request();
		const pair = new WebSocketPair();
		const server = pair[1];
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({ principal, open: [] } satisfies Attachment);
		this.core.connected(this.wrap(server));
		return new Response(null, { status: 101, webSocket: pair[0] });
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		this.core.message(this.wrap(ws), typeof message === 'string' ? message : new Uint8Array(message));
		await this.schedule();
	}

	webSocketClose(ws: WebSocket): void {
		this.conns.delete(ws);
	}

	webSocketError(ws: WebSocket): void {
		this.conns.delete(ws);
	}

	private wrap(ws: WebSocket): Conn {
		const hit = this.conns.get(ws);
		if (hit) return hit;
		const att = ws.deserializeAttachment() as Attachment;
		const open = new Set(att.open);
		const conn: Conn = {
			principal: att.principal,
			open,
			send: (data) => {
				try {
					ws.send(data);
				} catch {
					// closed under us; the close handler cleans up
				}
			},
			close: (code, reason) => ws.close(code, reason),
			save: () => ws.serializeAttachment({ principal: att.principal, open: [...open] } satisfies Attachment)
		};
		this.conns.set(ws, conn);
		return conn;
	}
}
