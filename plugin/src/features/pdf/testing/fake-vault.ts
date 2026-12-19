/*
	──────────────────────────────
	   A vault in memory, for stores
	──────────────────────────────
	Obsidian's `vault` events, `read`, `create` and `process`, enough of them for the companion store, with ways
	to change it as another device would (`put`) and to see what was written. Shared by the store's tests.
*/

/** Obsidian's `TFile`: its path follows renames. */
export class FakeFile {
	stat = { size: 100, mtime: 1, ctime: 1 }
	constructor(public path: string) {}
	get name() {
		return this.path.split('/').pop()!
	}
}

type Handler = (...args: unknown[]) => void

/** A vault in memory, with ways to change it as another device would (`put`) and to see what was written. */
export function fakeVault() {
	const texts = new Map<string, string>()
	const files = new Map<string, FakeFile>()
	const handlers = new Map<string, Set<Handler>>()
	const writes: string[] = []
	/** Files moved to the trash, by path. */
	const trashed: string[] = []
	/** Writes still to fail, as a locked file makes them (OneDrive, a virus scanner). */
	let failing = 0
	/** Every write tried, failed or not. */
	const attempts = { count: 0 }
	/** Creates still to fail (a part that can't be made: a full disk, a name taken meanwhile). */
	let failingCreates = 0
	/** Runs once before the next write (another writer landing in between). */
	let beforeNext: (() => Promise<void>) | null = null
	/** Runs once after the next `process` has written, before it returns (another change landing in between). */
	let afterNext: (() => Promise<void>) | null = null
	/** The files' modification times: every write is later than the one before. */
	let clock = 1
	const stamp = (file: FakeFile) => void (file.stat = { ...file.stat, mtime: ++clock })
	const locked = async () => {
		attempts.count++
		const hook = beforeNext
		beforeNext = null
		if (hook) await hook()
		if (failing <= 0) return
		failing--
		throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
	}
	const emit = (name: string, ...args: unknown[]) => handlers.get(name)?.forEach((h) => h(...args))
	const vault = {
		on: (name: string, handler: Handler) => {
			if (!handlers.has(name)) handlers.set(name, new Set())
			handlers.get(name)!.add(handler)
			return { name, handler }
		},
		offref: (ref: { name: string; handler: Handler }) => handlers.get(ref.name)?.delete(ref.handler),
		getFileByPath: (path: string) => files.get(path) ?? null,
		getFiles: () => [...files.values()],
		/** Moves a file to the trash (the store never deletes one outright). */
		trash: async (file: FakeFile) => {
			trashed.push(file.path)
			files.delete(file.path)
			texts.delete(file.path)
			emit('delete', file)
		},
		read: async (file: FakeFile) => texts.get(file.path) ?? '',
		create: async (path: string, text: string) => {
			await locked()
			if (failingCreates > 0) {
				failingCreates--
				throw new Error('ENOSPC: no space left on device')
			}
			if (files.has(path)) throw new Error('File already exists.')
			const file = new FakeFile(path)
			stamp(file)
			files.set(path, file)
			texts.set(path, text)
			writes.push(path)
			emit('create', file)
			return file
		},
		process: async (file: FakeFile, edit: (text: string) => string) => {
			await locked()
			const text = edit(texts.get(file.path) ?? '')
			texts.set(file.path, text)
			stamp(file)
			writes.push(file.path)
			emit('modify', file)
			const hook = afterNext
			afterNext = null
			if (hook) await hook()
			return text
		},
		modify: async (file: FakeFile, text: string) => {
			await locked()
			texts.set(file.path, text)
			stamp(file)
			writes.push(file.path)
			emit('modify', file)
		}
	}
	// (Obsidian's device-local storage: kept while the vault object lives, as across a PDF closed and opened again.)
	const local = new Map<string, unknown>()
	const app = {
		vault,
		metadataCache: { fileToLinktext: (file: FakeFile) => file.name },
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void (value == null ? local.delete(key) : local.set(key, value))
	}
	return {
		app,
		pdf: (path: string) => {
			const file = new FakeFile(path)
			files.set(path, file)
			return file
		},
		/** Another device (or a hand edit) writes a note. */
		put: (path: string, text: string) => {
			const existed = files.has(path)
			const file = files.get(path) ?? new FakeFile(path)
			files.set(path, file)
			texts.set(path, text)
			stamp(file)
			emit(existed ? 'modify' : 'create', file)
		},
		/** Another device (or the person) deletes a note. */
		remove: (path: string) => {
			const file = files.get(path)
			files.delete(path)
			texts.delete(path)
			emit('delete', file)
		},
		/** A note changed on disk whose event hasn't arrived yet (sync writing while this device saves). */
		quiet: (path: string, text: string) => {
			texts.set(path, text)
			const file = files.get(path)
			if (file) stamp(file)
		},
		/** Renames a file (the same `TFile`, as Obsidian keeps it). */
		rename: (path: string, to: string) => {
			const file = files.get(path)!
			files.delete(path)
			const text = texts.get(path)
			texts.delete(path)
			file.path = to
			files.set(to, file)
			if (text !== undefined) texts.set(to, text)
			emit('rename', file, path)
		},
		/** The next `n` writes fail. */
		lock: (n: number) => void (failing = n),
		/** The next `n` creates fail (writes of notes that exist go on). */
		failCreates: (n: number) => void (failingCreates = n),
		/** Runs `hook` before the next write, whoever makes it. */
		beforeNextWrite: (hook: () => Promise<void>) => void (beforeNext = hook),
		/** Runs `hook` after the next `process` has written its file, before the writer hears it's done. */
		afterNextProcess: (hook: () => Promise<void>) => void (afterNext = hook),
		paths: () => [...files.keys()].sort(),
		attempts,
		text: (path: string) => texts.get(path) ?? null,
		writes,
		trashed
	}
}
