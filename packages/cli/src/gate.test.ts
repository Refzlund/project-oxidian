import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Gate, type GateOptions } from './gate';

let root: string;
let now: number;
/** What each file holds; and how often each was read. */
let files: Map<string, Uint8Array[]>;
let reads: string[];
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'oxidian-gate-'));
	now = 1_000_000;
	files = new Map();
	reads = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

const bytes = (text: string) => new TextEncoder().encode(text);
const gate = (options: Partial<GateOptions> = {}) =>
	new Gate({
		root,
		read: async function* (path) {
			reads.push(path);
			yield* files.get(path) ?? [bytes('text')];
		},
		now: () => now,
		quietMs: 2_000,
		everyMs: 10_000,
		platform: 'linux',
		...options
	});
const whyOf = async (g: Gate, path: string, stat = { size: 4, mtime: 0 }) => {
	const answer = await g.outgoing(path, stat);
	return typeof answer === 'string' ? answer : answer.refuse;
};

test('a name others would misread is refused by its part, unless it was there already', async () => {
	const [shot, given] = ['Shot\u202fAM.png', 'Cafe\u0301'];
	const g = gate({ known: (path) => [given, ...(path === `Site/${shot}` ? [path] : [])] });
	expect(await whyOf(g, 'Site/CLIENT~1/a.md')).toContain('"CLIENT~1" is written as the short names');
	expect(await whyOf(g, `Site/a/${shot}`)).toContain(`"${shot}" has a space`);
	expect(await whyOf(g, `Site/${shot}`)).toBe('send');
	expect(await whyOf(g, `${given}/new.md`)).toBe('send');
	expect(await whyOf(g, `${given}/a\u200b.md`)).toContain('nobody can see');
	expect(await whyOf(gate(), `${given}/new.md`)).toContain('accent');
});

test('a file waits until nothing has written to it for a while, by its own time or by what was seen', async () => {
	const g = gate();
	expect(await g.outgoing('old.md', { size: 4, mtime: now - 5_000 })).toBe('send');
	expect(await g.outgoing('new.md', { size: 4, mtime: now })).toBe('wait');
	now += 1_999;
	expect(await g.outgoing('new.md', { size: 5, mtime: now })).toBe('wait');
	now += 1_999;
	expect(await g.outgoing('new.md', { size: 5, mtime: now - 1_999 })).toBe('wait');
	now += 1;
	expect(await g.outgoing('new.md', { size: 5, mtime: now - 2_000 })).toBe('send');
	// Dated in the future: what counts is when it was first seen like that.
	const future = { size: 4, mtime: now + 1e9 };
	expect(await g.outgoing('future.md', future)).toBe('wait');
	now += 2_000;
	expect(await g.outgoing('future.md', future)).toBe('send');
});

test('a file that changes all the time goes at most every 10 seconds, unless someone waits for it', async () => {
	const g = gate();
	const write = () => ({ size: 4, mtime: now });
	let at = write();
	now += 2_000;
	expect(await g.outgoing('log.txt', at)).toBe('send');
	// Asked again about the same content: still yes.
	expect(await g.outgoing('log.txt', at)).toBe('send');
	at = write();
	now += 9_999;
	expect(await g.outgoing('log.txt', at)).toBe('wait');
	const waited = g.hurry();
	expect(await g.outgoing('log.txt', at)).toBe('send');
	// Two wait, and one of them no more: the other still does.
	const another = g.hurry();
	another();
	at = write();
	now += 2_000;
	expect(await g.outgoing('log.txt', at)).toBe('send');
	waited();
	at = write();
	now += 9_999;
	expect(await g.outgoing('log.txt', at)).toBe('wait');
	at = write();
	now += 10_000;
	expect(await g.outgoing('log.txt', at)).toBe('send');
});

test('logins, hidden files, names a computer can\'t hold and files too large are refused, each with what to do', async () => {
	const g = gate({ fileMax: 1024 * 1024 });
	expect(await whyOf(g, 'a/.env')).toContain('Its name says it holds a login');
	expect(await whyOf(g, 'a/.hidden/b.md')).toContain('start with a dot');
	expect(await whyOf(g, 'a/b:c.md')).toContain('"b:c.md" holds a character Windows can\'t use');
	expect(await whyOf(g, 'big.bin', { size: 5 * 1024 * 1024, mtime: 0 })).toBe('It is 5 MB, over the 1 MB this machine sends. Keep it somewhere else, or join again with --max-file <MB>.');
	// None of it was read to say so.
	expect(reads).toEqual([]);
});

