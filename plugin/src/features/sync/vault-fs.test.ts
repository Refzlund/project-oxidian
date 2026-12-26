import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'

const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
// Bun shares module mocks between test files, so this also offers what other tests' code imports.
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { sameStat } = await import('@oxidian/sync-client')
const { ObsidianVaultFs } = await import('./vault-fs')
const { SMALL_FILE } = await import('./replace-file')
const { phoneAdapter } = await import('../../testing/phone-adapter')

/**
 * A DataAdapter over a Map, recording every call.
 * @param before - runs as each call reaches the disk (`calls`' spelling), for a save by another program just then
 */
function fakeApp(files: Record<string, string>, before: (call: string) => void = () => {}) {
	const store = new Map(Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v)]))
	const calls = Object.assign([] as string[], {
		push(call: string) {
			before(call)
			return Array.prototype.push.call(calls, call)
		}
	})
	const folders = () => {
		const set = new Set<string>()
		for (const p of store.keys()) {
			const parts = p.split('/')
			for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'))
		}
		return set
	}
	const adapter = {
		async list(dir: string) {
			const inDir = (p: string) => (dir ? p.startsWith(dir + '/') && !p.slice(dir.length + 1).includes('/') : !p.includes('/'))
			return { files: [...store.keys()].filter(inDir), folders: [...folders()].filter(inDir) }
		},
		async stat(p: string) {
			const f = store.get(p)
			return f ? { type: 'file', size: f.length, mtime: 1, ctime: 1 } : folders().has(p) ? { type: 'folder' } : null
		},
		async exists(p: string) {
			return store.has(p) || folders().has(p)
		},
		async readBinary(p: string) {
			return store.get(p)!.buffer
		},
		async read(p: string) {
			return new TextDecoder().decode(store.get(p))
		},
		async write(p: string, text: string) {
			calls.push(`write ${p}`)
			store.set(p, new TextEncoder().encode(text))
		},
		async process(p: string, change: (text: string) => string) {
			calls.push(`process ${p}`)
			if (!store.has(p)) throw new Error('ENOENT')
			const text = change(new TextDecoder().decode(store.get(p)))
			store.set(p, new TextEncoder().encode(text))
			return text
		},
		async writeBinary(p: string, data: ArrayBuffer) {
			calls.push(`writeBinary ${p}`)
			store.set(p, new Uint8Array(data))
		},
		async copy(a: string, b: string) {
			calls.push(`copy ${a} → ${b}`)
			store.set(b, store.get(a)!)
		},
		async appendBinary(p: string, data: ArrayBuffer) {
			calls.push(`appendBinary ${p}`)
			const old = store.get(p)!
			const out = new Uint8Array(old.length + data.byteLength)
			out.set(old)
			out.set(new Uint8Array(data), old.length)
			store.set(p, out)
		},
		// As Obsidian's (1.15.1, desktop and phone): onto no existing file.
		async rename(a: string, b: string) {
			calls.push(`rename ${a} → ${b}`)
			if (store.has(b)) throw new Error('Destination file already exists!')
			store.set(b, store.get(a)!)
			store.delete(a)
		},
		async remove(p: string) {
			calls.push(`remove ${p}`)
			store.delete(p)
		},
		async trashLocal(p: string) {
			calls.push(`trash ${p}`)
			store.delete(p)
		},
		async mkdir(p: string) {
			calls.push(`mkdir ${p}`)
		}
	}
	const vault = {
		configDir: '.obsidian',
		adapter,
		/** Files Obsidian knows: those outside hidden folders, where `known` says so. */
		known: false,
		getFileByPath: (p: string) => (vault.known && store.has(p) ? { path: p } : null),
		getAbstractFileByPath: () => null,
		async process(file: { path: string }, change: (text: string) => string) {
			calls.push(`vault.process ${file.path}`)
			return adapter.process(file.path, change)
		}
	}
	return { app: { vault } as never, vault, store, calls }
}

async function* pieces(...parts: string[]) {
	for (const p of parts) yield new TextEncoder().encode(p)
}

