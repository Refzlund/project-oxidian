import { Notice } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { registerPdfViewExtension, type PdfMenuItem, type PdfViewContext, type PdfViewExtension } from './extensions'
import { snippetsTool } from './snippets-wiring'
import { followPaths } from './view-memory'
import { hiddenClass, layerNames, layerOfMark, layerOfTool, readHidden, toggled, viewLayers, type ViewLayer } from './view-layers'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Show and hide layers
	──────────────────────────────
	The display menu's *Show* toggles (design → The controls), through the extension API: highlights, ink (with
	shapes and text boxes), cleared areas and form fields. Each PDF remembers its hidden layers on this device,
	as its other display choices are (`view-memory.ts`).

	→ KEY: two halves, both needed. The view hides the marks (`ctx.hide`): the editor neither draws nor picks,
	  selects or erases hidden ink, and hidden highlights and cleared areas can't be clicked, so Delete never
	  reaches what can't be seen. What the page layer draws (highlights, cleared areas) and the form fields are
	  left undrawn by a class on the view's element and its CSS (the end of `styles.css`).
*/

/** Where a PDF's hidden layers are kept, before its path (local storage: this vault, this device). */
const prefix = 'oxidian-pdf-layers:'

/** Each open view's PDF, its hidden layers, and the removal of the test hiding their marks (`ctx.hide`). */
const states = new WeakMap<PdfViewContext, { path: string | null; hidden: ViewLayer[]; unhide: (() => void) | null }>()

/** A view's hidden layers now: none before its PDF is shown. */
const hiddenIn = (ctx: PdfViewContext): ViewLayer[] => states.get(ctx)?.hidden ?? []

/** Shows a view's layers as hidden or shown: their marks to the view (`ctx.hide`), and their classes. */
function apply(ctx: PdfViewContext, path: string | null, hidden: ViewLayer[]): void {
	states.get(ctx)?.unhide?.()
	// (A new test each change: the view follows its list of tests as `$state`, not what a test reads.)
	const unhide = hidden.length
		? ctx.hide((mark) => {
				const layer = layerOfMark(mark)
				return !!layer && hidden.includes(layer)
			})
		: null
	states.set(ctx, { path, hidden, unhide })
	for (const layer of viewLayers) ctx.el.toggleClass(hiddenClass(layer), hidden.includes(layer))
}

/** Changes a view's hidden layers, and its PDF remembers them. */
function setHidden(ctx: PdfViewContext, hidden: ViewLayer[]): void {
	const path = states.get(ctx)?.path ?? null
	apply(ctx, path, hidden)
	if (path) ctx.app.saveLocalStorage(prefix + path, hidden.length ? hidden : null)
}

/** The display menu's toggles, one per layer, checked while it's shown. */
const items: PdfMenuItem[] = viewLayers.map((layer) => ({
	id: `show-${layer}`,
	title: `Show ${layerNames[layer]}`,
	section: 'layers',
	checked: (ctx) => !hiddenIn(ctx).includes(layer),
	run: (ctx) => setHidden(ctx, toggled(hiddenIn(ctx), layer))
}))

/**
 * Follows a view: its PDF's hidden layers when it shows one, and a tool picked that draws on a hidden layer.
 * @returns its cleanup: every layer shown again
 */
function mount(ctx: PdfViewContext): () => void {
	const stopPdf = watch(
		() => ctx.pdf?.file.path ?? null,
		(path) => {
			if (path === (states.get(ctx)?.path ?? null)) return
			apply(ctx, path, path ? readHidden(ctx.app.loadLocalStorage(prefix + path)) : [])
		}
	)
	const stopTool = watch(
		() => ctx.session.activeTool,
		(tool) => {
			const layer = layerOfTool(tool, [snippetsTool.id])
			if (!layer || !hiddenIn(ctx).includes(layer)) return
			setHidden(ctx, hiddenIn(ctx).filter((each) => each !== layer))
			const name = layerNames[layer]
			new Notice(`${name[0].toUpperCase()}${name.slice(1)} are shown again, so you see what the tool draws.`)
		}
	)
	return () => {
		stopPdf()
		stopTool()
		apply(ctx, null, [])
		states.delete(ctx)
	}
}

/** The *Show* toggles in every PDF view's display menu. */
const layerToggles: PdfViewExtension = { id: 'pdf-layer-toggles', displayMenu: items, mount }

/** Adds the toggles to the PDF view (register before its view type: `extensions.ts`); hidden layers follow renames. */
export function registerLayerToggles(plugin: OxidianPlugin): void {
	plugin.register(registerPdfViewExtension(layerToggles))
	followPaths(plugin, prefix)
}
