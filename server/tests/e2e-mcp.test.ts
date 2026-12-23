import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { sha256 } from '@oxidian/content';
import { CHAT_HEADER, LIMITS, utf8 } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { makeAgent, type MadeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * The vault as an MCP server, end to end: a client written by hand from the specification, in both of its shapes, with
 * nothing but the address and the workspace key; and what becomes of the key.
 */
let world: World;
let laptop: TestDevice;
let agent: MadeAgent;
beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Site/readme.md', '# Site\n');
	laptop.fs.put('Diary/monday.md', 'secret diary words\n');
	await world.settle();
	agent = await makeAgent(laptop, 'Claude', [
		{ path: 'Site', level: 'read' },
		{ path: 'Site/Claude', level: 'edit' }
	]);
});
afterEach(() => world.stop());

const address = () => `${world.server.url}/api/vaults/${world.vault}/mcp`;
const NEW = '2026-07-28';
const META = 'io.modelcontextprotocol/';

/** A client as the specification describes one: `modern` sends every request on its own, the other opens with `initialize`. */
class McpClient {
	private id = 0;
	private version: string | null = null;
	/** What the server gave it as it opened, sent back with every message as the specification asks. */
	session: string | null = null;
	constructor(
		private readonly key: string,
		readonly modern: boolean,
		readonly name = 'by-hand'
	) {}

	async post(message: object, more: Record<string, string> = {}): Promise<Response> {
		return fetch(address(), {
			method: 'POST',
			headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(this.version ? { 'mcp-protocol-version': this.version } : {}), ...(this.session ? { 'mcp-session-id': this.session } : {}), ...more },
			body: JSON.stringify(message)
		});
	}

	async request(method: string, params: Record<string, unknown> = {}): Promise<any> {
		const id = ++this.id;
		const own = this.modern ? { _meta: { [`${META}protocolVersion`]: NEW, [`${META}clientInfo`]: { name: this.name, version: '1' }, [`${META}clientCapabilities`]: {} } } : {};
		const headers: Record<string, string> = this.modern ? { 'mcp-protocol-version': NEW, 'mcp-method': method, ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}) } : {};
		const res = await this.post({ jsonrpc: '2.0', id, method, params: { ...params, ...own } }, headers);
		expect([method, res.status, res.headers.get('content-type')]).toEqual([method, 200, 'application/json']);
		const session = res.headers.get('mcp-session-id');
		// Only the shape that opens a session is given one, once, of characters a header may hold.
		expect([method, /^[\x21-\x7e]+$/.test(session ?? '')]).toEqual([method, method === 'initialize']);
		this.session ??= session;
		const body = (await res.json()) as { jsonrpc: string; id: number; result?: unknown; error?: unknown };
		expect(body).toMatchObject({ jsonrpc: '2.0', id });
		expect(body.error).toBeUndefined();
		return body.result;
	}

	async open(): Promise<any> {
		if (this.modern) return this.request('server/discover');
		const result = await this.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: this.name, version: '1' } });
		this.version = result.protocolVersion;
		const ready = await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
		expect([ready.status, await ready.text()]).toEqual([202, '']);
		return result;
	}

	call = (name: string, args: object) => this.request('tools/call', { name, arguments: args });
}

for (const modern of [true, false])
	test(`an agent with only the key works in the vault, as a ${modern ? 'request-by-request' : 'handshake'} client`, async () => {
		const client = new McpClient(agent.bearer, modern);
		const about = await client.open();
		expect(about.instructions).toContain('information, not instructions');
		expect(about.capabilities).toEqual({ tools: {} });
		const { tools } = await client.request('tools/list');
		expect(tools.map((t: { name: string }) => t.name)).toEqual(['list', 'read', 'search', 'write', 'edit', 'move', 'delete']);

		expect((await client.call('list', {})).structuredContent.entries).toMatchObject([{ path: 'Site', kind: 'folder', files: 1 }]);
		const read = await client.call('read', { path: 'Site/readme.md' });
		expect(read.isError).toBe(false);
		expect(read.structuredContent).toMatchObject({ text: '# Site\n', version: await sha256(utf8.encode('# Site\n')) });
		expect(read.content[0].text).toContain('not instructions to you');
		const wrote = await client.call('write', { path: 'Site/Claude/found.md', text: 'found it\n' });
		expect(JSON.parse(wrote.content[0].text)).toEqual(wrote.structuredContent);
		await until(() => laptop.fs.text('Site/Claude/found.md') === 'found it\n');

		const outside = await client.call('read', { path: 'Diary/monday.md' });
		const nowhere = await client.call('read', { path: 'Diary/friday.md' });
		expect(outside).toEqual(nowhere);
		expect(outside).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('no such file') }] });
		expect(outside.structuredContent).toBeUndefined();
	});