describe('ObsidianVaultFs', () => {
	test("on a phone, whose adapter has getFullPath too, a file is read whole through the adapter, never Node's fs", async () => {
		const { app } = fakeApp({ 'Pics/a.bin': 'phone bytes' })
		// As Obsidian's CapacitorAdapter (1.7.2+): a public getFullPath, and no Node to stream with.
		Object.assign((app as unknown as { vault: { adapter: object } }).vault.adapter, { getFullPath: (p: string) => `capacitor://localhost/_capacitor_file_/vault/${p}` })
		const fs = new ObsidianVaultFs(app, false)
		const parts: Uint8Array[] = []
		for await (const piece of fs.read('Pics/a.bin')) parts.push(piece)
		expect(new TextDecoder().decode(Buffer.concat(parts))).toBe('phone bytes')
		expect(fs.readsWhole).toBe(true)
	})

	test('nothing is written by another name of the settings folder, whichever way it comes', async () => {
		const { app, store, calls } = fakeApp({ 'a.md': 'a', 'main.js': 'b', 'OBSIDI~1/plugins/x/main.js': 'the plugin' })
		const fs = new ObsidianVaultFs(app, false)
		const path = 'OBSIDI~1/plugins/x/main.js'
		for (const write of [
			() => fs.write(path, pieces('evil')),
			// Named only once it has arrived.
			() => fs.write('main.js', pieces('evil'), async () => ({ path, over: { size: 10, mtime: 1 } })),
			() => fs.writeText(path, 'evil'),
			() => fs.replaceText(path, 'the plugin', 'evil'),
			() => fs.replaceText('.obsidian\\snippets\\x.css', null, 'evil'),
			() => fs.rename('a.md', path)
		])
			await expect(write()).rejects.toThrow('hidden folder')
		// The new version beside `main.js`, written and cleared away again, and nothing else.
		expect(calls.filter((call) => !call.includes('main.js.'))).toEqual([])
		expect(store.get('main.js')).toEqual(fakeApp({ 'main.js': 'b' }).store.get('main.js'))
		expect([...store.keys()].sort()).toEqual(['OBSIDI~1/plugins/x/main.js', 'a.md', 'main.js'])
		await fs.writeText('notes~1.md', 'fine')
		expect(calls).toContain('write notes~1.md')
	})

	test('a file whose folder is renamed between two of its pieces is no half file: the write fails, and nothing of it stays', async () => {
		const { app, store } = fakeApp({})
		const { adapter } = (app as unknown as { vault: { adapter: Record<string, (...args: never[]) => Promise<unknown>> } }).vault
		const append = adapter.appendBinary as unknown as (path: string, data: ArrayBuffer) => Promise<void>
		// As Node's: a file that isn't there is made.
		adapter.appendBinary = (async (path: string, data: ArrayBuffer) => (store.has(path) ? append(path, data) : void store.set(path, new Uint8Array(data)))) as never
		async function* moved() {
			yield new TextEncoder().encode('first ')
			for (const [path, bytes] of [...store]) store.delete(path), store.set(path.replace('Old/', 'New/'), bytes)
			yield new TextEncoder().encode('second')
		}
		await expect(new ObsidianVaultFs(app, false).write('Old/a.bin', moved())).rejects.toThrow('moved while it was written')
		expect([...store.keys()].filter((path) => path.startsWith('Old/'))).toEqual([])
	})

	test('on the desktop, files stream from disk, so a file is never held whole', () => {
		const { app } = fakeApp({})
		expect(new ObsidianVaultFs(app, true).readsWhole).toBe(false)
	})

	test('lists hidden folders, but nothing inside git repositories or node_modules', async () => {
		const { app } = fakeApp({
			'a.md': 'a',
			'.obsidian/app.json': '{}',
			'Code/repo/.git/HEAD': 'x',
			'Code/repo/src/x.ts': 'x',
			// A worktree and a submodule have a file there.
			'Trees/fix/.git': 'gitdir: C:/Work/app/.git/worktrees/fix',
			'Trees/fix/src/y.ts': 'y',
			'Lib/part/.git': 'gitdir: ../../.git/modules/part',
			'Lib/part/z.ts': 'z',
			'web/node_modules/y/i.js': 'y'
		})
		const fs = new ObsidianVaultFs(app, false)
		expect((await fs.list()).map((e) => e.path).sort()).toEqual(['.obsidian/app.json', 'a.md'])
		const repos = ['Code/repo', 'Lib/part', 'Trees/fix']
		expect(fs.gitRepos().sort()).toEqual(repos)
		for (const folder of repos) expect(await fs.isRepo(folder)).toBe(true)
		for (const folder of ['Code', 'Trees', 'Trees/fix/src', 'gone']) expect(await fs.isRepo(folder)).toBe(false)
	})

	test('what a write that was cut short left is listed: the engine puts it back or clears it, and never syncs it', async () => {
		const { app } = fakeApp({ 'a.bin.oxidian-part': 'half', 'a.bin.oxidian-old': 'old' })
		expect((await new ObsidianVaultFs(app, false).list()).map((e) => e.path)).toEqual(['a.bin.oxidian-part', 'a.bin.oxidian-old'])
	})

	describe('a file that came down lands by what is there once it has all arrived', () => {
		// Larger than `SMALL_FILE`, so the old file has to go before this one can be renamed into its place.
		const NEW = ['his ', 'version'.padEnd(SMALL_FILE)]
		const HIS = NEW.join('')
		/** Writes `NEW` over Board.canvas, answering each `where` with the next of `answers`. */
		async function landing(before: (store: Map<string, Uint8Array>, call: string) => void, answers: ((store: Map<string, Uint8Array>) => { path: string; over: { size: number; mtime: number } | null } | null)[]) {
			const made = fakeApp({ 'Board.canvas': 'old' }, (call) => before(made.store, call))
			let asked = 0
			const at = await new ObsidianVaultFs(made.app, false).write('Board.canvas', pieces(...NEW), async () => answers[Math.min(asked++, answers.length - 1)](made.store))
			const files = Object.fromEntries([...made.store].map(([p, b]) => [p, new TextDecoder().decode(b)]))
			return { at, asked, files, calls: [...made.calls] }
		}
		const asIs = (store: Map<string, Uint8Array>) => ({ path: 'Board.canvas', over: store.has('Board.canvas') ? { size: store.get('Board.canvas')!.length, mtime: 1 } : null })
		const save = (store: Map<string, Uint8Array>) => store.set('Board.canvas', new TextEncoder().encode('her save'))

		test('it is asked once every piece is here, and not before', async () => {
			const { at, asked, files, calls } = await landing(() => {}, [asIs])
			expect([at, asked]).toEqual(['Board.canvas', 1])
			expect(files).toEqual({ 'Board.canvas': HIS })
			expect(calls.slice(0, 2)).toEqual(['writeBinary Board.canvas.oxidian-part', 'appendBinary Board.canvas.oxidian-part'])
		})

		test('elsewhere: the file here is not touched', async () => {
			const { at, files, calls } = await landing(() => {}, [() => ({ path: 'Board (conflict).canvas', over: null })])
			expect(at).toBe('Board (conflict).canvas')
			expect(files).toEqual({ 'Board.canvas': 'old', 'Board (conflict).canvas': HIS })
			expect(calls.filter((c) => c.startsWith('remove'))).toEqual([])
		})

		test('nowhere: the file here is not touched, and no temporary file is left', async () => {
			const { at, files } = await landing(() => {}, [() => null])
			expect(at).toBeNull()
			expect(files).toEqual({ 'Board.canvas': 'old' })
		})

		test('a save between the answer and the last look: it is asked again', async () => {
			const { asked, files } = await landing(
				() => {},
				[
					(store) => {
						const answer = asIs(store)
						save(store)
						return answer
					},
					() => ({ path: 'Board (conflict).canvas', over: null })
				]
			)
			expect(asked).toBe(2)
			expect(files).toEqual({ 'Board.canvas': 'her save', 'Board (conflict).canvas': HIS })
		})

		test('a save between the removal and the rename: it is kept, and asked again', async () => {
			let saved = false
			const { asked, files } = await landing(
				(store, call) => {
					if (saved || !call.startsWith('rename') || store.has('Board.canvas')) return
					saved = true
					save(store)
				},
				[asIs, () => ({ path: 'Board (conflict).canvas', over: null })]
			)
			expect(asked).toBe(2)
			expect(files).toEqual({ 'Board.canvas': 'her save', 'Board (conflict).canvas': HIS })
		})

		test('an answer that throws leaves the file here, and no temporary file', async () => {
			const made = fakeApp({ 'Board.canvas': 'old' })
			const write = new ObsidianVaultFs(made.app, false).write('Board.canvas', pieces(...NEW), async () => {
				throw new Error('past the cap')
			})
			await expect(write).rejects.toThrow('past the cap')
			expect([...made.store.keys()]).toEqual(['Board.canvas'])
		})

		/** Lands over the file here on a disk that refuses `step`, as Windows does for a file another program has open. */
		async function refusing(step: 'remove' | 'rename'): Promise<{ files: string[]; again: () => Promise<Record<string, string>> }> {
			let refuse = true
			const made = fakeApp({ 'Board.canvas': 'old' }, (call) => {
				if (refuse && call.startsWith(step)) throw new Error('EPERM')
			})
			const fs = new ObsidianVaultFs(made.app, false)
			const land = () => fs.write('Board.canvas', pieces(...NEW), async () => asIs(made.store))
			// (Only the landing's own step is refused, not the clearing up after it.)
			const real = made.vault.adapter.remove
			made.vault.adapter.remove = async (path: string) => {
				if (/\.oxidian-(part|old)$/.test(path)) refuse = false
				return real(path)
			}
			await expect(land()).rejects.toThrow('EPERM')
			const files = [...made.store.keys()]
			refuse = false
			return {
				files,
				again: async () => {
					await land()
					return Object.fromEntries([...made.store].map(([p, b]) => [p, new TextDecoder().decode(b)]))
				}
			}
		}

		test('the old file gone and the new one refused its place: what came down is kept, and the next download takes its place', async () => {
			const { files, again } = await refusing('rename')
			// (The old one too, which couldn't go back either: the engine clears it, `mendWrites`.)
			expect(files.sort()).toEqual(['Board.canvas.oxidian-old', 'Board.canvas.oxidian-part'])
			expect(await again()).toEqual({ 'Board.canvas': HIS, 'Board.canvas.oxidian-old': 'old' })
		})

		test('the old file refuses to go: it stays, with no temporary file', async () => {
			const { files } = await refusing('remove')
			expect(files).toEqual(['Board.canvas'])
		})

		test('it gives up on a file that never is as answered, rather than asking for ever', async () => {
			const made = fakeApp({ 'Board.canvas': 'old' })
			const write = new ObsidianVaultFs(made.app, false).write('Board.canvas', pieces(...NEW), async () => ({ path: 'Board.canvas', over: null }))
			await expect(write).rejects.toThrow('kept changing')
			expect([...made.store.keys()]).toEqual(['Board.canvas'])
		})
	})

	describe('a text is replaced only while the file still holds what was read', () => {
		const read = (store: Map<string, Uint8Array>, p: string) => (store.has(p) ? new TextDecoder().decode(store.get(p)) : null)

		for (const known of [true, false]) {
			test(`in one step, ${known ? "through the vault for a note Obsidian knows, so open editors follow" : 'through the adapter for a hidden file'}`, async () => {
				const { app, vault, store, calls } = fakeApp({ 'a.md': 'read' })
				vault.known = known
				expect(await new ObsidianVaultFs(app, false).replaceText('a.md', 'read', 'new')).toBe(true)
				expect(read(store, 'a.md')).toBe('new')
				expect(calls).toEqual(known ? ['vault.process a.md', 'process a.md'] : ['process a.md'])
			})
		}

		test('it stands in the file queue at once: a plugin that reads the note as it hears of the save reads the new text', async () => {
			const { app, vault, calls } = fakeApp({ 'a.md': 'read' })
			vault.known = true
			const replaced = new ObsidianVaultFs(app, false).replaceText('a.md', 'read', 'new')
			expect(calls).toContain('vault.process a.md')
			await replaced
		})

		test('saved since: it stays as it was saved', async () => {
			const { app, store } = fakeApp({ 'a.md': 'her save' })
			expect(await new ObsidianVaultFs(app, false).replaceText('a.md', 'read', 'new')).toBe(false)
			expect(read(store, 'a.md')).toBe('her save')
		})

		test('deleted since: it is not brought back', async () => {
			const { app, store } = fakeApp({})
			expect(await new ObsidianVaultFs(app, false).replaceText('a.md', 'read', 'new')).toBe(false)
			expect(read(store, 'a.md')).toBeNull()
		})

		test('where there was none: only while there still is none', async () => {
			const { app, store } = fakeApp({ 'made.md': 'her note' })
			const fs = new ObsidianVaultFs(app, false)
			expect([await fs.replaceText('made.md', null, 'new'), await fs.replaceText('b.md', null, 'new')]).toEqual([false, true])
			expect([read(store, 'made.md'), read(store, 'b.md')]).toEqual(['her note', 'new'])
		})

		test('a file that is there and cannot be written fails, rather than reading as changed', async () => {
			const { app, vault } = fakeApp({ 'a.md': 'read' })
			vault.adapter.process = async () => {
				throw new Error('EBUSY')
			}
			await expect(new ObsidianVaultFs(app, false).replaceText('a.md', 'read', 'new')).rejects.toThrow('EBUSY')
		})
	})

	test('a normal delete goes to the trash; losing access removes the file directly', async () => {
		const { app, calls } = fakeApp({ 'a.md': 'a', 'b.md': 'b' })
		const fs = new ObsidianVaultFs(app, false)
		await fs.remove('a.md', true)
		await fs.remove('b.md', false)
		expect(calls).toEqual(['trash a.md', 'remove b.md'])
	})
})

