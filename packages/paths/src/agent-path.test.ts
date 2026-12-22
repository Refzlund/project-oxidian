import { expect, test } from 'bun:test';
import { agentNameProblem, agentPathProblem, foldPath, foldPathWidely, hiddenFromAgents, isSecretFile, nameProblem, secretIn, secretsIn } from './agent-path';

test('files that hold logins are known by name, in any capitals, and notes about secrets are not', () => {
	for (const path of ['.env', 'app/.env.local', 'prod.env', 'Keys/ID_RSA', 'a/server.pem', 'vault.kdbx', '.npmrc', 'x/client_secret_1.json', 'secrets.yaml']) {
		expect([path, isSecretFile(path)]).toEqual([path, true]);
	}
	for (const path of ['Secrets.md', 'environment.ts', 'env/readme.txt', 'Talk.key', 'id_rsa.pub', 'credentials/plan.json']) {
		expect([path, isSecretFile(path)]).toEqual([path, false]);
	}
});

test('hidden folders are never an agent\'s, at any depth', () => {
	for (const path of ['.obsidian/plugins/x/main.js', '.oxidian/join.json', '.trash/a.md', 'Projects/.git/config', 'a/.hidden']) {
		expect([path, hiddenFromAgents(path)]).toEqual([path, true]);
	}
	expect(hiddenFromAgents('Projects/v1.0/notes.md')).toBe(false);
});

test('a path an agent may not write says why', () => {
	expect(agentPathProblem('Projects/Site/.env')).toBe('secret');
	expect(agentPathProblem('.obsidian/community-plugins.json')).toBe('hidden');
	const long = `${'é'.repeat(127)}.md`;
	for (const path of ['../a.md', 'a//b.md', 'a/./b.md', '', 'Notes/CON.md', 'nul', 'lpt1.tar.gz', 'a:b.md', 'a\\b.md', 'what?.md', 'dot.', 'space ', 'x/ends /a.md', 'tab\t.md', long]) {
		expect([path, agentPathProblem(path)]).toEqual([path, 'unsafe']);
	}
	for (const path of ['Notes/console.md', 'Projects/Økonomi/2026 (v2).md', 'a/b.tar.gz', 'com10.md', `${'é'.repeat(126)}.md`]) {
		expect([path, agentPathProblem(path)]).toEqual([path, null]);
	}
});

test('a name Windows can\'t hold says why, whatever else is wrong with it', () => {
	// `x:evil.pem` is a login by name too, but on Windows it would be written into another file's hidden stream.
	expect(nameProblem('x:evil.pem')).toContain('character');
	expect(nameProblem('con.pem')).toContain('keeps for itself');
	expect(nameProblem('a.')).toContain('dot');
	expect(nameProblem('é'.repeat(128))).toContain('long');
	expect(nameProblem('.oxidian')).toBeNull();
});

