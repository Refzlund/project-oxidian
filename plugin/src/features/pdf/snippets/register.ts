import { debounce, Menu, Notice, type App } from 'obsidian'
import type { ComponentProps } from 'svelte'
import type OxidianPlugin from '../../../main'
import { companionPathFor } from '../core/companion'
import { checkedMenuItem } from '../../../shared/checked-menu-item'
import { askWith } from '../../sheets/component-modal'
import { drawingViewType } from '../../drawings/view'
import { pickSystemFiles } from '../tools/pick'
import { askTextSnippet, newDrawnSnippet, newTextSnippet, saveSnippet } from './create'
import { defaultSignature, signatureChoices, type Snippet } from './model'
import { mountSnippetPalette, type PaletteView } from './palette'
import { sign, type SignResult, type SignView } from './sign'
import { accountKey, SnippetsSharing } from './sharing'
import SignatureDialog from './SignatureDialog.svelte'
import { SnippetStore } from './store.svelte'
import type { SnippetTextContext } from './text'

/*
	──────────────────────────────
	   Snippets, for the plugin
	──────────────────────────────
	One snippet store for every PDF view, the *New snippet* commands, and what a PDF view calls to show the
	palette and to sign (`SnippetsApi`). The view's side (its tools, its palette slot, the *Sign* command
	that needs the active view) is wired where the view is. And the snippets folder is kept out of sharing
	(`sharing.ts`), through sync's public side only (`plugin.sync`: its engine, device and changes).
*/

/** What PDF views use of snippets. */
export interface SnippetsApi {
	/** Every snippet in the snippets folder, kept up to date. */
	readonly store: SnippetStore
	/** Shows the palette in a view's slot above its tools; returns a function that removes it. */
	mountPalette(target: HTMLElement, view: PaletteView): () => void
	/**
	 * *Sign* in a view (`sign.ts`), with the default signature or `using`. With none to place it asks for one, saves it
	 * and goes on.
	 */
	sign(view: SignView, text: SnippetTextContext, using?: Snippet): Promise<SignResult>
	/** *New snippet*. Reports its own failures. */
	newSnippet(kind: NewSnippet): Promise<void>
	/**
	 * Adds the *Sign* command, for the PDF view that's active.
	 * @param active - signs in the active view, or null when no PDF view is active
	 */
	addSignCommand(active: () => (() => void) | null): void
}

