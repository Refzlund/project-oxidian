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

const { ObsidianVaultFs } = await import('./vault-fs')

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
		const { app, store, calls } = fakeApp({ 'a.md': 'a', 'OBSIDI~1/plugins/x/main.js': 'the plugin' })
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
		expect(calls.filter((call) => !call.includes('main.js.'))).toEqual([])
		expect([...store.keys()].sort()).toEqual(['OBSIDI~1/plugins/x/main.js', 'a.md'])
		await fs.writeText('notes~1.md', 'fine')
		expect(calls).toContain('write notes~1.md')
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
			'web/node_modules/y/i.js': 'y'
		})
		const fs = new ObsidianVaultFs(app, false)
		expect((await fs.list()).map((e) => e.path).sort()).toEqual(['.obsidian/app.json', 'a.md'])
		expect(fs.gitRepos()).toEqual(['Code/repo'])
	})

	test('writes go to a temporary file in pieces, then replace the file', async () => {
		const { app, store, calls } = fakeApp({ 'Pics/a.bin': 'old' })
		const fs = new ObsidianVaultFs(app, false)
		await fs.write('Pics/a.bin', pieces('he', 'llo'))
		expect(new TextDecoder().decode(store.get('Pics/a.bin'))).toBe('hello')
		expect(store.has('Pics/a.bin.oxidian-part')).toBe(false)
		expect(calls).toEqual([
			'writeBinary Pics/a.bin.oxidian-part',
			'appendBinary Pics/a.bin.oxidian-part',
			'remove Pics/a.bin',
			'rename Pics/a.bin.oxidian-part → Pics/a.bin'
		])
	})

	describe('a file that came down lands by what is there once it has all arrived', () => {
		const NEW = ['his ', 'version']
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
			expect(files).toEqual({ 'Board.canvas': 'his version' })
			expect(calls.slice(0, 2)).toEqual(['writeBinary Board.canvas.oxidian-part', 'appendBinary Board.canvas.oxidian-part'])
		})

		test('elsewhere: the file here is not touched', async () => {
			const { at, files, calls } = await landing(() => {}, [() => ({ path: 'Board (conflict).canvas', over: null })])
			expect(at).toBe('Board (conflict).canvas')
			expect(files).toEqual({ 'Board.canvas': 'old', 'Board (conflict).canvas': 'his version' })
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
			expect(files).toEqual({ 'Board.canvas': 'her save', 'Board (conflict).canvas': 'his version' })
		})

		test('a save between the removal and the rename: it is kept, and asked again', async () => {
			let saved = false
			const { asked, files } = await landing(
				(store, call) => {
					if (saved || !call.startsWith('rename')) return
					saved = true
					save(store)
				},
				[asIs, () => ({ path: 'Board (conflict).canvas', over: null })]
			)
			expect(asked).toBe(2)
			expect(files).toEqual({ 'Board.canvas': 'her save', 'Board (conflict).canvas': 'his version' })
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
				if (path.endsWith('.oxidian-part')) refuse = false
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
			expect(files).toEqual(['Board.canvas.oxidian-part'])
			expect(await again()).toEqual({ 'Board.canvas': 'his version' })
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
