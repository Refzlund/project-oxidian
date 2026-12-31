import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cannotHold, DiskRefusal, FolderGone, NodeFs, type DiskOptions } from './disk';

let base: string;
let root: string;
let outside: string;
const at = (path: string) => join(root, ...path.split('/'));
const put = async (path: string, text = path) => {
	await mkdir(dirname(at(path)), { recursive: true });
	await writeFile(at(path), text);
};
const read = (path: string) => readFile(at(path), 'utf8');
const pieces = async function* (...texts: string[]) {
	for (const t of texts) yield new TextEncoder().encode(t);
};
const reason = (run: Promise<unknown>) =>
	run.then(
		() => 'done',
		(e: unknown) => (e instanceof DiskRefusal ? e.reason : e instanceof FolderGone ? 'gone' : String(e))
	);
const opened = (options: DiskOptions = {}) => NodeFs.open(root, options);
/** A link to a folder that any account may make (a junction on Windows). */
const linkFolder = (to: string, path: string) => symlink(to, at(path), process.platform === 'win32' ? 'junction' : 'dir');

beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), 'oxidian-disk-')));
	root = join(base, 'vault');
	outside = join(base, 'outside');
	await mkdir(root);
	await mkdir(outside);
	await writeFile(join(outside, 'secret.md'), 'mine');
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe('paths from an untrusted list of names', () => {
	const hostile = ['../outside/secret.md', 'a/../../outside/secret.md', '/etc/x', 'a//b.md', './a.md', '', '..', 'a/..', 'a\0b.md'];
	for (const path of hostile)
		test(`${JSON.stringify(path)} is refused by every operation`, async () => {
			const fs = await opened();
			await put('ok.md');
			const tries = [
				() => fs.stat(path),
				() => fs.readText(path),
				() => fs.read(path)[Symbol.asyncIterator]().next(),
				() => fs.write(path, pieces('x')),
				() => fs.writeText(path, 'x'),
				() => fs.replaceText(path, 'mine', 'x'),
				() => fs.rename('ok.md', path),
				() => fs.rename(path, 'b.md'),
				() => fs.remove(path, false),
				() => fs.remove(path, true)
			];
			for (const run of tries) expect(await reason(run())).toBe('outside');
			// Of a name that this computer has no place for, `..` on Windows too, it's said that no repository is there: the disk isn't asked.
			const repo = fs.isRepo(path);
			if (cannotHold(path)) expect(await repo).toBe(false);
			else expect(await reason(repo)).toBe('outside');
			expect((await readdir(base)).sort()).toEqual(['outside', 'vault']);
			expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('mine');
			expect(await read('ok.md')).toBe('ok.md');
		});

	test('a hidden path is never written, moved or removed, in any capitals, but the engine\'s own folder is', async () => {
		const fs = await opened();
		await put('.env', 'KEY');
		for (const path of ['.obsidian/plugins/x/main.js', '.OXIDIAN/workspace.json', 'a/.git/config', '.env']) {
			expect([path, await reason(fs.writeText(path, 'x'))]).toEqual([path, 'hidden']);
			expect([path, await reason(fs.remove(path, false))]).toEqual([path, 'hidden']);
		}
		expect(await fs.stat('.env')).toMatchObject({ size: 3 });
		await fs.writeText('.oxidian/unsaved/a.md', 'kept');
		expect(await read('.oxidian/unsaved/a.md')).toBe('kept');
	});

	test('a hidden folder the workspace was given is written as any other, and links in it lead nowhere', async () => {
		const fs = await opened({ hidden: (path) => /^a\/\.scratch(\/|$)/.test(path) });
		await put('a/keep.md');
		await fs.writeText('a/.scratch/deep/.x/a.md', 'mine');
		await fs.rename('a/.scratch/deep/.x/a.md', 'a/.scratch/deep/b.md');
		expect(await read('a/.scratch/deep/b.md')).toBe('mine');
		for (const path of ['.scratch/a.md', 'a/.scratches/a.md', 'a/.other/a.md']) {
			expect([path, await reason(fs.writeText(path, 'x'))]).toEqual([path, 'hidden']);
			expect([path, await reason(fs.rename('a/.scratch/deep/b.md', path))]).toEqual([path, 'hidden']);
		}
		await linkFolder(outside, 'a/.scratch/link');
		for (const run of [() => fs.readText('a/.scratch/link/secret.md'), () => fs.writeText('a/.scratch/link/new.md', 'x'), () => fs.remove('a/.scratch/link/secret.md', false)]) expect(await reason(run())).toBe('link');
		expect((await fs.list()).map((e) => e.path)).not.toContain('a/.scratch/link/secret.md');
		expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('mine');
	});

	test('on Windows, names that mean something else there are refused before the disk sees them', async () => {
		const fs = await opened({ platform: 'win32' });
		for (const path of ['..\\outside\\secret.md', 'C:\\x.md', 'x:evil.pem', 'con.md', 'nul', 'a/aux.txt', 'dot.', 'a?.md']) {
			expect([path, await reason(fs.writeText(path, 'x'))]).toEqual([path, 'name']);
			expect([path, await reason(fs.stat(path))]).toEqual([path, 'name']);
			expect(cannotHold(path, 'win32')).toContain('Windows');
		}
		expect(cannotHold('a:b.md', 'linux')).toBeNull();
		expect(cannotHold(`${'x'.repeat(256)}.md`, 'linux')).toContain('long');
		expect(cannotHold('.oxidian/unsaved/a.md', 'win32')).toBeNull();
		// 255 bytes are the most, in letters of three bytes as in others, and of one name alone.
		for (const name of ['漢'.repeat(85), 'x'.repeat(255), `${'x'.repeat(200)}/${'x'.repeat(200)}`]) expect(cannotHold(name, 'linux')).toBeNull();
		for (const name of ['漢'.repeat(86), 'x'.repeat(256), `a/${'漢'.repeat(86)}/b.md`]) expect(cannotHold(name, 'linux')).toContain('long');
	});
});