/** What *New snippet* makes: a signature (in its dialog), an empty drawing, a text, or a picture from this device or the vault. */
export type NewSnippet = 'signature' | 'drawn' | 'text' | 'image' | 'vault-image'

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

	const pdf = () => plugin.settings.data.pdf
	/** Changes PDF settings and saves them. */
	const change = (changes: Partial<ReturnType<typeof pdf>>) => {
		Object.assign(pdf(), changes)
		plugin.settings.changed()
	}
	const preferred = () => pdf().signatureSnippet || null
	const signature = () => defaultSignature(store.snippets, preferred())
	/** Makes a snippet the one *Sign* places. */
	const setSignature = (snippet: Snippet) => change({ signatureSnippet: snippet.path })
	// (Renamed or moved, the default stays the default.)
	plugin.registerEvent(
		app.vault.on('rename', (file, old) => {
			if (old === pdf().signatureSnippet) change({ signatureSnippet: file.path })
		})
	)

	const newSnippet = (kind: NewSnippet) => reported('the snippet could not be made', () => makeSnippet(app, kind, folder(), signature() ? 'Snippet' : 'Signature'))
	const commands: [NewSnippet, string, string][] = [
		['signature', 'new-signature', 'New signature: draw it, type it or use a picture'],
		['drawn', 'new-snippet-drawn', 'New snippet: draw it'],
		['text', 'new-snippet-text', 'New snippet: text (a stamp, a date)'],
		['image', 'new-snippet-photo', 'New snippet: from a picture']
	]
	for (const [kind, id, name] of commands) plugin.addCommand({ id, name, callback: () => void newSnippet(kind) })
	keepSnippetsPrivate(plugin)

	/** The first signature, asked for by *Sign* itself: made, or picked among the snippets there are; the default from then on. */
	const firstSignature = async (): Promise<Snippet | null> => {
		const made = await askSignature(app, {
			name: 'Signature',
			intro: 'You have no signature yet. Make one here, then show where it goes. It’s kept in your snippets, for next time.',
			doneLabel: 'Save and place',
			existing: signatureChoices(store.snippets)
		})
		if (!made) return null
		const snippet = 'existing' in made ? made.existing : await saveSnippet(app, folder(), made)
		if (!defaultSignature([snippet])) setSignature(snippet)
		return snippet
	}

	/** *Sign*'s menu: which signature, the date, and making another. */
	const signMenu = (at: MouseEvent, signWith: (snippet: Snippet) => void) => {
		const menu = new Menu()
		const current = signature()
		for (const snippet of signatureChoices(store.snippets, preferred())) {
			menu.addItem((item) =>
				checkedMenuItem(item.setTitle(snippet.name).setSection('signatures'), snippet === current).onClick(() => {
					setSignature(snippet)
					signWith(snippet)
				})
			)
		}
		menu.addItem((item) => item.setTitle('New signature…').setIcon('lucide-plus').setSection('new').onClick(() => void newSnippet('signature')))
		menu.addItem((item) => checkedMenuItem(item.setTitle('Add the date').setSection('date'), pdf().signatureDate).onClick(() => change({ signatureDate: !pdf().signatureDate })))
		menu.showAtMouseEvent(at)
	}

	/** A snippet's own menu in the palette. */
	const snippetMenu = (at: MouseEvent, snippet: Snippet) => {
		const menu = new Menu()
		const file = app.vault.getFileByPath(snippet.path)
		menu.addItem((item) => checkedMenuItem(item.setTitle('Sign with this one').setIcon('lucide-signature'), snippet === signature()).onClick(() => setSignature(snippet)))
		menu.addItem((item) =>
			item
				.setTitle('Edit')
				.setIcon('lucide-pencil')
				.onClick(() => void app.workspace.getLeaf('tab').setViewState({ type: drawingViewType, state: { file: snippet.path }, active: true }))
		)
		menu.addItem((item) =>
			item
				.setTitle('Replace…')
				.setIcon('lucide-replace')
				.onClick(() =>
					void reported('the snippet could not be replaced', async () => {
						const made = await askSignature(app, { name: null, title: `Replace ${snippet.name}`, intro: 'Pages where it’s placed already keep the one they have.', doneLabel: 'Replace' })
						if (made && !('existing' in made)) await saveSnippet(app, folder(), made, snippet)
					})
				)
		)
		if (file) {
			menu.addItem((item) =>
				item
					.setTitle('Delete')
					.setIcon('lucide-trash-2')
					.setWarning(true)
					.onClick(() =>
						void reported('the snippet could not be deleted', async () => {
							// (Only its note: a picture beside it is what pages signed with it show.)
							await app.fileManager.trashFile(file)
							new Notice(`${snippet.name} was moved to the trash. Pages where it’s placed keep it.`)
						})
					)
			)
		}
		menu.showAtMouseEvent(at)
	}

	return {
		store,
		mountPalette: (target, view) => mountSnippetPalette(target, { app, store, view, onNew: (kind) => void newSnippet(kind), signMenu, snippetMenu }),
		sign: (view, text, using) =>
			sign(view, { snippets: store.snippets, preferred: preferred(), using, make: firstSignature, text, dateFormat: pdf().signatureDate ? pdf().signatureDateFormat : null }),
		newSnippet,
		addSignCommand: (active) =>
			plugin.addCommand({
				id: 'sign-pdf',
				name: 'Sign the PDF',
				checkCallback: (checking) => {
					const signing = active()
					if (signing && !checking) signing()
					return !!signing
				}
			})
	}
}

/** How long the folder setting must be left alone before its new folder is made Private. */
const settleMs = 5000

