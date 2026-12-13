import { Notice } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { registerPdfViewExtension, type PdfMenuItem, type PdfViewContext, type PdfViewExtension } from './extensions'
import { followPaths } from './view-memory'
import { hiddenClass, layerNames, layerOfMark, layerOfTool, readHidden, toggled, viewLayers, type ViewLayer } from './view-layers'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Show and hide layers
	──────────────────────────────
	The display menu's *Show* toggles (design → The controls), through the extension API: highlights, ink (with
	shapes and text boxes), cleared areas and form fields. Each PDF remembers its hidden layers on this device,
	as its other display choices are (`view-memory.ts`). Not in an embed's editor: it has no display menu to
	show a layer again, and an embed chooses its own layers (Settings → PDFs → Shown in embeds, its own menu).

	→ KEY: two halves, both needed. The view hides the marks (`ctx.hide`): the editor neither draws nor picks,
	  selects or erases hidden ink, and hidden highlights and cleared areas can't be clicked, so Delete never
	  reaches what can't be seen. What the page layer draws (highlights, cleared areas) and the form fields are
	  left undrawn by a class on the view's element and its CSS (the end of `styles.css`).
	→ NOTE: a PDF's choice is saved under its path as it is when saved: a rename while it's open moves the TFile's
	  path in place, and `followPaths` has already moved what was saved before.
*/

/** Where a PDF's hidden layers are kept, before its path (local storage: this vault, this device). */
const prefix = 'oxidian-pdf-layers:'

/** What one view's toggles do; `mount` calls them as the view's PDF and tool change. */
export interface LayerControl {
	/** The layers hidden now: none before a PDF is shown. */
	readonly hidden: readonly ViewLayer[]
	/** The view shows a PDF (by its path), or none: that PDF's hidden layers are read and applied. */
	pdfShown(path: string | null): void
	/** The toggles hide these layers now, and the PDF remembers them. */
	setHidden(hidden: ViewLayer[]): void
	/** A tool was picked: a hidden layer it draws on is shown again, and the person told why. */
	toolPicked(tool: string): void
	/** Every layer shown again (the view closed, or the toggles went). */
	stop(): void
}

/**
 * The toggles of one view.
 * @param moreInk - other tools that put drawing elements on the pages (the snippets' tool)
 */
export function layerControl(ctx: PdfViewContext, moreInk: readonly string[]): LayerControl {
	let path: string | null = null
	let hidden: ViewLayer[] = []
	let unhide: (() => void) | null = null

	/** Shows the layers as hidden or shown: their marks to the view (`ctx.hide`), and their classes. */
	const apply = (now: ViewLayer[]) => {
		unhide?.()
		// (A new test each change: the view follows its list of tests as `$state`, not what a test reads.)
		unhide = now.length
			? ctx.hide((mark) => {
					const layer = layerOfMark(mark)
					return !!layer && now.includes(layer)
				})
			: null
		hidden = now
		for (const layer of viewLayers) ctx.el.toggleClass(hiddenClass(layer), now.includes(layer))
	}

	return {
		get hidden() {
			return hidden
		},
		pdfShown(shown) {
			if (shown === path) return
			path = shown
			apply(shown ? readHidden(ctx.app.loadLocalStorage(prefix + shown)) : [])
		},
		setHidden(now) {
			apply(now)
			// (The path as it is now: a rename while the PDF is open moves it in place.)
			const at = ctx.pdf?.file.path ?? path
			if (at) ctx.app.saveLocalStorage(prefix + at, now.length ? now : null)
		},
		toolPicked(tool) {
			const layer = layerOfTool(tool, moreInk)
			if (!layer || !hidden.includes(layer)) return
			this.setHidden(hidden.filter((each) => each !== layer))
			const name = layerNames[layer]
			new Notice(`${name[0].toUpperCase()}${name.slice(1)} are shown again, so you see what the tool draws.`)
		},
		stop() {
			apply([])
			path = null
		}
	}
}

/** Each open view's toggles (views of an embed have none). */
const controls = new WeakMap<PdfViewContext, LayerControl>()

/**
 * The *Show* toggles in every PDF view's display menu, one per layer, checked while it's shown.
 * @param moreInk - other tools that put drawing elements on the pages (the snippets' tool)
 */
export function layerTogglesExtension(moreInk: readonly string[]): PdfViewExtension {
	const items: PdfMenuItem[] = viewLayers.map((layer) => ({
		id: `show-${layer}`,
		title: `Show ${layerNames[layer]}`,
		section: 'layers',
		checked: (ctx) => !controls.get(ctx)?.hidden.includes(layer),
		run: (ctx) => {
			const control = controls.get(ctx)
			control?.setHidden(toggled(control.hidden, layer))
		}
	}))
	return {
		id: 'pdf-layer-toggles',
		displayMenu: items,
		mount: (ctx) => {
			if (ctx.embed) return
			const control = layerControl(ctx, moreInk)
			controls.set(ctx, control)
			const stopPdf = watch(
				() => ctx.pdf?.file.path ?? null,
				(path) => control.pdfShown(path)
			)
			const stopTool = watch(
				() => ctx.session.activeTool,
				(tool) => control.toolPicked(tool)
			)
			return () => {
				stopPdf()
				stopTool()
				control.stop()
				controls.delete(ctx)
			}
		}
	}
}

/**
 * Adds the toggles to the PDF view (register before its view type: `extensions.ts`); hidden layers follow renames.
 * @param moreInk - other tools that put drawing elements on the pages (the snippets' tool)
 */
export function registerLayerToggles(plugin: OxidianPlugin, moreInk: readonly string[]): void {
	plugin.register(registerPdfViewExtension(layerTogglesExtension(moreInk)))
	followPaths(plugin, prefix)
}
