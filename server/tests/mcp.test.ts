import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { agentFolderLevel, agentSees } from '@oxidian/access';
import { contentHash, sha256 } from '@oxidian/content';
import { AGENT_TOOLS, parse, SyncError, utf8, type AgentTool, type Principal } from '@oxidian/protocol';
import { countLines, decodeText, linesFrom, matchingLines, readCursor, replaceIn, textVersion, writeCursor } from '../src/core/agent-text-tools';
import { editText } from '../src/core/agent-files';
import { compareKeys, keyRanges } from '../src/core/key-ranges';
import { pathKey } from '../src/core/rows';
import type { VaultRequest } from '../src/http/agents';
import { adviceFor, agentToolRoute, runAgentTool, toolArguments, ToolRefusal } from '../src/http/agent-tools';
import { FROM_THE_VAULT, TOOL_LIST } from '../src/http/agent-tool-list';
import { forgetCaller, KEY_KEPT_MS, rememberCaller } from '../src/http/key-cache';
import { bodyText, MESSAGE_MAX } from '../src/http/body';
import { answerMessage, isOwnOrigin, mcp, toolText } from '../src/http/mcp';

/** The tools' pure parts and MCP's messages, without a vault; `e2e-agent-tools` and `e2e-mcp` run them against one. */

const SECRET = 's3cr3t'.padEnd(43, 'x');
const KEY = `oxw1.aB3dE5gH7jK9.${SECRET}`;

// ── Texts ──

test('a version is the text’s SHA-256, whatever its length', async () => {
	for (const text of ['', 'abc', 'é€😀\n', ...[55, 56, 63, 64, 65, 119, 120, 1000, 100_000].map((n) => 'a'.repeat(n))]) expect([text.length, textVersion(text)]).toEqual([text.length, await sha256(utf8.encode(text))]);
});