describe('links', () => {
	test('a linked folder is neither listed, read, written through nor removed through', async () => {
		const fs = await opened();
		await put('real/a.md');
		await linkFolder(outside, 'real/link');
		expect((await fs.list()).map((e) => e.path)).toEqual(['real/a.md']);
		expect(fs.links).toEqual(['real/link']);
		for (const run of [
			() => fs.stat('real/link/secret.md'),
			() => fs.readText('real/link/secret.md'),
			() => fs.writeText('real/link/new.md', 'x'),
			() => fs.writeText('real/link/deep/new.md', 'x'),
			() => fs.write('real/link/secret.md', pieces('x')),
			() => fs.rename('real/a.md', 'real/link/a.md'),
			() => fs.rename('real/link/secret.md', 'b.md'),
			() => fs.remove('real/link/secret.md', false),
			() => fs.removeEmptyFolders('real/link')
		])
			expect(await reason(run())).toBe('link');
		expect(await readdir(outside)).toEqual(['secret.md']);
		expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('mine');
	});

	test('a folder swapped for a link while a file comes down for it: the file goes nowhere', async () => {
		const fs = await opened();
		await put('dir/a.md', 'old');
		const swapping = async function* () {
			yield new TextEncoder().encode('new');
			await rename(at('dir'), at('moved'));
			await linkFolder(outside, 'dir');
		};
		// Windows won't move a folder with an open file in it: then the write goes where it should.
		const how = await reason(fs.write('dir/a.md', swapping()));
		if (process.platform !== 'win32') expect(how).toBe('link');
		expect(await readdir(outside)).toEqual(['secret.md']);
	});

	test('emptying the old trash never goes through a link, in it or in place of a day', async () => {
		await put('.oxidian/trash/2020-01-01/old.md');
		await mkdir(join(outside, 'deep'));
		await writeFile(join(outside, 'deep', 'mine.md'), 'mine');
		await linkFolder(outside, '.oxidian/trash/2020-01-01/link');
		await linkFolder(outside, '.oxidian/trash/2020-01-02');
		await opened();
		expect(await readdir(at('.oxidian/trash'))).toEqual([]);
		expect((await readdir(outside)).sort()).toEqual(['deep', 'secret.md']);
		expect(await readFile(join(outside, 'deep', 'mine.md'), 'utf8')).toBe('mine');
	});

	test('the engine\'s own folder as a link stops the start', async () => {
		await linkFolder(outside, '.oxidian');
		expect(await reason(opened())).toBe('link');
	});

	// Making a link to a file needs a special right on Windows.
	test.skipIf(process.platform === 'win32')('a link to a file is not read, and not written through', async () => {
		const fs = await opened();
		await symlink(join(outside, 'secret.md'), at('a.md'));
		expect(await reason(fs.stat('a.md'))).toBe('link');
		expect(await reason(fs.readText('a.md'))).toBe('link');
		expect(await reason(fs.writeText('a.md', 'x'))).toBe('link');
		expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('mine');
	});

	test('a file with a second name elsewhere is replaced, not written into', async () => {
		const fs = await opened();
		await link(join(outside, 'secret.md'), at('a.md'));
		await fs.writeText('a.md', 'new');
		expect([await read('a.md'), await readFile(join(outside, 'secret.md'), 'utf8')]).toEqual(['new', 'mine']);
	});
});

