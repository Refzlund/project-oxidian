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

/** A DataAdapter over a Map, recording every call. */
function fakeApp(files: Record<string, string>) {
	const store = new Map(Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v)]))
	const calls: string[] = []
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
		async rename(a: string, b: string) {
			calls.push(`rename ${a} → ${b}`)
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
	const app = { vault: { adapter, getFileByPath: () => null, getAbstractFileByPath: () => null } }
	return { app: app as never, store, calls }
}

async function* pieces(...parts: string[]) {
	for (const p of parts) yield new TextEncoder().encode(p)
}

describe('ObsidianVaultFs', () => {
	test('lists hidden folders, but nothing inside git repositories or node_modules', async () => {
		const { app } = fakeApp({
			'a.md': 'a',
			'.obsidian/app.json': '{}',
			'Code/repo/.git/HEAD': 'x',
			'Code/repo/src/x.ts': 'x',
			'web/node_modules/y/i.js': 'y'
		})
		const fs = new ObsidianVaultFs(app)
		expect((await fs.list()).map((e) => e.path).sort()).toEqual(['.obsidian/app.json', 'a.md'])
		expect(fs.gitRepos()).toEqual(['Code/repo'])
	})

	test('writes go to a temporary file in pieces, then replace the file', async () => {
		const { app, store, calls } = fakeApp({ 'Pics/a.bin': 'old' })
		const fs = new ObsidianVaultFs(app)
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

	test('a normal delete goes to the trash; losing access removes the file directly', async () => {
		const { app, calls } = fakeApp({ 'a.md': 'a', 'b.md': 'b' })
		const fs = new ObsidianVaultFs(app)
		await fs.remove('a.md', true)
		await fs.remove('b.md', false)
		expect(calls).toEqual(['trash a.md', 'remove b.md'])
	})
})
