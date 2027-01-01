process.env.OXIDIAN_LOCAL = '1';

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { cf, createTestContext, env } from 'devflare/test';
import { contentHash, sha256 } from '@oxidian/content';
import { docFrom, freshDocument, layoutText, textFromUpdate, textOf, Y } from '@oxidian/notes';
import { decodeFrame, encodeFrame, FRAME, fromBase64, LIMITS, sessionChallenge, toBase64, type NoteStatesAnswer, type NoteTextsAnswer } from '@oxidian/protocol';
import { generateKeys, keysFrom } from '@oxidian/sync-client';

/** The real Worker, Durable Object (SQLite) and R2, in workerd through devflare. */
// Starting workerd takes 2 to 8 seconds on a busy computer, even with nothing else in this process: Bun's 5 seconds
// for a hook failed the whole file now and then.
beforeAll(() => createTestContext(), 60_000);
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
		// Nothing yet: new files are held from others for a moment (the end-to-end tests move the clock on).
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

	test("notes/texts in the Durable Object: a multi-MiB note's bytes come back whole; one over the cap is listed as large", async () => {
		/** A note committed in segments, as a device uploads a large one. */
		const commitNote = async (path: string, text: string) => {
			const pieces = layoutText(text, { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap })!;
			const segments = pieces.map((piece) => {
				const doc = new Y.Doc();
				textOf(doc).insert(0, piece);
				return toBase64(Y.encodeStateAsUpdate(doc));
			});
			const res = await post('commit', { ops: [{ op: 'note', path, update: '', mtime: 1, segments }] }, token);
			const [result] = ((await res.json()) as { results: { ok: boolean; fileId: string }[] }).results;
			expect([path, result.ok]).toEqual([path, true]);
			return result.fileId;
		};
		// Just under the cap, with characters of one to four bytes; and three times the cap.
		const line = 'plain ascii, ø, € and \u{1F600} on every line\n';
		const near = line.repeat(Math.floor(LIMITS.noteTextsNoteMax / new TextEncoder().encode(line).length));
		const nearId = await commitNote('Near the cap.md', near);
		const overId = await commitNote('Over the cap.md', 'x'.repeat(1023).concat('\n').repeat((3 * LIMITS.noteTextsNoteMax) / 1024));
		expect(new TextEncoder().encode(near).length).toBeGreaterThan(LIMITS.noteTextsNoteMax - 64);

		const res = await post('notes/texts', { ids: [overId, nearId] }, token);
		expect(res.status).toBe(200);
		const answer = (await res.json()) as NoteTextsAnswer;
		expect([answer.notes.map((n) => n.fileId), answer.large, answer.missing, answer.later]).toEqual([[nearId], [overId], [], []]);
		expect(Buffer.from(fromBase64(answer.notes[0].utf8)).equals(Buffer.from(near, 'utf8'))).toBe(true);
	});

	test("notes/states in the Durable Object: notes' whole states come back with one request, one in segments with its layout", async () => {
		const texts = ['', 'one line\n', 'plain ascii, ø, € and \u{1F600} on every line\n'.repeat(14_000)];
		const segmentsOf = (text: string) =>
			(layoutText(text, { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap }) ?? [text]).map((piece) => {
				const doc = new Y.Doc();
				textOf(doc).insert(0, piece);
				return toBase64(Y.encodeStateAsUpdate(doc));
			});
		const ops = texts.map(segmentsOf).map((segments, i) => ({ op: 'note', path: `States/${i}.md`, mtime: 1, ...(segments.length > 1 ? { update: '', segments } : { update: segments[0] }) }));
		const { results } = (await (await post('commit', { ops }, token)).json()) as { results: { ok: boolean; fileId: string }[] };
		expect(results.map((r) => r.ok)).toEqual([true, true, true]);

		const ids = results.map((r) => r.fileId);
		const res = await post('notes/states', { ids: [...ids, 'nothing-here'] }, token);
		expect(res.status).toBe(200);
		const answer = (await res.json()) as NoteStatesAnswer;
		expect([answer.notes.map((n) => n.fileId), answer.missing, answer.large, answer.later]).toEqual([ids, ['nothing-here'], [], []]);
		expect(answer.notes.map((n) => n.segments.map((s) => textFromUpdate(fromBase64(s.update))).join(''))).toEqual(texts);
		expect(answer.notes[2].segments.length).toBeGreaterThan(1);
		// The state vectors a device gets that says it has nothing.
		const [{ key, sv }] = answer.notes[1].segments;
		expect(await (await get(`notes/${key}?sv=AA%3D%3D`, token)).json()).toMatchObject({ sv });
	});

	test("a vault that is overloaded is answered as the server's own failure, for a request as for a live connection", async () => {
		// The Worker's own code, with everything as it is but for the vault. (By a name only known when it runs: its types are Cloudflare's, which
		// the rest of the tests is checked without.)
		const worker = (await import('../src/worker/fetch' as string)) as { fetch: (event: { request: Request; env: unknown }) => Promise<Response> };
		const real = env as unknown as Record<string, unknown>;
		const { ticket } = (await (await post('ticket', {}, token)).json()) as { ticket: string };
		const answers = async (message: string) => {
			const fails = () => Promise.reject(Object.assign(new Error(message), { remote: true, overloaded: true }));
			const broken = { CHUNKS: real.CHUNKS, SESSION_SECRET: real.SESSION_SECRET, VAULT: { getByName: () => ({ call: fails, fetch: fails }) } };
			const ask = async (path: string, headers: Record<string, string>) => {
				const response = await worker.fetch({ request: new Request(`http://server/api/vaults/${vault}/${path}`, { headers }), env: broken });
				return [response.status, ((await response.json()) as { error: string }).error];
			};
			const quiet = spyOn(console, 'error').mockImplementation(() => {});
			try {
				return [await ask('changes?since=0', { authorization: `Bearer ${token}` }), await ask(`socket?ticket=${encodeURIComponent(ticket)}`, { upgrade: 'websocket' })];
			} finally {
				quiet.mockRestore();
			}
		};
		const again = [500, 'server-error'];
		expect(await answers('Durable Object is overloaded. Too many requests queued.')).toEqual([again, again]);
		const refused = [400, 'bad-request'];
		expect(await answers("Durable Object's isolate exceeded its memory limit and was reset.")).toEqual([refused, refused]);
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