/**
 * Keeps the snippets folder Private on sync's server (`sharing.ts`): looked at on every change of sync's
 * state and once the folder setting has settled, so a half-typed folder is never marked.
 */
function keepSnippetsPrivate(plugin: OxidianPlugin): void {
	const pdf = () => plugin.settings.data.pdf
	let settled = pdf().snippetsFolder
	const sharing = new SnippetsSharing({
		connection: () => {
			const engine = plugin.sync?.engine
			const device = plugin.sync?.device?.device
			if (!engine?.connected || !device) return null
			return {
				serverVersion: engine.serverVersion,
				account: accountKey(device),
				pathSettings: () => engine.api.pathSettings(),
				setPathSetting: (kind, target, level) => engine.api.setPathSetting(kind, target, level)
			}
		},
		folder: () => settled,
		records: () => pdf().snippetsSharing,
		remember: (records) => {
			pdf().snippetsSharing = records
			plugin.settings.changed()
		},
		marksChanged: () => void plugin.sync?.sharing?.refresh(),
		log: (message, error) => {
			if (error === undefined) console.info(`[Oxidian] PDF snippets: ${message}`)
			else console.error(`[Oxidian] PDF snippets: ${message}`, error)
		}
	})

	const settle = () => {
		settled = pdf().snippetsFolder
		void sharing.sync()
	}
	const settleLater = debounce(settle, settleMs, true)
	plugin.register(
		plugin.settings.onChange(() => {
			if (pdf().snippetsFolder !== settled) settleLater()
		})
	)
	// (The settings tab closed: the text is final.)
	plugin.register(plugin.settings.onClose(settle))
	// `plugin.sync` is made after PDFs are registered, in the same run of `onload`: followed once that's done.
	plugin.app.workspace.onLayoutReady(() =>
		queueMicrotask(() => {
			plugin.register(plugin.sync.onChange(() => void sharing.sync()))
			void sharing.sync()
		})
	)
}

/** What the signature dialog is opened with (`SignatureDialog.svelte`), its title besides. */
type SignatureAsk = Omit<ComponentProps<typeof SignatureDialog>, 'app' | 'finish'> & { title?: string }

/** Opens the signature dialog; null when it's dismissed. */
function askSignature(app: App, { title = 'Signature', ...props }: SignatureAsk) {
	return askWith(app, title, SignatureDialog, { app, ...props }, 'oxidian-pdf-tool-modal')
}

/**
 * Makes a snippet the person asked for: in the signature dialog, in a new drawing opened to draw it in, from its text,
 * or from a picture.
 * @param name - the name offered (the person changes it as they like)
 */
async function makeSnippet(app: App, kind: NewSnippet, folder: string, name: string): Promise<void> {
	if (kind === 'drawn') {
		await newDrawnSnippet(app, folder, name)
	} else if (kind === 'text') {
		const asked = await askTextSnippet(app)
		if (asked) await newTextSnippet(app, folder, asked.name, asked.text)
	} else {
		const [picture] = kind === 'image' ? await pickSystemFiles('image/*', false) : []
		if (kind === 'image' && !picture) return
		const made = await askSignature(app, {
			title: kind === 'signature' ? 'New signature' : 'New snippet',
			name: kind === 'signature' ? 'Signature' : name,
			start: kind === 'signature' ? 'draw' : kind === 'image' ? 'device' : 'vault',
			picture,
			doneLabel: 'Save'
		})
		if (!made || 'existing' in made) return
		const saved = await saveSnippet(app, folder, made)
		new Notice(`${saved.name} is saved with your snippets.`)
	}
}

/** Runs something the person asked for; a failure is told to them and logged here, the commands' and the palette's boundary. */
async function reported(failed: string, run: () => Promise<void>): Promise<void> {
	try {
		await run()
	} catch (error) {
		console.error(`[Oxidian] PDF snippets: ${failed}`, error)
		new Notice(`Sorry, ${failed}: ${error instanceof Error ? error.message : String(error)}`)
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
