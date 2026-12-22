import { expect, test } from 'bun:test';
import { agentInstruction, joinCommands } from './agent-text';
import { AgentCreateRequest, AgentEditRequest, parseWorkspaceKey, parseWorkspaceLink, workspaceKey, workspaceLink } from './agents';
import { AGENT_TOOLS } from './agent-tools';
import { randomId } from './encoding';
import { parse } from './schemas';

const key = { agentId: randomId(9), secret: randomId(32) };

test('a key and a link read back as they were made', () => {
	expect(parseWorkspaceKey(` ${workspaceKey(key)}\n`)).toEqual(key);
	const link = workspaceLink({ server: 'https://sync.example.com/', vault: 'family', key });
	expect(link).toBe(`https://sync.example.com/agent/family#oxw1.${key.agentId}.${key.secret}`);
	expect(parseWorkspaceLink(link)).toEqual({ server: 'https://sync.example.com', vault: 'family', key });
	expect(parseWorkspaceLink('https://sync.example.com/agent/family')).toEqual({ server: 'https://sync.example.com', vault: 'family', key: null });
	expect(parseWorkspaceLink('http://127.0.0.1:8787/agent/v')).toEqual({ server: 'http://127.0.0.1:8787', vault: 'v', key: null });
});

test('a key is taken only where nothing on the way logs it', () => {
	const k = workspaceKey(key);
	for (const bad of [
		`http://sync.example.com/agent/family#${k}`,
		`https://sync.example.com/agent/family?key=${k}`,
		`https://${k}@sync.example.com/agent/family`,
		`https://sync.example.com/agent/${k}`,
		'https://sync.example.com/agent/family#not-a-key',
		'https://sync.example.com/join/family/abcdefgh',
		'family'
	])
		expect([bad, parseWorkspaceLink(bad)]).toEqual([bad, null]);
	for (const bad of ['', 'oxw1', `oxw2.${key.agentId}.${key.secret}`, `oxw1.${key.agentId}.${key.secret}x`, `oxw1.${key.agentId}.${key.secret.slice(1)}`]) expect(parseWorkspaceKey(bad)).toBeNull();
});

test('a workspace always has a folder and an end', () => {
	const folders = [{ path: 'Site', level: 'read' }];
	expect(parse(AgentCreateRequest, { name: ' Claude ', folders })).toEqual({ name: 'Claude', folders: [{ path: 'Site', level: 'read' }], includePrivate: false, days: 30 });
	expect(parse(AgentCreateRequest, { name: 'a', folders: [{ path: '', level: 'read' }] })).not.toBeNull();
	for (const bad of [{ folders: [] }, { folders, days: 0 }, { folders, days: 366 }, { folders: [{ path: '../x', level: 'read' }] }, { folders: [{ path: 'Site/', level: 'read' }] }, { folders, color: 'red' }])
		expect(parse(AgentCreateRequest, { name: 'a', ...bad })).toBeNull();
	expect(parse(AgentEditRequest, {})).toEqual({});
});

test('the tools take what they say', () => {
	expect(parse(AGENT_TOOLS.list, {})).toEqual({ folder: '', deep: false, properties: false });
	expect(parse(AGENT_TOOLS.write, { path: 'a.md', text: '', expect: null })).toEqual({ path: 'a.md', text: '', expect: null });
	expect(parse(AGENT_TOOLS.edit, { path: 'a.md', find: '', replace: 'x' })).toBeNull();
	expect(parse(AGENT_TOOLS.read, { path: 'a/../b.md' })).toBeNull();
});

test('the instruction holds the key only when it is given one', () => {
	const about = { server: 'https://s.example/', vault: 'v', key, name: 'Claude', folders: [{ path: 'Site', level: 'read' as const }, { path: '', level: 'hidden' as const }] };
	expect(joinCommands(about)[1]).toContain(`'${workspaceLink({ ...about, key })}'`);
	expect(agentInstruction(about)).toContain('`Site`: read only');
	const without = agentInstruction({ ...about, key: null });
	expect(without).not.toContain('oxw1');
	expect(without).toContain('OXIDIAN_KEY');
	expect(without).toContain("join 'https://s.example/agent/v' vault");
});