describe('a file written over an older one', () => {
	const PATH = 'Pics/a.bin'
	const PART = `${PATH}.oxidian-part`
	const OLD = `${PATH}.oxidian-old`
	type Step = (what: string) => void | Promise<void>
	const phone = (files: Record<string, string>, step?: Step) => {
		const disk = new Map(Object.entries(files).map(([path, text]) => [path, { bytes: new TextEncoder().encode(text), mtime: 1 }]))
		const made = phoneAdapter(disk, step)
		return { ...made, disk, fs: new ObsidianVaultFs(made.app, false), text: (path: string) => (disk.has(path) ? new TextDecoder().decode(disk.get(path)!.bytes) : null) }
	}
	/** The same phone, with an Obsidian that has only what its API declares. */
	const plain = (files: Record<string, string>, step?: Step) => {
		const made = phone(files, step)
		Object.assign(made.adapter, { fs: undefined, queue: undefined, reconcileInternalFile: undefined })
		return made
	}
	/** A phone whose file system, too, refuses to rename onto a file that is there (as an iPhone's may). */
	const refusing = (files: Record<string, string>, step?: Step) => {
		const made = phone(files, step)
		const { rename, exists } = made.adapter.fs
		made.adapter.fs.rename = async (from, to) => {
			if (await exists(to)) throw new Error('EEXIST: the file is there')
			return rename(from, to)
		}
		return made
	}
	const phones = [
		['a phone that replaces in one step', phone],
		["a phone that doesn't", refusing],
		['an Obsidian with only what its API declares', plain]
	] as const
	/** A new content of each kind: written over the old one at need, or only moved in. */
	const contents = [
		['small (a manifest.json)', ['he', 'llo']],
		['large (a main.js)', ['big '.repeat(SMALL_FILE / 4), 'and more']]
	] as const

	test('is written beside it in pieces, then takes its place in one step; the vault hears it changed', async () => {
		const steps: string[] = []
		const { fs, text, looked } = phone({ [PATH]: 'old' }, (what) => void steps.push(what))
		await fs.write(PATH, pieces('he', 'llo'))
		expect(text(PATH)).toBe('hello')
		expect(steps).toEqual([`write ${PART}`, `append ${PART}`, `replace ${PATH}`])
		expect(looked).toEqual([PATH, PART])
	})

	test('a new file is renamed into place through Obsidian, which tells the vault itself', async () => {
		const steps: string[] = []
		const { fs, text } = phone({}, (what) => void steps.push(what))
		await fs.write(PATH, pieces('new'))
		expect(text(PATH)).toBe('new')
		expect(steps).toEqual([`write ${PART}`, `rename ${PART} → ${PATH}`])
	})

	for (const [name, make] of phones)
		for (const [kind, parts] of contents) {
			const content = parts.join('')

			test(`${name}, ${kind}: it goes in, with nothing left beside it, over what an earlier write left there too`, async () => {
				const disks: Record<string, string>[] = [{ [PATH]: 'old' }, { [PATH]: 'old', [PART]: 'half', [OLD]: 'older' }]
				for (const before of disks) {
					const { fs, disk, text } = make(before)
					await fs.write(PATH, pieces(...parts))
					expect(text(PATH)).toBe(content)
					expect([...disk.keys()].filter((path) => path !== PATH && path !== OLD)).toEqual([])
				}
			})

			test(`${name}, ${kind}: any one step failing, the old file or the new one is there, whole, and the error is told when it isn't the new`, async () => {
				let failures = 0
				for (let failing = 0; ; failing++) {
					let n = 0
					let failed = ''
					const { fs, disk, text } = make({ [PATH]: 'old' }, (what) => {
						if (n++ !== failing) return
						failed = what
						throw new Error(`EIO: ${what}`)
					})
					const outcome = await fs.write(PATH, pieces(...parts)).then(
						() => 'written',
						(e: Error) => e.message
					)
					if (!failed) break
					failures++
					expect([failed, text(PATH) === content ? 'new' : text(PATH), outcome]).toEqual(outcome === 'written' ? [failed, 'new', 'written'] : [failed, 'old', `EIO: ${failed}`])
					// The old one stayed: nothing of the new one is left beside it.
					if (outcome !== 'written') expect([failed, [...disk.keys()]]).toEqual([failed, [PATH]])
				}
				expect(failures).toBeGreaterThanOrEqual(2)
			})

			test(`${name}, ${kind}: killed anywhere, the old file or the new one is in its place, whole${make === phone || kind.startsWith('small') ? '' : ', but for the one gap that is known'}`, async () => {
				const gaps: string[] = []
				for (let last = 0; ; last++) {
					const steps: string[] = []
					let killed = false
					const { fs, text } = make({ [PATH]: 'old' }, (what) => {
						if (steps.length < last) return void steps.push(what)
						killed = true
						return new Promise(() => {})
					})
					await Promise.race([fs.write(PATH, pieces(...parts)), Bun.sleep(5)])
					if (text(PATH) === null) {
						// Both are whole beside it: sync puts the old one back, and takes nothing for deleted.
						expect([text(OLD), text(PART) === content]).toEqual(['old', true])
						gaps.push(steps.at(-1)!)
					} else expect([steps.at(-1), ['old', content].includes(text(PATH)!)]).toEqual([steps.at(-1), true])
					if (!killed) break
				}
				// (A plugin's main.js on an iPhone, if that refuses the one step: see `replaceFile`.)
				const known = make === refusing ? [`move ${PATH} → ${OLD}`] : [`remove ${PATH}`]
				expect(gaps).toEqual(make === phone || kind.startsWith('small') ? [] : known)
			})
		}

	/** Her save, and where his version goes when hers is there: as the engine answers (`Arrival`). */
	const HERS = 'her save'
	const COPY = 'Pics/a (conflict).bin'
	/** Has `now` run ahead of every call of these functions, each look at the disk as well as each change, and once it is made, its answer still to come. */
	function atEveryCall(functions: object, now: (what: string) => void): void {
		const all = functions as Record<string, unknown>
		for (const [name, run] of Object.entries(all)) {
			if (typeof run !== 'function' || ['getFullPath', 'queue', 'reconcileInternalFile'].includes(name)) continue
			all[name] = (...args: unknown[]) => {
				const what = `${name} ${args.filter((arg) => typeof arg === 'string').join(' → ').replaceAll('/storage/emulated/0/Documents/Vault/', '')}`
				now(what)
				const answer = run(...args)
				now(`during ${what}`)
				return answer
			}
		}
	}

	/**
	 * Replaces the file once for each moment there is (`atEveryCall`, and ahead of each change the disk makes), with her
	 * save landing at that one: `past` Obsidian, straight on the disk, or `through` it, in its queue, where it goes in after
	 * what was asked for before it and ahead of what comes next.
	 * @returns the moments at which it was lost
	 */
	async function lostSaves(make: (typeof phones)[number][1], parts: readonly string[], how: 'past' | 'through'): Promise<string[]> {
		const lost: string[] = []
		for (let moment = 0; ; moment++) {
			let at: string | null = null
			let n = 0
			let watching = false
			/** What she saved over. */
			let under: string | null = null
			let save = () => {}
			const now = (what: string) => {
				if (!watching || n++ !== moment) return
				at = what
				under = text(PATH)
				save()
			}
			const { fs, adapter, disk, text } = make({ [PATH]: 'old' }, now)
			const { write, exists } = adapter
			save = () => void (how === 'past' ? disk.set(PATH, { bytes: new TextEncoder().encode(HERS), mtime: 2 }) : write(PATH, HERS))
			const seen = (await fs.stat(PATH))!
			atEveryCall(adapter, now)
			if (adapter.fs) atEveryCall(adapter.fs, now)

			watching = true
			const landed = await fs.write(PATH, pieces(...parts), async () => (sameStat(await fs.stat(PATH), seen) ? { path: PATH, over: seen } : { path: COPY, over: null }))
			watching = false
			if (at === null) return lost
			// (Her save may still be waiting for its turn.)
			await exists(PATH)
			if (text(PATH) !== HERS) lost.push(at)
			// His is there too, whole, unless she saved over it once it was in.
			if (landed === COPY) expect([at, text(COPY) === parts.join('')]).toEqual([at, true])
			else if (how === 'past' && text(PATH) === HERS) expect([at, under === parts.join('')]).toEqual([at, true])
			expect([at, [...disk.keys()].filter((path) => path !== PATH && path !== COPY)]).toEqual([at, []])
		}
	}

	for (const [name, make] of phones)
		for (const [kind, parts] of contents) {
			const small = kind.startsWith('small')

			test(`${name}, ${kind}: saved by another program at any moment, that save stays, but for the one between the last look and the step after it`, async () => {
				const looked = make === plain ? [] : [`during stat ${PATH}`]
				const gap =
					make === phone
						? [`rename ${PART} → ${PATH}`, `replace ${PATH}`, `during rename ${PART} → ${PATH}`]
						: small
							? [`writeBinary ${PATH}`, `write ${PATH}`, `during writeBinary ${PATH}`]
							: make === refusing
								? // (And the like between the two halves of such a phone's own move into an empty place.)
									[`rename ${PATH} → ${OLD}`, `move ${PATH} → ${OLD}`, `during rename ${PATH} → ${OLD}`, `during rename ${PART} → ${PATH}`, `move ${PART} → ${PATH}`]
								: [`remove ${PATH}`, `during remove ${PATH}`, `remove ${PATH}`, `rename ${PART} → ${PATH}`]
				expect((await lostSaves(make, parts, 'past')).sort()).toEqual([...looked, ...gap].sort())
			})

			test(`${name}, ${kind}: saved in Obsidian at any moment, that save stays${make === plain ? ', but for that same one: here each step waits for a turn of its own' : ''}`, async () => {
				expect(await lostSaves(make, parts, 'through')).toEqual(make !== plain ? [] : [`during stat ${PATH}`, small ? `writeBinary ${PATH}` : `remove ${PATH}`])
			})
		}

	test('a file that appears where none was, as his comes in: it stays, and it is asked again', async () => {
		for (const make of [phone, refusing, plain]) {
			const { fs, adapter, disk, text } = make({})
			const { rename } = adapter
			adapter.rename = (from, to) => {
				if (to === PATH) disk.set(PATH, { bytes: new TextEncoder().encode(HERS), mtime: 2 })
				return rename(from, to)
			}
			const answers = [{ path: PATH, over: null }, { path: COPY, over: null }]
			expect(await fs.write(PATH, pieces('his'), async () => answers.shift()!)).toBe(COPY)
			expect([text(PATH), text(COPY), disk.size]).toEqual([HERS, 'his', 2])
		}
	})

	test("a disk whose times aren't rounded as Obsidian's are: the file is still known for the one it was", async () => {
		const { fs, adapter, text } = phone({ [PATH]: 'old' })
		const { stat } = adapter.fs
		adapter.fs.stat = async (path) => {
			const found = await stat(path)
			return { ...found, mtime: found.mtime + 0.4 }
		}
		const seen = (await fs.stat(PATH))!
		expect(await fs.write(PATH, pieces('new'), async () => ({ path: PATH, over: seen }))).toBe(PATH)
		expect(text(PATH)).toBe('new')
	})

	test('the old file gone with a one-step replace that failed (Android deletes it first): the new one is still put there', async () => {
		const { fs, adapter, disk, text } = phone({ [PATH]: 'old' })
		const { rename } = adapter.fs
		let calls = 0
		adapter.fs.rename = async (from, to) => {
			if (calls++) return rename(from, to)
			disk.delete(PATH)
			throw new Error('Unable to rename, unknown reason')
		}
		await fs.write(PATH, pieces('new'))
		expect(text(PATH)).toBe('new')
		expect(disk.size).toBe(1)
	})

	test('a one-step replace that worked and said it failed: the new one is in its place, and stays', async () => {
		const { fs, adapter, disk, text } = phone({ [PATH]: 'old' })
		const { rename } = adapter.fs
		adapter.fs.rename = async (from, to) => {
			await rename(from, to)
			throw new Error('ETIMEDOUT')
		}
		await expect(fs.write(PATH, pieces('new'))).rejects.toThrow('ETIMEDOUT')
		expect(text(PATH)).toBe('new')
		expect(disk.size).toBe(1)
	})

	test("a small file's write that empties the old one and then fails (a full disk): the old one's bytes go back", async () => {
		const { fs, adapter, disk, text } = refusing({ [PATH]: 'old' })
		const { writeBinary } = adapter.fs
		let full = true
		adapter.fs.writeBinary = async (path, bytes) => {
			if (!full) return writeBinary(path, bytes)
			full = false
			await writeBinary(path, new ArrayBuffer(0))
			throw new Error('ENOSPC')
		}
		await expect(fs.write(PATH, pieces('new'))).rejects.toThrow('ENOSPC')
		expect(text(PATH)).toBe('old')
		expect([...disk.keys()]).toEqual([PATH])
	})

	test("neither can be put in its place: both reasons are told, and the new one stays beside it, which says nobody deleted the file", async () => {
		const { fs, adapter, disk } = phone({ [PATH]: 'old' })
		const { rename } = adapter.fs
		adapter.fs.rename = async (from, to) => {
			if (to.endsWith(PATH)) throw new Error(`EPERM: ${disk.has(PATH) ? 'in use' : 'still going'}`)
			return rename(from, to)
		}
		const large = 'big '.repeat(SMALL_FILE)
		await expect(fs.write(PATH, pieces(large))).rejects.toThrow("EPERM: still going The old file couldn't be put back either: EPERM: still going")
		expect([...disk.keys()].sort()).toEqual([OLD, PART])
	})

	test("the vault can't look at it afterwards: the file is in, so the write went well, and that is said in the console", async () => {
		const { fs, adapter, text } = phone({ [PATH]: 'old' })
		adapter.reconcileInternalFile = async () => Promise.reject(new Error('EIO'))
		const said: unknown[] = []
		const error = console.error
		console.error = (...args) => void said.push(args[0])
		try {
			await fs.write(PATH, pieces('new'))
		} finally {
			console.error = error
		}
		expect(text(PATH)).toBe('new')
		expect(said).toHaveLength(2)
	})
})

