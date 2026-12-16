/*
	──────────────────────────────
	   A server in front of the server
	──────────────────────────────
	A reverse proxy for the local Oxidian server: everything passes through (method, headers with Host, body,
	WebSockets), unless the test's `intercept` answers a request itself. A join link naming the stand-in makes
	setup, and the engine started on its pairing afterwards, talk to the real server through it, so a test can
	slow chunks down, drop a claim's answer, or answer `/api/health` as an older server.

	→ KEY: the Host header passes through, so the ready vault's join file and setup's pairing name the stand-in, as
	  they would name a real server. The engine started on that pairing must then reach the server through the
	  stand-in too (setup's seed only counts for the same server), sockets included: hence the WebSocket proxy.
*/
import type { ServerWebSocket } from 'bun';

/** What a test's `intercept` may do with a request: answer it (a Response), or let it pass (undefined). */
export type Intercept = (request: Request, url: URL, forward: () => Promise<Response>) => Promise<Response | undefined> | Response | undefined;

/** A socket passing through: the upstream socket, and what came before it opened. */
interface Piped {
	target: string;
	up?: WebSocket;
	queue: (string | Uint8Array<ArrayBuffer>)[];
}

export interface StandIn {
	/** The stand-in's origin (`http://127.0.0.1:<port>`). */
	url: string;
	/** Answers or passes each request; null passes everything. */
	intercept: Intercept | null;
	stop(): void;
}

/** @description A close code a server may send (1005, 1006 and 1015 are reserved for "none"/"abnormal"). */
function sendable(code: number): number {
	return code >= 1000 && code < 5000 && ![1005, 1006, 1015].includes(code) ? code : 1000;
}

/**
 * @description Starts a stand-in in front of `upstream`.
 * @param upstream - the real server's origin, read per request (a test may point it elsewhere)
 */
export function startStandIn(upstream: () => string): StandIn {
	const state: StandIn = { url: '', intercept: null, stop: () => server.stop(true) };
	const server = Bun.serve<Piped>({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request, self) {
			const url = new URL(request.url);
			if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
				const target = `${upstream().replace(/^http/, 'ws')}${url.pathname}${url.search}`;
				return self.upgrade(request, { data: { target, queue: [] } }) ? undefined : new Response('upgrade failed', { status: 400 });
			}
			const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
			const forward = () => fetch(`${upstream()}${url.pathname}${url.search}`, { method: request.method, headers: request.headers, body, redirect: 'manual' });
			const answer = await state.intercept?.(request, url, forward);
			return answer ?? forward();
		},
		websocket: {
			open(ws: ServerWebSocket<Piped>) {
				const up = new WebSocket(ws.data.target);
				up.binaryType = 'arraybuffer';
				ws.data.up = up;
				up.onopen = () => {
					for (const message of ws.data.queue.splice(0)) up.send(message);
				};
				up.onmessage = (event) => ws.send(typeof event.data === 'string' ? event.data : new Uint8Array(event.data as ArrayBuffer));
				up.onclose = (event) => ws.close(sendable(event.code), event.reason);
				up.onerror = () => ws.close(1011, 'upstream failed');
			},
			message(ws: ServerWebSocket<Piped>, message) {
				const data = typeof message === 'string' ? message : new Uint8Array(message).slice();
				if (ws.data.up?.readyState === WebSocket.OPEN) ws.data.up.send(data);
				else ws.data.queue.push(data);
			},
			close(ws: ServerWebSocket<Piped>) {
				ws.data.up?.close();
			}
		}
	});
	state.url = `http://127.0.0.1:${server.port}`;
	return state;
}
