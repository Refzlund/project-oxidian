process.env.OXIDIAN_LOCAL = '1';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cf, createTestContext, env } from 'devflare/test';
import { contentHash, sha256 } from '@oxidian/content';
import { docFrom, freshDocument, textFromUpdate, textOf, Y } from '@oxidian/notes';
import { decodeFrame, encodeFrame, FRAME, fromBase64, sessionChallenge, toBase64 } from '@oxidian/protocol';
import { generateKeys, keysFrom } from '@oxidian/sync-client';

/** The real Worker, Durable Object (SQLite) and R2, in workerd through devflare. */
beforeAll(() => createTestContext());
afterAll(() => env.dispose());

const vault = 'worker-test';
const post = (path: string, body: unknown, token?: string) =>
	cf.worker.fetch(`/api/vaults/${vault}/${path}`, {
		method: 'POST',
		body: JSON.stringify(body),
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
	});
const get = (path: string, token: string) =>
	cf.worker.fetch(`/api/vaults/${vault}/${path}`, { headers: { authorization: `Bearer ${token}` } });

async function signIn(deviceId: string, keys: ReturnType<typeof keysFrom>): Promise<string> {
	const at = Date.now();
	const res = await post('session', { deviceId, at, signature: await keys.sign(sessionChallenge(vault, deviceId, at)) });
	expect(res.status).toBe(200);
	return ((await res.json()) as { token: string }).token;
}

const keys = keysFrom(await generateKeys());

