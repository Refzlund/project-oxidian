import { expect, test } from 'bun:test';
import { SyncError, type Principal } from '@oxidian/protocol';
import { Api } from '@oxidian/sync-client';
import { handle, type Platform } from '../src/http/router';
import { storeChunk } from '../src/http/store-chunk';
import { issueToken } from '../src/http/tokens';
import { fewLines } from '../src/worker/few-lines';
import { askVault, isPassing } from '../src/worker/vault-calls';

/** As Cloudflare gives them (its pages on errors of Durable Objects). */
const OVERLOADED = Object.assign(new Error('Durable Object is overloaded. Too many requests queued.'), { overloaded: true, retryable: true });
const UPDATED = Object.assign(new Error('Durable Object reset because its code was updated.'), { retryable: true });
/** (Cloudflare marks these `overloaded` too, though the same call would do it again.) */
const RESET = { remote: true, overloaded: true, durableObjectReset: true };
const TOO_LONG = Object.assign(new Error('Durable Object exceeded its CPU time limit and was reset.'), RESET);
const TOO_MUCH = Object.assign(new Error("Durable Object's isolate exceeded its memory limit and was reset."), RESET);

test('what passes by itself is told from what fails each time', () => {
	expect([OVERLOADED, UPDATED].map(isPassing)).toEqual([true, true]);
	// Without the marks.
	const texts = [
		OVERLOADED.message,
		UPDATED.message,
		'Durable Object is overloaded. Requests queued for too long.',
		'Durable Object is overloaded. Too many requests for the same object within a 10 second window.',
		'Your account is generating too much load on Durable Objects. Please back off and try again later.',
		'Your account is doing too many concurrent storage operations. Please back off and try again later.',
		'Network connection lost.'
	];
	for (const text of texts) expect([text, isPassing(new Error(text))]).toEqual([text, true]);
	// By a mark alone.
	for (const mark of [{ overloaded: true }, { retryable: true }]) expect([mark, isPassing(Object.assign(new Error('internal error'), mark))]).toEqual([mark, true]);
	const SPENT = new Error("Exceeded the account's spending cap for Durable Objects");
	expect([TOO_LONG, TOO_MUCH, SPENT, new TypeError('x is not a function'), new Error('retryable'), 'overloaded', null, undefined].map(isPassing)).toEqual([false, false, false, false, false, false, false, false]);
	expect(isPassing(Object.assign(new Error('no'), { retryable: false, overloaded: false }))).toBe(false);
});

test('a call that fails in passing is said to, and others and answers come as they are', async () => {
	const said: string[] = [];
	const say = (line: string) => void said.push(line);
	const fails = (error: unknown) => askVault(() => Promise.reject(error), say).then(() => null, (e: unknown) => e);

	expect(await askVault(async () => ({ ok: true }), say)).toEqual({ ok: true });
	expect(await fails(TOO_LONG)).toBe(TOO_LONG);
	expect(said).toEqual([]);
	expect(await fails(OVERLOADED)).toMatchObject({ code: 'server-error', status: 500 });
	expect(said).toEqual([expect.stringContaining('overloaded')]);
});

/** What a client makes of a server whose vault's object fails so. */
async function answerTo(error: unknown): Promise<{ status: number; code: string }> {
	const who: Principal = { vault: 'v', person: 'p', device: 'd' };
	const platform = {
		vault: () => ({ call: () => askVault(() => Promise.reject(error), () => {}) }),
		vaults: { has: async () => true, add: async () => {} },
		secret: 'secret'
	} as unknown as Platform;
	const token = await issueToken('secret', who, 's', 60_000);
	const sessions = { signIn: async () => ({ token, expires: Date.now() + 60_000 }) };
	const api = new Api(((url: string, init: RequestInit) => handle(new Request(url, init), platform)) as never, { server: 'http://server', vault: 'v', personId: 'p', deviceId: 'd' }, sessions);
	const { status, code } = await api.changes(0).then(() => ({ status: 200, code: '' }), (e: SyncError) => e);
	return { status, code };
}

test('a client is told to try again later when the object is overloaded or starts anew, and only then', async () => {
	const { error } = console;
	console.error = () => {};
	try {
		expect([await answerTo(OVERLOADED), await answerTo(UPDATED), await answerTo(TOO_LONG)]).toEqual([
			{ status: 500, code: 'server-error' },
			{ status: 500, code: 'server-error' },
			{ status: 400, code: 'bad-request' }
		]);
	} finally {
		console.error = error;
	}
});

test('a bad minute is a few lines in the log, and the next one says how many there were', () => {
	let now = 1_800_000_000_000;
	const lines: string[] = [];
	const say = fewLines((line) => void lines.push(line), () => now);
	for (let i = 0; i < 100; i++) say(`line ${i}`);
	expect(lines).toEqual(['line 0', 'line 1', 'line 2', 'line 3', 'line 4', 'line 5']);
	now += 60_000;
	say('later');
	say('and again');
	expect(lines.slice(6)).toEqual(["later (94 more like this weren't written down)", 'and again']);
	now += 600_000;
	say('much later');
	expect(lines.at(-1)).toBe('much later');
});

test('the server itself does not ask a vault again that is overloaded, as it does one that is just deleting the same chunk', async () => {
	const asks = async (fails: () => Promise<never>) => {
		let asked = 0;
		const call = () => (asked++, fails());
		const stored = storeChunk({ blobs: {} as Platform['blobs'] }, 'v', call, { vault: 'v', person: 'p', device: 'd' }, { hash: 'h', bytes: new Uint8Array(1) }, async () => {});
		expect(await stored.then(() => null, (e: SyncError) => e.code)).toBe('server-error');
		return asked;
	};
	expect(await asks(() => askVault(() => Promise.reject(OVERLOADED), () => {}))).toBe(1);
	expect(await asks(() => Promise.reject(new SyncError('server-error')))).toBe(12);
});
