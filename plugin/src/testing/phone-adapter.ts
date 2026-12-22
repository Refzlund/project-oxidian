/*
	──────────────────────────────
	  A phone's vault, in memory
	──────────────────────────────
	Stands in for Obsidian's vault adapter on a phone (`CapacitorAdapter`, as read from the app.js of its Android app,
	1.15.1) over a map of files, with the parts sync uses. Every change to the disk is one call of `step`, made before
	it happens, so a test can stop or fail any one of them.

	→ KEY: each step is one call into the phone's native code. `rename` of the file system below (`fs`) replaces the
	  file at the new path in that one call; the adapter's own `rename` refuses a path that is taken.
	→ GOTCHA: each of the adapter's functions waits for its turn in one queue, as Obsidian's do. One called from inside
	  `queue` waits for the step that called it, and neither ever ends.
*/

/** The files on the phone, by vault path. */
export type PhoneDisk = Map<string, { bytes: Uint8Array; mtime: number }>

const ROOT = '/storage/emulated/0/Documents/Vault'

/**
 * @param disk - the files; the adapter changes the map itself
 * @param step - called with what is about to happen (`rename a → b`); throwing makes that step fail, never answering
 *   leaves the phone as if killed there
 */
export function phoneAdapter(disk: PhoneDisk, step: (what: string) => void | Promise<void> = () => {}) {
	/** What the vault was told: the paths it was asked to look at again. */
	const looked: string[] = []
	let tick = 0
	const put = (path: string, bytes: Uint8Array) => disk.set(path, { bytes, mtime: Math.max(Date.now(), ++tick) })
	const get = (path: string) => {
		const file = disk.get(path)
		if (!file) throw Object.assign(new Error('File does not exist'), { code: 'ENOENT' })
		return file
	}
	const move = (from: string, to: string) => {
		const file = get(from)
		disk.delete(from)
		disk.set(to, file)
	}
	const folders = () => new Set([...disk.keys()].flatMap((p) => p.split('/').map((_, i, parts) => parts.slice(0, i).join('/')).slice(1)))
	const exists = (path: string) => disk.has(path) || folders().has(path)
	const inVault = (full: string) => full.slice(ROOT.length + 1)

	let last: Promise<unknown> = Promise.resolve()
	const queue = <T>(run: () => T | Promise<T>): Promise<T> => {
		const turn = last.then(run, run)
		last = turn.catch(() => undefined)
		return turn
	}

	const adapter = {
		getFullPath: (path: string) => `${ROOT}/${path}`,
		queue,
		async reconcileInternalFile(path: string) {
			looked.push(path)
		},
		fs: {
			async exists(path: string) {
				return exists(inVault(path))
			},
			async stat(path: string) {
				const { bytes, mtime } = get(inVault(path))
				return { type: 'file', size: bytes.length, mtime, ctime: mtime }
			},
			async rename(from: string, to: string) {
				await step(`${disk.has(inVault(to)) ? 'replace' : `move ${inVault(from)} →`} ${inVault(to)}`)
				move(inVault(from), inVault(to))
			},
			async delete(path: string) {
				await step(`remove ${inVault(path)}`)
				disk.delete(inVault(path))
			},
			async readBinary(path: string) {
				return get(inVault(path)).bytes.slice().buffer as ArrayBuffer
			},
			async writeBinary(path: string, bytes: ArrayBuffer) {
				await step(`write ${inVault(path)}`)
				put(inVault(path), new Uint8Array(bytes.slice(0)))
			}
		},
		exists: (path: string) => queue(() => exists(path)),
		stat: (path: string) =>
			queue(() => {
				const file = disk.get(path)
				if (file) return { type: 'file', size: file.bytes.length, mtime: file.mtime, ctime: file.mtime }
				return folders().has(path) ? { type: 'folder', size: 0, mtime: 0, ctime: 0 } : null
			}),
		list: (dir: string) =>
			queue(() => {
				const inDir = (path: string) => (dir ? path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/') : !path.includes('/'))
				return { files: [...disk.keys()].filter(inDir), folders: [...folders()].filter(inDir) }
			}),
		read: (path: string) => queue(() => new TextDecoder().decode(get(path).bytes)),
		readBinary: (path: string) => queue(() => get(path).bytes.slice().buffer as ArrayBuffer),
		write: (path: string, text: string) =>
			queue(async () => {
				await step(`write ${path}`)
				put(path, new TextEncoder().encode(text))
			}),
		process: (path: string, change: (text: string) => string) =>
			queue(async () => {
				const text = change(new TextDecoder().decode(get(path).bytes))
				await step(`write ${path}`)
				put(path, new TextEncoder().encode(text))
				return text
			}),
		writeBinary: (path: string, bytes: ArrayBuffer) =>
			queue(async () => {
				await step(`write ${path}`)
				put(path, new Uint8Array(bytes.slice(0)))
			}),
		appendBinary: (path: string, bytes: ArrayBuffer) =>
			queue(async () => {
				await step(`append ${path}`)
				put(path, new Uint8Array([...get(path).bytes, ...new Uint8Array(bytes)]))
			}),
		copy: (from: string, to: string) =>
			queue(async () => {
				await step(`copy ${from} → ${to}`)
				put(to, get(from).bytes)
			}),
		rename: (from: string, to: string) =>
			queue(async () => {
				if (exists(to)) throw new Error('Destination file already exists!')
				await step(`rename ${from} → ${to}`)
				move(from, to)
			}),
		remove: (path: string) =>
			queue(async () => {
				await step(`remove ${path}`)
				disk.delete(path)
			}),
		trashLocal: (path: string) =>
			queue(async () => {
				await step(`trash ${path}`)
				move(path, `.trash/${path.slice(path.lastIndexOf('/') + 1)}`)
			}),
		async mkdir() {}
	}
	/** Obsidian's app, as far as `ObsidianVaultFs` looks: no file is known to the vault, so all go through the adapter. */
	const app = { vault: { adapter, getFileByPath: () => null, getAbstractFileByPath: () => null } }
	return { adapter, app: app as never, looked }
}
