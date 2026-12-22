import { expect, test } from 'bun:test';
import { delimiter, join, resolve } from 'node:path';
import { answerAsCalled, asCalled, calledAs, type Started } from './called';

const cwd = resolve('/work');
const bin = resolve('/usr/bin');
const at = (o: Partial<Started> = {}): Started => ({ runtime: 'node', execPath: join(bin, 'node'), script: join(cwd, 'oxidian.mjs'), cwd, path: [resolve('/x'), bin].join(delimiter), platform: process.platform, there: (p) => p.startsWith(join(bin, 'node')), ...o });

test('a command is told as the caller can run it: the runtime by its short name when that finds it, the file from where they stand', () => {
	expect(calledAs(at())).toBe('node oxidian.mjs');
	expect(calledAs(at({ script: join(cwd, 'tools', 'my file.mjs') }))).toBe('node "tools/my file.mjs"');
	const slashed = (p: string) => p.replaceAll('\\', '/');
	expect(calledAs(at({ script: resolve('/opt/oxidian.mjs') }))).toBe(`node ${slashed(resolve('/opt/oxidian.mjs'))}`);
	expect(calledAs(at({ runtime: 'bun', execPath: resolve('/opt/bun') }))).toBe(`${slashed(resolve('/opt/bun'))} oxidian.mjs`);
});

test('no answer names a bare `oxidian` command, and what it says of the vault stays as it is', () => {
	const json = { ok: false, message: 'Run `oxidian flush`.', hint: 'Usage: oxidian lane open <name>, or `oxidian <command>`', refused: [{ path: '`oxidian x`.md', why: 'see `oxidian status`' }], entries: [{ path: 'a', properties: { message: '`oxidian add`' } }], paths: ['`oxidian b`'] };
	expect(answerAsCalled(json, 'bun o.mjs')).toEqual({
		...json,
		message: 'Run `bun o.mjs flush`.',
		hint: 'Usage: bun o.mjs lane open <name>, or `bun o.mjs <command>`',
		refused: [{ path: '`oxidian x`.md', why: 'see `bun o.mjs status`' }]
	});
	expect(asCalled('oxidian 1.2.0: `oxidian ls`', 'node $& x.mjs')).toBe('oxidian 1.2.0: `node $& x.mjs ls`');
});

test('where the caller stands in a folder that is gone, the program is named by its whole path', () => {
	expect(calledAs(at({ cwd: null, script: '/work/oxidian.mjs', platform: 'linux' }))).toBe('node /work/oxidian.mjs');
});
