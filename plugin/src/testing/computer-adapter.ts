import type { App } from 'obsidian'
import { join } from 'node:path'

/*
	Obsidian's own looks at a computer's disk, over a real folder: what `list`, `stat` and the queue below them do in 1.15.1 and 1.16.2, step for step
	(read in their app.js), for the tests that compare our look at a vault with them.
*/

type Node = typeof import('node:fs').promises

/** Node's functions that a look at the disk uses. A test may put others in their place. */
export type Looks = Pick<Node, 'readdir' | 'stat' | 'lstat'>

/** The stand-in, and what a test may ask of it. */
export interface ComputerAdapter {
	/** @param inside - with the queue below its functions, as Obsidian has it; without it nothing can be done but by them */
	app(inside: boolean): App
	/** Every look at the disk so far: which of Node's functions, and at what. */
	looks: string[]
	/** How many looks there were at a time, at most. */
	most(): number
	/** Reads the vault as Obsidian does when it opens it: it knows each file it shows by then, whatever its name is like on the disk. */
	open(): Promise<void>
	/** Puts `window` back as it was. */
	done(): void
}

const written = (path: string) => path.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC')
const slashed = (path: string) => path.replace(/([\\/])+/g, '/').replace(/(^\/+|\/+$)/g, '') || '/'

/**
 * @param base - the vault's folder
 * @param node - Node's functions as this computer has them (`before` runs ahead of each look, and is waited for)
 */
export function computerAdapter(base: string, node: Looks, before: (look: string) => unknown = () => {}): ComputerAdapter {
	const looks: string[] = []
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
	shared.window = { require: (name: string) => ({ fs: { promises: disk } })[name] }
	return {
		app: (inside) => ({ vault: { adapter: { getFullPath, stat, list, ...(inside ? { queue, reconcileInternalFile: async () => {} } : {}) } } }) as unknown as App,
		looks,
		most: () => most,
		open: () => open(),
		done: () => void (shared.window = window)
	}
}
