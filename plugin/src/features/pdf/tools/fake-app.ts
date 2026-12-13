/*
	──────────────────────────────
	   A vault in memory, for tests
	──────────────────────────────
	Just enough of Obsidian's `App` for the tools' vault side: text and binary files, folders, the
	metadata cache's link resolution (a path, or a name: the one in the linking note's folder first, as
	Obsidian prefers), the trash, core Bookmarks and a workspace that records what was opened.

	→ NOTE: imported by tests only. Tests stand in `obsidian`'s `TFile` with `FakeFile`, so the tools'
	  `instanceof TFile` checks see these files as real ones.
*/

/** A file in the fake vault. */
export class FakeFile {
	basename: string
	extension: string
	name: string
	parent: { path: string } | null
	stat = { mtime: 0, ctime: 0, size: 0 }

	constructor(public path: string) {
		const slash = path.lastIndexOf('/')
		this.name = path.slice(slash + 1)
		const dot = this.name.lastIndexOf('.')
		this.basename = dot > 0 ? this.name.slice(0, dot) : this.name
		this.extension = dot > 0 ? this.name.slice(dot + 1) : ''
		this.parent = { path: slash < 0 ? '/' : path.slice(0, slash) }
	}
}

/** What a test can look at after the tools ran. */
export interface FakeVaultRecord {
	/** Paths the adapter moved to the trash, in order, with the bytes they held. */
	trashed: { path: string; bytes: Uint8Array | string; where: 'system' | 'local' }[]
	/** Files moved to the trash through `vault.trash`, in order, and whether to the system trash. */
	trashedFiles: { path: string; system: boolean }[]
	/** Files given to `fileManager.trashFile`, which deletes outright under "delete permanently": tools must not use it. */
	fileManagerTrash: string[]
	/** Files opened in the workspace. */
	opened: string[]
	/** Each write, in order: `modify Paper.pdf`, `create Paper (compressed).pdf`. */
	writes: string[]
}

