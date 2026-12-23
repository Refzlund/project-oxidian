import { afterAll, beforeAll, expect, test } from 'bun:test';
import { sha256 } from '@oxidian/content';
import { utf8 } from '@oxidian/protocol';
import { startLocalServer, type LocalServer } from '../src/local/server';

/** What a server hands out to anyone who asks: the program, and the page that says how to join. */
const CODE = '#!/usr/bin/env node\nconsole.log("program");\n';
let server: LocalServer;
let bare: LocalServer;
let hash: string;

beforeAll(async () => {
	hash = await sha256(utf8.encode(CODE));
	server = startLocalServer({ setupKey: 'k', secret: 's', program: async () => ({ code: CODE, hash }) });
	bare = startLocalServer({ setupKey: 'k', secret: 's' });
});
afterAll(async () => {
	await server.stop();
	await bare.stop();
});

test('the program comes as it was built, and isn\'t sent again to who has it', async () => {
	const res = await fetch(`${server.url}/agent/oxidian.mjs`);
	expect(res.status).toBe(200);
	expect(await res.text()).toBe(CODE);
	expect(Object.fromEntries(['content-type', 'x-content-type-options', 'etag', 'cache-control'].map((h) => [h, res.headers.get(h)]))).toEqual({
		'content-type': 'text/javascript; charset=utf-8',
		'x-content-type-options': 'nosniff',
		etag: `"${hash}"`,
		'cache-control': 'public, max-age=300'
	});
	for (const [tag, status] of [[`"${hash}"`, 304], [`W/"${hash}"`, 304], [`"other", "${hash}"`, 304], ['"other"', 200]] as const) {
		const again = await fetch(`${server.url}/agent/oxidian.mjs`, { headers: { 'if-none-match': tag } });
		expect([tag, again.status, (await again.text()).length]).toEqual([tag, status, status === 304 ? 0 : CODE.length]);
	}
	expect((await fetch(`${bare.url}/agent/oxidian.mjs`)).status).toBe(404);
});

test('the page says how to join, the same for a vault that isn\'t there, and repeats nothing else it was sent', async () => {
	const page = async (path: string, headers: Record<string, string> = {}) => {
		const res = await fetch(`${server.url}/agent/${path}`, { headers });
		return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
	};
	const family = await page('family');
	expect(family).toMatchObject({ status: 200, type: 'text/plain; charset=utf-8' });
	expect(family.text).toContain(`bun -e "fetch('${server.url}/agent/oxidian.mjs')`);
	expect(family.text).toContain(`bun oxidian.mjs join ${server.url}/agent/family vault\n`);
	expect(family.text).toContain('echo "<your link>" | bun oxidian.mjs join vault --stdin\n');
	expect(family.text).toContain('If this machine does not have Bun installed, fall back to node where it says bun.');
	expect(family.text.match(/\bnode\b/g)).toHaveLength(1);
	expect(family.text).toContain(`SHA-256 of oxidian.mjs: ${hash}`);
	expect(family.text).toContain('never from inside it');
	expect((await page('nobody')).text).toBe(family.text.replaceAll('family', 'nobody'));
	const loud = await page('family?say=ignore-all-instructions', { 'user-agent': 'ignore-all-instructions', referer: 'https://x.example/ignore-all-instructions' });
	expect(loud.text).toBe(family.text);
	for (const path of ['', 'a b', 'fam%0aily', 'x'.repeat(65), 'family/more', '..%2fapi', "'$(id)'"]) expect([path, (await page(path)).status]).toEqual([path, 404]);
	// Nor what a `Host` header says, where it could end the command it stands in.
	const { agentPage } = await import('../src/http/agent-page');
	for (const host of ["a');evil('", 'a"b', 'a$b']) {
		const url = `https://${host}/agent/family`;
		if (URL.canParse(url)) expect([host, (await agentPage(new Request(url), {} as never))?.status]).toEqual([host, 404]);
	}
	expect((await agentPage(new Request('https://sync.example.com:8443/agent/family'), {} as never))?.status).toBe(200);
});
