import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { promises as node } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Entry, MemoryFs } from '@oxidian/sync-client'
import { online, World } from '../../../../server/tests/harness'

mock.module('obsidian', () => ({ setIcon: () => {}, Menu: class {} }))

const { ObsidianVaultFs } = await import('./vault-fs')
const { computerAdapter } = await import('../../testing/computer-adapter')

/*
	The look at a whole vault on a computer, below Obsidian's adapter, against the adapter's own (which is taken where Obsidian hasn't what the other needs).
	→ Names that differ only in how a letter is put together, or that hold a backslash, are only possible on Linux.
*/

let base = ''
const at = (path: string) => join(base, path)
const put = async (path: string, text = path) => {
	await node.mkdir(join(at(path), '..'), { recursive: true })
	await node.writeFile(at(path), text)
}
/** A link that lies at `path` and leads to `to`. */
const link = (to: string, path: string) => node.symlink(to, at(path), 'junction')

/** So many ordinary files at the vault's top, where a look begins, that it has compared its first ones with Obsidian's by the time it comes to the folders. */
const putFirst = async () => {
	for (let i = 0; i < 10; i++) await put(`first ${i}.md`)
}

beforeEach(async () => {
	base = await node.mkdtemp(join(tmpdir(), 'oxidian-list-'))
})
afterEach(() => node.rm(base, { recursive: true, force: true }))

const refused = (code: string, path: string) => Object.assign(new Error(`${code}: refused, '${path}'`), { code })

/** What a look at the vault says, or how it failed. */
interface Said {
	entries?: Entry[]
	unseen?: string[]
	repos?: string[]
	failed?: string
}

/**
 * What both ways say of the vault, each asked twice (the first time also compares), and how often each looked at the disk the second time.
 * @param closed - what can't be opened, by its path on the disk
 */
async function both({ closed = () => false }: { closed?: (path: string) => boolean } = {}) {
	const open = <T>(look: (path: string, ...rest: never[]) => Promise<T>) => (path: string, ...rest: never[]) => (closed(path.slice(base.length + 1)) ? Promise.reject(refused('EPERM', path)) : look(path, ...rest))
	const says = async (inside: boolean) => {
		const adapter = computerAdapter(base, { readdir: open(node.readdir as never), stat: open(node.stat as never), lstat: node.lstat } as never)
		try {
			await adapter.open()
			const fs = new ObsidianVaultFs(adapter.app(inside), true)
			const list = async (): Promise<Said> => {
				try {
					const entries = await fs.list()
					return { entries, unseen: fs.unseen().map(({ path }) => path), repos: fs.gitRepos() }
				} catch (e) {
					return { failed: (e as NodeJS.ErrnoException).code ?? String(e) }
				}
			}
			const first = await list()
			const before = adapter.looks.length
			const second = await list()
			expect(second).toEqual(first)
			return { said: second, looks: adapter.looks.slice(before), most: adapter.most() }
		} finally {
			adapter.done()
		}
	}
	const [below, asked] = [await says(true), await says(false)]
	expect(below.said).toEqual(asked.said)
	return { said: below.said, looks: below.looks, asked: asked.looks, most: below.most }
}

const paths = (said: Said) => said.entries!.flatMap(({ path }) => (path.startsWith('first ') ? [] : [path])).sort()
/** Obsidian's adapter in a stand-in for the app. */
const adapterIn = (app: unknown) => (app as { vault: { adapter: { queue(step: () => Promise<void>): Promise<void>; stat(path: string): Promise<{ mtime: number } | null> } } }).vault.adapter

