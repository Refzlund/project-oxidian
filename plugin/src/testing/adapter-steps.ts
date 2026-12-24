import type { App } from 'obsidian'
import type { MemoryFs } from '@oxidian/sync-client'

/** What the stand-in adapters need of the disk they are over. */
type Disk = Pick<MemoryFs, 'files' | 'put'>

/**
 * @description Obsidian over a disk in memory: the parts of its two file adapters (desktop's and the phone's, 1.15.1)
 *   and of its vault that `ObsidianVaultFs` uses, each change they make to the disk a step of its own. Read in its
 *   `app.js`: text is written in place, which empties the file and then fills it, and a rename refuses a taken path. The
 *   phone's file system below it (`fs`) moves a file onto another one, which goes first, inside that one call.
 * @param step - asked before each change; one that never answers is an app that has ended
 * @param told - hears of each change afterwards, as the vault's own events tell it
 * @param refuses - the phone's file system refuses a taken path too, as an iPhone's may
 */
export function steppedApp(
	disk: Disk,
	step: (what: string) => Promise<void>,
	told: (event: 'modify' | 'create' | 'delete', path: string) => void = () => {},
	refuses = false
): App {
	const { files } = disk
	const read = (path: string) => {
		const file = files.get(path)
		if (!file) throw new Error(`ENOENT: ${path}`)
		return new Uint8Array(file.bytes)
	}
	const isFolder = (path: string) => [...files.keys()].some((p) => p.startsWith(`${path}/`))
	/** A file written in place: emptied, then filled. */
	const fill = async (path: string, bytes: Uint8Array) => {
		const there = files.has(path)
		await step(`empty ${path}`)
		disk.put(path, new Uint8Array(0))
		if (bytes.length) {
			await step(`fill ${path}`)
			disk.put(path, bytes)
		}
		told(there ? 'modify' : 'create', path)
	}
	/** Moves a file to a path that is free. */
	const move = async (from: string, to: string) => {
		const file = files.get(from)
		if (!file) throw new Error(`ENOENT: ${from}`)
		await step(`rename ${from} to ${to}`)
		files.delete(from)
		files.set(to, file)
	}
	const adapter = {
		getFullPath: (path: string) => path,
		queue: <T>(turn: () => Promise<T>) => turn(),
		async reconcileInternalFile(path: string) {
			told(files.has(path) ? 'modify' : 'delete', path)
		},
		fs: {
			exists: async (path: string) => files.has(path) || isFolder(path),
			async stat(path: string) {
				const { bytes, mtime } = files.get(path)!
				return { size: bytes.length, mtime }
			},
			async rename(from: string, to: string) {
				if (files.has(to) && refuses) throw new Error('Destination file already exists!')
				if (files.has(to)) {
					await step(`remove ${to}`)
					files.delete(to)
				}
				await move(from, to)
			},
			async delete(path: string) {
				await step(`remove ${path}`)
				files.delete(path)
			},
			readBinary: async (path: string) => read(path).buffer,
			writeBinary: (path: string, data: ArrayBuffer) => fill(path, new Uint8Array(data))
		},
		async exists(path: string) {
			return files.has(path) || isFolder(path)
		},
		async stat(path: string) {
			const file = files.get(path)
			if (file) return { type: 'file' as const, size: file.bytes.length, mtime: file.mtime, ctime: file.mtime }
			return isFolder(path) ? { type: 'folder' as const, size: 0, mtime: 0, ctime: 0 } : null
		},
		async list(dir: string) {
			const inside = [...files.keys()].filter((p) => !dir || p.startsWith(`${dir}/`)).map((p) => p.slice(dir ? dir.length + 1 : 0))
			const at = (name: string) => (dir ? `${dir}/${name}` : name)
			return {
				files: inside.filter((p) => !p.includes('/')).map(at),
				folders: [...new Set(inside.filter((p) => p.includes('/')).map((p) => at(p.slice(0, p.indexOf('/')))))]
			}
		},
		async read(path: string) {
			return new TextDecoder().decode(read(path))
		},
		async readBinary(path: string) {
			return read(path).buffer
		},
		write: (path: string, text: string) => fill(path, new TextEncoder().encode(text)),
		async process(path: string, change: (text: string) => string) {
			const now = new TextDecoder().decode(read(path))
			const next = change(now)
			if (next !== now) await fill(path, new TextEncoder().encode(next))
			return next
		},
		writeBinary: (path: string, data: ArrayBuffer) => fill(path, new Uint8Array(data)),
		async appendBinary(path: string, data: ArrayBuffer) {
			await step(`append ${path}`)
			disk.put(path, Buffer.concat([read(path), new Uint8Array(data)]))
		},
		async rename(from: string, to: string) {
			if (files.has(to)) throw new Error('Destination file already exists!')
			await move(from, to)
			told('create', to)
		},
		async remove(path: string) {
			read(path)
			await step(`remove ${path}`)
			files.delete(path)
			told('delete', path)
		},
		async trashLocal(path: string) {
			await adapter.remove(path)
		},
		async mkdir() {},
		async rmdir() {}
	}
	const known = (path: string) => (files.has(path) && !path.startsWith('.') ? { path } : null)
	const vault = {
		adapter,
		getFileByPath: known,
		getAbstractFileByPath: known,
		modify: (file: { path: string }, text: string) => adapter.write(file.path, text),
		process: (file: { path: string }, change: (text: string) => string) => adapter.process(file.path, change),
		rename: (file: { path: string }, to: string) => adapter.rename(file.path, to)
	}
	return { vault } as unknown as App
}

/**
 * @description Node's `fs`, as far as the desktop's reading and replacing of files asks for it, over a disk in memory. For
 *   `window.require`. Its `rename` replaces a file in one step.
 * @param step - as for `steppedApp`
 */
export const nodeFsOver = ({ files }: Disk, step: (what: string) => Promise<void>) => ({
	createReadStream: async function* (path: string, { highWaterMark }: { highWaterMark: number }) {
		const { bytes } = files.get(path)!
		for (let i = 0; i < bytes.length; i += highWaterMark) yield Buffer.from(bytes.subarray(i, i + highWaterMark))
	},
	promises: {
		async access(path: string) {
			if (!files.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
		},
		// (The vault's own folder is `''` here.)
		async lstat(path: string) {
			if (path && !files.has(path) && ![...files.keys()].some((p) => p.startsWith(`${path}/`))) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
			return { isSymbolicLink: () => false }
		},
		async stat(path: string) {
			const file = files.get(path)
			if (!file) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
			return { size: file.bytes.length, mtimeMs: file.mtime }
		},
		async rename(from: string, to: string) {
			const file = files.get(from)
			if (!file) throw Object.assign(new Error(`ENOENT: ${from}`), { code: 'ENOENT' })
			await step(`${files.has(to) ? 'replace' : `rename ${from} to`} ${to}`)
			files.delete(from)
			files.set(to, file)
		},
		async unlink(path: string) {
			await step(`remove ${path}`)
			files.delete(path)
		}
	}
})
