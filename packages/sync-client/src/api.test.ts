import { describe, expect, test } from 'bun:test';
import { Y } from '@oxidian/notes';
import { fromBase64, toBase64 } from '@oxidian/protocol';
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
