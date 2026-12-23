import { expect, test } from 'bun:test';
import { agentInstruction, fetchCommand, joinCommands, NO_BUN } from './agent-text';
import { AgentCreateRequest, AgentEditRequest, AgentSessionRequest, chatId, chatName, hasEnd, laneFolders, lanesFolder, NO_END, parseWorkspaceKey, parseWorkspaceLink, workspaceKey, workspaceLink, type AgentFolder } from './agents';
import { AGENT_TOOLS } from './agent-tools';
import { randomId } from './encoding';
import { LIMITS } from './limits';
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

test('a workspace always has a folder, and an end only when one was chosen', () => {
	const folders = [{ path: 'Site', level: 'read' }];
	expect(parse(AgentCreateRequest, { name: ' Claude ', folders })).toEqual({ name: 'Claude', folders: [{ path: 'Site', level: 'read' }], includePrivate: false, hidden: [], hiddenExact: false, days: null });
	expect(parse(AgentCreateRequest, { name: 'a', folders, days: 30 })?.days).toBe(30);
	expect(parse(AgentCreateRequest, { name: 'a', folders: [{ path: '', level: 'read' }] })).not.toBeNull();
	for (const bad of [{ folders: [] }, { folders, days: 0 }, { folders, days: 366 }, { folders: [{ path: '../x', level: 'read' }] }, { folders: [{ path: 'Site/', level: 'read' }] }, { folders, color: 'red' }])
		expect(parse(AgentCreateRequest, { name: 'a', ...bad })).toBeNull();
	// What isn't named stays as it is; null is "no end", which must not be taken for nothing said.
	expect(parse(AgentEditRequest, {})).toEqual({});
	expect(parse(AgentEditRequest, { days: null })).toEqual({ days: null });
});

test('no end is a date that older plugins, programs and servers can work with', () => {
	expect(hasEnd(NO_END)).toBe(false);
	expect(hasEnd(Date.now() + 365 * 86_400_000)).toBe(true);
	expect(new Date(NO_END).toISOString()).toBe('2200-01-01T00:00:00.000Z');
	// A Durable Object's alarm is kept in nanoseconds, in 64 bits.
	expect(BigInt(NO_END) * 1_000_000n < 2n ** 63n).toBe(true);
});

test("a chat's id and name are cleaned: a stranger's text never breaks a line, an address or a sign-in", () => {
	expect(chatId(' 6f1e2c9a-77b0-4a53-9c1d-0d6b8f2f4a10\n')).toBe('6f1e2c9a-77b0-4a53-9c1d-0d6b8f2f4a10');
	expect(chatId('a/b c"%_<é>\u202e')).toBe('a-b-c--_----');
	expect(chatId('x'.repeat(500))).toHaveLength(LIMITS.agentChatIdMax);
	for (const none of ['', '  ', '///', '\u0000']) expect(chatId(none)).toBeNull();
	expect(chatName('  Tidy\r\n[error] the\u202e notes\u0007 ')).toBe('Tidy [error] the notes');
	expect(chatName('é'.repeat(500))).toHaveLength(LIMITS.nameMax);
	expect(chatName('\u200b\u2028')).toBeNull();
	// A key put there by mistake would be kept and shown.
	expect([chatId(workspaceKey(key)), chatName(`my key ${workspaceKey(key)}`)]).toEqual([null, null]);
});

