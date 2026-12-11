import { expect, test } from 'bun:test';
import { relaySignature, type WakeRequest } from '@oxidian/protocol';
import { Fcm, signJwt } from '../src/fcm';
import { handleRelay, type RelayDeps } from '../src/relay';

function relay(over: Partial<RelayDeps> = {}) {
	const sent: string[] = [];
	const counts = new Map<string, number>();
	let clock = 1_000_000;
	const deps: RelayDeps = {
		secret: 'relay-secret',
		now: () => clock,
		limit: async (kind, key) => {
			const k = `${kind}:${key}`;
			counts.set(k, (counts.get(k) ?? 0) + 1);
			return counts.get(k)! <= (kind === 'device' ? 3 : 100);
		},
		send: async (token) => (sent.push(token), token === 'gone-token' ? 'gone' : 'sent'),
		...over
	};
	const call = (path: string, init?: RequestInit) => handleRelay(new Request(`https://relay.test${path}`, { method: 'POST', ...init }), deps);
	return { deps, sent, call, advance: (ms: number) => (clock += ms) };
}

async function register(r: ReturnType<typeof relay>) {
	return (await (await r.call('/register')).json()) as { serverId: string; key: string };
}

async function wake(r: ReturnType<typeof relay>, reg: { serverId: string; key: string }, over: Partial<WakeRequest> = {}, sig?: string) {
	const body = JSON.stringify({ serverId: reg.serverId, device: 'd1', token: 'fcm-1', at: r.deps.now(), ...over });
	return r.call('/wake', { body, headers: { 'x-oxidian-signature': sig ?? (await relaySignature(reg.key, body)) } });
}

test('a registered server wakes a device: Google gets only the token, nothing else', async () => {
	const r = relay();
	const reg = await register(r);
	expect((await wake(r, reg)).status).toBe(200);
	expect(r.sent).toEqual(['fcm-1']);
});

test("a bad signature, another server's key, or a stale request is refused", async () => {
	const r = relay();
	const a = await register(r);
	const b = await register(r);
	expect((await wake(r, a, {}, 'forged')).status).toBe(401);
	// b's key can't wake as a.
	const body = JSON.stringify({ serverId: a.serverId, device: 'd1', token: 'fcm-1', at: r.deps.now() });
	expect((await r.call('/wake', { body, headers: { 'x-oxidian-signature': await relaySignature(b.key, body) } })).status).toBe(401);
	expect((await wake(r, a, { at: r.deps.now() - 10 * 60_000 })).status).toBe(401);
	expect(r.sent).toEqual([]);
});

test('each device is limited; a token Google says is gone comes back as 410', async () => {
	const r = relay();
	const reg = await register(r);
	for (let i = 0; i < 3; i++) expect((await wake(r, reg)).status).toBe(200);
	expect((await wake(r, reg)).status).toBe(429);
	expect((await wake(r, reg, { device: 'd2', token: 'gone-token' })).status).toBe(410);
});

test("the server's client: registers once, signs wakes, forgets a gone token", async () => {
	const { RelayClient } = await import('../../server/src/core/push');
	const { bunSql } = await import('../../server/src/local/bun-sql');
	const { migrate } = await import('../../server/src/core/schema');
	const r = relay();
	const sql = bunSql();
	migrate(sql);
	sql.run("INSERT INTO devices (device_id, person_id, name, public_key, created, push_token) VALUES ('d2', 'p', 'Widget', 'k', 0, 'gone-token')");
	let registrations = 0;
	const fetcher = async (input: string, init?: RequestInit) => {
		if (input.endsWith('/register')) registrations++;
		return handleRelay(new Request(input, init), r.deps);
	};
	const client = new RelayClient(sql, 'https://relay.test', fetcher, r.deps.now);
	expect(await client.wake('d1', 'fcm-1')).toBe('sent');
	expect(await client.wake('d1', 'fcm-1')).toBe('sent');
	expect(registrations).toBe(1);
	expect(await client.wake('d2', 'gone-token')).toBe('gone');
	expect(sql.all<{ t: string | null }>("SELECT push_token AS t FROM devices WHERE device_id = 'd2'")[0].t).toBeNull();
	expect(r.sent).toEqual(['fcm-1', 'fcm-1', 'gone-token']);
});

test('Google: a service-account token (signed JWT, cached), then a data-only urgent message', async () => {
	const { privateKey, publicKey } = (await crypto.subtle.generateKey(
		{ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
		true,
		['sign', 'verify']
	)) as CryptoKeyPair;
	const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
	const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString('base64')}\n-----END PRIVATE KEY-----\n`;
	const calls: { url: string; body: string; auth?: string }[] = [];
	const fetcher = async (url: string, init?: RequestInit) => {
		calls.push({ url, body: String(init?.body), auth: (init?.headers as Record<string, string>)?.authorization });
		if (url.includes('oauth2')) return Response.json({ access_token: 'ya29.x', expires_in: 3600 });
		if (String(init?.body).includes('"uninstalled"')) return Response.json({ error: { status: 'UNREGISTERED' } }, { status: 404 });
		return Response.json({ name: 'projects/p/messages/1' });
	};
	const fcm = new Fcm({ project_id: 'p', client_email: 'relay@p.iam.gserviceaccount.com', private_key: pem }, fetcher, () => 1_000_000);
	expect(await fcm.send('device-token')).toBe('sent');
	expect(await fcm.send('device-token')).toBe('sent');
	expect(await fcm.send('uninstalled')).toBe('gone');
	expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
	const message = JSON.parse(calls[1].body).message;
	expect(message).toEqual({ token: 'device-token', data: { t: 'wake', sent: '1000000' }, android: { priority: 'HIGH' } });
	expect(calls[1].auth).toBe('Bearer ya29.x');
	// The JWT verifies with the account's public key, for Google's token endpoint.
	const assertion = new URLSearchParams(calls[0].body).get('assertion')!;
	const [h, c, s] = assertion.split('.');
	const ok = await crypto.subtle.verify(
		'RSASSA-PKCS1-v1_5',
		publicKey,
		Buffer.from(s, 'base64url'),
		new TextEncoder().encode(`${h}.${c}`)
	);
	expect(ok).toBe(true);
	expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ scope: 'https://www.googleapis.com/auth/firebase.messaging', iss: 'relay@p.iam.gserviceaccount.com' });
	expect(typeof signJwt).toBe('function');
});