describe('on the desktop, a file written over an older one', () => {
	/**
	 * Obsidian's desktop adapter over a real folder, as far as `replace` looks. `node`: functions of Node's `fs.promises` to put in place of its own;
	 * `atOnce`: of those that wait for nothing.
	 */
	async function desktop(node: (own: typeof import('node:fs').promises) => object = () => ({}), atOnce: (own: typeof import('node:fs')) => object = () => ({})) {
		const fsp = await import('node:fs/promises')
		const { tmpdir } = await import('node:os')
		const { join } = await import('node:path')
		const dir = await fsp.mkdtemp(join(tmpdir(), 'oxidian-vault-fs-'))
		const steps: string[] = []
		const full = (path: string) => join(dir, path)
		const promises = { ...require('node:fs').promises, ...node(require('node:fs').promises) }
		const exists = (path: string) => promises.access(full(path)).then(() => true, () => false)
		let last: Promise<unknown> = Promise.resolve()
		const queue = <T>(run: () => Promise<T>): Promise<T> => {
			const turn = last.then(run)
			last = turn.catch(() => undefined)
			return turn
		}
		const adapter = {
			getFullPath: full,
			queue,
			reconcileInternalFile: async () => {},
			// (Null too for what is there and leads nowhere, as Obsidian's.)
			stat: (path: string) =>
				queue(async () => {
					const found = await promises.stat(full(path)).catch((e: NodeJS.ErrnoException) => {
						if (e.code !== 'ENOENT') throw e
						return null
					})
					return found && { type: found.isDirectory() ? 'folder' : 'file', size: found.size, mtime: Math.round(found.mtimeMs) }
				}),
			// (As Obsidian's 1.16.2: whatever is wrong with one thing in a folder fails all of it.)
			list: (path: string) =>
				queue(async () => {
					const listed = { files: [] as string[], folders: [] as string[] }
					for (const name of await promises.readdir(full(path))) {
						const at = path ? `${path}/${name}` : name
						listed[(await promises.stat(full(at))).isDirectory() ? 'folders' : 'files'].push(at)
					}
					return listed
				}),
			// As the desktop's adapter has it: Node's fs, whose `rename` takes a callback.
			fs: { rename: () => steps.push('callback rename') },
			exists,
			// (As Obsidian's 1.16.2: `writeFile` empties the file, and fills it a moment later.)
			process: (path: string, change: (text: string) => string) =>
				queue(async () => {
					steps.push('process')
					const now = await promises.readFile(full(path), 'utf8')
					const text = change(now)
					if (text !== now) await promises.writeFile(full(path), text, 'utf8')
					return text
				}),
			writeBinary: (path: string, bytes: ArrayBuffer) => fsp.writeFile(full(path), new Uint8Array(bytes)),
			copy: (from: string, to: string) => (steps.push('copy'), fsp.copyFile(full(from), full(to))),
			remove: (path: string) => (steps.push(`remove ${path}`), promises.unlink(full(path))),
			async rename(from: string, to: string) {
				steps.push('rename')
				if (await exists(to)) throw new Error('Destination file already exists!')
				await promises.rename(full(from), full(to))
			}
		}
		const before = (globalThis as { window?: unknown }).window
		;(globalThis as { window?: unknown }).window = { require: (name: string) => ({ fs: { ...require('node:fs'), ...atOnce(require('node:fs')), promises } })[name] }
		return {
			fs: new ObsidianVaultFs({ vault: { adapter, getFileByPath: () => null } } as never, true),
			adapter,
			steps,
			full,
			names: () => fsp.readdir(dir),
			async done() {
				;(globalThis as { window?: unknown }).window = before
				await fsp.chmod(full('a.bin'), 0o666).catch(() => undefined)
				await fsp.rm(dir, { recursive: true, force: true })
			}
		}
	}

	describe("a note's text is written into it", () => {
		const [OLD, LONGER, SHORTER] = ['# Plan\n\nwhat it says\n', '# Plan\n\nwhat it says\nand what he wrote: æ, 🍎\n', '# Plan\n']
		/** Each of Node's functions, with `before` run ahead of it. */
		const watched = (before: (name: string) => void) => (own: typeof import('node:fs')) =>
			Object.fromEntries(
				(['openSync', 'readFileSync', 'writeSync', 'ftruncateSync', 'fstatSync', 'statSync', 'closeSync'] as const).map((name) => [
					name,
					(...asked: unknown[]) => {
						before(name)
						return (own[name] as (...asked: unknown[]) => unknown)(...asked)
					}
				])
			)

		test('at once, in the queue: a plugin that reads the note as it hears of the save reads the new text', async () => {
			const { readFileSync, writeFileSync } = await import('node:fs')
			const { fs, adapter, full, done } = await desktop()
			try {
				writeFileSync(full('a.md'), OLD)
				const replaced = fs.replaceText('a.md', OLD, LONGER)
				let read = ''
				await adapter.process('a.md', (text) => (read = text))
				expect([await replaced, read, readFileSync(full('a.md'), 'utf8')]).toEqual([true, LONGER, LONGER])
			} finally {
				await done()
			}
		})

		for (const [what, text] of [['a longer one', LONGER], ['a shorter one', SHORTER]] as const)
			test(`${what}: whoever reads it meanwhile never finds it empty, nor any of the new text missing`, async () => {
				const { readFileSync, writeFileSync } = await import('node:fs')
				const seen: string[] = []
				let look = () => {}
				const { fs, full, names, steps, done } = await desktop(undefined, watched(() => look()))
				try {
					writeFileSync(full('a.md'), OLD)
					look = () => void seen.push(readFileSync(full('a.md'), 'utf8'))
					// (And at every turn of the window's other work.)
					const timer = setInterval(look, 0)
					expect(await fs.replaceText('a.md', OLD, text)).toBe(true)
					clearInterval(timer)
					expect(readFileSync(full('a.md'), 'utf8')).toBe(text)
					expect(seen.length).toBeGreaterThan(3)
					expect(seen.filter((was) => was !== OLD && !was.startsWith(text))).toEqual([])
					expect([await names(), steps]).toEqual([['a.md'], []])
				} finally {
					await done()
				}
			})

		test('the file is taken away just as it was written, and the new one isn’t there yet: it is said', async () => {
			const { unlinkSync, writeFileSync } = await import('node:fs')
			let gone = () => {}
			const { fs, full, done } = await desktop(undefined, watched((name) => name === 'statSync' && gone()))
			try {
				writeFileSync(full('a.md'), OLD)
				gone = () => (unlinkSync(full('a.md')), (gone = () => {}))
				expect(await fs.replaceText('a.md', OLD, LONGER)).toBe(false)
			} finally {
				await done()
			}
		})

		test('a disk that gives every file the number 0: what is there says whether it’s still that one', async () => {
			const { readFileSync, unlinkSync, writeFileSync } = await import('node:fs')
			let replaced = () => {}
			const { fs, full, done } = await desktop(undefined, (own) => ({ ...watched(() => {})(own), fstatSync: () => (replaced(), { ino: 0n }), statSync: () => ({ ino: 0n }) }))
			try {
				writeFileSync(full('a.md'), OLD)
				expect(await fs.replaceText('a.md', OLD, LONGER)).toBe(true)
				replaced = () => {
					replaced = () => {}
					unlinkSync(full('a.md'))
					writeFileSync(full('a.md'), 'a new file\n')
				}
				expect(await fs.replaceText('a.md', LONGER, SHORTER)).toBe(false)
				expect(readFileSync(full('a.md'), 'utf8')).toBe('a new file\n')
			} finally {
				await done()
			}
		})

		test('another program puts a new file in its place, at any moment: that one stays, and it is said unless it came last', async () => {
			const { readFileSync, renameSync, unlinkSync, writeFileSync } = await import('node:fs')
			const said: [string, boolean][] = []
			for (let moment = 0; ; moment++) {
				let [n, at, watching] = [0, null as string | null, false]
				let save = () => {}
				const { fs, full, done } = await desktop(undefined, watched((name) => {
					if (!watching || n++ !== moment) return
					at = name
					save()
				}))
				try {
					writeFileSync(full('a.md'), OLD)
					writeFileSync(full('its own.tmp'), `${OLD}and what it wrote\n`)
					// (Windows lets nobody put one over a file that is open; that program is told so then.)
					save = () => (unlinkSync(full('a.md')), renameSync(full('its own.tmp'), full('a.md')))
					watching = true
					const wrote = await fs.replaceText('a.md', OLD, LONGER)
					watching = false
					if (at === null) break
					said.push([at, wrote])
					expect([at, readFileSync(full('a.md'), 'utf8')]).toEqual([at, `${OLD}and what it wrote\n`])
				} finally {
					await done()
				}
			}
			expect(said.map(([at]) => at)).toEqual(['openSync', 'readFileSync', 'writeSync', 'fstatSync', 'statSync', 'closeSync'])
			expect(said.filter(([, wrote]) => wrote)).toEqual([['closeSync', true]])
		})

		test('saved since: it stays as it was saved. Gone: it stays gone', async () => {
			const { existsSync, readFileSync, writeFileSync } = await import('node:fs')
			const { fs, full, done } = await desktop()
			try {
				writeFileSync(full('a.md'), 'her save')
				expect([await fs.replaceText('a.md', OLD, LONGER), await fs.replaceText('b.md', OLD, LONGER)]).toEqual([false, false])
				expect([readFileSync(full('a.md'), 'utf8'), existsSync(full('b.md'))]).toEqual(['her save', false])
			} finally {
				await done()
			}
		})

		test('the disk is full half way: it holds what it did, and that is told', async () => {
			const { readFileSync, writeFileSync } = await import('node:fs')
			let full = true
			const { fs, full: at, done } = await desktop(undefined, (own) => ({
				writeSync(file: number, bytes: Uint8Array, from: number, length: number, to: number) {
					if (!full) return own.writeSync(file, bytes, from, length, to)
					if (from) throw ((full = false), Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }))
					return own.writeSync(file, bytes, from, length - 4, to)
				}
			}))
			try {
				writeFileSync(at('a.md'), OLD)
				await expect(fs.replaceText('a.md', OLD, LONGER)).rejects.toThrow('ENOSPC')
				expect(readFileSync(at('a.md'), 'utf8')).toBe(OLD)
			} finally {
				await done()
			}
		})

		test('one that can’t be opened for a moment, as a program puts a new one in its place, is written in one step all the same', async () => {
			const { readFileSync, writeFileSync } = await import('node:fs')
			let refused = 0
			const { fs, full, steps, done } = await desktop(undefined, watched((name) => {
				if (name === 'openSync' && ++refused < 3) throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' })
			}))
			try {
				writeFileSync(full('a.md'), OLD)
				expect(await fs.replaceText('a.md', OLD, LONGER)).toBe(true)
				expect([readFileSync(full('a.md'), 'utf8'), steps]).toEqual([LONGER, []])
			} finally {
				await done()
			}
		})

		test("one that can't be opened so is written in Obsidian's own way", async () => {
			const { readFileSync, writeFileSync } = await import('node:fs')
			const { fs, full, steps, done } = await desktop(undefined, () => ({
				openSync() {
					throw Object.assign(new Error('EBUSY: resource busy or locked, open'), { code: 'EBUSY' })
				}
			}))
			try {
				writeFileSync(full('a.md'), OLD)
				expect(await fs.replaceText('a.md', OLD, LONGER)).toBe(true)
				expect([readFileSync(full('a.md'), 'utf8'), steps]).toEqual([LONGER, ['process']])
			} finally {
				await done()
			}
		})
	})

	test("a file that can't be seen now, its drive taken out or the whole vault with it, isn't told as gone", async () => {
		const { fs, full, done } = await desktop()
		const { mkdir, mkdtemp, rename, rm, symlink, writeFile } = await import('node:fs/promises')
		const { tmpdir } = await import('node:os')
		const { join } = await import('node:path')
		const drive = await mkdtemp(join(tmpdir(), 'oxidian-drive-'))
		try {
			await writeFile(join(drive, 'a.md'), 'a')
			await symlink(drive, full('Drive'), 'junction')
			await mkdir(full('Notes'))
			expect((await fs.stat('Drive/a.md'))?.size).toBe(1)
			for (const path of ['none.md', 'Notes/none.md', 'None/none.md', 'Drive/none.md', 'Drive/None/none.md']) expect([path, await fs.stat(path)]).toEqual([path, null])

			await rename(drive, `${drive}-out`)
			for (const path of ['Drive/a.md', 'Drive/None/none.md', 'Drive']) await expect(fs.stat(path)).rejects.toThrow('"Drive" is a link to something')
			expect(await fs.stat('Notes/none.md')).toBeNull()

			await rename(full(''), `${full('')}-out`)
			await expect(fs.stat('Notes/none.md')).rejects.toThrow("the vault's folder isn't there now")
			await rename(`${full('')}-out`, full(''))
		} finally {
			await done()
			for (const folder of [drive, `${drive}-out`]) await rm(folder, { recursive: true, force: true })
		}
	})

	test("one thing that can't be looked at (a link that leads nowhere, a folder or a file closed to Obsidian) is named, and the rest is listed", async () => {
		const closed = (path: string) => /[\\/](Private|locked\.md)$/.test(path)
		const refused = (path: string) => Object.assign(new Error(`EPERM: operation not permitted, '${path}'`), { code: 'EPERM' })
		const { fs, full, done } = await desktop((own) => ({
			readdir: (path: string) => (closed(path) ? Promise.reject(refused(path)) : own.readdir(path)),
			stat: (path: string) => (path.endsWith('locked.md') ? Promise.reject(refused(path)) : own.stat(path))
		}))
		const { mkdir, symlink, writeFile } = await import('node:fs/promises')
		const listed = async () => [(await fs.list()).map((e) => e.path).sort(), fs.unseen().map(({ path }) => path).sort()]
		try {
			for (const folder of ['Notes/Deep', 'Private', 'Code']) await mkdir(full(folder), { recursive: true })
			for (const file of ['a.md', 'Notes/b.md', 'Notes/Deep/c.md', 'Notes/Deep/locked.md', 'Private/d.md', 'Code/x.ts']) await writeFile(full(file), file)
			await symlink(full('Nowhere'), full('Drive'), 'junction')
			await symlink(full('Nowhere'), full('Notes/Gone'), 'junction')
			await symlink(full('Nowhere'), full('Code/.git'), 'junction')
			await symlink(full('Itself'), full('Itself'), 'junction')
			expect(await listed()).toEqual([
				['Notes/Deep/c.md', 'Notes/b.md', 'a.md'],
				['Code/.git', 'Drive', 'Itself', 'Notes/Deep/locked.md', 'Notes/Gone', 'Private']
			])
			expect(fs.gitRepos()).toEqual(['Code'])
			expect(fs.unseen().find(({ path }) => path === 'Drive')?.why).toBe('"Drive" is a link to something that isn\'t there now')

			// The drive is there again.
			await mkdir(full('Nowhere'))
			await writeFile(full('Nowhere/e.md'), 'e')
			expect((await listed())[0]).toContain('Drive/e.md')
			expect((await listed())[1]).toEqual(['Itself', 'Notes/Deep/locked.md', 'Private'])
		} finally {
			await done()
		}
	})

	test("links that go round in a circle, and a vault whose own folder can't be read, are no list at all", async () => {
		let closed = false
		const { fs, full, done } = await desktop((own) => ({ readdir: (path: string) => (closed ? Promise.reject(new Error('EACCES: the vault')) : own.readdir(path)) }))
		const { mkdir, symlink, writeFile, rm } = await import('node:fs/promises')
		try {
			await mkdir(full('Notes'))
			await writeFile(full('Notes/a.md'), 'a')
			await symlink(full('Notes'), full('Notes/Round'), 'junction')
			await expect(fs.list()).rejects.toThrow()
			await rm(full('Notes/Round'))
			expect((await fs.list()).map((e) => e.path)).toEqual(['Notes/a.md'])
			closed = true
			await expect(fs.list()).rejects.toThrow('EACCES: the vault')
		} finally {
			await done()
		}
	}, 60_000)

	test("links that go round in a circle under a long name, until a Mac finds the path too long: no list either", async () => {
		// (A Mac takes 1,024 characters: too few for as many rounds as it follows links.)
		const onMac = <T>(path: string, look: (path: string) => Promise<T>): Promise<T> =>
			path.length > 1024 ? Promise.reject(Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' })) : look(path)
		const { fs, full, done } = await desktop((own) => ({
			readdir: (path: string) => onMac(path, (p) => own.readdir(p)),
			stat: (path: string) => onMac(path, (p) => own.stat(p)),
			lstat: (path: string) => onMac(path, (p) => own.lstat(p))
		}))
		const { rm, symlink, writeFile } = await import('node:fs/promises')
		const round = full('Everything that is in this vault, once more')
		try {
			await writeFile(full('a.md'), 'a')
			await symlink(full(''), round, 'junction')
			await expect(fs.list()).rejects.toThrow('ENAMETOOLONG')
			await rm(round)
			expect((await fs.list()).map((e) => e.path)).toEqual(['a.md'])
		} finally {
			await done()
		}
	}, 60_000)

	test("on a phone, a folder that can't be read is named and the rest listed; the vault's own is no list", async () => {
		const { app, vault } = fakeApp({ 'a.md': 'a', 'Notes/b.md': 'b', 'Private/c.md': 'c' })
		const { list } = vault.adapter
		let closed = 'Private'
		vault.adapter.list = (dir: string) => (dir === closed ? Promise.reject(new Error(`EACCES: ${dir}`)) : list(dir))
		const fs = new ObsidianVaultFs(app, false)
		expect((await fs.list()).map((e) => e.path).sort()).toEqual(['Notes/b.md', 'a.md'])
		expect(fs.unseen()).toEqual([{ path: 'Private', why: 'EACCES: Private' }])
		closed = ''
		await expect(fs.list()).rejects.toThrow('EACCES: ')
	})

	test("takes its place by the file system's own rename, which replaces it at once", async () => {
		const { fs, steps, full, done } = await desktop()
		try {
			await Bun.write(full('a.bin'), 'old')
			await fs.write('a.bin', pieces('new'))
			expect(await Bun.file(full('a.bin')).text()).toBe('new')
			expect(steps).toEqual([])
		} finally {
			await done()
		}
	})

	test("saved in Obsidian while it was looked at, and in ahead of the replacement's turn: that save stays, and it is asked again", async () => {
		const { fs, adapter, full, names, done } = await desktop()
		try {
			const { writeFileSync } = await import('node:fs')
			writeFileSync(full('a.bin'), 'old')
			const seen = (await fs.stat('a.bin'))!
			const { stat } = adapter
			let saved = 0
			adapter.stat = (path) => {
				const looked = stat(path)
				if (!saved++) void adapter.queue(async () => writeFileSync(full('a.bin'), 'her save'))
				return looked
			}
			const answers = [{ path: 'a.bin', over: seen }, { path: 'a (conflict).bin', over: null }]
			expect(await fs.write('a.bin', pieces('his'), async () => answers.shift()!)).toBe('a (conflict).bin')
			expect(saved).toBe(1)
			expect(await Bun.file(full('a.bin')).text()).toBe('her save')
			expect((await names()).sort()).toEqual(['a (conflict).bin', 'a.bin'])
		} finally {
			await done()
		}
	})

	for (const [disk, refuses, gap] of [
		['replaced in one step', false, 'rename a.bin.oxidian-part → a.bin'],
		['where that is refused, and it is moved aside first', true, 'rename a.bin → a.bin.oxidian-old']
	] as const)
		test(`${disk}: saved at any moment, that save stays, but for the one between the last look and the step after it`, async () => {
			const { basename } = await import('node:path')
			const { existsSync, writeFileSync } = await import('node:fs')
			const lost: string[] = []
			for (let moment = 0; ; moment++) {
				let at: string | null = null
				let n = 0
				let watching = false
				let save = () => {}
				/** One of Node's functions, her save landing ahead of its call when that is the moment. */
				const watched =
					(name: string, run: (...paths: string[]) => Promise<unknown>) =>
					async (...paths: string[]) => {
						if (watching && n++ === moment) {
							at = `${name} ${paths.map((path) => basename(path)).join(' → ')}`
							save()
						}
						return run(...paths)
					}
				const { fs, full, names, done } = await desktop((own) => ({
					access: watched('access', (path) => own.access(path)),
					stat: watched('stat', (path) => own.stat(path)),
					unlink: watched('unlink', (path) => own.unlink(path)),
					rename: watched('rename', async (from, to) => {
						if (refuses && existsSync(to)) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
						await own.rename(from, to)
					})
				}))
				try {
					writeFileSync(full('a.bin'), 'old')
					save = () => writeFileSync(full('a.bin'), 'her save')
					const seen = (await fs.stat('a.bin'))!
					watching = true
					const landed = await fs.write('a.bin', pieces('his'), async () =>
						sameStat(await fs.stat('a.bin'), seen) ? { path: 'a.bin', over: seen } : { path: 'a (conflict).bin', over: null }
					)
					watching = false
					if (at === null) break
					if ((await Bun.file(full('a.bin')).text()) !== 'her save') lost.push(at)
					expect([at, (await names()).sort()]).toEqual([at, landed === 'a.bin' ? ['a.bin'] : ['a (conflict).bin', 'a.bin']])
				} finally {
					await done()
				}
			}
			expect(lost).toEqual([gap])
		}, 60_000)

	test("a read-only file is replaced too (Windows refuses to in one step), and nothing is left beside it", async () => {
		const { fs, full, names, done } = await desktop()
		try {
			const { chmod } = await import('node:fs/promises')
			await Bun.write(full('a.bin'), 'old')
			await chmod(full('a.bin'), 0o444)
			await fs.write('a.bin', pieces('new'))
			expect(await Bun.file(full('a.bin')).text()).toBe('new')
			expect(await names()).toEqual(['a.bin'])
		} finally {
			await done()
		}
	})

	/**
	 * Windows with another program holding `a.bin` open, on a disk that deletes the old way (a FAT stick, a network share):
	 * the open file can't be replaced, and removing it "succeeds" while its name stays taken until the program lets go.
	 */
	const heldOpen = (own: typeof import('node:fs').promises) => {
		const { basename } = require('node:path') as typeof import('node:path')
		const { existsSync } = require('node:fs') as typeof import('node:fs')
		let held = 'a.bin'
		const taken = new Set<string>()
		return {
			async rename(from: string, to: string) {
				if (taken.has(to) || (basename(to) === held && existsSync(to))) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
				await own.rename(from, to)
				// The program holds the file, whatever it's called.
				if (basename(from) === held) held = basename(to)
			},
			async unlink(path: string) {
				await own.unlink(path)
				if (basename(path) === held) taken.add(path)
			}
		}
	}

	test('open in another program, on a disk where a removed file keeps its name until that one lets go: the new one goes in', async () => {
		const { fs, full, names, done } = await desktop(heldOpen)
		try {
			await Bun.write(full('a.bin'), 'old')
			await fs.write('a.bin', pieces('new'))
			expect(await Bun.file(full('a.bin')).text()).toBe('new')
			expect(await names()).toEqual(['a.bin'])
		} finally {
			await done()
		}
	})

	test("open in a program that lets nobody move it: the old one stays as it is, nothing beside it, and the reason is told", async () => {
		const refuse = async () => Promise.reject(Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }))
		const { fs, full, names, done } = await desktop(() => ({ rename: refuse }))
		try {
			await Bun.write(full('a.bin'), 'old')
			await expect(fs.write('a.bin', pieces('new'))).rejects.toThrow('EPERM')
			expect(await Bun.file(full('a.bin')).text()).toBe('old')
			expect(await names()).toEqual(['a.bin'])
		} finally {
			await done()
		}
	})
})
