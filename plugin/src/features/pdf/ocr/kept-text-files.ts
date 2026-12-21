import { TFile } from 'obsidian'
import { newId } from '@oxidian/drawing/model'
import type OxidianPlugin from '../../../main'
import { fingerprintOf } from '../store/fingerprint'
import { keptText, placeIn, type KeptText } from './kept-text'

/*
	Recognised text goes with its PDF (`kept-text.ts`): dropped when the file is deleted, or saved over with other
	bytes, and following it when it's renamed. Text kept for another file with the same bytes stays.
*/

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

/** Keeps recognised text with this vault's PDFs, for as long as the plugin is loaded (see the file's notes). */
export function registerKeptText(plugin: OxidianPlugin, kept: Pick<KeptText, 'holds' | 'left' | 'moved'> = keptText): void {
	const { vault } = plugin.app
	const report = (work: Promise<void>) => work.catch((error: unknown) => console.error('[Oxidian] PDFs: recognised text could not follow its file', error))
	// (A folder may hold PDFs; any other file has no recognised text.)
	const mayHold = (file: unknown) => !(file instanceof TFile) || file.extension.toLowerCase() === 'pdf'
	const saved = async (file: TFile) => {
		const place = placeOf(plugin.app, file.path)
		if (!(await kept.holds(place))) return
		// (Sync put a placeholder in its place, to download it again when it's opened: the PDF is still the same.)
		if (plugin.sync?.engine?.placeholderOf(file.path)) return
		await kept.left(place, (await fingerprintOf(file, () => vault.readBinary(file))).sha256)
	}
	plugin.registerEvent(vault.on('delete', (file) => mayHold(file) && void report(kept.left(placeOf(plugin.app, file.path)))))
	plugin.registerEvent(vault.on('rename', (file, old) => mayHold(file) && void report(kept.moved(placeOf(plugin.app, old), placeOf(plugin.app, file.path)))))
	plugin.registerEvent(vault.on('modify', (file) => file instanceof TFile && mayHold(file) && void report(saved(file))))
}