test('an agent writes no name that is another file\'s on some computer, or that looks like one', () => {
	const split = 'cafe\u0301';
	for (const [name, why] of [
		// Windows' short names: an existing CLIENT-KEYS folder, a PLAN.md whose real name says Private.
		['CLIENT~1', '~ and a number'],
		['plan~2.md', '~ and a number'],
		['GIT~1', '~ and a number'],
		['a~1', '~ and a number'],
		[split, 'accent'],
		['Site\u00a0', 'space'],
		['Site\u2003plans', 'space'],
		['Si\u200bte', 'nobody can see'],
		['Site\ufeff.md', 'nobody can see'],
		['\u202egnp.exe', 'nobody can see'],
		['Site\u200d', 'nobody can see'],
		['a\u200cb', 'nobody can see']
	]) {
		expect([name, agentNameProblem(name)]).toEqual([name, expect.stringContaining(why)]);
		expect([name, agentPathProblem(`Projects/${name}/a.md`)]).toEqual([name, 'unsafe']);
	}
	// What people do write: a file kept beside an old one, a family of emoji, Persian, Hindi.
	for (const name of ['notes~old.md', 'about ~100 things.md', 'longer-name~1.md', '~', 'caf\u00e9.md', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}.md', '\u0645\u06cc\u200c\u0631\u0648\u0645', '\u0915\u094d\u200d\u0937'])
		expect([name, agentPathProblem(name)]).toEqual([name, null]);
	expect(foldPath(`Caf\u00c9/A`)).toBe(foldPath(`CAFE\u0301/a`));
});

test('names a person chose are taken as they are where the agent goes on working: its folder, a file that is there', () => {
	// As a Mac names a screenshot, and as its disk stores an accent.
	const [shot, folder] = ['Shot at 10.15.24\u202fAM.png', 'Work/Cafe\u0301'];
	expect(agentPathProblem(`${folder}/plan.md`)).toBe('unsafe');
	expect(agentPathProblem(`${folder}/plan.md`, ['Other', folder])).toBeNull();
	expect(agentPathProblem(`${folder}/${shot}`, [folder])).toBe('unsafe');
	expect(agentPathProblem(`${folder}/${shot}`, [folder, `${folder}/${shot}`])).toBeNull();
	// Only spelled as they are, and only as far as they go.
	expect(agentPathProblem(`${folder.toUpperCase()}/plan.md`, [folder])).toBe('unsafe');
	expect(agentPathProblem(`${folder}s/plan.md`, [folder])).toBe('unsafe');
	// What no computer may hold, or no agent see, stays refused there.
	for (const [path, why] of [[`${folder}/con.md`, 'unsafe'], [`${folder}/.env`, 'secret'], [`${folder}/.git/config`, 'hidden']]) expect([path, agentPathProblem(path, [folder, path])]).toEqual([path, why as never]);
	expect(nameProblem('notes~1.md')).toBeNull();
});

test('a text holding a login is refused by its shape, and named without being repeated', () => {
	// Put together here, so no scanner takes this file for a leak.
	const key = ['oxw1', 'aB3dE5gH7jK9', 'x'.repeat(43)].join('.');
	expect(secretIn(`connect with ${key}\n`)).toBe('an Oxidian workspace key');
	const begin = (kind: string) => `-----BEGIN ${kind}${'PRIVATE KEY'}-----`;
	const data = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW';
	for (const text of [`${begin('OPENSSH ')}\n${data}\n`, `{"key":"${begin('')}\\n${data}\\n"}`, `${begin('RSA ')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123\n\n${data}`]) expect([text, secretIn(text)]).toEqual([text, 'a private key']);
	expect(secretIn(`token = ${['ghp', 'a1'.repeat(18)].join('_')}`)).toBe('a GitHub token');
	expect(secretIn(['AKIA', 'ABCDEFGHIJKLMNOP'].join(''))).toBe('an AWS access key');
	// What guides write: the line without a key, and a key that says it's an example.
	expect(secretIn(`Paste it, from ${begin('')} to the end.\n${begin('')}\n...\n-----END ${'PRIVATE KEY'}-----\n${data}`)).toBeNull();
	expect(secretIn(['AKIA', 'IOSFODNN7EXAMPLE'].join(''))).toBeNull();
	expect(secretsIn([['AKIA', 'IOSFODNN7EXAMPLE'].join(''), ['AKIA', 'ABCDEFGHIJKLMNOP'].join('')].join(' '))).toEqual([{ kind: 'an AWS access key', secret: ['AKIA', 'ABCDEFGHIJKLMNOP'].join('') }]);
	expect(secretIn('The key oxw1.short.nope, sk-learn, AKIA and npm_install are words.')).toBeNull();
});

test('letters some disk takes for another are one when that may only take access away', () => {
	for (const [odd, plain] of [['Site/ſecret', 'site/SECRET'], ['Οδός', 'οδόσ'], ['Maße', 'masse'], ['Café', 'CAFÉ']]) expect([odd, foldPathWidely(odd)]).toEqual([odd, foldPathWidely(plain)]);
	expect(foldPath('Site/ſecret')).not.toBe(foldPath('Site/Secret'));
	expect(foldPathWidely('Site/Secrets')).not.toBe(foldPathWidely('Site/Secret'));
});
