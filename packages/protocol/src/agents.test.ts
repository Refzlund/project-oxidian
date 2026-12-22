import { expect, test } from 'bun:test';
import { agentInstruction, fetchCommand, joinCommands } from './agent-text';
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
	// Never an argument of the program's: everyone on the machine can read those.
	expect(joinCommands(about)[1]).toBe(`echo "${workspaceLink({ ...about, key })}" | node oxidian.mjs join vault --stdin`);
	expect(agentInstruction(about)).toContain('`Site`: read only');
	const without = agentInstruction({ ...about, key: null });
	expect(without).not.toContain('oxw1');
	expect(without).toContain('OXIDIAN_KEY');
	expect(without).toContain('node oxidian.mjs join https://s.example/agent/v vault');
});

test('the commands mean the same in a Unix shell, PowerShell and cmd, under Node and Bun', () => {
	const target = { server: 'https://s.example', vault: 'v', key };
	for (const command of [...joinCommands(target), ...joinCommands({ ...target, key: null }), ...joinCommands(target, 'bun')]) {
		// PowerShell 5.1 has another `curl`; cmd takes `'` for a letter; the rest mean something in one of them.
		expect([command, /curl|npx|[$`!%^\\]/.test(command)]).toEqual([command, false]);
		expect([command, (command.match(/"/g) ?? []).length % 2]).toEqual([command, 0]);
		expect([command, command.replace(/"[^"]*"/g, '').includes("'")]).toEqual([command, false]);
	}
	expect(joinCommands(target, 'bun').join('\n')).not.toContain('node');
	// Where the program is kept may be named anything.
	const odd = fetchCommand('https://s.example', 'node', "C:/it's $HOME/a`b.mjs");
	expect(odd).toContain("writeFileSync('C:/it\\u0027s \\u0024HOME/a\\u0060b.mjs',t)");
	expect(fetchCommand('https://s.example/', 'bun', 'tools/oxidian.mjs')).toContain("fetch('https://s.example/agent/oxidian.mjs')");
});