/** Wikilinks and Markdown links in a text, by link path (what `resolvedLinks` counts). */
function linkpathsIn(text: string): string[] {
	const out: string[] = []
	for (const m of text.matchAll(/!?\[\[([^\]|#\n]+)[^\]\n]*\]\]/g)) out.push(m[1].trim())
	for (const m of text.matchAll(/!?\[[^\]\n]*\]\(<?([^)#>\s]+)/g)) out.push(decodeURIComponent(m[1]))
	return out
}

/**
 * A fake app holding `files` (text or bytes by path).
 *
 * @param trashOption - Obsidian's trash setting: `system`, `local` or `none`
 */
export function fakeApp(files: Record<string, string | Uint8Array>, options: { trashOption?: string; bookmarks?: unknown[]; systemTrash?: boolean } = {}) {
	const contents = new Map<string, string | Uint8Array>(Object.entries(files))
	const objects = new Map<string, FakeFile>()
	const folders = new Set<string>()
	const adapterFiles = new Map<string, string | Uint8Array>()
	const local = new Map<string, string>()
	const record: FakeVaultRecord = { trashed: [], trashedFiles: [], fileManagerTrash: [], opened: [], writes: [] }
	const fileAt = (path: string) => {
		if (!contents.has(path)) return null
		let file = objects.get(path)
		if (!file) objects.set(path, (file = new FakeFile(path)))
		return file
	}
	const text = (file: FakeFile) => {
		const value = contents.get(file.path)
		if (value === undefined) throw new Error(`No file ${file.path}`)
		return typeof value === 'string' ? value : new TextDecoder().decode(value)
	}
	const all = () => [...contents.keys()].map((path) => fileAt(path)!)
	const resolve = (linkpath: string, source: string) => {
		const wanted = linkpath.toLowerCase()
		const sourceFolder = source.includes('/') ? source.slice(0, source.lastIndexOf('/') + 1).toLowerCase() : ''
		const byPath = all().find((file) => file.path.toLowerCase() === wanted || file.path.toLowerCase() === sourceFolder + wanted)
		if (byPath) return byPath
		const named = all().filter((file) => file.path.toLowerCase().endsWith(`/${wanted}`) || file.path.toLowerCase() === wanted)
		// Several files with one name: the one beside the linking note, else the shortest path.
		return named.find((file) => file.path.toLowerCase() === sourceFolder + file.name.toLowerCase()) ?? named.sort((a, b) => a.path.length - b.path.length)[0] ?? null
	}
	const bookmarks = options.bookmarks ? { items: options.bookmarks, saves: 0, onItemsChanged() { this.saves++ } } : null

	const app = {
		vault: {
			configDir: '.obsidian',
			getConfig: (key: string) => (key === 'trashOption' ? (options.trashOption ?? 'system') : undefined),
			getMarkdownFiles: () => all().filter((file) => file.extension === 'md'),
			getFiles: () => all(),
			getAllLoadedFiles: () => all(),
			getAbstractFileByPath: (path: string) => fileAt(path) ?? (folders.has(path) ? { path } : null),
			getFileByPath: (path: string) => fileAt(path),
			cachedRead: async (file: FakeFile) => text(file),
			read: async (file: FakeFile) => text(file),
			readBinary: async (file: FakeFile) => {
				const value = contents.get(file.path)
				const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value!
				return bytes.slice().buffer
			},
			process: async (file: FakeFile, change: (text: string) => string) => {
				const next = change(text(file))
				contents.set(file.path, next)
				record.writes.push(`process ${file.path}`)
				return next
			},
			modify: async (file: FakeFile, value: string) => {
				contents.set(file.path, value)
				record.writes.push(`modify ${file.path}`)
			},
			modifyBinary: async (file: FakeFile, buffer: ArrayBuffer) => {
				contents.set(file.path, new Uint8Array(buffer))
				record.writes.push(`modify ${file.path}`)
			},
			create: async (path: string, value: string) => {
				if (contents.has(path)) throw new Error(`File already exists: ${path}`)
				contents.set(path, value)
				record.writes.push(`create ${path}`)
				return fileAt(path)!
			},
			createBinary: async (path: string, buffer: ArrayBuffer) => {
				if (contents.has(path)) throw new Error(`File already exists: ${path}`)
				contents.set(path, new Uint8Array(buffer))
				record.writes.push(`create ${path}`)
				return fileAt(path)!
			},
			createFolder: async (path: string) => void folders.add(path),
			trash: async (file: FakeFile, system: boolean) => {
				record.trashedFiles.push({ path: file.path, system })
				contents.delete(file.path)
				objects.delete(file.path)
			},
			adapter: {
				exists: async (path: string) => adapterFiles.has(path) || folders.has(path),
				mkdir: async (path: string) => void folders.add(path),
				remove: async (path: string) => void adapterFiles.delete(path),
				readBinary: async (path: string) => (adapterFiles.get(path) as Uint8Array).slice().buffer,
				writeBinary: async (path: string, buffer: ArrayBuffer) => void adapterFiles.set(path, new Uint8Array(buffer)),
				trashSystem: async (path: string) => {
					if (!options.systemTrash) return false
					record.trashed.push({ path, bytes: adapterFiles.get(path)!, where: 'system' })
					adapterFiles.delete(path)
					return true
				},
				trashLocal: async (path: string) => {
					record.trashed.push({ path, bytes: adapterFiles.get(path)!, where: 'local' })
					adapterFiles.delete(path)
				}
			}
		},
		metadataCache: {
			get resolvedLinks() {
				const links: Record<string, Record<string, number>> = {}
				for (const file of all()) {
					if (file.extension !== 'md') continue
					for (const linkpath of linkpathsIn(text(file))) {
						const target = resolve(linkpath, file.path)
						if (target) ((links[file.path] ??= {})[target.path] ??= 0), links[file.path][target.path]++
					}
				}
				return links
			},
			getFirstLinkpathDest: resolve,
			fileToLinktext: (file: FakeFile) => file.name
		},
		fileManager: {
			trashFile: async (file: FakeFile) => {
				record.fileManagerTrash.push(file.path)
				contents.delete(file.path)
				objects.delete(file.path)
			},
			getAvailablePathForAttachment: async (name: string) => name
		},
		workspace: {
			getActiveFile: () => null,
			getLeaf: () => ({ openFile: async (file: FakeFile) => void record.opened.push(file.path) })
		},
		internalPlugins: { getEnabledPluginById: (id: string) => (id === 'bookmarks' ? bookmarks : null) },
		// This device's local storage: values are stored as JSON, as Obsidian's are, so a stored object is a copy.
		loadLocalStorage: (key: string) => (local.has(key) ? JSON.parse(local.get(key)!) : null),
		saveLocalStorage: (key: string, value: unknown) => (value === null || value === undefined ? local.delete(key) : local.set(key, JSON.stringify(value)))
	}

	return {
		app,
		record,
		bookmarks,
		/** A file's text now. */
		textOf: (path: string) => {
			const value = contents.get(path)
			return value === undefined ? undefined : typeof value === 'string' ? value : new TextDecoder().decode(value)
		},
		/** A file's bytes now. */
		bytesOf: (path: string) => contents.get(path) as Uint8Array | undefined,
		file: (path: string) => fileAt(path)!,
		paths: () => [...contents.keys()].sort(),
		/** Moves a file, as a rename does (no event: a test tells what follows renames itself). */
		rename(from: string, to: string) {
			const value = contents.get(from)
			if (value === undefined) throw new Error(`No file ${from}`)
			contents.delete(from)
			objects.delete(from)
			contents.set(to, value)
		}
	}
}
