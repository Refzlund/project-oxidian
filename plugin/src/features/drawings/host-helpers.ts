import type { App, TFile } from 'obsidian'
import { whileWorking } from '../../shared/held-work'

/** Characters a frame name can't have and still be embedded: `|` starts an alias, `#`/`^` a subpath, brackets end the link. */
export const unsafeFrameName = /[|#^[\]]/

/** `![[Drawing#Frame]]`, written the way this vault writes links (wikilinks or Markdown links). */
export function frameEmbedLink(app: Pick<App, 'fileManager'>, file: TFile, frame: string): string {
	return '!' + app.fileManager.generateMarkdownLink(file, '', `#${frame}`)
}

/**
 * `![[Photo.png]]` for a vault file, written the way this vault writes links, relative to the note at
 * `sourcePath`. A path that isn't a file (anymore) is written as a wikilink as it stands.
 */
export function embedLink(app: Pick<App, 'fileManager' | 'vault'>, path: string, sourcePath: string): string {
	const file = app.vault.getFileByPath(path)
	return file ? '!' + app.fileManager.generateMarkdownLink(file, sourcePath) : `![[${path}]]`
}

/** A link's original text with its `#subpath` (a frame's name) changed to `to`: wikilinks and Markdown links. */
export function renameSubpath(original: string, to: string): string {
	// The name runs up to the alias (`|`, or `\|` inside a table) or the end; what follows is kept as it is.
	const wiki = /^(!?\[\[[^\]|#]*#)((?:[^\]|\\]|\\(?!\|))*)([\s\S]*)$/.exec(original)
	if (wiki) return wiki[1] + to + wiki[3]
	const md = /^(!?\[[^\]]*\]\(<?[^)#>]*#)([^)\s>]*)([\s\S]*)$/.exec(original)
	if (md) return md[1] + encodeURIComponent(to).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')) + md[3]
	return original
}

type LinkRef = { link: string; original: string; position: { start: { offset: number }; end: { offset: number } } }
type LinkApp = {
	vault: { getMarkdownFiles(): TFile[]; process(file: TFile, fn: (text: string) => string): Promise<string> }
	metadataCache: { getFileCache(file: TFile): { links?: LinkRef[]; embeds?: LinkRef[] } | null; getFirstLinkpathDest(path: string, from: string): TFile | null }
}

/**
 * After a frame was renamed from `from` to `to`, links to it (`[[Drawing#from]]`, `![[Drawing#from]]`,
 * Markdown links too) in every note are changed to the new name. Returns how many were changed.
 */
export async function updateFrameLinks(app: LinkApp, file: Pick<TFile, 'path'>, from: string, to: string): Promise<number> {
	const wanted = from.trim().toLowerCase()
	let changed = 0
	for (const note of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(note)
		const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? [])].filter((ref) => {
			const hash = ref.link.indexOf('#')
			if (hash < 0) return false
			let sub = ref.link.slice(hash + 1)
			try {
				sub = decodeURIComponent(sub)
			} catch {
				// Not encoded.
			}
			if (sub.trim().toLowerCase() !== wanted) return false
			const path = ref.link.slice(0, hash)
			const target = path ? app.metadataCache.getFirstLinkpathDest(path, note.path) : note
			return target?.path === file.path
		})
		if (!refs.length) continue
		await app.vault.process(note, (text) => {
			let out = text
			// From the end, so earlier offsets stay right; a link that moved since it was read is left alone.
			for (const ref of [...refs].sort((a, b) => b.position.start.offset - a.position.start.offset)) {
				const { start, end } = ref.position
				if (out.slice(start.offset, end.offset) !== ref.original) continue
				const next = renameSubpath(ref.original, to)
				if (next === ref.original) continue
				out = out.slice(0, start.offset) + next + out.slice(end.offset)
				changed++
			}
			return out
		})
	}
	return changed
}

/** Follows a frame rename in links elsewhere, saying how many changed (`notify`: Obsidian's Notice, passed in). */
export async function followFrameRename(app: LinkApp, file: TFile, from: string, to: string, notify: (text: string, undo?: () => void) => void): Promise<void> {
	try {
		const n = await whileWorking('links being changed', () => updateFrameLinks(app, file, from, to))
		// Undoing the rename in the drawing doesn't change links back; this does.
		const undo = () =>
			void updateFrameLinks(app, file, to, from).then((back) => notify(`Oxidian: ${back} link${back === 1 ? '' : 's'} changed back to “${from}”.`))
		if (n) notify(`Oxidian: updated ${n} link${n === 1 ? '' : 's'} to the renamed frame.`, undo)
	} catch (error) {
		console.error('[Oxidian] Could not update links to a renamed frame', error)
		notify("Oxidian: links to the renamed frame couldn't all be updated.")
	}
}
