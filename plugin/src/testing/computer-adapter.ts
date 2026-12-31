import type { App } from 'obsidian'
import { createReadStream, promises, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

/*
	Obsidian's own looks at a computer's disk, over a real folder: what `list`, `stat` and the queue below them do in 1.15.1 and 1.16.2, step for step
	(read in their app.js), for the tests that compare our look at a vault with them.

	→ KEY: the adapter is made with Electron's `original-fs`, not with `fs`, as there. In `fs` an `.asar` file is a folder (see `electronsFs`).
*/

type Node = typeof import('node:fs').promises

/** Node's functions that a look at the disk uses. A test may put others in their place. */
export type Looks = Pick<Node, 'readdir' | 'stat' | 'lstat'>

/** The stand-in, and what a test may ask of it. */
export interface ComputerAdapter {
	/** @param inside - with the queue below its functions, and Node's that they use, as Obsidian has them; without it nothing can be done but by them */
	app(inside: boolean): App
	/** Every look at the disk so far: which of Node's functions, and at what. */
	looks: string[]
	/** Those of them that were by Electron's `fs`. */
	byFs: string[]
	/** How many looks there were at a time, at most. */
	most(): number
	/** Reads the vault as Obsidian does when it opens it: it knows each file it shows by then, whatever its name is like on the disk. */
	open(): Promise<void>
	/** Puts `window` back as it was. */
	done(): void
}

const written = (path: string) => path.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC')
const slashed = (path: string) => path.replace(/([\\/])+/g, '/').replace(/(^\/+|\/+$)/g, '') || '/'

/** A file that Electron takes for an archive, as far as a path goes into it; and what follows. */
const archive = (path: string) => /^(.*?\.asar)(?=$|[\\/])[\\/]?(.*)$/.exec(path)

/** Electron's `fs` over the same disk: an `.asar` file is a folder there, with one file in it here, `inside.js`. (Tried with Electron 39.) */
function electronsFs(own: Looks): Looks {
	const isOne = async (path: string) => !!path && (await own.stat(path).catch(() => null))?.isFile() === true
	return {
		...own,
		stat: async (path: string) => {
			const [, file = '', within = ''] = archive(path) ?? []
			// (As a folder it's told like the one it lies in, and what is in it like the archive.)
			return own.stat(!(await isOne(file)) ? path : within ? file : dirname(file))
		},
		readdir: async (path: string, ...how: never[]) => {
			const [, file = ''] = archive(path) ?? []
			if (!(await isOne(file))) return own.readdir(path, ...how)
			return how.length ? [{ name: 'inside.js', isDirectory: () => false }] : ['inside.js']
		}
	} as Looks
}

/**
 * @param base - the vault's folder
 * @param node - Node's functions as this computer has them (`before` runs ahead of each look, and is waited for)
 */
export function computerAdapter(base: string, node: Looks, before: (look: string) => unknown = () => {}): ComputerAdapter {
	const looks: string[] = []
	const byFs: string[] = []
	let [now, most] = [0, 0]
	const watched =
		(name: keyof Looks) =>
		async (path: string, ...how: unknown[]): Promise<unknown> => {
			const what = `${name} ${path.slice(base.length + 1)}`
			looks.push(what)
			most = Math.max(most, ++now)
			try {
				await before(what)
				return await (node[name] as (path: string, ...how: unknown[]) => Promise<unknown>)(path, ...how)
			} finally {
				now--
			}
		}
	const disk = { readdir: watched('readdir'), stat: watched('stat'), lstat: watched('lstat') } as Looks
	const electrons = electronsFs(disk)
	const fs = Object.fromEntries(
		(['readdir', 'stat', 'lstat'] as const).map((name) => [
			name,
			(path: string, ...how: never[]) => {
				byFs.push(`${name} ${path.slice(base.length + 1)}`)
				return (electrons[name] as (path: string, ...how: never[]) => unknown)(path, ...how)
			}
		])
	)

	/** The files that Obsidian shows, by the names it has for them: their names on the disk. */
	const known = new Map<string, string>()
	const onDisk = (path: string): string => {
		for (let at = path; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) if (known.has(at)) return known.get(at)! + path.slice(at.length)
		return path
	}
	const full = (path: string) => {
		if (/(^|[\\/])\.\.([\\/]|$)/.test(path)) throw new Error(`Path "${path}" is outside the vault.`)
		return join(base, path)
	}
	const getFullPath = (path: string) => full(onDisk(path))

	let last: Promise<unknown> = Promise.resolve()
	const queue = <T>(step: () => Promise<T>): Promise<T> => {
		const turn = last.then(step, step)
		last = turn
		return turn
	}
	const stat = (path: string) =>
		queue(async () => {
			try {
				const at = await disk.stat(getFullPath(path))
				const says = { ctime: Math.round(at.birthtimeMs), mtime: Math.round(at.mtimeMs), size: at.size }
				if (at.isFile()) return { type: 'file' as const, ...says }
				if (at.isDirectory()) return { type: 'folder' as const, ...says }
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
			}
			return null
		})
	const list = (path: string) =>
		queue(async () => {
			const listed = { files: [] as string[], folders: [] as string[] }
			for (const name of await disk.readdir(getFullPath(path))) {
				const at = slashed(path === '' ? name : `${path}/${name}`)
				const is = await disk.stat(full(at))
				if (is.isFile()) listed.files.push(written(at))
				if (is.isDirectory()) listed.folders.push(written(at))
			}
			return listed
		})

	// What else sync does through the adapter, for a test with a whole device over this folder.
	const { readFile, writeFile, appendFile, access, mkdir, unlink, rmdir, rename } = promises
	const inTurn =
		<A extends unknown[], T>(step: (path: string, ...rest: A) => Promise<T>) =>
		(path: string, ...rest: A) =>
			queue(() => step(getFullPath(path), ...rest))
	const others = {
		exists: inTurn((path) => access(path).then(() => true, () => false)),
		read: inTurn((path) => readFile(path, 'utf8')),
		readBinary: inTurn(async (path) => new Uint8Array(await readFile(path)).buffer),
		write: inTurn((path, text: string) => writeFile(path, text)),
		writeBinary: inTurn((path, bytes: ArrayBuffer) => writeFile(path, new Uint8Array(bytes))),
		appendBinary: inTurn((path, bytes: ArrayBuffer) => appendFile(path, new Uint8Array(bytes))),
		mkdir: inTurn((path) => mkdir(path, { recursive: true })),
		remove: inTurn(unlink),
		rmdir: inTurn((path) => rmdir(path)),
		rename: inTurn((path, to: string) => rename(path, full(to)))
	}
	/** Electron's: it looks for the archive itself inside an archive, and finds nothing. */
	const reads: typeof createReadStream = (path, how) => {
		const [, file = '', within = ''] = archive(String(path)) ?? []
		return createReadStream(file && !within && statSync(file).isFile() ? join(dirname(file), 'not found') : path, how)
	}

	const open = async (dir = ''): Promise<void> => {
		// (RECOVER: what it can't read it only leaves out.)
		for (const thing of await node.readdir(full(dir), { withFileTypes: true }).catch(() => [])) {
			const at = dir ? `${dir}/${thing.name}` : thing.name
			if (thing.name.startsWith('.') || known.has(written(at))) continue
			known.set(written(at), at)
			if (thing.isDirectory()) await open(at)
		}
	}

	const shared = globalThis as { window?: unknown }
	const window = shared.window
	shared.window = { require: (name: string) => ({ fs: { promises: fs, createReadStream: reads }, 'original-fs': { promises: disk } })[name] }
	return {
		app: (inside) => {
			const adapter = { ...others, getFullPath, stat, list, ...(inside ? { queue, reconcileInternalFile: async () => {}, fsPromises: disk } : {}) }
			return { vault: { adapter, configDir: '.obsidian', getFileByPath: () => null, getAbstractFileByPath: () => null } } as unknown as App
		},
		looks,
		byFs,
		most: () => most,
		open: () => open(),
		done: () => void (shared.window = window)
	}
}