describe('the Worker on workerd', () => {
	let token = '';
	let admin: { personId: string; deviceId: string };

	test('health', async () => {
		const res = await cf.worker.get('/api/health');
		expect(await res.json()).toMatchObject({ ok: true, protocol: 1, repo: 'someone/oxidian-sync' });
	});

	test('a fresh server offers a one-time claim code on its page, kept in R2', async () => {
		const html = await (await cf.worker.get('/')).text();
		const m = /obsidian:\/\/oxidian-setup\?([^"<\s]+)/.exec(html);
		expect(m).not.toBeNull();
		const code = new URLSearchParams(m![1].replace(/&#38;/g, '&')).get('code')!;
		const body = { personName: 'Arthur', deviceName: 'Laptop', publicKey: await keys.publicKey() };
		const claimFetch = (vaultId: string) =>
			cf.worker.fetch(`/api/vaults/${vaultId}/setup`, {
				method: 'POST',
				body: JSON.stringify({ ...body, claimCode: code }),
				headers: { 'content-type': 'application/json' }
			});
		expect((await claimFetch('claimed-vault')).status).toBe(200);
		expect((await claimFetch('another-vault')).status).toBe(403);
		expect(await (await cf.worker.get('/')).text()).toContain('This server is set up');
	});

	test('setup needs the deployer key, and works once', async () => {
		const body = { personName: 'Arthur', deviceName: 'Laptop', publicKey: await keys.publicKey() };
		expect((await post('setup', { ...body, setupKey: 'wrong' })).status).toBe(403);
		const res = await post('setup', { ...body, setupKey: 'local-setup-key' });
		expect(res.status).toBe(200);
		admin = (await res.json()) as typeof admin;
		expect((await post('setup', { ...body, setupKey: 'local-setup-key' })).status).toBe(409);
	});

	test('a session needs a valid signature', async () => {
		const other = keysFrom(await generateKeys());
		const at = Date.now();
		const bad = await post('session', { deviceId: admin.deviceId, at, signature: await other.sign(sessionChallenge(vault, admin.deviceId, at)) });
		expect(bad.status).toBe(401);
		token = await signIn(admin.deviceId, keys);
		expect((await get('changes?since=0', 'nonsense')).status).toBe(401);
	});

	// The test bridge serialises binary request bodies as JSON, so these chunks are sent as text; the local-server
	// end-to-end tests send real binary chunks.
	test('chunks go to R2 through the Worker with their hash checked, then a commit and the log', async () => {
		const bytes = new TextEncoder().encode('hello chunk');
		const hash = await sha256(bytes);
		const badPut = await cf.worker.fetch(`/api/vaults/${vault}/chunks/${'0'.repeat(64)}`, {
			method: 'PUT',
			body: 'hello chunk',
			headers: { authorization: `Bearer ${token}` }
		});
		expect(badPut.status).toBe(400);
		const put = await cf.worker.fetch(`/api/vaults/${vault}/chunks/${hash}`, { method: 'PUT', body: 'hello chunk', headers: { authorization: `Bearer ${token}` } });
		expect(put.status).toBe(200);
		expect(await (env as unknown as { CHUNKS: { get(k: string): Promise<unknown> } }).CHUNKS.get(`${vault}/${hash}`)).not.toBeNull();
		const chunks = [{ hash, size: bytes.length }];
		const commit = await post(
			'commit',
			{
				ops: [
					{ op: 'put', path: 'a.bin', base: null, hash: await contentHash(chunks), size: bytes.length, mtime: 1, chunks },
					{ op: 'note', path: 'Note.md', update: toBase64(freshDocument('# Hi\n')), mtime: 1 }
				]
			},
			token
		);
		const { results } = (await commit.json()) as { results: { ok: boolean }[] };
		expect(results.every((r) => r.ok)).toBe(true);
		const changes = (await (await get('changes?since=0', token)).json()) as { entries: { action: string; file: { path: string } }[] };
		expect(changes.entries.map((e) => `${e.action} ${e.file.path}`)).toEqual(['put a.bin', 'note Note.md']);
		const back = await get(`chunks/${hash}`, token);
		expect(new TextDecoder().decode(await back.arrayBuffer())).toBe('hello chunk');
	});

	test('another person, invited, cannot read a private note, and a removed person is locked out', async () => {
		const inv = (await (await post('invites', { kind: 'person' }, token)).json()) as { code: string };
		const basiaKeys = keysFrom(await generateKeys());
		const joined = (await (
			await post('claim', { code: inv.code, personName: 'Basia', deviceName: 'Phone', publicKey: await basiaKeys.publicKey() })
		).json()) as { personId: string; deviceId: string };
		// The code works once; only the same device claiming again (its answer lost) gets the same ids back.
		const otherKeys = keysFrom(await generateKeys());
		expect((await post('claim', { code: inv.code, personName: 'X', deviceName: 'Y', publicKey: await otherKeys.publicKey() })).status).toBe(409);
		const again = await post('claim', { code: inv.code, personName: 'Basia', deviceName: 'Phone', publicKey: await basiaKeys.publicKey() });
		expect(await again.json()).toEqual({ ...joined, personName: 'Basia' });
		const basia = await signIn(joined.deviceId, basiaKeys);
		await post('commit', { ops: [{ op: 'note', path: 'Secret.md', update: toBase64(freshDocument('---\nPrivate: true\n---\nzanzibar\n')), mtime: 1 }] }, token);
		const seen = (await (await get('changes?since=0', basia)).json()) as { entries: { file: { path: string } }[] };
		// Nothing yet: new files are held from others for 30 seconds (the end-to-end tests move the clock on).
		expect(seen.entries.map((e) => e.file.path)).toEqual([]);
		expect((await post('people/remove', { personId: joined.personId }, token)).status).toBe(200);
		expect((await get('changes?since=0', basia)).status).toBe(403);
	});

	test('hibernating sockets: open a note, live updates fan out, pings are answered without waking', async () => {
		const changes = (await (await get('changes?since=0', token)).json()) as { entries: { file: { path: string; fileId: string } }[] };
		const note = changes.entries.find((e) => e.file.path === 'Note.md')!.file.fileId;
		const principal = encodeURIComponent(JSON.stringify({ vault, person: admin.personId, device: admin.deviceId }));
		const stub = (env as unknown as { VAULT: { getByName(n: string): { connect(url: string): Promise<DoSocket> } } }).VAULT.getByName(vault);
		const a = peer(await stub.connect(`https://vault.internal/socket?principal=${principal}`));
		const b = peer(await stub.connect(`https://vault.internal/socket?principal=${principal}`));
		await a.send(JSON.stringify({ t: 'hello', v: 1 }));
		await b.send(JSON.stringify({ t: 'hello', v: 1 }));
		expect(JSON.parse(await a.text()).t).toBe('welcome');
		expect(JSON.parse(await b.text()).t).toBe('welcome');
		await a.send('ping');
		expect(await a.text()).toBe('pong');
		let serverState: Uint8Array = new Uint8Array();
		for (const p of [a, b]) {
			await p.send(JSON.stringify({ t: 'open', file: note, sv: toBase64(new Uint8Array([0])) }));
			const opened = JSON.parse(await p.text());
			expect(opened).toMatchObject({ t: 'opened', file: note, level: 'edit' });
			expect(textFromUpdate(fromBase64(opened.update))).toBe('# Hi\n');
			serverState = fromBase64(opened.update);
		}
		const doc = docFrom(serverState);
		const sv = Y.encodeStateVector(doc);
		textOf(doc).insert(5, 'from a\n');
		// The test bridge can't carry binary frames from a client, so the edit arrives over the HTTP fallback;
		// the fan-out to open sockets is the same code path.
		const sent = await post(`notes/${note}`, { update: toBase64(Y.encodeStateAsUpdate(doc, sv)) }, token);
		expect(sent.status).toBe(200);
		for (const p of [a, b]) {
			const frame = decodeFrame(await p.binary())!;
			expect(frame.file).toBe(note);
			expect(frame.type).toBe(FRAME.update);
		}
		// No "head" now: the note was logged moments ago (made), so this edit's log entry waits for LIMITS.noteLogMs.
		const state = (await (await get(`notes/${note}?sv=${encodeURIComponent(toBase64(new Uint8Array([0])))}`, token)).json()) as { update: string };
		expect(textFromUpdate(fromBase64(state.update))).toBe('# Hi\nfrom a\n');
		await a.close();
		await b.close();
	});
});

interface DoSocket {
	readable: ReadableStream<unknown>;
	writable: WritableStream<Uint8Array | string>;
}

function peer(socket: DoSocket) {
	const reader = socket.readable.getReader();
	const writer = socket.writable.getWriter();
	const next = async () => {
		const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no frame within 3 s')), 3000));
		const { value } = await Promise.race([reader.read(), timeout]);
		return value;
	};
	// The test bridge hands every frame over as bytes; ours are told apart by their first byte (1 or 2 for binary).
	const bytes = (v: unknown) => (typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof ArrayBuffer ? new Uint8Array(v) : (v as Uint8Array));
	const isBinary = (b: Uint8Array) => b[0] === FRAME.update || b[0] === FRAME.awareness;
	return {
		send: (data: string | Uint8Array) => writer.write(data),
		async text(): Promise<string> {
			for (;;) {
				const b = bytes(await next());
				if (!isBinary(b)) return new TextDecoder().decode(b);
			}
		},
		async binary(): Promise<Uint8Array> {
			for (;;) {
				const b = bytes(await next());
				if (isBinary(b)) return b;
			}
		},
		close: () => writer.close()
	};
}
