import type { Server, ServerWebSocket } from 'bun';
import { PING, PONG, type Principal } from '@oxidian/protocol';
import { callCore } from '../core/rpc';
import { VaultCore, type Conn } from '../core/vault';
import { handle, type Blobs, type Platform } from '../http/router';
import { bunSql } from './bun-sql';
import { verifyToken } from '../http/tokens';
import { memoryStateStore, ServerSetup } from '../http/claim';

interface SocketData {
	vault: string;
	principal: Principal;
	open: Set<string>;
	conn?: Conn;
}

export interface LocalServer {
	url: string;
	core(vault: string): VaultCore;
	/** Every byte sent to a person's devices (HTTP responses and socket frames), for leak tests. */
	sentTo(person: string): Uint8Array[];
	/** The same for one device, or one agent's machine (which signs in as its person, so `sentTo` can't tell them apart). */
	sentToDevice(device: string): Uint8Array[];
	blobs: Map<string, Uint8Array>;
	setup: ServerSetup;
	/** Runs each vault's daily clean-up when due, as the Durable Object's alarm does. */
	collect(): void;
	/** Every wake sent to the push relay: device and token. */
	pushes: { device: string; token: string }[];
	/** Moves the server's clock on, then runs what came due (the 30-second waits). */
	advance(ms: number): void;
	stop(): Promise<void>;
}

/**
 * The same router and vault code as the Worker, on Bun: SQLite in memory, chunks in a Map, real HTTP and real
 * WebSockets. End-to-end tests run several sync engines against it.
 */
export function startLocalServer(
	options: {
		secret?: string;
		setupKey?: string;
		port?: number;
		repo?: string;
		noteLogMs?: number;
		fetchOut?: (url: string) => Promise<Response>;
		/** The `oxidian` program to hand out (`Platform.program`); none: as a server built without one. */
		program?: Platform['program'];
		/**
		 * Where the vaults' clock starts (ms since the epoch); it runs on in real time from there, and `advance` moves
		 * it further. Unset: today's real time. A test whose answers depend on the date (`today()`, midnight) pins it,
		 * or it passes or fails with the calendar.
		 */
		startAt?: number;
	} = {}
): LocalServer {
	const vaults = new Map<string, VaultCore>();
	const sockets = new Map<string, Set<ServerWebSocket<SocketData>>>();
	const sent = new Map<string, Uint8Array[]>();
	const store = new Map<string, Uint8Array>();
	const record = ({ person, device }: Principal, data: string | Uint8Array) => {
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
		// People's and devices' ids are both random, so one map holds both.
		for (const who of [person, device]) {
			const list = sent.get(who);
			if (list) list.push(bytes);
			else sent.set(who, [bytes]);
		}
	};

	const pushes: { device: string; token: string }[] = [];
	// → NOTE: this clock (vaults and invites) is the one that moves; sign-in tokens and request times are still
	//   checked against the real one.
	let offset = options.startAt === undefined ? 0 : options.startAt - Date.now();
	const now = () => Date.now() + offset;
	const core = (id: string) => {
		let v = vaults.get(id);
		if (!v) {
			v = new VaultCore(bunSql(), {
				now,
				noteLogMs: options.noteLogMs,
				conns: () => [...(sockets.get(id) ?? [])].map((ws) => ws.data.conn!).filter(Boolean),
				push: (device, token) => pushes.push({ device, token })
			});
			vaults.set(id, v);
		}
		return v;
	};

	const collect = () => {
		for (const [id, v] of vaults) {
			if (!v.gcDue()) continue;
			// All the rounds it has room for at once: nobody waits here.
			do {
				const hashes = v.collectGarbage();
				for (const h of hashes) store.delete(`${id}/${h}`);
				v.chunksDeleted(hashes);
			} while (v.cleanUp.underWay() && v.meter.spare() > 0);
		}
	};

	const blobs: Blobs = {
		async put(key, bytes) {
			store.set(key, bytes.slice());
		},
		async get(key) {
			return store.get(key) ?? null;
		},
		async body(key) {
			const bytes = store.get(key);
			return bytes ? { body: bytes, size: bytes.byteLength } : null;
		}
	};

	const setup = new ServerSetup(memoryStateStore(), () => now());
	let server: Server<SocketData>;
	const platform: Platform = {
		vault: (id) => ({ call: async (method, args) => structuredClone(callCore(core(id), method, structuredClone(args))) }),
		blobs,
		vaults: {
			has: async (id) => !!vaults.get(id)?.people.isSetUp(),
			add: async () => {}
		},
		setup,
		secret: options.secret,
		setupKey: options.setupKey ?? 'local-setup',
		repo: options.repo,
		fetchOut: options.fetchOut,
		program: options.program,
		upgrade(request, vault, principal) {
			const ok = server.upgrade(request, { data: { vault, principal, open: new Set<string>() } });
			return ok ? (undefined as unknown as Response) : new Response('upgrade failed', { status: 400 });
		}
	};

	server = Bun.serve<SocketData>({
		port: options.port ?? 0,
		hostname: '127.0.0.1',
		async fetch(request) {
			const response = await handle(request, platform);
			// For leak tests: every byte a signed-in person's devices are sent, over HTTP as well as sockets.
			const auth = request.headers.get('authorization') ?? '';
			const vault = /\/api\/vaults\/([^/]+)\//.exec(new URL(request.url).pathname)?.[1];
			if (response && auth.startsWith('Bearer ') && vault) {
				const who = await verifyToken(platform.secret || (await setup.secret()), auth.slice(7), 's', vault);
				if (who) record(who, new Uint8Array(await response.clone().arrayBuffer()));
			}
			return response;
		},
		websocket: {
			open(ws) {
				const set = sockets.get(ws.data.vault) ?? new Set();
				set.add(ws);
				sockets.set(ws.data.vault, set);
				ws.data.conn = {
					principal: ws.data.principal,
					open: ws.data.open,
					send(data) {
						record(ws.data.principal, data);
						ws.send(data);
					},
					close(code, reason) {
						ws.close(code, reason);
					},
					save() {}
				};
				core(ws.data.vault).connected(ws.data.conn);
			},
			message(ws, message) {
				if (message === PING) {
					ws.send(PONG);
					return;
				}
				const data = typeof message === 'string' ? message : new Uint8Array(message);
				core(ws.data.vault).message(ws.data.conn!, data);
			},
			close(ws) {
				sockets.get(ws.data.vault)?.delete(ws);
			}
		}
	});

	// The Durable Object uses an alarm at `nextDue()`; here a timer does the same, ticking a vault only when it's due.
	// → GOTCHA: it ticked every vault every 250 ms, which sent on whatever a request had left waiting. The Durable
	//   Object has no such timer, so there a live note's edit waited for the next request (up to 30 s). Tests that
	//   use the real `noteLogMs` and `liveBatchMs` (e2e-live-calendar) see such a wait only with this timer.
	const ticker = setInterval(() => {
		for (const v of vaults.values()) {
			const due = v.nextDue();
			if (due === null || due > now()) continue;
			v.tick();
			v.tidy();
		}
	}, 250);

	return {
		advance(ms) {
			offset += ms;
			for (const v of vaults.values()) {
				v.tick();
				v.tidy();
			}
			collect();
		},
		url: `http://127.0.0.1:${server.port}`,
		core,
		sentTo: (person) => sent.get(person) ?? [],
		sentToDevice: (device) => sent.get(device) ?? [],
		blobs: store,
		pushes,
		collect,
		setup,
		async stop() {
			clearInterval(ticker);
			await server.stop(true);
		}
	};
}