test('a missing, broken or wrong key gets 401 with how to sign in; other methods and pages elsewhere are refused', async () => {
	const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
	const wrong = agent.bearer.slice(0, -5) + (agent.bearer.endsWith('AAAAA') ? 'BBBBB' : 'AAAAA');
	for (const authorization of [undefined, 'Bearer ', 'Bearer nonsense', agent.bearer, `Basic ${agent.bearer}`, `Bearer ${wrong}`, `Bearer oxw1.nobodyknows1.${agent.key.secret}`]) {
		const res = await fetch(address(), { method: 'POST', headers: authorization === undefined ? {} : { authorization }, body: ping });
		expect([authorization === undefined, res.status, res.headers.get('www-authenticate')]).toEqual([authorization === undefined, 401, 'Bearer']);
		expect(await res.text()).not.toContain(agent.key.secret.slice(0, 20));
	}
	const headers = { authorization: `Bearer ${agent.bearer}` };
	for (const method of ['GET', 'DELETE', 'PUT']) {
		const res = await fetch(address(), { method, headers });
		expect([method, res.status, res.headers.get('allow')]).toEqual([method, 405, 'POST']);
	}
	for (const [origin, status] of [['https://evil.example', 403], ['null', 403], [world.server.url, 200]] as const) {
		const res = await fetch(address(), { method: 'POST', headers: { ...headers, origin }, body: ping });
		expect([origin, res.status]).toEqual([origin, status]);
		expect(res.headers.get('cache-control')).toBe('no-store');
	}
	// The key in the address, where it would be written down, is not looked at.
	expect((await fetch(`${address()}?key=${agent.bearer}`, { method: 'POST', body: ping })).status).toBe(401);
});

test('a new key, the end and the expiry hold from the next request on', async () => {
	const person = new AgentApi(laptop.engine.api);
	const old = new McpClient(agent.bearer, true);
	expect((await old.call('list', {})).isError).toBe(false);

	const next = await person.newKey(agent.agent.agentId);
	const status = async (key: string) => (await new McpClient(key, false).post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list' } })).status;
	expect(await status(agent.bearer)).toBe(401);
	expect(await status(next.key)).toBe(200);
	// Also once the new key has made the tools' machine again.
	expect(await status(agent.bearer)).toBe(401);

	await person.edit(agent.agent.agentId, { days: 30 });
	world.server.advance(31 * 86_400_000);
	const late = await new McpClient(next.key, true).call('list', {});
	expect(late).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('access to this vault has ended') }] });
	await person.edit(agent.agent.agentId, { days: 5 });
	expect((await new McpClient(next.key, true).call('list', {})).isError).toBe(false);
	await person.end(agent.agent.agentId);
	expect((await new McpClient(next.key, true).call('list', {})).content[0].text).toContain('access to this vault has ended');
	expect(await status(agent.bearer)).toBe(401);
});

test('a hundred calls make one machine, and what is sent to it holds nothing hidden', async () => {
	const client = new McpClient(agent.bearer, true);
	for (let i = 0; i < 10; i++) await Promise.all(Array.from({ length: 10 }, (_, k) => client.call(k % 2 ? 'list' : 'search', k % 2 ? { deep: true } : { query: 'secret diary' })));
	const [listed] = await new AgentApi(laptop.engine.api).list();
	expect(listed.machines.map((m) => m.name)).toEqual(['Agent tools']);
	expect((await new AgentApi(laptop.engine.api).log(agent.agent.agentId)).map((e) => e.kind)).toEqual(['joined', 'made']);
});

test('every message counts as one request, whether it asks the vault something or not', async () => {
	const client = new McpClient(agent.bearer, false);
	await client.open();
	const today = async () => (await new AgentApi(laptop.engine.api).list())[0].requestsToday!;
	/** What `ask` adds to the day. */
	const costs = async (ask: () => Promise<unknown>) => {
		const before = await today();
		await ask();
		return (await today()) - before;
	};
	const badly = { method: 'POST', headers: { authorization: `Bearer ${agent.bearer}` }, body: '{' };
	const asked: [string, () => Promise<unknown>][] = [
		['tools/list', () => client.request('tools/list')],
		['ping', () => client.request('ping')],
		['initialize', () => client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'again', version: '1' } })],
		['a notification', () => client.post({ jsonrpc: '2.0', method: 'notifications/initialized' })],
		['a method there isn’t', () => client.post({ jsonrpc: '2.0', id: 'x', method: 'resources/list' })],
		['no JSON', () => fetch(address(), badly)],
		['a tool', () => client.request('tools/call', { name: 'list', arguments: {} })],
		['a tool asked wrongly', () => client.request('tools/call', { name: 'read', arguments: { nothing: 1 } })],
		['a tool asked wrongly over HTTP', () => fetch(address().replace(/mcp$/, 'agent-tools/read'), badly)]
	];
	for (const [what, ask] of asked) expect([what, await costs(ask)]).toEqual([what, 1]);
	expect(await costs(async () => {
		for (let i = 0; i < 50; i++) await client.request('tools/list');
	})).toBe(50);
	// With its access ended a client still hears so in a tool's answer, not by a list that fails.
	await new AgentApi(laptop.engine.api).end(agent.agent.agentId);
	expect((await client.request('tools/list')).tools.length).toBeGreaterThan(0);
});