test('what a program says of its chats never keeps it from joining', () => {
	const said = (more: object) => parse(AgentSessionRequest, { ...key, name: 'cloud-1', ...more });
	expect(said({})).toMatchObject({ chats: [], unnamed: false });
	expect(said({ chats: [{ id: 'a', name: 'Notes\n' }, { id: 'b', name: 7 }], unnamed: true })).toMatchObject({ chats: [{ id: 'a', name: 'Notes' }, { id: 'b' }], unnamed: true });
	for (const odd of [null, 'a', 7, [null, 3, {}, { id: 4 }, { id: '//' }], { id: 'a' }]) expect(said({ chats: odd })?.chats).toEqual([]);
	// Too many: the latest.
	const many = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}` }));
	expect(said({ chats: many })?.chats).toEqual(many.slice(-LIMITS.agentChatsAtOnce));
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
	expect(joinCommands(about)[1]).toBe(`echo "${workspaceLink({ ...about, key })}" | bun oxidian.mjs join vault --stdin`);
	expect(agentInstruction(about)).toContain('`Site`: read only');
	const without = agentInstruction({ ...about, key: null });
	expect(without).not.toContain('oxw1');
	expect(without).toContain('OXIDIAN_KEY');
	expect(without).toContain('bun oxidian.mjs join https://s.example/agent/v vault');
});

test('the instruction names Bun, and says once what to do without it', () => {
	const text = agentInstruction({ server: 'https://s.example', vault: 'v', key, name: 'Whole vault', folders: [{ path: '', level: 'edit' }] });
	expect(text.split(NO_BUN)).toHaveLength(2);
	expect(text.match(/\bnode\b/g)).toHaveLength(1);
	expect(text).toContain('- the whole vault: read and write');
	expect(text).not.toContain('lane');
	// Nobody who isn't told of the word in the code reads it.
	expect(text).not.toMatch(/workspace/i);
	// Bun would run what a file of the vault says (`bunfig.toml`).
	expect(text).toContain('never from inside it');
});

test('a folder that is read, with its lanes to edit, is one to propose changes to', () => {
	const said = (folders: AgentFolder[]) => agentInstruction({ server: 'https://s.example', vault: 'v', key, name: 'Site', folders });
	const proposes = said([{ path: 'Projects/Site', level: 'read' }, { path: 'projects/site/lanes', level: 'edit' }, { path: 'Log', level: 'read' }]);
	expect(proposes).toContain('- `Projects/Site`: read, and propose changes in lanes\n- `Log`: read only\n');
	expect(proposes).toContain('bun oxidian.mjs lane open <name> --base <folder>');
	expect(proposes).not.toContain('projects/site/lanes');
	expect(said([{ path: '', level: 'read' }, { path: 'Lanes', level: 'edit' }])).toContain('- the whole vault: read, and propose changes in lanes\n');
	// Another folder it may edit is no place for lanes of this one.
	for (const own of ['Projects/Site/Claude', 'Projects/Lanes', 'Lanes']) expect(said([{ path: 'Projects/Site', level: 'read' }, { path: own, level: 'edit' }])).not.toContain('lane open');
	expect(said([{ path: 'Site', level: 'edit' }, { path: 'Site/Lanes', level: 'edit' }])).toContain('- `Site`: read and write\n- `Site/Lanes`: read and write');
});

test('hidden folders it was given are named in the instruction, and it says nothing of hidden ones without', () => {
	const said = (hidden?: string[]) => agentInstruction({ server: 'https://s.example', vault: 'v', key, name: 'Site', folders: [{ path: 'Site', level: 'edit' }], hidden });
	expect(said(['.scratch'])).toContain("Keep scratch files, tries and your tools' own output outside it, except what a hidden folder above is for.");
	for (const none of [said(), said([])]) expect(none).toContain("your tools' own output outside it.");
	expect(said(['.scratch', 'Site/.tmp'])).toContain('closed to you, except any `.scratch` in these folders, `Site/.tmp`. In one you may do what you may do in the folder it is in');
	expect(said([])).toBe(said());
	expect(said()).not.toContain('starts with a dot');
});

test('hidden folders are off for whoever says nothing of them, and an unnamed change leaves them', () => {
	const made = { name: 'Claude', folders: [{ path: 'Site', level: 'edit' }] };
	expect(parse(AgentCreateRequest, made)).toMatchObject({ hidden: [], hiddenExact: false });
	expect(parse(AgentEditRequest, { name: 'x' })).toEqual({ name: 'x' });
	expect(parse(AgentSessionRequest, { ...key, name: 'cloud' })?.hidden).toBe(false);
	expect(parse(AgentCreateRequest, { ...made, hidden: Array.from({ length: LIMITS.agentHiddenMax + 1 }, (_, i) => `.x${i}`) })).toBeNull();
});

test('the commands mean the same in a Unix shell, PowerShell and cmd, under Node and Bun', () => {
	const target = { server: 'https://s.example', vault: 'v', key };
	for (const command of [...joinCommands(target), ...joinCommands({ ...target, key: null }), ...joinCommands(target, 'node')]) {
		// PowerShell 5.1 has another `curl`; cmd takes `'` for a letter; the rest mean something in one of them.
		expect([command, /curl|npx|[$`!%^\\]/.test(command)]).toEqual([command, false]);
		expect([command, (command.match(/"/g) ?? []).length % 2]).toEqual([command, 0]);
		expect([command, command.replace(/"[^"]*"/g, '').includes("'")]).toEqual([command, false]);
	}
	expect(joinCommands(target).join('\n')).not.toContain('node');
	expect(joinCommands(target, 'node').join('\n')).not.toContain('bun');
	// Where the program is kept may be named anything.
	const odd = fetchCommand('https://s.example', 'node', "C:/it's $HOME/a`b.mjs");
	expect(odd).toContain("writeFileSync('C:/it\\u0027s \\u0024HOME/a\\u0060b.mjs',t)");
	expect(fetchCommand('https://s.example/', 'bun', 'tools/oxidian.mjs')).toContain("fetch('https://s.example/agent/oxidian.mjs')");
});

test('the folders over a path that are named as a lane’s', () => {
	const over = (path: string, ...folders: string[]) => expect([path, ...laneFolders(path)]).toEqual([path, ...folders]);
	over(`${lanesFolder('Calendar')}/plan the week x7Qa/Gym.md`, 'Calendar/Lanes/plan the week x7Qa');
	over(`${lanesFolder('')}/a -_9Z/deep/b.md`, 'Lanes/a -_9Z');
	over('lanes/Bowling club/Lanes/trips x7Qa/b.md', 'lanes/Bowling club', 'lanes/Bowling club/Lanes/trips x7Qa');
	for (const path of ['Calendar/Lanes/Gym.md', 'Calendar/Lanes/notes/Gym.md', 'Calendar/Lanes/ x7Qa/Gym.md', 'Calendar/plan the week x7Qa/Gym.md', 'Calendar/Lanes/plan the week x7Qa', 'a.md']) over(path);
});