test('what is in a hidden folder the workspace was given goes up, but logins, what lies beside it, and what is left out inside', async () => {
	let hidden = ['.scratch', 'Site/.vscode'];
	const g = gate({ hidden: () => hidden });
	for (const path of ['Site/.scratch/a.md', 'Site/.scratch/.gitignore', 'Site/.vscode/tasks.json']) expect([path, await whyOf(g, path), g.ignored(path)]).toEqual([path, 'send', false]);
	expect(await whyOf(g, 'Site/.scratch/.env')).toContain('login');
	expect(await whyOf(g, 'Site/.scratch/.codex/auth.json')).toContain('login');
	for (const path of ['Site/.other/a.md', '.scratch/a.md', 'Site/.scratch/.ssh/config', 'Site/.env.d/a.md']) expect([path, await whyOf(g, path)]).toEqual([path, expect.stringContaining('only what is in a hidden folder you were given (.scratch, Site/.vscode)')]);
	// One of that name that wasn't given is left alone as ever, and so is what tools make inside a given one.
	for (const path of ['Docs/.vscode/tasks.json', 'Site/.scratch/node_modules/x.js', 'Site/.scratch/.venv/x.py', 'node_modules/a/.scratch/x.md']) expect([path, g.ignored(path)]).toEqual([path, true]);
	// One given by its place in a folder that is left out: that folder is walked for it, and nothing beside it goes.
	hidden = ['Docs/.vscode/.x'];
	expect([g.ignored('Docs/.vscode', true), g.ignored('Docs/.vscode/.x', true), g.ignored('Docs/.vscode/.x/new.md')]).toEqual([false, false, false]);
	expect([g.ignored('Docs/.vscode/settings.json'), g.ignored('Docs/.vscode/other', true), g.ignored('Site/.vscode', true)]).toEqual([true, true, true]);
	// So is one whose person typed it in other letters than the folder has.
	hidden = ['Docs/.VSCode/.X'];
	expect([g.ignored('Docs/.vscode', true), g.ignored('Docs/.vscode/.x', true), g.ignored('Docs/.vscode/.x/new.md'), g.ignored('Docs/.vscode/settings.json')]).toEqual([false, false, false, true]);
	// Taken back: at once.
	hidden = [];
	expect(await whyOf(g, 'Site/.scratch/a.md')).toContain('Names that start with a dot never go to the vault.');
	expect(g.ignored('Site/.vscode/tasks.json')).toBe(true);
});

test('a login inside a text is found wherever it is, and never repeated; a picture isn\'t looked through', async () => {
	const token = ['ghp', 'a1'.repeat(18)].join('_');
	const g = gate();
	// Cut in two by where a piece ends.
	files.set('notes.md', [bytes(`${'x'.repeat(100_000)} ${token.slice(0, 9)}`), bytes(`${token.slice(9)} end`)]);
	const why = await whyOf(g, 'notes.md');
	expect(why).toContain('It holds a GitHub token');
	expect(why).not.toContain(token);
	files.set('picture.png', [new Uint8Array([0x89, 0x50, 0, 1]), bytes(token)]);
	expect(await whyOf(g, 'picture.png')).toBe('send');
	// Judged once per content.
	await whyOf(g, 'notes.md');
	expect(reads.filter((p) => p === 'notes.md')).toHaveLength(1);
	files.set('notes.md', [bytes('clean')]);
	expect(await whyOf(g, 'notes.md', { size: 5, mtime: 1 })).toBe('send');
});

test('a login a person kept in a note already doesn\'t stop an edit to it; another one does', async () => {
	const token = (c: string) => ['ghp', c.repeat(36)].join('_');
	const synced: Record<string, string> = { 'Setup.md': `theirs: ${token('a')}\n` };
	const g = gate({ lastSynced: async (path) => synced[path] ?? null });
	g.hurry();
	files.set('Setup.md', [bytes(`theirs: ${token('a')}\nand a new line\n`)]);
	expect(await whyOf(g, 'Setup.md')).toBe('send');
	files.set('Setup.md', [bytes(`theirs: ${token('a')}\nmine: ${token('b')}\n`)]);
	expect(await whyOf(g, 'Setup.md', { size: 5, mtime: 1 })).toContain('a GitHub token');
	// Copied into a new file, it goes no further.
	files.set('Copy.md', [bytes(token('a'))]);
	expect(await whyOf(g, 'Copy.md')).toContain('a GitHub token');
});

test('a login in UTF-16 text, as Windows PowerShell writes it, is found', async () => {
	const token = ['ghp', 'a1'.repeat(18)].join('_');
	const wide = (text: string, little: boolean) => new Uint8Array([...`\uFEFF${text}`].flatMap((c) => (little ? [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8] : [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255])));
	const g = gate();
	for (const little of [true, false]) {
		const all = wide(`x ${token} end`, little);
		// Cut inside a character.
		files.set(`${little}.txt`, [all.slice(0, 41), all.slice(41)]);
		expect([little, await whyOf(g, `${little}.txt`)]).toEqual([little, expect.stringContaining('a GitHub token')]);
	}
});

test('build output is known by its name beside a project, on the disk or only synced, though the output itself is nowhere', async () => {
	let synced = ['Site/package.json', 'Site/src/a.js', 'Site/dist/a.js', 'Notes/dist/b.md'];
	const g = gate({ synced: () => synced });
	// A new process, after `rm -rf dist`: the disk has none of it.
	g.learn([{ path: 'Site/src/a.js' }], ['Site', 'Site/src']);
	expect([g.ignored('Site/dist/a.js'), g.ignored('Notes/dist/b.md'), g.ignored('Site/dist')]).toEqual([true, false, false]);
	expect(g.whyIgnored('Site/dist/a.js')).toContain('`!/Site/dist/`');
	// What isn't there isn't listed as left here.
	expect(g.leftOut([])).toEqual([]);
	// The engine forgot it, and the project's file is missing for a moment.
	synced = [];
	await g.refresh();
	g.learn([], []);
	expect(g.ignored('Site/dist/a.js')).toBe(true);
	// Known from what is about to come down, too.
	g.learnProjects(['App/Cargo.toml', 'App/target/x']);
	expect(g.ignored('App/target/x')).toBe(true);
});