describe('writing', () => {
	test('a write that fails or is cut off leaves the old file, and nothing beside it', async () => {
		const fs = await opened();
		await put('a.md', 'old');
		const failing = async function* () {
			yield new TextEncoder().encode('half');
			throw new Error('network');
		};
		expect(await reason(fs.write('a.md', failing()))).toBe('Error: network');
		expect(await read('a.md')).toBe('old');
		expect((await readdir(root)).sort()).toEqual(['.oxidian', 'a.md']);
	});

	test('what a killed process left half-written is cleared away, and never listed', async () => {
		await put('.AAAAAAAAAAAAAAAA.oxidian-part', 'half');
		await put('.oxidian/unsaved/x/.BBBBBBBBBBBBBBBB.oxidian-part', 'half');
		await put('.oxidian/unsaved/x/kept.md');
		await put('a.md');
		const fs = await opened();
		expect((await fs.list()).map((e) => e.path)).toEqual(['a.md']);
		expect((await readdir(root)).sort()).toEqual(['.oxidian', 'a.md']);
		expect(await readdir(at('.oxidian/unsaved/x'))).toEqual(['kept.md']);
	});

	test('a file saved meanwhile is never written over', async () => {
		const fs = await opened();
		await put('a.md', 'old');
		const seen = await fs.stat('a.md');
		const asked: (object | null)[] = [{ path: 'a.md', over: seen }, { path: 'a (copy).md', over: null }];
		await put('a.md', 'saved by the agent');
		expect(await fs.write('a.md', pieces('from ', 'the vault'), async () => asked.shift() as never)).toBe('a (copy).md');
		expect([await read('a.md'), await read('a (copy).md')]).toEqual(['saved by the agent', 'from the vault']);

		// "Nothing there" is held to as well.
		const again: (object | null)[] = [{ path: 'a.md', over: null }, null];
		expect(await fs.write('a.md', pieces('x'), async () => again.shift() as never)).toBeNull();
		expect(await fs.replaceText('a.md', 'old', 'x')).toBe(false);
		expect(await fs.replaceText('a.md', null, 'x')).toBe(false);
		expect(await fs.replaceText('none.md', 'old', 'x')).toBe(false);
		expect(await read('a.md')).toBe('saved by the agent');
		expect(await fs.replaceText('a.md', 'saved by the agent', 'merged')).toBe(true);
		expect(await fs.replaceText('b/new.md', null, 'made')).toBe(true);
		expect([await read('a.md'), await read('b/new.md')]).toEqual(['merged', 'made']);
	});

	test('stat, list and a rename agree on a file\'s time, so an unchanged file looks unchanged', async () => {
		const fs = await opened();
		await fs.write('a/b.bin', pieces('12345'));
		const made = await fs.stat('a/b.bin');
		expect(Number.isInteger(made!.mtime)).toBe(true);
		expect((await fs.list())[0]).toMatchObject({ path: 'a/b.bin', ...made });
		await fs.rename('a/b.bin', 'c/d.bin');
		expect(await fs.stat('c/d.bin')).toEqual(made);
		expect(await fs.stat('a/b.bin')).toBeNull();
	});

	test('a move never lands on another file, and a kept-aside edit never on an earlier one', async () => {
		const fs = await opened();
		await put('a.md');
		await put('b.md');
		await put('folder/x.md');
		expect(await reason(fs.rename('a.md', 'b.md'))).toBe('taken');
		expect(await reason(fs.writeText('folder', 'x'))).toBe('taken');
		expect(await reason(fs.writeText('a.md/x.md', 'x'))).toBe('taken');
		expect(await read('b.md')).toBe('b.md');
		await fs.rename('a.md', '.oxidian/unsaved/n.md');
		await fs.rename('b.md', '.oxidian/unsaved/n.md');
		expect([await read('.oxidian/unsaved/n.md'), await read('.oxidian/unsaved/n.md 2')]).toEqual(['b.md', 'a.md']);
	});

	test.skipIf(process.platform === 'win32')('a script stays one that can be run', async () => {
		const fs = await opened();
		await put('run.sh');
		await chmod(at('run.sh'), 0o755);
		await fs.writeText('run.sh', 'x');
		expect((await stat(at('run.sh'))).mode & 0o777).toBe(0o755);
	});
});

