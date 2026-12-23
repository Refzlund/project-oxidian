import { expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { headersFor, serveMcp } from './mcp';

const target = { server: 'https://s.example', vault: 'family', key: { agentId: 'aB3dE5gH7jK9', secret: 'x'.repeat(43) } };

/** Sends lines, and returns what was answered and what the server was asked. */
async function talk(lines: string[], answer: (body: any) => Response | Promise<Response>, chat?: string) {
	const asked: { url: string; headers: Record<string, string>; body: string }[] = [];
	const [input, output] = [new PassThrough(), new PassThrough()];
	input.end(lines.join('\n'));
	await serveMcp({ ...target, chat }, input, output, async (url, init) => {
		asked.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
		return answer(JSON.parse(String(init.body)));
	});
	output.end();
	const out = (await text(output)).split('\n').filter(Boolean);
	return { asked, said: out.map((l) => JSON.parse(l)) };
}

test('each line goes to the server with the key in a header, and its answer comes back as a line', async () => {
	const { asked, said } = await talk(
		['{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}', '{"jsonrpc":"2.0","method":"notifications/initialized"}', '', '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list"}}'],
		(m) => ('id' in m ? Response.json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: '2025-11-25' } : { did: m.params.name } }) : new Response(null, { status: 202 }))
	);
	expect(said).toEqual([
		{ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } },
		{ jsonrpc: '2.0', id: 2, result: { did: 'list' } }
	]);
	expect(asked.map((a) => [a.url, a.headers.authorization])).toEqual(Array(3).fill(['https://s.example/api/vaults/family/mcp', `Bearer oxw1.aB3dE5gH7jK9.${'x'.repeat(43)}`]));
	expect(asked.map((a) => a.headers['mcp-protocol-version'])).toEqual([undefined, '2025-11-25', '2025-11-25'] as string[]);
});

test('a server out of reach, or without tools, is an answer too; a notification never gets one', async () => {
	const line = '{"jsonrpc":"2.0","id":"a","method":"tools/list"}';
	const away = await talk([line, '{"jsonrpc":"2.0","method":"x"}'], () => {
		throw new TypeError('fetch failed');
	});
	expect(away.said).toEqual([{ jsonrpc: '2.0', id: 'a', error: { code: -32603, message: expect.stringContaining('couldn\'t be reached') } }]);
	const older = await talk([line], () => Response.json({ error: 'not-found' }, { status: 404 }));
	expect(older.said[0].error.message).toContain('must be updated');
	const refused = await talk([line], () => Response.json({ error: 'unauthorized', message: 'Ask for a new key.' }, { status: 401 }));
	expect(refused.said[0].error.message).toBe('Ask for a new key.');
});

test('the server is told which chat this is, or can tell by the session it gave', async () => {
	const lines = ['{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}', '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'];
	const answer = (m: any) => Response.json({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-11-25' } }, m.id === 1 ? { headers: { 'mcp-session-id': 'mcp-abc' } } : {});
	const said = ({ asked }: Awaited<ReturnType<typeof talk>>) => asked.map((a) => [a.headers['oxidian-chat'], a.headers['mcp-session-id']]);
	expect(said(await talk(lines, answer, 'chat-1'))).toEqual([['chat-1', undefined], ['chat-1', 'mcp-abc']] as string[][]);
	expect(said(await talk(lines, answer))).toEqual([[undefined, undefined], [undefined, 'mcp-abc']] as unknown as string[][]);
});

test('headers repeat what the message says, in a form headers can hold', () => {
	const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
	expect(headersFor({ method: 'tools/call', params: { name: 'søg', _meta: meta } }, '2025-11-25')).toMatchObject({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': '=?base64?c8O4Zw==?=' });
});