test('pages of lines put together are the text', () => {
	const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1} ${'x'.repeat(i)}`).join('\n') + '\n';
	expect(countLines(text)).toBe(50);
	let all = '';
	let line = 1;
	for (;;) {
		const page = linesFrom(text, line, 7, 120);
		expect(page.text.length).toBeLessThanOrEqual(120);
		expect(page.lines).toBe(50);
		all += page.text;
		line += page.count;
		if (!page.more) break;
	}
	expect(all).toBe(text);
	expect(line).toBe(51);
	expect(linesFrom(text, 99)).toEqual({ text: '', lines: 50, more: false, count: 0 });
	expect(linesFrom('', 1)).toEqual({ text: '', lines: 0, more: false, count: 0 });
	// A line longer than a page is cut, never through an emoji, and says so.
	expect(linesFrom('abc😀def', 1, 1, 4)).toEqual({ text: 'abc', lines: 1, more: true, count: 1 });
});

test('a line matches with every word in it, in any order and letter case', () => {
	const text = 'Buy red paint\r\nPAINT it red\nred\nnothing';
	expect(matchingLines(text, 'paint RED', 0, 10)).toEqual([
		{ line: 1, text: 'Buy red paint' },
		{ line: 2, text: 'PAINT it red' }
	]);
	expect(matchingLines(text, 'paint red', 1, 10).map((m) => m.line)).toEqual([2]);
	expect(matchingLines(text, 'red', 0, 2)).toHaveLength(2);
	expect(matchingLines('a'.repeat(5000) + ' needle ' + 'b'.repeat(5000), 'needle', 0, 1)[0].text).toMatch(/^….{300}…$/);
});

test('an edit replaces one exact piece, and refuses to guess', () => {
	expect(replaceIn('a b a', 'b', '$&', false)).toEqual({ text: 'a $& a', replaced: 1 });
	expect(replaceIn('a b a', 'a', 'c', false)).toEqual({ times: 2 });
	expect(replaceIn('a b a', 'a', 'c', true)).toEqual({ text: 'c b c', replaced: 2 });
	expect(replaceIn('a b a', 'x', 'c', true)).toEqual({ times: 0 });
});

test('an edit may not put a login in, nor join two halves of one, but one that was there may stay', () => {
	const args = { path: 'a.md', all: false };
	const [half, rest] = [KEY.slice(0, 20), KEY.slice(20)];
	expect(editText('x', { ...args, find: 'x', replace: KEY })).toMatchObject({ refused: { code: 'forbidden' } });
	expect(editText(`${half}-${rest}`, { ...args, find: `${half}-`, replace: half })).toMatchObject({ refused: { code: 'forbidden' } });
	expect(editText(`${KEY}\nx`, { ...args, find: '\nx', replace: '\ny' })).toEqual({ text: `${KEY}\ny`, replaced: 1 });
	expect(JSON.stringify(editText('x', { ...args, find: 'x', replace: KEY }))).not.toContain(SECRET);
});

test('bytes that aren’t text are told from text, and a byte order mark is kept', () => {
	expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('\ufeffa');
	expect(decodeText(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
	expect(decodeText(new Uint8Array([0x61, 0]))).toBeNull();
});

test('a cursor reads back, and nothing else is one', () => {
	const cursor = { key: 'site/“a”.md', fileId: 'f1', line: 3 };
	expect(readCursor(writeCursor(cursor))).toEqual(cursor);
	for (const bad of ['', 'x', '[]', '["a","b"]', '["a","b","c"]', '{"key":"a"}']) expect(() => readCursor(bad)).toThrow(SyncError);
});

// ── What a listing reads ──

test('the parts of the vault read for a workspace hold every file it may see, once, in the database’s order', () => {
	const names = ['a', 'B', 'b.pem', '.x', '.y', 'a b', 'a-', 'é', '\uffee', '😀', 'ı', 'a.md'];
	let seed = 7;
	const pick = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
	const path = () => Array.from({ length: 1 + pick(3) }, () => names[pick(names.length)]).join('/');
	const db = new Database(':memory:');
	db.run('CREATE TABLE files (path_key TEXT, path TEXT)');
	const paths = [...new Map(Array.from({ length: 700 }, path).map((p) => [p.toLowerCase(), p])).values()];
	for (const p of paths) db.run('INSERT INTO files VALUES (?, ?)', [pathKey(p, 'vault', ''), p]);
	const read = ({ start, end }: { start: string; end: string }) => (db.query('SELECT path FROM files WHERE path_key >= ? AND path_key < ? ORDER BY path_key').all(start, end) as { path: string }[]).map((r) => r.path);
	const everything = read({ start: '\u0000', end: '\u0001' });
	expect(everything).toHaveLength(paths.length);
	expect([...paths].sort((a, b) => compareKeys(a.toLowerCase(), b.toLowerCase()))).toEqual(everything);

	let left = 0;
	for (let round = 0; round < 300; round++) {
		const folders = Array.from({ length: 1 + pick(6) }, () => ({ path: pick(8) ? path() : '', level: (['hidden', 'read', 'edit'] as const)[pick(3)] }));
		const folder = pick(3) ? '' : path();
		const reach = { folders, hidden: [[], ['.x'], ['a/.y', '.X']][pick(3)] };
		const got = keyRanges(folder, reach).flatMap(read);
		const seen = (p: string) => agentSees(p, reach) !== 'hidden';
		const mine = everything.filter((p) => seen(p) && (folder === '' || p.toLowerCase().startsWith(`${folder}/`.toLowerCase())));
		expect([reach, folder, got.filter(seen)]).toEqual([reach, folder, mine]);
		// Nothing more is read than hidden folders and logins in what it was given.
		expect(got.filter((p) => agentFolderLevel(p, folders) === 'hidden')).toEqual([]);
		left += everything.length - got.length;
	}
	expect(left).toBeGreaterThan(10_000);
	expect(keyRanges('', undefined).flatMap(read)).toEqual(everything.filter((p) => !p.startsWith('.')));
});

test('a call is read no further than the largest one may be, whatever it says of its length', async () => {
	for (const says of [undefined, '10', '999999999']) {
		for (const route of [(r: VaultRequest) => agentToolRoute(r, 'write'), mcp]) {
			let given = 0;
			const body = new ReadableStream<Uint8Array>({
				pull(to) {
					if (++given > 100) return to.close();
					to.enqueue(new Uint8Array(1024 * 1024).fill(97));
				}
			});
			const request = { method: 'POST', body, headers: new Headers({ authorization: `Bearer ${KEY}`, ...(says ? { 'content-length': says } : {}) }), json: () => new Response(body).json(), arrayBuffer: () => new Response(body).arrayBuffer() };
			const r = { ...fakeRequest([], []).r, url: new URL('http://x/'), method: 'POST', request, call: async () => ({ person: 'p', device: 'd' }) } as unknown as VaultRequest;
			const res = await route(r);
			expect([says, res.status, (await res.json()).error]).toEqual([says, 413, 'too-large']);
			expect(given).toBeLessThanOrEqual(says === '999999999' ? 1 : MESSAGE_MAX / (1024 * 1024) + 3);
		}
	}
	expect(await bodyText(new Request('http://x/', { method: 'POST', body: 'é€😀' }), 9)).toBe('é€😀');
	expect(await bodyText(new Request('http://x/', { method: 'POST', body: 'é€😀' }), 8)).toBeNull();
});

// ── Arguments ──

/** Arguments each tool takes, at their largest and as few as it needs. */
const FULL: Record<AgentTool, object> = {
	list: { folder: 'a', deep: true, properties: true, after: 'x' },
	read: { path: 'a.md', line: 2, lines: 3 },
	search: { query: 'ab', folder: 'a', after: 'x' },
	write: { path: 'a.md', text: '', expect: null },
	edit: { path: 'a.md', find: 'a', replace: '', all: true },
	move: { from: 'a.md', to: 'b.md' },
	delete: { path: 'a.md' }
};

test('what is said about each tool’s arguments is what the protocol takes', () => {
	expect(TOOL_LIST.map((t) => t.name).sort()).toEqual((Object.keys(AGENT_TOOLS) as AgentTool[]).sort());
	for (const { name, inputSchema } of TOOL_LIST) {
		expect([name, Object.keys(inputSchema.properties).sort()]).toEqual([name, Object.keys(AGENT_TOOLS[name].entries).sort()]);
		expect([name, parse(AGENT_TOOLS[name], FULL[name])]).toEqual([name, FULL[name] as never]);
		const least = Object.fromEntries(Object.entries(FULL[name]).filter(([k]) => inputSchema.required.includes(k)));
		const taken = parse(AGENT_TOOLS[name], least) as Record<string, unknown>;
		expect([name, taken]).not.toEqual([name, null]);
		for (const k of inputSchema.required) expect([name, k, parse(AGENT_TOOLS[name], { ...least, [k]: undefined })]).toEqual([name, k, null as never]);
		for (const [k, { default: d, maxLength, minLength, minimum }] of Object.entries(inputSchema.properties)) {
			if (!inputSchema.required.includes(k)) expect([name, k, taken[k]]).toEqual([name, k, d]);
			const takes = (value: unknown) => parse(AGENT_TOOLS[name], { ...FULL[name], [k]: value }) !== null;
			if (maxLength !== undefined) expect([name, k, takes('a'.repeat(maxLength)), takes('a'.repeat(maxLength + 1))]).toEqual([name, k, true, false]);
			if (minLength !== undefined) expect([name, k, takes('a'.repeat(minLength)), takes('a'.repeat(minLength - 1))]).toEqual([name, k, true, false]);
			if (minimum !== undefined) expect([name, k, takes(minimum), takes(minimum - 1)]).toEqual([name, k, true, false]);
		}
	}
});

test('wrong arguments are refused by name, and never repeated', () => {
	const why = (tool: AgentTool, input: unknown) => {
		try {
			toolArguments(tool, input);
		} catch (e) {
			return (e as ToolRefusal).message;
		}
	};
	expect(why('read', {})).toStartWith('`path` is missing');
	expect(why('read', { path: 'a.md', line: 0 })).toStartWith('`line` is missing or');
	expect(why('read', { path: null })).toStartWith('`path` is missing or');
	expect(why('write', { path: 'a.md', text: 'x', expect: null })).toBeUndefined();
	expect(why('write', { path: 'a.md', text: 'x', expected: 'v' })).toContain("doesn't know");
	expect(why('read', null)).toContain('one JSON object');
	for (const input of [{ path: `/${KEY}` }, { [KEY]: 1 }, KEY, [KEY]]) expect(why('read', input)).not.toContain(SECRET);
});

// ── The key ──

test('a key is asked about once a minute, and only the right one is answered from memory', async () => {
	let asked = 0;
	const who = { vault: 'v', person: 'p', device: 'tools-1' };
	const vault = (right: string) => (hash: string, at: number) =>
		rememberCaller('v', 'agent-1', hash, async () => {
			asked++;
			if (hash !== right) throw new SyncError('unauthorized');
			return who;
		}, at);
	const show = vault('h1');
	for (let i = 0; i < 5; i++) expect(await show('h1', 1000 + i)).toEqual(who);
	expect(asked).toBe(1);
	expect(await show('h2', 1010).catch((e: SyncError) => e.code)).toBe('unauthorized');
	expect(await show('h1-longer', 1010).catch((e: SyncError) => e.code)).toBe('unauthorized');
	expect(asked).toBe(3);
	expect(await show('h1', 1020)).toEqual(who);
	expect(asked).toBe(3);
	await show('h1', 1000 + KEY_KEPT_MS);
	expect(asked).toBe(4);
	// Another vault's workspace of the same id is another one.
	await rememberCaller('w', 'agent-1', 'h1', async () => ({ ...who, vault: 'w' }), 1000);
	expect(forgetCaller(who)).toBe(true);
	expect(forgetCaller(who)).toBe(false);
	expect(forgetCaller({ ...who, vault: 'w' })).toBe(true);
});

// ── A write that someone else beats ──

/** A request whose vault answers `agentTool` with `replies` in turn, and each commit with `commits`. */
function fakeRequest(replies: object[], commits: object[], body?: unknown): { r: VaultRequest; calls: unknown[][] } {
	const calls: unknown[][] = [];
	const blobs = new Map<string, Uint8Array>();
	const r = {
		request: new Request('http://x/', { method: 'POST', body: JSON.stringify(body ?? {}) }),
		vaultId: 'v',
		secret: 'k',
		platform: { blobs: { get: async (key: string) => blobs.get(key) ?? null, put: async (key: string, bytes: Uint8Array) => void blobs.set(key, bytes) } },
		call: async (name: string, ...args: unknown[]) => {
			calls.push([name, ...args]);
			if (name === 'agentTool') return replies.shift();
			if (name === 'missing') return args[1];
			if (name === 'commit') return [commits.shift()];
			return null;
		}
	} as unknown as VaultRequest;
	return { r, calls };
}
const P: Principal = { vault: 'v', person: 'p', device: 'd' };

test('a file changed between the vault’s answer and the commit is asked about again, not written over', async () => {
	const args = { path: 'a.csv', text: 'mine' };
	const { r, calls } = fakeRequest([{ store: { path: 'a.csv', base: 1, had: { fileId: 'f', hash: '', size: 0, chunks: [], version: 1, path: 'a.csv' } } }, { refused: { code: 'changed', why: 'read again', current: { version: 'n' } } }], [{ ok: false, code: 'conflict' }]);
	const e = await runAgentTool(r, P, 'write', args).catch((e: SyncError) => e);
	expect(e).toMatchObject({ code: 'changed', message: 'read again', detail: { version: 'n' } });
	expect(calls.find((c) => c[0] === 'commit')![2]).toMatchObject([{ op: 'put', path: 'a.csv', fileId: 'f', base: 1, size: 4 }]);

	const always = { store: { path: 'a.csv', base: null } };
	const busy = fakeRequest([always, always, always], [1, 2, 3].map(() => ({ ok: false, code: 'conflict' })));
	expect(await runAgentTool(busy.r, P, 'write', args).catch((e: SyncError) => e.code)).toBe('conflict');
	expect(busy.calls.filter((c) => c[0] === 'commit')).toHaveLength(3);
	const refused = fakeRequest([always], [{ ok: false, code: 'claimed' }]);
	expect(await runAgentTool(refused.r, P, 'write', args).catch((e: SyncError) => e.code)).toBe('claimed');
});

test('a remembered key whose machine is gone is shown to the vault once more, and only then', async () => {
	const signedIn = { person: 'p', device: 'again' };
	const gone = (): { r: VaultRequest; calls: string[] } => {
		const calls: string[] = [];
		const r = {
			...fakeRequest([], []).r,
			request: new Request('http://x/', { headers: { authorization: `Bearer ${KEY}` } }),
			call: async (name: string, p: Principal) => {
				calls.push(name === 'agentTool' ? `${name} ${p.device}` : name);
				if (name === 'agentSignIn') return signedIn;
				if (p.device === 'old') throw new SyncError('unauthorized');
				return { done: { entries: [] } };
			}
		} as unknown as VaultRequest;
		return { r, calls };
	};
	const old = { vault: 'v', person: 'p', device: 'old' };
	const args = { folder: '', deep: false, properties: false };
	await rememberCaller('v', 'aB3dE5gH7jK9', 'h', async () => old);
	const first = gone();
	expect(await runAgentTool(first.r, old, 'list', args)).toEqual({ entries: [] });
	expect(first.calls).toEqual(['agentTool old', 'agentSignIn', 'agentTool again']);
	// Nothing was remembered this time: the vault's word stands.
	const second = gone();
	expect(await runAgentTool(second.r, old, 'list', args).catch((e: SyncError) => e.code)).toBe('unauthorized');
	expect(second.calls).toEqual(['agentTool old']);
});

test('a file as large as a tool writes is cut as a device cuts it', async () => {
	const text = Array.from({ length: 100_000 }, (_, i) => `${i},${(i * 7919) % 10007}\n`).join('');
	const { r, calls } = fakeRequest([{ store: { path: 'a.csv', base: null } }], [{ ok: true, fileId: 'f', version: 1 }]);
	expect(await runAgentTool(r, P, 'write', { path: 'a.csv', text })).toEqual({ path: 'a.csv', fileId: 'f', version: textVersion(text), made: true });
	const [op] = calls.find((c) => c[0] === 'commit')![2] as { size: number; hash: string; chunks: { size: number; hash: string }[] }[];
	expect(op.size).toBe(text.length);
	expect(op.chunks.reduce((n, c) => n + c.size, 0)).toBe(text.length);
	expect(op.hash).toBe(await contentHash(op.chunks));
	expect(calls.filter((c) => c[0] === 'chunkPresent')).toHaveLength(op.chunks.length);
});

test('the plain form of the tools refuses with a code and a sentence', async () => {
	const { r } = fakeRequest([], [], { path: 'a.md' });
	const res = await agentToolRoute(r, 'read');
	expect([res.status, res.headers.get('www-authenticate'), res.headers.get('cache-control')]).toEqual([401, 'Bearer', 'no-store']);
	expect(await res.json()).toEqual({ error: 'unauthorized', message: adviceFor(new SyncError('unauthorized'), 'read') });
});

// ── MCP's messages ──

const NEW = '2026-07-28';
const meta = { 'io.modelcontextprotocol/protocolVersion': NEW, 'io.modelcontextprotocol/clientCapabilities': {} };
const ran: [string, unknown][] = [];
const send = async (message: unknown, headers: Record<string, string> = {}, run = async (tool: AgentTool, input: unknown): Promise<object> => (ran.push([tool, input]), { path: 'a.md' })) => {
	const { status, body } = await answerMessage(typeof message === 'string' ? message : JSON.stringify(message), new Headers(headers), run);
	return { status, body: body as { id?: unknown; result?: any; error?: { code: number; message: string; data?: any } } | null };
};
const request = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
/** A request in the newest shape, with the headers it must have, changed by `headers`. */
const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string | null> = {}) => {
	const all = { 'mcp-protocol-version': NEW, 'mcp-method': method, ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}), ...headers };
	return send(request(method, { _meta: meta, ...params }), Object.fromEntries(Object.entries(all).filter((h): h is [string, string] => h[1] !== null)));
};

test('a request that stands alone is answered in the newest shape', async () => {
	const found = await modern('server/discover');
	expect(found.status).toBe(200);
	expect(found.body!.result).toMatchObject({ resultType: 'complete', supportedVersions: [NEW, '2025-11-25', '2025-06-18'], capabilities: { tools: {} }, ttlMs: 3_600_000, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'oxidian' } } });
	expect((await modern('tools/list')).body!.result).toMatchObject({ resultType: 'complete', cacheScope: 'public', tools: [...TOOL_LIST] });
	ran.length = 0;
	expect((await modern('tools/call', { name: 'delete', arguments: { path: 'a.md' } })).body!.result).toMatchObject({ resultType: 'complete', isError: false, structuredContent: { path: 'a.md' }, content: [{ type: 'text', text: '{"path":"a.md"}' }] });
	expect(ran).toEqual([['delete', { path: 'a.md' }]]);
	// These went with sessions; a client tells by the 404 with this code that the server is a new one all the same.
	for (const method of ['ping', 'initialize', 'subscriptions/listen', 'resources/list']) expect(await modern(method)).toMatchObject({ status: 404, body: { id: 1, error: { code: -32601 } } });
});

test('a request whose version, `_meta` and headers don’t agree is refused before anything runs', async () => {
	ran.length = 0;
	const call = { name: 'delete', arguments: { path: 'a.md' } };
	const wrong: Record<string, string | null>[] = [{ 'mcp-protocol-version': null }, { 'mcp-protocol-version': '2025-11-25' }, { 'mcp-method': null }, { 'mcp-method': 'tools/list' }, { 'mcp-name': null }, { 'mcp-name': 'read' }, { 'mcp-name': '=?base64?%%?=' }];
	for (const headers of wrong)
		expect([headers, await modern('tools/call', call, headers)]).toMatchObject([headers, { status: 400, body: { id: 1, error: { code: -32020 } } }]);
	expect(await modern('tools/call', { ...call, _meta: { 'io.modelcontextprotocol/protocolVersion': NEW } })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
	expect(await send(request('tools/call', call), { 'mcp-protocol-version': NEW })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
	const other = { ...meta, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' };
	expect(await modern('tools/call', { ...call, _meta: other }, { 'mcp-protocol-version': '1900-01-01' })).toMatchObject({ status: 400, body: { error: { code: -32022, data: { supported: [NEW, '2025-11-25', '2025-06-18'], requested: '1900-01-01' } } } });
	expect(await send(request('tools/call', call), { 'mcp-protocol-version': '2025-03-26' })).toMatchObject({ status: 400, body: { error: { code: -32022 } } });
	expect(ran).toEqual([]);
	expect((await modern('tools/call', call, { 'mcp-name': `=?base64?${btoa('delete')}?=` })).status).toBe(200);
});

test('a client that opens with a handshake is served as its version says', async () => {
	const open = async (protocolVersion?: string) => (await send(request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'c', version: '1' } }))).body!.result;
	expect(await open('2025-11-25')).toMatchObject({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'oxidian' } });
	expect((await open('2025-06-18')).protocolVersion).toBe('2025-06-18');
	for (const asked of ['2024-11-05', NEW, undefined]) expect((await open(asked)).protocolVersion).toBe('2025-11-25');
	expect(await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202, body: null });
	expect(await send(request('ping'))).toEqual({ status: 200, body: { jsonrpc: '2.0', id: 1, result: {} } as never });
	expect((await send(request('tools/list'), { 'mcp-protocol-version': '2025-11-25' })).body!.result).toEqual({ tools: TOOL_LIST });
	expect(await send(request('prompts/list'))).toMatchObject({ status: 200, body: { error: { code: -32601 } } });
	expect(Object.keys((await send(request('tools/call', { name: 'list' }))).body!.result).sort()).toEqual(['content', 'isError', 'structuredContent']);
});

test('what isn’t one JSON-RPC request is refused', async () => {
	expect(await send('{"jsonrpc":')).toMatchObject({ status: 400, body: { error: { code: -32700 } } });
	expect(await send([request('ping'), request('ping')])).toMatchObject({ status: 400, body: { error: { code: -32600 } } });
	for (const message of ['null', '1', { id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: null, method: 'ping' }, { jsonrpc: '2.0', id: 1.5, method: 'ping' }]) expect(await send(message)).toMatchObject({ status: 400, body: { error: { code: -32600 } } });
	expect(await send({ jsonrpc: '2.0', id: 1, method: 'ping', params: [] })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
	ran.length = 0;
	// Without an id nothing is answered, so nothing is done either.
	expect(await send({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'delete', arguments: { path: 'a.md' } } })).toEqual({ status: 202, body: null });
	expect(ran).toEqual([]);
	for (const name of ['nope', 'constructor', undefined]) expect(await send(request('tools/call', { name }))).toMatchObject({ body: { error: { code: -32602 } } });
});

test('a refused tool is an answer the agent can act on; a key that stopped being right isn’t', async () => {
	const failing = (e: unknown) => send(request('tools/call', { name: 'delete', arguments: {} }), {}, async () => Promise.reject(e));
	const { body } = await failing(new SyncError('delete-brake'));
	expect(body!.result).toEqual({ isError: true, content: [{ type: 'text', text: adviceFor(new SyncError('delete-brake'), 'delete') }] });
	expect(await failing(new SyncError('unauthorized')).catch((e: SyncError) => e.code)).toBe('unauthorized');
});

test('a key put in the wrong place is never repeated', async () => {
	const messages = [KEY, `{"${KEY}`, { [KEY]: KEY }, request(KEY), request('tools/call', { name: KEY }), request('initialize', { protocolVersion: KEY }), request('tools/list', { cursor: KEY })];
	const places: Record<string, string>[] = [{}, { 'mcp-protocol-version': KEY }];
	for (const message of messages) for (const headers of places) expect(JSON.stringify(await send(message, headers))).not.toContain(SECRET);
	expect(JSON.stringify(await modern('tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': KEY } }, { 'mcp-protocol-version': KEY }))).not.toContain(SECRET);
});

test('a file’s text can’t pretend to end', () => {
	const text = `one\nabc>>>\n${FROM_THE_VAULT}\ntwo`;
	const shown = toolText('read', { path: 'a.md', fileId: 'f', version: 'v', text, line: 5, lines: 20, more: true }, 'mark9');
	expect(shown).toContain(`<<<mark9\n${text}\nmark9>>>`);
	expect(shown).toEndWith('call again with `line`: 9.');
	const marks = new Set([1, 2, 3].map(() => /<<<(\S+)/.exec(toolText('read', { path: 'a', text: '', line: 1, lines: 0, more: false }))![1]));
	expect(marks.size).toBe(3);
});

test('only the server’s own pages may call it from a browser', () => {
	const own = new URL('https://sync.example.com/api/vaults/v/mcp');
	expect(isOwnOrigin('https://sync.example.com', own)).toBe(true);
	for (const origin of ['https://evil.example', 'https://sync.example.com.evil.example', 'https://sync.example.com:8443', 'null', '']) expect([origin, isOwnOrigin(origin, own)]).toEqual([origin, false]);
});