describe('names that differ in letter case', () => {
	test('on a disk that can\'t hold both, the second is refused and the first is untouched', async () => {
		const fs = await opened();
		await put('Site/Plan.md', 'first');
		const caseless = await lstat(at('site/plan.md')).then(
			() => true,
			() => false
		);
		if (!caseless) return expect(await reason(fs.writeText('Site/plan.md', 'second'))).toBe('done');
		expect(await fs.stat('Site/plan.md')).toBeNull();
		expect(await reason(fs.writeText('Site/plan.md', 'second'))).toBe('case');
		expect(await read('Site/Plan.md')).toBe('first');
		await fs.remove('Site/plan.md', false);
		expect(await read('Site/Plan.md')).toBe('first');
		// The same file, given other capitals.
		await fs.rename('Site/Plan.md', 'Site/plan.md');
		expect((await fs.list()).map((e) => e.path)).toEqual(['Site/plan.md']);
		// A folder the vault spells in two ways is one here; its files keep the names the engine knows.
		await fs.writeText('site/other.md', 'x');
		expect((await fs.list()).map((e) => e.path).sort()).toEqual(['Site/plan.md', 'site/other.md']);
		const later = await opened({ known: ['site/other.md', 'Site/plan.md'] });
		expect((await later.list()).map((e) => e.path).sort()).toEqual(['Site/plan.md', 'site/other.md']);
	});
});

