import { Notice, type App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { companionPathFor } from '../core/companion'
import { askTextSnippet, newDrawnSnippet, newImageSnippet, newTextSnippet, pickPhoto } from './create'
import { defaultSignature, type SnippetKind } from './model'
import { mountSnippetPalette, type PaletteView } from './palette'
import { sign, type SignResult, type SignView } from './sign'
import { SnippetStore } from './store.svelte'
import type { SnippetTextContext } from './text'

/*
	──────────────────────────────
	   Snippets, for the plugin
	──────────────────────────────
	One snippet store for every PDF view, the *New snippet* commands, and what a PDF view calls to show the
	palette and to sign (`SnippetsApi`). The view's side (its tools, its palette slot, the *Sign* command
	that needs the active view) is wired where the view is.
*/

/** What PDF views use of snippets. */
export interface SnippetsApi {
	/** Every snippet in the snippets folder, kept up to date. */
	readonly store: SnippetStore
	/** Shows the palette in a view's slot above its tools; returns a function that removes it. */
	mountPalette(target: HTMLElement, view: PaletteView): () => void
	/** *Sign* in a view (`sign.ts`), with the default signature. */
	sign(view: SignView, text: SnippetTextContext): Promise<SignResult>
	/** *New snippet*: draw one, type one, or take a photo. Reports its own failures. */
	newSnippet(kind: SnippetKind): Promise<void>
	/**
	 * Adds the *Sign* command, for the PDF view that's active.
	 * @param active - the active view's side of signing, or null when no PDF view is active
	 */
	addSignCommand(active: () => { view: SignView; text: SnippetTextContext } | null): void
}

/** Registers snippets: the store (read once the vault is ready, again when the folder setting changes) and the commands. */
export function registerSnippets(plugin: OxidianPlugin): SnippetsApi {
	const { app } = plugin
	const folder = () => plugin.settings.data.pdf.snippetsFolder
	const store = new SnippetStore(app, folder)
	plugin.register(() => store.dispose())
	app.workspace.onLayoutReady(() => void store.load())
	let loadedFrom = folder()
	plugin.register(
		plugin.settings.onChange(() => {
			if (folder() === loadedFrom) return
			loadedFrom = folder()
			void store.load()
		})
	)

	const newSnippet = (kind: SnippetKind) => makeSnippet(app, kind, folder(), defaultSignature(store.snippets) ? 'Snippet' : 'Signature')
	const commands: [SnippetKind, string, string][] = [
		['drawn', 'new-snippet-drawn', 'New snippet: draw it'],
		['text', 'new-snippet-text', 'New snippet: text (a stamp, a date)'],
		['image', 'new-snippet-photo', 'New snippet: from a photo']
	]
	for (const [kind, id, name] of commands) plugin.addCommand({ id, name, callback: () => void newSnippet(kind) })

	return {
		store,
		mountPalette: (target, view) => mountSnippetPalette(target, { app, store, view, onNew: (kind) => void newSnippet(kind) }),
		sign: (view, text) => sign(view, { snippets: store.snippets, preferred: plugin.settings.data.pdf.signatureSnippet || null, text }),
		newSnippet,
		addSignCommand: (active) =>
			plugin.addCommand({
				id: 'sign-pdf',
				name: 'Sign the PDF (signature and date)',
				checkCallback: (checking) => {
					const signing = active()
					if (!signing) return false
					if (!checking) void sign(signing.view, { snippets: store.snippets, preferred: plugin.settings.data.pdf.signatureSnippet || null, text: signing.text })
					return true
				}
			})
	}
}

/**
 * Makes a snippet the person asked for: opens a new drawing to draw it in, asks for its text, or asks for a
 * photo. Failures are told to the person and logged here, the commands' and the palette's boundary.
 * @param name - the new note's name (the person renames it as they like)
 */
async function makeSnippet(app: App, kind: SnippetKind, folder: string, name: string): Promise<void> {
	try {
		if (kind === 'drawn') {
			await newDrawnSnippet(app, folder, name)
		} else if (kind === 'text') {
			const asked = await askTextSnippet(app)
			if (asked) await newTextSnippet(app, folder, asked.name, asked.text)
		} else {
			const photo = await pickPhoto()
			if (photo && !(await newImageSnippet(app, folder, name, photo))) new Notice('No ink was found in that picture: try a photo of dark ink on light paper.')
		}
	} catch (error) {
		console.error('[Oxidian] PDF snippets: the snippet could not be made', error)
		new Notice(`The snippet could not be made: ${error instanceof Error ? error.message : String(error)}`)
	}
}

/**
 * The context a PDF's snippets are placed in: now, and its companion note's properties (`{{title}}`).
 * @param pdfPath - the PDF's vault path
 */
export function snippetTextContext(app: App, pdfPath: string): SnippetTextContext {
	const companion = app.vault.getFileByPath(companionPathFor(pdfPath))
	const properties = companion ? app.metadataCache.getFileCache(companion)?.frontmatter : undefined
	return { now: new Date(), properties }
}
