import { randomId, RELAY_WINDOW_MS, relayServerKey, relaySignature, type WakeRequest } from '@oxidian/protocol';

/** What the relay needs from its platform. */
export interface RelayDeps {
	/** The relay's own secret; every server's key is derived from it. */
	secret: string;
	now(): number;
	/** False when `key` is over its limit (servers, devices, registrations are limited separately). */
	limit(kind: 'server' | 'device' | 'register', key: string): Promise<boolean>;
	/** Sends an empty, urgent data message to a Google push token. */
	send(token: string): Promise<'sent' | 'gone' | 'failed'>;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * The shared push relay:
 * - POST /register: a vault server gets an id and a key (the key is derived from the relay's secret, so nothing is
 *   stored per server);
 * - POST /wake: a signed "wake device X" with that device's push token; the relay limits each server and each
 *   device, sends Google an empty urgent message, and keeps nothing. It never sees note contents.
 * Answers: 200 sent; 410 the token is no longer valid (the server should forget it); 429 over a limit; 401 bad
 * signature or stale request; 502 Google failed.
 */
export async function handleRelay(req: Request, deps: RelayDeps): Promise<Response> {
	const url = new URL(req.url);
	if (req.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'oxidian-push-relay' });
	if (req.method !== 'POST') return json({ error: 'not-found' }, 404);

	if (url.pathname === '/register') {
		const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
		if (!(await deps.limit('register', ip))) return json({ error: 'rate-limited' }, 429);
		const serverId = randomId(16);
		return json({ serverId, key: await relayServerKey(deps.secret, serverId) });
	}

	if (url.pathname === '/wake') {
		const body = await req.text();
		if (body.length > 8192) return json({ error: 'too-large' }, 413);
		let wake: WakeRequest;
		try {
			wake = JSON.parse(body) as WakeRequest;
		} catch {
			return json({ error: 'bad-request' }, 400);
		}
		if (![wake.serverId, wake.device, wake.token].every((x) => typeof x === 'string' && x.length > 0 && x.length <= 4096) || typeof wake.at !== 'number') {
			return json({ error: 'bad-request' }, 400);
		}
		const expected = await relaySignature(await relayServerKey(deps.secret, wake.serverId), body);
		if (!timingSafeEqual(expected, req.headers.get('x-oxidian-signature') ?? '')) return json({ error: 'unauthorized' }, 401);
		if (Math.abs(deps.now() - wake.at) > RELAY_WINDOW_MS) return json({ error: 'unauthorized' }, 401);
		if (!(await deps.limit('server', wake.serverId))) return json({ error: 'rate-limited' }, 429);
		if (!(await deps.limit('device', `${wake.serverId}/${wake.device}`))) return json({ error: 'rate-limited' }, 429);
		const result = await deps.send(wake.token);
		if (result === 'gone') return json({ error: 'token-gone' }, 410);
		if (result === 'failed') return json({ error: 'push-failed' }, 502);
		return json({ ok: true });
	}
	return json({ error: 'not-found' }, 404);
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}
