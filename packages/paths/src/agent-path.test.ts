import { expect, test } from 'bun:test';
import { agentPathProblem, hiddenFromAgents, isSecretFile, nameProblem, secretIn, secretsIn } from './agent-path';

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