describe('the folder as a whole', () => {
	test('a folder that is gone, or replaced, is never read as deleted files', async () => {
		await put('.oxidian/workspace.json', '{}');
		await put('a.md');
		const fs = await opened({ marker: '.oxidian/workspace.json' });
		await rm(root, { recursive: true });
		for (const run of [() => fs.list(), () => fs.stat('a.md'), () => fs.writeText('a.md', 'x'), () => fs.removeEmptyFolders('')]) expect(await reason(run())).toBe('gone');
		await mkdir(root);
		expect(await reason(fs.stat('a.md'))).toBe('gone');
		expect(await reason(NodeFs.open(join(base, 'never')))).toBe('gone');
	});

	test('a folder that another process joined since, or that came marked from somewhere else, is let go of untouched', async () => {
		const options = { marker: '.oxidian/workspace.json', id: 'mine' };
		await put('.oxidian/workspace.json', '{"id":"mine"}');
		await put('a.md');
		const fs = await opened(options);
		expect(await reason(fs.stat('a.md'))).toBe('done');
		await rm(at('.oxidian/workspace.json'));
		await put('.oxidian/workspace.json', '{"id":"other"}');
		for (const run of [() => fs.list(), () => fs.stat('a.md'), () => fs.writeText('a.md', 'x')]) expect(await reason(run())).toBe('gone');
		await put('.oxidian/trash/2020-01-01/theirs.md');
		expect(await reason(opened(options))).toBe('gone');
		await rm(at('.oxidian/workspace.json'));
		expect(await reason(opened(options))).toBe('gone');
		expect(await read('.oxidian/trash/2020-01-01/theirs.md')).toBe('.oxidian/trash/2020-01-01/theirs.md');
	});

	test('a worktree and a submodule, whose .git is a file, are repositories too, from the moment it is there until it goes', async () => {
		await put('trees/fix/a.md');
		await put('lib/part/b.md');
		await put('notes/a.md');
		const fs = await opened();
		const listed = async () => (await fs.list()).map((e) => e.path).sort();
		expect(await listed()).toEqual(['lib/part/b.md', 'notes/a.md', 'trees/fix/a.md']);
		expect(await fs.isRepo('trees/fix')).toBe(false);
		await put('trees/fix/.git', 'gitdir: C:/Work/app/.git/worktrees/fix');
		await put('lib/part/.git', 'gitdir: ../../.git/modules/part');
		for (const folder of ['trees/fix', 'lib/part']) expect(await fs.isRepo(folder)).toBe(true);
		for (const folder of ['trees', 'notes', 'gone', 'notes/a.md']) expect(await fs.isRepo(folder)).toBe(false);
		// A folder of the vault that this machine doesn't keep, with a name its disk has no place for.
		expect(await fs.isRepo('x'.repeat(300))).toBe(false);
		expect(await (await opened({ platform: 'win32' })).isRepo('What: now')).toBe(false);
		expect(await listed()).toEqual(['notes/a.md']);
		expect([...fs.gitRepos()].sort()).toEqual(['lib/part', 'trees/fix']);
		await rm(at('trees/fix/.git'));
		expect(await fs.isRepo('trees/fix')).toBe(false);
		expect(await listed()).toEqual(['notes/a.md', 'trees/fix/a.md']);
	});

	test('repositories and ignored folders aren\'t walked into, and empty folders in them stay', async () => {
		await put('code/.git/HEAD');
		await put('code/a.md');
		await mkdir(at('code/.git/refs/tags'), { recursive: true });
		await put('.git/HEAD');
		await put('node_modules/x/a.md');
		await put('notes/a.md');
		await mkdir(at('notes/empty/deeper'), { recursive: true });
		const fs = await opened({ ignored: (path, folder) => folder && ['node_modules', '.git'].includes(path) });
		expect((await fs.list()).map((e) => e.path)).toEqual(['notes/a.md']);
		expect(fs.gitRepos()).toEqual(['code']);
		await fs.removeEmptyFolders('');
		expect((await readdir(at('notes'))).sort()).toEqual(['a.md']);
		expect(await readdir(at('code/.git/refs'))).toEqual(['tags']);
		await rm(at('notes/a.md'));
		await fs.removeEmptyFolders('notes');
		expect(await fs.stat('notes')).toBeNull();
		expect(await readdir(root)).not.toContain('notes');
	});

	test('a removed file is in the day\'s trash, numbered when its name is taken there', async () => {
		const fs = await opened();
		for (const text of ['one', 'two']) {
			await put('a/b.md', text);
			await fs.remove('a/b.md', true);
		}
		await fs.remove('a/b.md', true);
		const day = new Date().toISOString().slice(0, 10);
		expect([await read(`.oxidian/trash/${day}/a/b.md`), await read(`.oxidian/trash/${day}/a/b.md 2`)]).toEqual(['one', 'two']);
		await put('.oxidian/trash/2020-01-01/old.md');
		await opened();
		expect(await readdir(at('.oxidian/trash'))).toEqual([day]);
	});
});