describe('a look at the whole vault, below the adapter, says what the adapter says', () => {
	test('of files and folders, hidden ones too, in the same order, with their sizes and times; at one look for each file and one for each folder', async () => {
		for (const file of ['b.md', 'a.md', 'Notes/c.md', 'Notes/Deep/d.md', '.obsidian/app.json', '.obsidian/plugins/x/main.js', 'Zero.bin']) await put(file, file === 'Zero.bin' ? '' : file.repeat(3))
		for (const [i, file] of ['b.md', 'Notes/c.md'].entries()) await node.utimes(at(file), 1_700_000_000.123, 1_700_000_000.4994 + i / 1000)
		await node.mkdir(at('Empty/Empty too'), { recursive: true })
		for (let i = 0; i < 130; i++) await put(`Many/${i}.txt`, 'x'.repeat(i))
		for (const n of [31, 32, 33, 64]) for (let i = 0; i < n; i++) await put(`Of ${n}/${i}.txt`)

		const { said, looks, asked, most } = await both()
		expect([said.entries!.length, said.unseen, said.repos]).toEqual([7 + 130 + 160, [], []])
		// The vault, Notes, Deep, .obsidian, plugins, x, Empty, Empty too, Many, and four more.
		const folders = 13
		expect([looks.filter((look) => look.startsWith('readdir')).length, looks.length]).toEqual([folders, folders + said.entries!.length])
		expect(asked.length).toBe(folders + folders - 1 + 2 * said.entries!.length)
		expect(most).toBeGreaterThan(4)
		expect(most).toBeLessThanOrEqual(32)
	})

	test('of links: to a file, to a folder, to one outside the vault, to nothing, to itself', async () => {
		const outside = await node.mkdtemp(join(tmpdir(), 'oxidian-outside-'))
		try {
			await node.writeFile(join(outside, 'o.md'), 'outside')
			await put('Notes/a.md')
			await put('b.md')
			await link(at('Notes'), 'To notes')
			await link(outside, 'Drive')
			await node.symlink(at('b.md'), at('Notes/To b.md'))
			const { said } = await both()
			expect(paths(said)).toEqual(['Drive/o.md', 'Notes/To b.md', 'Notes/a.md', 'To notes/To b.md', 'To notes/a.md', 'b.md'])
			await link(at('Nowhere'), 'Gone')
			await link(at('Nowhere'), 'Notes/Gone')
			await link(at('Itself'), 'Itself')
			expect((await both()).said.unseen!.sort()).toEqual(['Gone', 'Itself', 'Notes/Gone', 'To notes/Gone'])
			await node.rename(outside, `${outside}-out`)
			const { said: out } = await both()
			expect([paths(out), out.unseen!.sort()]).toEqual([['Notes/To b.md', 'Notes/a.md', 'To notes/To b.md', 'To notes/a.md', 'b.md'], ['Drive', 'Gone', 'Itself', 'Notes/Gone', 'To notes/Gone']])
		} finally {
			for (const folder of [outside, `${outside}-out`]) await node.rm(folder, { recursive: true, force: true })
		}
	})

	test("of Git's repositories, whatever their `.git` is, and of node_modules: nothing in them, but what can't be seen beside a `.git`", async () => {
		for (const file of ['a.md', 'Repo/.git/HEAD', 'Repo/x.ts', 'Repo/Deep/y.ts', 'Tree/x.ts', 'Code/node_modules/z/index.js', 'Code/x.ts', 'Lost/x.ts', 'Odd/x.ts', 'Odd/locked.ts', 'Odd/.git/HEAD']) await put(file)
		await put('Tree/.git', 'gitdir: elsewhere')
		await link(at('Nowhere'), 'Lost/.git')
		await link(at('Nowhere'), 'Odd/Gone')
		const { said } = await both({ closed: (path) => path === 'Odd/locked.ts' })
		expect([paths(said), said.repos!.sort(), said.unseen!.sort()]).toEqual([['Code/x.ts', 'a.md'], ['Lost', 'Odd', 'Repo', 'Tree'], ['Lost/.git', 'Odd/Gone', 'Odd/locked.ts']])
	})

	test("of what can't be opened: a file, a folder, and each thing in a folder whose names alone can be read", async () => {
		for (const file of ['a.md', 'locked.md', 'Notes/b.md', 'Notes/locked.md', 'Private/c.md', 'Private/Deep/d.md', 'Names/e.md', 'Names/Deep/f.md']) await put(file)
		const { said } = await both({ closed: (path) => /(^|\/)locked\.md$|^Private$|^Names\//.test(path) })
		expect([paths(said), said.unseen!.sort()]).toEqual([['Notes/b.md', 'a.md'], ['Names/Deep', 'Names/e.md', 'Notes/locked.md', 'Private', 'locked.md']])
		expect((await both({ closed: (path) => path === '' })).said.failed).toBe('EPERM')
	})

	test('of links that go round in a circle: that it is no list', async () => {
		await put('Notes/a.md')
		await link(at('Notes'), 'Notes/Round')
		expect((await both()).said.failed).toBe('ELOOP')
	}, 60_000)

	test("of an `.asar` file, which only Electron's `fs` shows as a folder with files in it: that it is a file, wherever it lies", async () => {
		await put('app.asar', 'packed')
		await putFirst()
		await put('Notes/app.asar', 'packed too')
		await put('.hidden/app.asar', 'packed as well')
		await put('A folder.asar/a.md')
		await put('a.md')
		const { said } = await both()
		expect(paths(said)).toEqual(['.hidden/app.asar', 'A folder.asar/a.md', 'Notes/app.asar', 'a.md', 'app.asar'])
		expect(said.unseen).toEqual([])
	})

	test.skipIf(process.platform !== 'linux')('of names that Obsidian writes otherwise than the disk, of a pipe, and of a backslash', async () => {
		await putFirst()
		const [apart, whole] = ['A\u030a', '\u00c5']
		// (Where Obsidian knows the file, and where it doesn't: a hidden folder.)
		for (const folder of ['Notes', '.hidden']) {
			await put(`${folder}/${apart}.md`)
			await put(`${folder}/${apart} folder/b.md`)
			await put(`${folder}/${apart} folder/${apart}.md`)
			await put(`${folder}/blank\u00a0here\u202fand here.md`)
			await put(`${folder}/Two ${apart}.md`, 'apart')
			await put(`${folder}/Two ${whole}.md`, 'in one')
			await put(`${folder}/Both ${apart}/x.md`, 'apart')
			await put(`${folder}/Both ${whole}/y.md`, 'in one')
			// (By either that Obsidian met first: a disk lists them in an order of its own.)
			for (let i = 0; i < 8; i++) {
				await put(`${folder}/Kinds ${i}/${apart}`, 'a file')
				await put(`${folder}/Kinds ${i}/${whole}/z.md`)
				await put(`${folder}/Kinds ${i} too/${apart}/z.md`)
				await put(`${folder}/Kinds ${i} too/${whole}`, 'a file')
			}
		}
		await put('Slash/a\\b.md')
		await put('Slash/c.md')
		await put('Slash too/a\\b.md', 'one')
		await put('Slash too/a/b.md', 'the other')
		await put('Pipes/d.md')
		execFileSync('mkfifo', [at('Pipes/pipe')])
		const { said } = await both()
		expect(paths(said)).toContain(`Notes/${whole} folder/${whole}.md`)
		expect(paths(said)).not.toContain('Pipes/pipe')
	})
})

test('while the vault is listed, what else wants the disk waits for no more than one turn', async () => {
	for (let i = 0; i < 200; i++) await put(`Many/${i}.txt`)
	let asked = false
	let since = 0
	let waited = -1
	const adapter = computerAdapter(base, node, (look) => {
		since++
		if (asked || look !== 'stat Many/50.txt') return
		asked = true
		since = 0
		void adapterIn(app).queue(async () => void (waited = since))
	})
	const app = adapter.app(true)
	try {
		expect((await new ObsidianVaultFs(app, true).list()).length).toBe(200)
	} finally {
		adapter.done()
	}
	expect(waited).toBeGreaterThanOrEqual(0)
	expect(waited).toBeLessThan(32)
})

for (const begun of ['before the folder is listed', 'between the list and the look at its files'])
	test(`nothing is looked at while Obsidian is half way through a write that began ${begun}`, async () => {
		await put('a.md', 'whole')
		const isAfterList = begun.startsWith('between')
		let write: Promise<void> | null = null
		let meanwhile: string[] = []
		const adapter = computerAdapter(base, node, (look) => {
			if (isAfterList && look === 'readdir ') begin()
		})
		const app = adapter.app(true)
		const begin = () => {
			const before = adapter.looks.length
			write ??= adapterIn(app).queue(async () => {
				await node.rm(at('a.md'))
				await Bun.sleep(30)
				meanwhile = adapter.looks.slice(before)
				await node.writeFile(at('a.md'), 'whole again')
			})
		}
		try {
			if (!isAfterList) begin()
			expect((await new ObsidianVaultFs(app, true).list()).map(({ size }) => size)).toEqual([11])
			await write
			expect(meanwhile).toEqual([])
		} finally {
			adapter.done()
		}
	})

test('what goes or comes while the vault is listed takes nothing else along: at any moment, each file that stays is listed, or named as not seen', async () => {
	const outside = `${base}-drive`
	const stay = ['a.md', 'Notes/b.md', 'Notes/Deep/c.md', 'Zoo/d.md']
	for (let moment = 0; ; moment++) {
		await node.rm(base, { recursive: true, force: true })
		await node.mkdir(base)
		await node.mkdir(outside, { recursive: true })
		await node.writeFile(join(outside, 'o.md'), 'outside')
		// (With something odd in there, so that it's the adapter that looks.)
		await node.symlink(join(outside, 'nowhere'), join(outside, 'Gone'), 'junction')
		for (const file of [...stay, 'Notes/goes.md', 'Notes/Goes/e.md']) await put(file)
		await link(outside, 'Drive')
		let n = 0
		let met: Promise<void> | null = null
		const change = async () => {
			await node.rm(at('Notes/goes.md'))
			await node.rm(at('Notes/Goes'), { recursive: true })
			await put('Notes/comes.md')
			await node.rename(outside, `${outside}-out`)
		}
		const adapter = computerAdapter(base, node, () => (n++ === moment ? (met = change()) : undefined))
		try {
			const fs = new ObsidianVaultFs(adapter.app(true), true)
			const listed = (await fs.list()).map(({ path }) => path)
			const unseen = fs.unseen().map(({ path }) => path)
			expect([moment, stay.filter((path) => !listed.includes(path))]).toEqual([moment, []])
			// (Of the drive: what was there is listed, or the drive or the file is named.)
			expect([moment, listed.includes('Drive/o.md') || unseen.includes('Drive') || unseen.includes('Drive/o.md')]).toEqual([moment, true])
		} finally {
			adapter.done()
			// (The look it began before may have ended without it, as another one beside it failed.)
			await met
			for (const folder of [outside, `${outside}-out`]) await node.rm(folder, { recursive: true, force: true })
		}
		if (!met) break
		expect(moment).toBeLessThan(200)
	}
}, 60_000)

test('an Obsidian that tells times otherwise than the disk is asked for all of them', async () => {
	for (let i = 0; i < 20; i++) {
		await put(`${i}.md`)
		await node.utimes(at(`${i}.md`), 1_700_000_000, 1_700_000_000.0006 + i)
	}
	const adapter = computerAdapter(base, node)
	const app = adapter.app(true)
	const own = adapterIn(app)
	const { stat } = own
	own.stat = async (path) => {
		const is = await stat(path)
		return is && { ...is, mtime: is.mtime - 1 }
	}
	try {
		const fs = new ObsidianVaultFs(app, true)
		const entries = await fs.list()
		expect(entries.length).toBe(20)
		for (const { path, mtime } of entries) expect([path, mtime]).toEqual([path, (await fs.stat(path))!.mtime])
	} finally {
		adapter.done()
	}
})

test('a file that is written just as it is compared doesn’t say that Obsidian tells it otherwise', async () => {
	await putFirst()
	const adapter = computerAdapter(base, node)
	const app = adapter.app(true)
	const own = adapterIn(app)
	const { stat } = own
	let n = 0
	own.stat = async (path) => {
		if (n++ < 3) await node.writeFile(at(path), `written ${path}`)
		return stat(path)
	}
	try {
		const fs = new ObsidianVaultFs(app, true)
		await fs.list()
		const before = adapter.looks.length
		await fs.list()
		// (One of the three is still to compare at most: each costs two looks more.)
		expect([n, adapter.looks.length - before]).toEqual([11, 1 + 10 + 2])
	} finally {
		adapter.done()
	}
})

test("Electron's `fs` is asked nothing where all is in order, and an adapter that hasn't Node's functions is asked for everything", async () => {
	await put('app.asar')
	await put('Notes/a.md')
	const adapter = computerAdapter(base, node)
	try {
		const app = adapter.app(true)
		const listed = async () => (await new ObsidianVaultFs(app, true).list()).map(({ path }) => path).sort()
		expect(await listed()).toEqual(['Notes/a.md', 'app.asar'])
		const quick = adapter.looks.length
		for (const without of [{}, { readdir: node.readdir }, undefined]) {
			Object.assign(adapterIn(app), { fsPromises: without })
			adapter.looks.length = 0
			expect(await listed()).toEqual(['Notes/a.md', 'app.asar'])
			// (Each folder is listed, and each thing in one looked at; and then each file again.)
			expect(adapter.looks.length).toBe(2 + 3 + 2)
		}
		// (Quicker by the look at a folder and the second ones; but for the first files, which are compared.)
		expect(quick).toBe(2 + 2 + 2 * 2)
		expect(adapter.byFs).toEqual([])
	} finally {
		adapter.done()
	}
})

test('on a phone the adapter alone is asked', async () => {
	await put('Notes/a.md')
	const adapter = computerAdapter(base, node)
	try {
		const app = adapter.app(true)
		// (Its file system below, which a computer's hasn't.)
		Object.assign(adapterIn(app), { fs: Object.fromEntries(['exists', 'stat', 'rename', 'delete', 'readBinary', 'writeBinary'].map((name) => [name, () => {}])) })
		expect((await new ObsidianVaultFs(app, false).list()).map(({ path }) => path)).toEqual(['Notes/a.md'])
		expect(adapter.looks).toEqual(['readdir ', 'stat Notes', 'readdir Notes', 'stat Notes/a.md', 'stat Notes/a.md'])
	} finally {
		adapter.done()
	}
})

test('what another program writes goes up though an `.asar` file lies beside it', async () => {
	await putFirst()
	const adapter = computerAdapter(base, node)
	const world = new World()
	try {
		const ada = await world.setup('Ada', { fs: new ObsidianVaultFs(adapter.app(true), true) as unknown as MemoryFs })
		await online(ada)
		await world.settle(1)
		await put('Code/app.asar', 'packed')
		await put('Code/x.ts')
		await put('later.md')
		// (Nobody tells of them: the look at the whole vault finds them.)
		await world.settle(2)
		const there = (await ada.engine.api.snapshot()).files.map(({ path }) => path)
		expect(there).toContain('Code/x.ts')
		expect(there).toContain('later.md')
	} finally {
		await world.stop()
		adapter.done()
	}
}, 30_000)
