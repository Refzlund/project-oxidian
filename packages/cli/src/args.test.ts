import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { COMMANDS, numberOf, readArgs, vaultPath } from './args';
import { Failure, failureOf, localFailure } from './failure';
import { flushNames, mayRepeat } from './commands';
import { argsOf, targetOf } from './join';
import { flushText, helpText, statusText } from './text';

const wrong = (run: () => unknown): string => {
	try {
		run();
	} catch (e) {
		if (e instanceof Failure && e.exit === 2) return `${e.message} | ${e.hint ?? ''}`;
		throw e;
	}
	return 'fine';
};

test('options stand anywhere, with their value after them or after =', () => {
	expect(readArgs(['ls', '--json', 'Site', '--deep'])).toEqual({ command: 'ls', args: ['Site'], options: { json: true, deep: true } });
	expect(readArgs(['--folder', 'vault', 'flush', '--wait=5'])).toEqual({ command: 'flush', args: [], options: { folder: 'vault', wait: '5' } });
	expect(readArgs(['lane', 'merge', 'x', '--keep', 'a.md=lane', '--keep=b.md=base'])).toEqual({ command: 'lane', args: ['merge', 'x'], options: { keep: ['a.md=lane', 'b.md=base'] } });
	expect(readArgs(['add', '--', '--odd name'])).toEqual({ command: 'add', args: ['--odd name'], options: {} });
	expect(readArgs([])).toMatchObject({ command: 'help' });
	expect(readArgs(['--version'])).toMatchObject({ command: 'version' });
	expect(readArgs(['add', '--help'])).toMatchObject({ command: 'add', options: { help: true } });
});

test('what makes no sense is named, and does nothing', () => {
	expect(wrong(() => readArgs(['sync']))).toContain('no command "sync"');
	expect(wrong(() => readArgs(['ls', '--depth']))).toContain('no option --depth');
	expect(wrong(() => readArgs(['flush', '--wait']))).toContain('needs a value: --wait <seconds>');
	// What it lets go is named, never all there is.
	expect(wrong(() => readArgs(['flush', '--allow-new']))).toContain('needs a value: --allow-new <file>');
	expect(wrong(() => readArgs(['flush', '--allow-new', '--json']))).toContain('needs a value: --allow-new <file>');
	expect(readArgs(['flush', '--allow-new', 'a.md', 'b c.md', '--allow-new=d.md'])).toEqual({ command: 'flush', args: ['b c.md'], options: { 'allow-new': ['a.md', 'd.md'] } });
	expect(wrong(() => readArgs(['ls', '--deep=yes']))).toContain('takes no value');
	expect(wrong(() => readArgs(['add']))).toContain('needs <folder or file>');
	expect(wrong(() => readArgs(['claim', 'a', 'b']))).toContain('it takes 1');
	expect(wrong(() => readArgs(['constructor']))).toContain('no command');
	expect(wrong(() => numberOf({ wait: 'soon' }, 'wait', 0, 10))).toContain('--wait must be a number from 0 to 10');
	expect(numberOf({ wait: '0' }, 'wait', 0, 10)).toBe(0);
	// What runs for hours never has the key among its arguments.
	for (const arg of [`https://s/agent/v#oxw1.aB3dE5gH7jK9.${'x'.repeat(43)}`, `oxw1.aB3dE5gH7jK9.${'x'.repeat(43)}`]) {
		expect(wrong(() => readArgs(['mcp', arg]))).toContain('takes no key as an argument');
		expect(wrong(() => readArgs(['mcp', arg]))).not.toContain('aB3dE5gH7jK9');
	}
	expect(readArgs(['mcp', 'https://s/agent/v'])).toMatchObject({ command: 'mcp' });
	// A link where the command should be: its key isn't said back.
	expect(wrong(() => readArgs([`https://s/agent/v#oxw1.aB3dE5gH7jK9.${'x'.repeat(43)}`]))).not.toContain('oxw1');
});