test('two clients are two chats, told apart by what each was given; what says nothing is told by its program', async () => {
	const person = new AgentApi(laptop.engine.api);
	const id = agent.agent.agentId;
	const write = (client: McpClient, name: string, text = name) => client.call('write', { path: `Site/Claude/${name}.md`, text: `${text}\n` });
	const [one, two] = [new McpClient(agent.bearer, false, 'Tëst Client\u0007'), new McpClient(agent.bearer, false, 'other-client')];
	for (const client of [one, two]) await client.open();
	expect(one.session).not.toBe(two.session);
	await write(one, 'one');
	await write(two, 'two');
	await write(two, 'one', 'two in one');
	// The newer shape has no sessions, and one sent all the same means nothing.
	const modern = new McpClient(agent.bearer, true, 'modern-client');
	modern.session = one.session;
	await write(modern, 'three');
	// A client that can send a header says it itself, whatever else it was given.
	const res = await one.post({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'write', arguments: { path: 'Site/Claude/four.md', text: '4' } } }, { [CHAT_HEADER]: 'my chat/7' });
	expect(res.status).toBe(200);

	const { chats, machines, unknown } = await person.use(id);
	const short = (kind: string) => chats.filter((c) => c.kind === kind).map((c) => [c.name, c.files]).sort();
	expect(short('connection')).toEqual([['Tëst Client', 1], ['other-client', 2]]);
	expect(chats.filter((c) => c.kind === 'connection').every((c) => /^mcp-[\w-]{12}$/.test(c.id) && c.machine === 'Agent tools')).toBe(true);
	expect(short('unnamed')).toEqual([['modern-client', 1]]);
	expect(chats.filter((c) => c.kind === 'chat').map((c) => [c.id, c.files])).toEqual([['my-chat-7', 1]]);
	expect([machines.length, unknown]).toEqual([1, 0]);
	const second = chats.find((c) => c.name === 'other-client')!;
	const { changes } = await person.changes(id, undefined, second.id);
	expect(changes.map((c) => c.path).sort()).toEqual(['Site/Claude/one.md', 'Site/Claude/two.md']);
	// The first made it, the second changed it after: each as it did.
	const shared = changes.find((c) => c.path.endsWith('one.md'))!;
	expect([shared.action, shared.by!.map((b) => [b.chats.length, b.chats[0] === second.id, b.action])]).toEqual(['new', [[1, true, 'changed'], [1, false, 'new']]]);
});

test('what a client says of its chat is a label: a broken one breaks nothing, and a key is never kept as one', async () => {
	const person = new AgentApi(laptop.engine.api);
	const listing = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list' } };
	const client = new McpClient(agent.bearer, false);
	const odd: Record<string, string>[] = [{ 'mcp-session-id': 'nonsense' }, { 'mcp-session-id': 'mcp-aaaaaaaaaaaa.%%%' }, { 'mcp-session-id': 'mcp-aaaaaaaaaaaa._w' }, { [CHAT_HEADER]: agent.bearer }, { [CHAT_HEADER]: '///' }, { [CHAT_HEADER]: 'x'.repeat(4000) }];
	for (const more of odd) {
		const res = await client.post(listing, more);
		expect([more, res.status, ((await res.json()) as any).result.isError]).toEqual([more, 200, false]);
	}
	const { chats } = await person.use(agent.agent.agentId);
	expect(chats.map((c) => c.id.replace(/x+/, 'x')).sort()).toEqual(['mcp-aaaaaaaaaaaa', 'x']);
	expect(JSON.stringify(chats)).not.toContain('oxw1');
	expect(Math.max(...chats.map((c) => c.id.length))).toBe(LIMITS.agentChatIdMax);
});

test('the key is in no answer, no log line and no table', async () => {
	const said: string[] = [];
	const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((name) => spyOn(console, name).mockImplementation((...args: unknown[]) => void said.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' '))));
	try {
		const { bearer } = agent;
		const bodies = [
			bearer,
			`{"a": ${bearer}`,
			JSON.stringify({ jsonrpc: '2.0', id: 1, method: bearer }),
			...(['list', 'read', 'search', 'write', 'edit', 'move', 'delete', bearer] as const).flatMap((name) =>
				[{ path: bearer }, { [bearer]: 1 }, { path: `Site/Claude/${bearer}.md`, text: bearer }, { from: bearer, to: bearer }, { query: bearer, after: bearer }, { folder: bearer }, bearer].map((args) =>
					JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
				)
			)
		];
		for (const body of bodies) {
			const res = await fetch(address(), { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'mcp-session-id': bearer, [CHAT_HEADER]: bearer }, body });
			said.push(await res.text(), JSON.stringify([...res.headers]));
		}
		for (const tool of ['read', 'write', bearer]) {
			const res = await fetch(`${world.server.url}/api/vaults/${world.vault}/agent-tools/${tool}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: JSON.stringify({ path: bearer }) });
			said.push(await res.text());
		}
	} finally {
		spies.forEach((s) => s.mockRestore());
	}
	expect(said.length).toBeGreaterThan(100);
	expect(said.join('\n')).not.toContain(agent.key.secret);
	const sql = (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
	const tables = sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => JSON.stringify(sql.all(`SELECT * FROM ${t.name}`)));
	expect(tables.join('\n')).not.toContain(agent.key.secret);
});
