import { describe, expect, test } from 'bun:test';
import { Y } from '@oxidian/notes';
import { fromBase64, SyncError, toBase64 } from '@oxidian/protocol';
import { Api } from './api';

/** An API whose requests go nowhere, and the addresses it asked at. `answer`: what it hears each time. */
function asking(answer: object = { update: '', sv: '' }): { api: Api; asked: string[] } {
	const asked: string[] = [];
	const fetcher = async (url: string) => {
		if (url.endsWith('/session')) return Response.json({ token: 'token', expires: Date.now() + 3_600_000 });
		asked.push(url);
		return Response.json(answer);
	};
	const keys = { sign: async () => 'signed', publicKey: async () => 'key' };
	return { api: new Api(fetcher as never, { server: 'https://sync.example', vault: 'home', deviceId: 'd1', personId: 'p1' }, keys as never), asked };
}

/** The state vector of a note edited in so many sessions, each with its own amount of text. */
function edited(sessions: number): Map<number, number> {
	const clocks = new Map<number, number>();
	let seed = 7;
	const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
	while (clocks.size < sessions) clocks.set(next(), 1 + (next() >>> (next() % 32)));
	return clocks;
}
const written = (clocks: Map<number, number>) => toBase64(Y.encodeStateVector(clocks));

describe('the address a note is asked for at', () => {
	for (const [what, ask, at] of [
		['a note', (api: Api, sv: string) => api.noteState('note1', sv), 'https://sync.example/api/vaults/home/notes/note1?sv='],
		['a replaced segment', (api: Api, sv: string) => api.noteRetired('note1~2', sv), 'https://sync.example/api/vaults/home/notes/note1~2/retired?sv=']
	] as const) {
		test(`${what}: a vector that fits is in it as it is`, async () => {
			const { api, asked } = asking();
			// (Grown an entry at a time to the last that fits.)
			const clocks = new Map<number, number>();
			const whole: string[] = [];
			for (const [client, clock] of [[0, 0], ...edited(2000)]) {
				if (client) clocks.set(client, clock);
				const sv = written(clocks);
				if (encodeURIComponent(sv).length > 7500) break;
				whole.push(at + encodeURIComponent(sv));
				await ask(api, sv);
			}
			expect(asked).toEqual(whole);
			expect(whole.length).toBeGreaterThan(600);
			expect(whole.at(-1)!.length).toBeGreaterThan(7450);
		});

		for (const sessions of [900, 1000, 2500, 50_000])
			test(`${what} edited in ${sessions} sessions: as many of the largest entries as fit`, async () => {
				const { api, asked } = asking();
				const clocks = edited(sessions);
				expect(at.length + encodeURIComponent(written(clocks)).length).toBeGreaterThan(8000);
				await ask(api, written(clocks));

				expect(asked[0].startsWith(at)).toBe(true);
				const param = asked[0].slice(at.length);
				expect(param.length).toBeLessThanOrEqual(7500);
				expect(param.length).toBeGreaterThan(7450);
				const sent = Y.decodeStateVector(fromBase64(decodeURIComponent(param)));
				for (const [client, clock] of sent) expect(clocks.get(client)).toBe(clock);
				const left = [...clocks].filter(([client]) => !sent.has(client)).map(([, clock]) => clock);
				expect(Math.max(...left)).toBeLessThanOrEqual(Math.min(...sent.values()));
			});
	}
});

describe('many chunks in one answer', () => {
	/** An API that hears these bytes. */
	const hearing = (answer: Uint8Array) => new Api((async (url: string) => (url.endsWith('/session') ? Response.json({ token: 'token', expires: Date.now() + 3_600_000 }) : new Response(answer as BodyInit, { headers: { 'content-type': 'application/octet-stream' } }))) as never, { server: 'https://sync.example', vault: 'home', deviceId: 'd1', personId: 'p1' }, { sign: async () => 'signed' } as never);
	const frame = (byte: number, there: boolean, content: number[]) => [...new Uint8Array(32).fill(byte), there ? 1 : 0, 0, 0, 0, 0, 0, 0, 0, content.length, ...content];
	const hash = (byte: number) => byte.toString(16).padStart(2, '0').repeat(32);

	test('each has bytes of its own; one that is not there is left out, an empty one is there', async () => {
		const chunks = await hearing(new Uint8Array([...frame(1, true, [7, 8]), ...frame(2, false, []), ...frame(0xab, true, [])])).chunkBundle([]);
		expect([...chunks]).toEqual([[hash(1), new Uint8Array([7, 8])], [hash(0xab), new Uint8Array(0)]]);
		expect(chunks.get(hash(1))!.buffer.byteLength).toBe(2);
	});

	test('an answer that ends too early is one that was cut off, wherever that is', async () => {
		const whole = new Uint8Array([...frame(1, true, [7, 8]), ...frame(2, true, [9])]);
		for (const at of [whole.length - 1, 45, 80]) expect(await hearing(whole.slice(0, at)).chunkBundle([]).catch((e) => (e as SyncError).code)).toBe('network');
	});
});