test('a path is the vault\'s own, or one on the disk that leads into the folder', () => {
	const cwd = resolve('/work');
	const folder = join(cwd, 'vault');
	expect(vaultPath('Projects/Site', folder, cwd)).toBe('Projects/Site');
	expect(vaultPath('vault/Projects/Site/', folder, cwd)).toBe('Projects/Site');
	expect(vaultPath(join(folder, 'Projects', 'a.md'), folder, cwd)).toBe('Projects/a.md');
	expect(['.', 'vault', './', folder].map((p) => vaultPath(p, folder, cwd))).toEqual(['', '', '', '']);
	// Inside the folder a path is the vault's, wherever in it the caller stands.
	expect(vaultPath('Projects/Site', folder, join(folder, 'Projects'))).toBe('Projects/Site');
	// But one that says "from here" is.
	const inside = join(folder, 'Projects', 'Site');
	expect(['.', './', './a.md', '..', '../b.md', '.hidden'].map((p) => vaultPath(p, folder, inside))).toEqual(['Projects/Site', 'Projects/Site', 'Projects/Site/a.md', 'Projects', 'Projects/b.md', '.hidden']);
	expect([vaultPath('.', folder, folder), vaultPath('../..', folder, inside)]).toEqual(['', '']);
	expect(wrong(() => vaultPath('../../..', folder, inside))).toContain('isn\'t a path in the vault');
	for (const path of ['../x', 'Projects/../../x', resolve('/elsewhere/x'), 'a//b']) expect([path, wrong(() => vaultPath(path, folder, cwd))]).toEqual([path, expect.stringContaining('isn\'t a path in the vault')]);
});

test('a link, a key, and where each may come from', () => {
	const key = { agentId: 'aB3dE5gH7jK9', secret: 'x'.repeat(43) };
	const text = `oxw1.${key.agentId}.${key.secret}`;
	const link = 'https://s.example/agent/family';
	const target = { server: 'https://s.example', vault: 'family', key };
	expect(targetOf(`${link}#${text}`, null, {})).toEqual(target);
	expect(targetOf(link, null, { OXIDIAN_KEY: text })).toEqual(target);
	expect(targetOf(link, `${text}\n`, {})).toEqual(target);
	expect(targetOf(undefined, null, { OXIDIAN_KEY: `${link}#${text}` })).toEqual(target);
	// As `echo` hands it over in cmd, and in a PowerShell set to UTF-8.
	for (const typed of [`"${link}#${text}" \r\n`, `\uFEFF${link}#${text}\r\n`]) expect(targetOf(undefined, typed, {})).toEqual(target);
	expect(targetOf(`'${link}'`, text, {})).toEqual(target);
	expect(argsOf(['vault'], `"${link}#${text}" \r\n`, {})).toEqual({ folder: 'vault' });
	expect(argsOf([link], text, {})).toEqual({ link, folder: undefined });
	expect(argsOf([link, 'vault'], null, { OXIDIAN_KEY: text })).toEqual({ link, folder: 'vault' });
	expect(argsOf(['vault'], null, {})).toEqual({ link: 'vault', folder: undefined });
	expect(wrong(() => targetOf(link, null, {}))).toContain('OXIDIAN_KEY');
	expect(wrong(() => targetOf('http://s.example/agent/family', null, {}))).toContain('isn\'t a link to a vault');
	const half = wrong(() => targetOf(link, null, { OXIDIAN_KEY: text.slice(0, 40) }));
	expect(half).toContain('isn\'t a key to a vault');
	expect(half).not.toContain(key.agentId);
});

test('a failure of this machine\'s own is told as that, whatever it was', () => {
	const error = (code: string) => Object.assign(new Error(`${code}: no`), { code });
	expect(localFailure(error('ENOSPC')).json).toMatchObject({ exit: 9, code: 'disk-full', message: 'This machine\'s disk is full.' });
	expect(localFailure(error('EACCES')).json).toMatchObject({ exit: 9, code: 'no-permission' });
	// Met by any command, not only while syncing.
	expect([failureOf(error('ENOSPC')).exit, failureOf(error('EROFS')).exit]).toEqual([9, 9]);
	expect(localFailure(error('EIO')).json).toMatchObject({ exit: 9, message: 'EIO: no', hint: expect.stringContaining('on this machine') });
});

test('nothing says that everything is on the server while something was left out', () => {
	const did = { ok: true, exit: 0, sent: 1, waiting: [], refused: [], moves: [], conflicts: [], seconds: 1 } as const;
	expect(flushText({ ...did, waiting: [], refused: [], moves: [], conflicts: [], leftOut: [] })[0]).toBe('Everything here is on the server (1 file sent just now).');
	expect(flushText({ ...did, waiting: [], refused: [], moves: [], conflicts: [], leftOut: [{ path: 'code', why: 'A Git repository' }] })[0]).toBe('Everything here is on the server, except what is left out (below) (1 file sent just now).');
});

