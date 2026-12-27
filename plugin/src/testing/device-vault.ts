import type { TFile } from 'obsidian'
import type { TestDevice } from '../../../server/tests/harness'
import type { Replaces } from '../shared/save-over'
import type { TextVault } from './text-file-view'

/*
	Obsidian's vault over a test device's files (`server/tests/harness.ts`), for the tests that play views and sync
	together: what Obsidian writes is told to whoever listens and handed to the device's engine.
*/

/** A device's vault as Obsidian gives it, and what a test does to it. */
export interface DeviceVault {
	vault: ReturnType<typeof makeVault>['vault']
	/** The file at `path`, the same object each time, as Obsidian keeps it. */
	file(path: string): TFile
	/**
	 * While `now`, another program holds the files: Obsidian's writes of them fail. Only that of `path`, if given. Writes begun
	 * while `slow` is set take that long (ms).
	 */
	held: { now: boolean; path?: string; slow?: number }
	/** Writes a file only over what is expected in it, as sync has it for the views that look first (`NoteFiles.replaces`). */
	replaces: Replaces
	/** The file at `from` renamed or moved in Obsidian: the same object, under another path. */
	rename(from: string, to: string): void
	/** The file at `path` deleted in Obsidian. */
	remove(path: string): void
	/** The file at `path` changed under Obsidian (sync, another program): whoever listens is told. */
	changed(path: string, name?: 'modify' | 'delete' | 'rename'): void
}

function makeVault(device: TestDevice, saved: (path: string) => void) {
	const heard = new Set<{ name: string; tell: (file: TFile) => void }>()
	const files = new Map<string, TFile>()
	const named = (path: string) => {
		const name = path.split('/').pop()!
		return { path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop()! }
	}
	const file = (path: string) => {
		if (!files.has(path)) {
			// (`deleted`: Obsidian's own mark on a file gone from the vault, whose views save it no more.)
			const made = { ...named(path), stat: { size: 100, mtime: 1, ctime: 1 } }
			files.set(path, Object.defineProperty(made, 'deleted', { get: () => device.fs.text(made.path) == null }) as TFile)
		}
		return files.get(path)!
	}
	const held: DeviceVault['held'] = { now: false }
	const tell = (path: string, name: string) => {
		for (const one of [...heard]) if (one.name === name) one.tell(file(path))
	}

	const put = async (at: TFile, text: string, name = 'modify') => {
		await waited(at.path)
		written(at, text, name)
	}
	/** A write takes a moment, and fails while another program holds the file. */
	const waited = async (path: string) => {
		const { now, slow } = held
		await Bun.sleep(slow || 1)
		if (now && (held.path ?? path) === path) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
	}
	const written = (at: TFile, text: string, name: string) => {
		device.fs.put(at.path, text)
		saved(at.path)
		tell(at.path, name)
		device.engine.fileChanged(at.path)
	}
	const read = async (at: TFile) => {
		const text = device.fs.text(at.path)
		if (text == null) throw Object.assign(new Error(`ENOENT: no such file, ${at.path}`), { code: 'ENOENT' })
		return text
	}
	/** Writes of one file go one after the other, in the order they were asked for (Obsidian's adapter). */
	let queue: Promise<unknown> = Promise.resolve()
	const inTurn = <T>(act: () => Promise<T>): Promise<T> => {
		const run = queue.then(act)
		queue = run.catch(() => undefined)
		return run
	}

	/** Writes a file that still holds `expected` (`ObsidianVaultFs.replaceText`), in turn with Obsidian's own writes. */
	const replaces = (path: string, expected: string, text: string) =>
		inTurn(async () => {
			await waited(path)
			if (device.fs.text(path) !== expected) return false
			written(file(path), text, 'modify')
			return true
		})

	const rename = (from: string, to: string) => {
		const [moved, text] = [file(from), device.fs.text(from)!]
		files.delete(from)
		files.set(to, Object.assign(moved, named(to)))
		device.fs.files.delete(from)
		device.fs.put(to, text)
		device.engine.fileRenamed(from, to)
		tell(to, 'rename')
	}
	const remove = (path: string) => {
		device.fs.files.delete(path)
		device.engine.fileDeleted(path)
		tell(path, 'delete')
	}

	const vault = {
		read,
		cachedRead: read,
		modify: (at: TFile, text: string) => inTurn(() => put(at, text)),
		process: (at: TFile, edit: (text: string) => string) =>
			inTurn(async () => {
				const before = await read(at)
				const text = edit(before)
				if (text !== before) await put(at, text)
				return text
			}),
		create: async (path: string, text: string) => (await inTurn(() => put(file(path), text, 'create')), file(path)),
		getFileByPath: (path: string) => (device.fs.text(path) == null ? null : file(path)),
		getFiles: () => [...device.fs.files.keys()].map(file),
		adapter: { read: (path: string) => read(file(path)), exists: async (path: string) => device.fs.text(path) != null },
		on: (name: string, told: (file: TFile) => void) => {
			const one = { name, tell: told }
			heard.add(one)
			return one
		},
		offref: (ref: unknown) => void heard.delete(ref as never)
	} satisfies TextVault & Record<string, unknown>
	return { vault, file, held, replaces, rename, remove, changed: (path: string, name = 'modify') => tell(path, name) }
}

/**
 * The vault of `device`.
 * @param saved - told of each write Obsidian made, before anybody else (sync's bindings' `fileSaved`)
 */
export const deviceVault = (device: TestDevice, saved: (path: string) => void): DeviceVault => makeVault(device, saved)