test('its news rise with each read of the log, and as this device is refused as a whole, but not with other answers', async () => {
	let refusal: string | null = null;
	const fetcher = async (url: string) => {
		if (url.endsWith('/session')) return Response.json({ token: 'token', expires: Date.now() + 3_600_000 });
		return refusal ? Response.json({ error: refusal }, { status: 403 }) : Response.json({ entries: [], next: 0, more: false, files: [], head: 0 });
	};
	const api = new Api(fetcher as never, { server: 'https://sync.example', vault: 'home', deviceId: 'd1', personId: 'p1' }, { sign: async () => 'signed' } as never);
	const risen = async (ask: () => Promise<unknown>) => {
		const before = api.news;
		await ask().catch(() => {});
		return api.news > before;
	};
	expect(await risen(() => api.changes(0))).toBe(true);
	expect(await risen(() => api.snapshot())).toBe(false);
	expect(await risen(() => api.noteState('n1', ''))).toBe(false);
	for (const [code, is] of [['not-found', false], ['forbidden', false], ['revoked', true], ['unauthorized', true], ['agent-ended', true]] as const) {
		refusal = code;
		expect([code, await risen(() => api.noteState('n1', ''))]).toEqual([code, is]);
	}
	refusal = 'server-error';
	expect(await risen(() => api.changes(0))).toBe(false);
});

test('it counts what came with its answers: the letters of what is JSON, the bytes of what isn’t, and nothing for one refused', async () => {
	const answers = [Response.json({ update: 'ü', sv: '' }), new Response(new Uint8Array(700)), Response.json({ error: 'not-found' }, { status: 404 })];
	const fetcher = async (url: string) => (url.endsWith('/session') ? Response.json({ token: 'token', expires: Date.now() + 3_600_000 }) : answers.shift()!);
	const api = new Api(fetcher as never, { server: 'https://sync.example', vault: 'home', deviceId: 'd1', personId: 'p1' }, { sign: async () => 'signed' } as never);
	expect(await api.noteState('n1', '')).toEqual({ update: 'ü', sv: '' });
	expect(api.received).toBe('{"update":"ü","sv":""}'.length);
	await api.getChunk('a hash');
	expect(api.received).toBe('{"update":"ü","sv":""}'.length + 700);
	await api.getChunk('another').catch(() => {});
	expect(api.received).toBe('{"update":"ü","sv":""}'.length + 700);
});

test('an older server lists no folders and no notes whose properties can\'t be read', async () => {
	expect(await asking({ files: [] }).api.held()).toEqual({ files: [], folders: [], unread: [] });
	expect(await asking({ files: [], left: { files: 3, at: 7 } }).api.held()).toMatchObject({ left: { files: 3, at: 7 } });
});

test('the word of this start of sync goes with what can make files wait for a mark, and with the mark, and with nothing else', async () => {
	const bodies: unknown[] = [];
	const fetcher = async (url: string, init?: RequestInit) => {
		if (url.endsWith('/session')) return Response.json({ token: 'token', expires: Date.now() + 3_600_000 });
		bodies.push(JSON.parse((init?.body as string) ?? 'null'));
		return Response.json({ results: [] });
	};
	const keys = { sign: async () => 'signed', publicKey: async () => 'key' };
	const api = new Api(fetcher as never, { server: 'https://sync.example', vault: 'home', deviceId: 'd1', personId: 'p1' }, keys as never);
	const all = async () => {
		await api.commit([], 0);
		await api.commit([]);
		await api.mark(3);
		await api.mark(4, true);
		return bodies.splice(0);
	};
	expect(await all()).toEqual([{ ops: [], marker: 0, markAfter: true }, { ops: [] }, { n: 3 }, { n: 4, caughtUp: true }]);
	api.run = 'a-start-of-sync';
	expect(await all()).toEqual([{ ops: [], marker: 0, markAfter: true, run: 'a-start-of-sync' }, { ops: [] }, { n: 3, run: 'a-start-of-sync' }, { n: 4, run: 'a-start-of-sync', caughtUp: true }]);
});
