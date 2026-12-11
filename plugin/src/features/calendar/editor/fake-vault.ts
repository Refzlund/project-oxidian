/*
	──────────────────────────────
	      A vault in memory
	──────────────────────────────
	For the calendar's write and undo tests: enough of Obsidian's `App` for apply.ts, the history,
	the migration and the ink writer, and the `obsidian` stand-ins those need (`obsidianStandIns`).

	→ KEY: a note's text is `---\n<JSON>\n---\n<body>` (JSON is YAML, and the stand-in `stringifyYaml`
	  writes it), so `read`, `processFrontMatter`, `getFrontMatterInfo` and `parseYaml` all agree on
	  one note, as Obsidian's do.
	→ Like Obsidian, making a note makes a NEW `FakeFile`: a note trashed and made again is another
	  object, which is what an undo keyed on the old object gets wrong.
*/

/** Obsidian's `TFolder`: a path and the files and folders in it. */
export class FakeFolder {
	children: unknown[] = []
	constructor(public path: string) {}
}

/** Obsidian's `TFile`: knows its path, name and folder; the path follows a rename. */
export class FakeFile {
	parent: FakeFolder | null = null
	constructor(public path: string) {}
	get name() {
		return this.path.split('/').pop()!
	}
	get basename() {
		return this.name.replace(/\.md$/, '')
	}
}

/** Obsidian's `getFrontMatterInfo`, enough of it: the block between the first two `---` lines. */
function frontMatterInfo(content: string) {
	const match = /^---\n([\s\S]*?)\n---\n?/.exec(content)
	return match ? { exists: true, frontmatter: match[1], from: 4, to: 4 + match[1].length, contentStart: match[0].length } : { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 }
}

/** The `obsidian` names the calendar's write code needs, for a test file's `mock.module('obsidian', …)`. */
export const obsidianStandIns = {
	getFrontMatterInfo: frontMatterInfo,
	normalizePath: (path: string) => path.replace(/\/+/g, '/').replace(/^\/|\/$/g, ''),
	parseYaml: (yaml: string) => JSON.parse(yaml) as unknown,
	stringifyYaml: (value: unknown) => `${JSON.stringify(value)}\n`,
	TFile: FakeFile,
	TFolder: FakeFolder
}

/** One note: its properties (null for no frontmatter block) and the text under them. */
export interface FakeNote {
	file: FakeFile
	frontmatter: Record<string, unknown> | null
	body: string
}

/** A note's whole text, as `vault.read` gives it. */
const textOf = (note: Pick<FakeNote, 'frontmatter' | 'body'>) => (note.frontmatter ? `---\n${JSON.stringify(note.frontmatter)}\n---\n${note.body}` : note.body)

/**
 * A note's text split into its properties and body. A frontmatter in real YAML (an Ink note, as
 * `newInkNote` writes it) is kept in the body untouched, so the note reads back exactly as written.
 */
function parse(text: string): Pick<FakeNote, 'frontmatter' | 'body'> {
	const info = frontMatterInfo(text)
	const json = info.exists && info.frontmatter.startsWith('{')
	return json ? { frontmatter: JSON.parse(info.frontmatter) as Record<string, unknown>, body: text.slice(info.contentStart) } : { frontmatter: null, body: text }
}

/**
 * @description A vault in memory, with the root folder.
 * @returns the `app` to hand the code under test, and ways to set up and inspect the vault: `add` puts a
 *   note in (as another device or the person would), `text` reads one, `trash` lists what was trashed,
 *   `failWrites` makes writes to a path throw (a full disk), `syncBeforeWrite` lands a change in the middle
 *   of the next write
 */