test('a synced file changed in a folder left out by now is told, with what to do, unless the ignore file says it stays', async () => {
	const g = gate();
	g.learn([{ path: 'Site/package.json' }], ['Site/dist']);
	expect(g.changeStays('code/a.md', ['code'])).toContain('"code" is a Git repository now');
	expect(g.changeStays('Site/dist/a.js', [])).toContain('`!/Site/dist/`');
	// The line it advises does what it says.
	expect(g.changeStays('code/a.md', ['code'])).toContain('`/code`');
	await writeFile(join(root, '.oxidianignore'), '/code\n/Site/dist\n');
	await g.refresh();
	expect([g.changeStays('code/a.md', ['code']), g.changeStays('Site/dist/a.js', [])]).toEqual([null, null]);
});

test('what stays on this machine: built-in, the ignore file, build output beside a project, and names it can\'t hold', async () => {
	const g = gate({ platform: 'win32' });
	expect(g.ignored('a/node_modules/x.js')).toBe(true);
	expect(g.ignored('Site/build/index.html')).toBe(false);
	// Never a silent matter for a login: it's refused, and said.
	expect(g.ignored('a/.env')).toBe(false);

	await writeFile(join(root, '.oxidianignore'), 'drafts/\n');
	expect(await g.refresh()).toBe(true);
	expect(await g.refresh()).toBe(false);
	expect(g.ignored('drafts/a.md')).toBe(true);

	g.learn([{ path: 'Site/package.json' }, { path: 'Notes/a.md' }], ['Site/build', 'Notes/build', 'Site/src']);
	expect([g.ignored('Site/build/index.html'), g.ignored('Site/build', true), g.ignored('Notes/build/a.md'), g.ignored('Site/src/a.js')]).toEqual([true, true, false, false]);
	// Not walked into the next time, and still known.
	g.learn([{ path: 'Site/package.json' }], [], ['Site/build', 'node_modules']);
	expect(g.ignored('Site/build/index.html')).toBe(true);
	expect(g.ignored('Site/a:b.md')).toBe(true);
	expect(g.leftOut(['code'])).toEqual([
		{ path: 'code', why: expect.stringContaining('Git repository') },
		{ path: 'Site/build', why: expect.stringContaining('`!/Site/build/`') },
		{ path: 'Site/a:b.md', why: expect.stringContaining('Windows') }
	]);
	// The line it advises does what it says.
	await writeFile(join(root, '.oxidianignore'), '!/Site/build/\n');
	await g.refresh();
	g.learn([{ path: 'Site/package.json' }], ['Site/build']);
	expect(g.ignored('Site/build/index.html')).toBe(false);
});

test('what is remembered of a folder is dropped once the ignore file or the projects known say otherwise', async () => {
	const g = gate({ hidden: () => ['.scratch'] });
	const says = async (text: string) => {
		await writeFile(join(root, '.oxidianignore'), text);
		await g.refresh();
	};
	const paths = ['Site/dist/deep/a.js', 'Site/Drafts/deep/a.md', 'Site/.scratch/deep/a.md'];
	const left = () => paths.filter((path) => g.ignored(path));
	expect(left()).toEqual([]);
	// A project's file is met only now: what was in no output folder is in one.
	g.learnProjects(['Site/package.json']);
	expect(left()).toEqual(['Site/dist/deep/a.js']);
	await says('Drafts/\ndeep/\n!/Site/dist/\n');
	expect(left()).toEqual(paths);
	await says('Drafts/\n!/Site/dist/\n');
	expect(left()).toEqual(['Site/Drafts/deep/a.md']);
	await says('');
	expect(left()).toEqual(['Site/dist/deep/a.js']);
	// A second project, met when there was one already.
	expect(g.ignored('App/target/deep/x')).toBe(false);
	g.learnProjects(['App/Cargo.toml']);
	expect(g.ignored('App/target/deep/x')).toBe(true);
	// Only a line with `!` takes one back in: named without, it is build output as ever.
	await says('/Site/dist/\n');
	expect(g.whyIgnored('Site/dist/a.js')).toContain('Build output');
	await says('');
	// The innermost one is named, also after one around it was asked about.
	g.learnProjects(['Site/dist/go.mod']);
	expect([g.whyIgnored('Site/dist/a.js'), g.whyIgnored('Site/dist/bin/x'), g.whyIgnored('Site/dist/deep/a.js')]).toEqual(['Site/dist', 'Site/dist/bin', 'Site/dist'].map((folder) => expect.stringContaining(`\`!/${folder}/\``)));
});
