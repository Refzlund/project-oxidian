import { TFile } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import { fingerprintOf } from '../store/fingerprint'
import { keptText, pathIn, placeIn, type KeptText } from './kept-text'

/*
	Recognised text goes with its PDF (`kept-text.ts`): dropped when the file is deleted, or saved over with other
	bytes, and following it when it's renamed. Text kept for another file with the same bytes stays.

	→ GOTCHA: a `delete` doesn't mean the file is gone. Sync puts a new file in place by deleting the old one and
	  renaming the new one there (`sync/vault-fs.ts`), also when it puts a placeholder in the place of a PDF not used
	  for a while, and when it downloads the PDF again: the same PDF throughout. So a deleted file is looked at a
	  moment later (`settleFor`).
	→ NOTE: PDFs deleted while Obsidian was closed are looked for once, some time after it started.
*/

/** How long after a file was reported deleted it's looked at (ms): another is put in its place within milliseconds, when one is. */
export const settleFor = 2_000

/** How long after the vault's files are loaded those gone are looked for (ms): starting has better things to do. */
export const sweepAfter = 30_000

/** Runs `work` in `ms`. @returns stops it */
type Later = (work: () => void, ms: number) => () => void

const timeout: Later = (work, ms) => {
	const timer = setTimeout(work, ms)
	return () => clearTimeout(timer)
}

/** Where this vault's own id is kept on this device: recognised text is shared by the vaults on a computer. */
const vaultKey = 'oxidian-pdf-recognised-text-vault'

/** The parts of Obsidian's app a vault's id is kept with. */
interface VaultStorage {
	loadLocalStorage(key: string): unknown
	saveLocalStorage(key: string, value: unknown): void
}

/** A file or folder of this vault as recognised text names it (`KeptPdf.place`). */
export function placeOf(app: VaultStorage, path: string): string {
	let vault = app.loadLocalStorage(vaultKey)
	if (typeof vault !== 'string') app.saveLocalStorage(vaultKey, (vault = newId()))
	return placeIn(vault as string, path)
}

/**
 * Keeps recognised text with this vault's PDFs, for as long as the plugin is loaded (see the file's notes).
 * @param later - waits; a test's clock
 */
export function registerKeptText(plugin: OxidianPlugin, kept: Pick<KeptText, 'places' | 'left' | 'moved'> = keptText, later = timeout): void {
	const { vault, workspace } = plugin.app
	const report = (work: Promise<void>) => work.catch((error: unknown) => console.error('[Oxidian] PDFs: recognised text could not follow its file', error))
	// (A folder may hold PDFs; any other file has no recognised text.)
	const mayHold = (file: unknown) => !(file instanceof TFile) || file.extension.toLowerCase() === 'pdf'
	const saved = async (file: TFile) => {
		const place = placeOf(plugin.app, file.path)
		if (!(await kept.places(place)).length) return
		// (Sync put a placeholder in its place, to download it again when it's opened: the PDF is still the same.)
		if (plugin.sync?.engine?.placeholderOf(file.path)) return
		await kept.left(place, (await fingerprintOf(file, () => vault.readBinary(file))).sha256)
	}
	const deleted = async (path: string) => {
		for (const place of await kept.places(placeOf(plugin.app, path))) {
			const file = vault.getFileByPath(pathIn(place))
			await (file ? saved(file) : kept.left(place))
		}
	}

	// (Obsidian closing before a wait is over changes nothing: the files are looked for at the next start.)
	const waiting = new Set<() => void>()
	let unloaded = false
	const after = (ms: number, work: () => Promise<void>) => {
		if (unloaded) return
		const stop = later(() => (waiting.delete(stop), void report(work())), ms)
		waiting.add(stop)
	}
	plugin.register(() => {
		unloaded = true
		for (const stop of waiting) stop()
	})

	const isGone = (place: string) => !vault.getFileByPath(pathIn(place)) && !plugin.sync?.engine?.placeholderOf(pathIn(place))
	const sweep = async () => {
		// (Sync hasn't started, so what it holds placeholders of isn't known: looked for at the next start.)
		if (plugin.sync?.device && !plugin.sync.engine) return
		const gone = (await kept.places(placeOf(plugin.app, ''))).filter(isGone)
		// (Looked at twice: sync may be putting a file in place just now.)
		if (gone.length) after(settleFor, async () => {
			for (const place of gone) if (isGone(place)) await kept.left(place)
		})
	}
	workspace.onLayoutReady(() => after(sweepAfter, sweep))

	plugin.registerEvent(vault.on('delete', (file) => mayHold(file) && after(settleFor, () => deleted(file.path))))
	plugin.registerEvent(vault.on('rename', (file, old) => mayHold(file) && void report(kept.moved(placeOf(plugin.app, old), placeOf(plugin.app, file.path)))))
	plugin.registerEvent(vault.on('modify', (file) => file instanceof TFile && mayHold(file) && void report(saved(file))))
}