export function fakeVault() {
	const folders = new Map<string, FakeFolder>([['', new FakeFolder('/')]])
	const files = new Map<string, FakeNote>()
	const trash: string[] = []
	const failing = new Set<string>()
	/** Changes to land on a note as the next write to it reads it, each once. */
	const landing = new Map<string, (note: FakeNote) => void>()
	const parentPath = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

	const addFolder = (path: string) => {
		const folder = new FakeFolder(path)
		folders.set(path, folder)
		folders.get(parentPath(path))?.children.push(folder)
		return folder
	}
	const add = (path: string, frontmatter: Record<string, unknown> | null, body = '') => {
		const file = new FakeFile(path)
		file.parent = folders.get(parentPath(path)) ?? null
		file.parent?.children.push(file)
		files.set(path, { file, frontmatter, body })
		return file
	}
	const remove = (path: string) => {
		const note = files.get(path)
		if (!note) return
		files.delete(path)
		const parent = note.file.parent
		if (parent) parent.children = parent.children.filter((f) => f !== note.file)
	}
	const noteOf = (file: FakeFile) => {
		const note = files.get(file.path)
		if (!note) throw new Error(`No note at ${file.path}.`)
		return note
	}
	const write = (file: FakeFile, text: string) => {
		if (failing.has(file.path)) throw new Error('Disk full.')
		Object.assign(noteOf(file), parse(text))
	}
	/** The note a write is about to read, with any change set to land on it first. */
	const readForWrite = (file: FakeFile) => {
		const note = noteOf(file)
		landing.get(file.path)?.(note)
		landing.delete(file.path)
		return note
	}

	const app = {
		vault: {
			getRoot: () => folders.get(''),
			getFolderByPath: (path: string) => folders.get(path) ?? null,
			getFileByPath: (path: string) => files.get(path)?.file ?? null,
			getAbstractFileByPath: (path: string) => files.get(path)?.file ?? folders.get(path) ?? null,
			createFolder: async (path: string) => addFolder(path),
			create: async (path: string, text: string) => {
				if (files.has(path)) throw new Error('File already exists.')
				const { frontmatter, body } = parse(text)
				return add(path, frontmatter, body)
			},
			read: async (file: FakeFile) => textOf(noteOf(file)),
			modify: async (file: FakeFile, text: string) => write(file, text),
			process: async (file: FakeFile, fn: (text: string) => string) => {
				const text = fn(textOf(readForWrite(file)))
				write(file, text)
				return text
			}
		},
		metadataCache: {
			getFileCache: (file: FakeFile) => (files.has(file.path) ? { frontmatter: files.get(file.path)!.frontmatter ?? undefined } : null),
			// Resolves a link by note name, as Obsidian does for a bare `[[Name]]`.
			getFirstLinkpathDest: (link: string) => [...files.values()].find((f) => f.file.basename.toLowerCase() === link.toLowerCase())?.file ?? null
		},
		fileManager: {
			processFrontMatter: async (file: FakeFile, fn: (frontmatter: Record<string, unknown>) => void) => {
				if (failing.has(file.path)) throw new Error('Disk full.')
				const note = readForWrite(file)
				note.frontmatter ??= {}
				fn(note.frontmatter)
			},
			trashFile: async (file: FakeFile) => {
				trash.push(file.path)
				remove(file.path)
			},
			renameFile: async (file: FakeFile, path: string) => {
				const note = noteOf(file)
				remove(file.path)
				file.path = path
				file.parent = folders.get(parentPath(path)) ?? null
				file.parent?.children.push(file)
				files.set(path, note)
			}
		}
	}
	return {
		app: app as never,
		add,
		addFolder,
		files,
		trash,
		remove,
		/** A note's whole text, or null for no note there. */
		text: (path: string) => (files.has(path) ? textOf(files.get(path)!) : null),
		/** The note at a path now (after an undo made it again, another object than before), or null. */
		fileAt: (path: string) => files.get(path)?.file ?? null,
		/** Renames a note, as the person can in the file explorer. */
		rename: (file: FakeFile, path: string) => app.fileManager.renameFile(file, path),
		/** Makes every write to a path throw from now on. */
		failWrites: (path: string) => failing.add(path),
		/**
		 * Lands a change on a note (another device's sync) just as the next `process` or `processFrontMatter` of
		 * it reads it: after any check made before the write, which only a re-check inside the write can see.
		 */
		syncBeforeWrite: (path: string, change: (note: FakeNote) => void) => landing.set(path, change)
	}
}