test('files are let go by name: those after an option are its own, and where that isn\'t clear nothing is', () => {
	const names = (...argv: string[]) => {
		const { args, options } = readArgs(['flush', ...argv]);
		return flushNames(args, options, (typed) => (typed === '.' ? '' : typed.replace(/^(vault|\/v)\//, '')));
	};
	expect(names()).toEqual({ allowDelete: [], allowNew: [] });
	expect(names('--allow-delete', 'a.md', 'b.md', '--allow-delete=c.md')).toEqual({ allowDelete: [['a.md'], ['c.md'], ['b.md']], allowNew: [] });
	// A name can be a path in the vault or one on the disk: as it's typed first, where it can be one there.
	expect(names('--allow-delete', 'vault/a.md', '/v/b.md')).toEqual({ allowDelete: [['vault/a.md', 'a.md'], ['b.md']], allowNew: [] });
	expect(names('--allow-new', 'a.md', 'b.md')).toEqual({ allowDelete: [], allowNew: ['a.md', 'b.md'] });
	expect(names('--allow-delete', 'a.md', '--allow-new', 'b.md')).toEqual({ allowDelete: [['a.md']], allowNew: ['b.md'] });
	expect(names('--allow-delete', 'a.md', '--wait', '5', 'b.md', '--allow-delete', 'c.md').allowDelete).toEqual([['a.md'], ['c.md'], ['b.md']]);
	for (const argv of [['b.md', '--allow-delete', 'a.md'], ['--wait=5', 'b.md', '--allow-delete=a.md']]) expect(wrong(() => names(...argv))).toContain('Name the files for --allow-delete after it');
	expect(wrong(() => names('--allow-delete', 'a.md', 'c.md', '--allow-new', 'b.md'))).toContain('each file needs its own');
	expect(wrong(() => names('--allow-delete', 'a.md', '--allow-deletes'))).toContain('Give one of the two');
	expect(wrong(() => names('--allow-deletes', 'a.md'))).toContain('takes no files');
	for (const option of ['--allow-delete', '--allow-new']) expect(wrong(() => names(option, '.'))).toContain(`${option} names files`);
});

test('a status names the files that are missing here, and one of a program that doesn\'t say goes without', () => {
	const status = { ok: true, folder: '/v', workspace: 'W', server: 'https://s', connection: 'idle', watching: false, kept: [], folders: [], includePrivate: false, waiting: [], refused: [], leftOut: [], conflicts: [], deletesHeld: 2, moves: [], claims: [], expires: null, version: '1' } as const;
	const text = (more: object) => statusText({ ...status, ...more } as unknown as Parameters<typeof statusText>[0]).join('\n');
	expect(text({ missing: ['Site/a.md', 'Site/b.md'] })).toContain('Missing here, and not deleted in the vault:\n  Site/a.md\n  Site/b.md');
	expect(text({})).toContain('2 files missing here and not deleted there');
	expect(text({})).not.toContain('Missing here');
});

test('a status says what is kept here and hasn\'t come down, and nothing of it where all has', () => {
	const status = { ok: true, folder: '/v', workspace: 'W', server: 'https://s', connection: 'live', watching: true, kept: [], folders: [], includePrivate: false, waiting: [], refused: [], leftOut: [], conflicts: [], deletesHeld: 0, moves: [], claims: [], expires: null, version: '1' } as const;
	const lines = (more: object) => statusText({ ...status, ...more } as unknown as Parameters<typeof statusText>[0]);
	expect(lines({ toCome: 2 })).toContain('Not here yet: 2 files of what is kept here, which the server didn\'t give. Tried again at every sync (`oxidian flush` does one now).');
	expect(lines({ toCome: 1 }).join()).toContain('Not here yet: 1 file of');
	expect(lines({ toCome: null })).toContain('Some files of what is kept here may not have come down yet: the server hasn\'t said which are missing. It is asked again at every sync (`oxidian flush` does one now).');
	expect(lines({}).join()).not.toMatch(/not here yet|come down/i);
});

test('only what does no more when done twice is asked for again', () => {
	expect(['flush', 'add', 'claim', 'status'].map((name) => mayRepeat(name, {}))).toEqual([true, true, true, true]);
	expect(['open', 'take', 'remove', 'merge', 'discard', 'list', 'diff'].map((what) => mayRepeat('lane', { do: what }))).toEqual([false, false, false, false, false, true, true]);
});

test('the help names every command and every option', () => {
	const all = helpText(null, '1').join('\n');
	for (const [name, command] of Object.entries(COMMANDS)) {
		expect(all).toContain(`  ${name} `);
		const one = helpText(name, '1').join('\n');
		for (const option of ['json', 'folder', ...Object.keys(command.options ?? {})]) expect([name, one.includes(`--${option}`)]).toEqual([name, true]);
	}
});
