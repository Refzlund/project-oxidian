import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeys, keysFrom } from '@oxidian/sync-client';
import { startLocalServer } from '../src/local/server';

/** A freshly deployed server: its setup page, the one-time claim code, the one-hour window. */
const server = startLocalServer({ setupKey: '' });
afterAll(() => server.stop());

const codeFrom = (html: string) => {
	const m = /obsidian:\/\/oxidian-setup\?([^"<\s]+)/.exec(html);
	return m ? new URLSearchParams(m[1].replace(/&amp;/g, '&').replace(/&#38;/g, '&')) : null;
};

async function setup(vault: string, body: Record<string, string>) {
	const keys = keysFrom(await generateKeys());
	return fetch(`${server.url}/api/vaults/${vault}/setup`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ personName: 'Arthur', deviceName: 'Laptop', publicKey: await keys.publicKey(), ...body })
	});
}

describe('claiming a fresh server', () => {
	test('the setup page offers an Open in Obsidian link with the server address and a code', async () => {
		const html = await (await fetch(server.url + '/')).text();
		const params = codeFrom(html)!;
		expect(params.get('server')).toBe(server.url);
		expect(params.get('code')!.length).toBeGreaterThan(16);
	});

	test('a wrong code, or none, is refused', async () => {
		expect((await setup('home', { claimCode: 'nope' })).status).toBe(403);
		expect((await setup('home', {})).status).toBe(403);
	});

	test('the code works once; afterwards the page says the server is set up', async () => {
		const code = codeFrom(await (await fetch(server.url + '/')).text())!.get('code')!;
		expect((await setup('home', { claimCode: code })).status).toBe(200);
		expect((await setup('other', { claimCode: code })).status).toBe(403);
		const html = await (await fetch(server.url + '/')).text();
		expect(codeFrom(html)).toBeNull();
		expect(html).toContain('This server is set up');
	});
});

test("the hour starts when the setup page first opens, not at a scanner's request", async () => {
	const s = startLocalServer({ setupKey: '' });
	try {
		await fetch(s.url + '/wp-login.php');
		await fetch(s.url + '/api/vaults/x/session', { method: 'POST', body: '{}' });
		s.advance(2 * 60 * 60_000);
		expect(codeFrom(await (await fetch(s.url + '/')).text())).not.toBeNull();
	} finally {
		await s.stop();
	}
});

test('a device whose setup answer was lost can retry; a different device cannot', async () => {
	const s = startLocalServer({ setupKey: '' });
	try {
		const code = codeFrom(await (await fetch(s.url + '/')).text())!.get('code')!;
		const keys = keysFrom(await generateKeys());
		const body = { claimCode: code, personName: 'Arthur', deviceName: 'Laptop', publicKey: await keys.publicKey() };
		const post = (b: object) =>
			fetch(`${s.url}/api/vaults/home/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
		const first = await (await post(body)).json();
		const again = await post(body);
		expect(again.status).toBe(200);
		expect(await again.json()).toEqual(first);
		const other = keysFrom(await generateKeys());
		expect((await post({ ...body, publicKey: await other.publicKey() })).status).toBe(403);
	} finally {
		await s.stop();
	}
});

test('after an hour nobody can claim it', async () => {
	const late = startLocalServer({ setupKey: '' });
	try {
		const code = codeFrom(await (await fetch(late.url + '/')).text())!.get('code')!;
		late.advance(61 * 60_000);
		const html = await (await fetch(late.url + '/')).text();
		expect(codeFrom(html)).toBeNull();
		expect(html).toContain('has passed');
		const keys = keysFrom(await generateKeys());
		const res = await fetch(`${late.url}/api/vaults/home/setup`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ claimCode: code, personName: 'A', deviceName: 'B', publicKey: await keys.publicKey() })
		});
		expect(res.status).toBe(403);
	} finally {
		await late.stop();
	}
});
