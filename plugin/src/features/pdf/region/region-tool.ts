import { Menu, Notice, Platform, type TFile } from 'obsidian'
import type { HostTool } from '../../drawings/session.svelte'
import { toUser, visibleBox, type DisplayPoint } from '../core/coords'
import type { PdfTarget, UserRect } from '../core/types'
import { labelOf } from '../own/labels'
import { currentSlot } from '../render/visible'
import type { PdfKeyHandler, PdfViewContext, PdfViewExtension } from '../view/extensions'
import { boxBetween, minDrag } from '../view/host-tools'
import { bareKey } from '../view/keys'
import { pdfLink } from '../view/link-format'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { labelFor, type QuoteSource } from '../view/quote-text'
import { regionOf } from '../view/selection-items'
import { watch } from '../view/watch.svelte'
import { embedKindOf } from '../embed/plan'
import { embedChoice, embedTarget, imageFileName, isCopyEmbedKey, savedImageText } from './copy-text'
import { pictureAt, placedAt, regionFromDrag, type PageRegion, type PlacedPage } from './geometry'
import { saveRegionImage } from './save-image'

/*
	──────────────────────────────
	   The Embed region tool, Copy embed
	──────────────────────────────
	The PDF view's *Embed region* tool (its own toolbar button, as drawings' *Frame*) and *Copy embed* key
	(design → The controls, Keys; Rectangles, pages and page ranges; Quotes → Images), added through the view's
	extension API:
	- **Drag** a rectangle on a page: it stays outlined as "the region just drawn" while the tool is in use
	  (Escape lets go of it), and its menu opens: *Copy embed link* (`![[Paper.pdf#page=3&rect=72,300,410,460]]`,
	  its annotations shown), *Copy embed link without annotations* (`&annotations=none`) and *Save as image*.
	- **Right-click** (or long-press) the region for that menu again; elsewhere on a page, for the page's two
	  embed links. Other tools keep the editor's own menu.
	- **Hover** a picture on the page: it is outlined. **Click** it: its exact box becomes the region, and the
	  same menu opens for it (*Save image*: a PNG attachment, its embed and source copied).

	→ NOTE: the region is not saved (no frame-like annotation): what's kept is the link, and the link alone says
	  what the embed shows, so there is nothing for the companion note to hold.
	- **Ctrl/Cmd+Shift+C**, in any tool: an embed of the region just drawn, else of the text selected, else of
	  the page the view is on. Over selected text the selection pop-up hears the key first and runs its own
	  *Copy region* (`view/highlighter.ts`), which copies the same embed.

	→ KEY: pictures are found where the page layer already read them (`PageLayer.pictures`, the operator list's
	  image placements, `render/pictures.ts`), so nothing is read twice.
	→ KEY: the key is heard through `onKey`, on the view's element. The drawing editor gives the SAME key to its
	  frame-embed copy through the view's Obsidian scope, which Obsidian asks first (it listens on the window, in
	  the capture phase); the PDF view ends that search for this key before the editor's shortcuts are registered
	  (`view/keys.ts` `takeSharedKeys`), so the key reaches the view's element and only this copy runs.
	→ NOTE: the outline is the view's one marquee (`PageLayer.setMarquee`), shared with *Zoom to area*, *Clear
	  area* and *Redact*: only one of these tools is in use at a time, and this tool clears it when another
	  tool is picked.
	→ KEY: both work in an embed edited in place too (`view/pdf-view.ts` `mountPdfEditor`), as every view
	  extension does: what they copy is a link to the PDF itself, so it is the same in a note as in the view.
	  Only the embed's own pages count there (the others are placed out of sight, `hidden`), and the key is
	  heard only while the embed's editor has the focus: its scope is pushed then, and the note around it
	  hears none of its keys (`PdfEditor`'s `#keepToItself`), so the note's own Ctrl/Cmd+Shift+C is untouched
	  everywhere else. Escape with a region outlined lets go of the region first; the next Escape leaves the
	  embed (*Done*).
*/

/** The pages as the view places them now, for the pure geometry (`geometry.ts`); an embed's own pages only. */
function placedPages(pdf: OpenedPdf): PlacedPage[] {
	return pdf.arrangement.slots.flatMap((slot, i) => {
		const matrix = pdf.arrangement.matrices[i]
		const geometry = pdf.geometries[i]
		return matrix && geometry && !slot.hidden ? [{ page: i + 1, slot: slot.page, matrix, visible: visibleBox(geometry) }] : []
	})
}

/** What a source label reads about the open PDF (as `view/quotes.ts` reads it for quotes). */
function sourceOf(ctx: PdfViewContext, file: TFile): QuoteSource {
	return { linkpath: ctx.app.metadataCache.fileToLinktext(file, '', false), template: ctx.plugin.settings.data.pdf.sourceLabel, file: file.name, ...(ctx.pdf?.meta ?? {}), labels: ctx.pdf?.labels ?? null }
}

/** An embed of a vault file, in the vault's link format, named as a link from anywhere names it. */
function fileEmbed(ctx: PdfViewContext, file: TFile): string {
	const link = ctx.app.fileManager.generateMarkdownLink(file, '')
	return link.startsWith('!') ? link : `!${link}`
}

/** One item of the region's menu. */
export interface RegionAction {
	title: string
	/** Obsidian icon id. */
	icon: string
	run(): void
}

/** Shows a menu of actions at a point on the screen (client coordinates). */
export type ShowRegionMenu = (actions: readonly RegionAction[], at: { x: number; y: number }) => void

/** The menu as Obsidian shows it. */
const obsidianMenu: ShowRegionMenu = (actions, at) => {
	const menu = new Menu()
	for (const action of actions) menu.addItem((item) => item.setTitle(action.title).setIcon(action.icon).onClick(() => action.run()))
	menu.showAtPosition(at)
}

/** The *Embed region* tool and *Copy embed* in one PDF view. */
export class RegionTool {
	/** Where the press began (world), while one is down. */
	#from: DisplayPoint | null = null
	/** The region just drawn (or the picture clicked): outlined, and what *Copy embed* copies first. */
	#region: PageRegion | null = null
	/** The picture outlined under the pointer, while not pressing. */
	#hovered: PageRegion | null = null
	/** Each page's picture boxes, once read (a promise while being read). */
	#pictures = new Map<number, UserRect[] | Promise<UserRect[]>>()

	/**
	 * The tool of one view: it draws, outlines and copies over that view's pages (`ctx`).
	 * @param showMenu - how its menu is shown: Obsidian's menu, or a stand-in in tests
	 */
	constructor(
		private ctx: PdfViewContext,
		private showMenu: ShowRegionMenu = obsidianMenu
	) {}

	/**
	 * The tool: a button of its own in the toolbar, as drawings' *Frame* is (not in the pointer group, where it
	 * went unfound).
	 */
	readonly tool: HostTool = {
		id: 'pdf-region',
		icon: 'lucide-frame',
		label: 'Embed region: drag over a page, or click a picture',
		cursor: 'crosshair',
		// (Free in `keys.ts` and the editor's tools: `keys.test.ts` checks it. S, as in *snip*.)
		key: 's',
		down: (p) => {
			this.#from = p
			this.#hovered = null
			this.#dropTextSelection()
		},
		move: (p) => {
			if (this.#from) this.#outline(boxBetween(this.#from, p))
		},
		up: (p, e) => {
			const from = this.#from
			this.#from = null
			if (!from) return
			const zoom = this.ctx.session.camera.zoom
			const drag = boxBetween(from, p)
			if (drag.w * zoom < minDrag && drag.h * zoom < minDrag) void this.#clicked(p, e)
			else this.#dragged(from, p, e)
		},
		cancel: () => {
			this.#from = null
			this.#show()
		}
	}

	/** Forgets the region and the pictures read (another PDF is shown), and takes the outline away. */
	reset(): void {
		this.#pictures.clear()
		this.leave()
	}

	/**
	 * Escape: lets go of the region just drawn (the tool stays in use).
	 * @returns whether there was one, so Escape went no further (the editor would pick *Select*, or leave an embed)
	 */
	clear(): boolean {
		if (!this.#region) return false
		this.#region = null
		this.#show()
		return true
	}

	/** Another tool was picked: the region just drawn is let go. */
	leave(): void {
		const had = this.#region || this.#hovered || this.#from
		this.#region = this.#hovered = this.#from = null
		if (had) this.ctx.pdf?.layer.setMarquee(null)
	}

	/**
	 * The pointer moved over the pages (no press): outlines the picture under it while the tool is in use.
	 * @returns whether it is over a picture (the cursor becomes a pointer)
	 */
	hover(world: DisplayPoint): boolean {
		if (this.ctx.session.activeTool !== this.tool.id || this.#from) return false
		const found = this.#pictureAt(world, false)
		const changed = found?.page !== this.#hovered?.page || found?.rect.join() !== this.#hovered?.rect.join()
		this.#hovered = found
		if (changed) this.#show()
		return !!found
	}

	/** *Copy embed* (Ctrl/Cmd+Shift+C): the region just drawn, else the text selected, else the page in view. */
	copyEmbed(): boolean {
		const file = this.ctx.file
		const pdf = this.ctx.pdf
		if (!file || !pdf) return false
		const part = this.ctx.selection()?.parts[0]
		const selectedRect = part ? regionOf(part.quads) : null
		const selected = part && selectedRect ? { page: part.page, rect: selectedRect } : null
		// (An embed's own pages only: the others are placed out of sight.)
		const shown = pdf.arrangement.slots.flatMap((slot, i) => (slot.hidden ? [] : [{ box: slot.page, page: i + 1 }]))
		const index = currentSlot(
			shown.map((s) => s.box),
			this.ctx.session.camera,
			{ width: this.ctx.el.clientWidth, height: this.ctx.el.clientHeight }
		)
		const choice = embedChoice(this.#region, selected, shown[index]?.page ?? null)
		if (!choice) return false
		this.ctx.copy(this.#embed(file, choice.target), choice.what)
		return true
	}

	/**
	 * An embed of a place in the open PDF, in the vault's link format.
	 * @param withAnnotations - say whether its annotations show (`copy-text.ts` `embedTarget`); left out, the
	 *   link leaves that to the `embedLayers` setting, as *Copy embed* (Ctrl/Cmd+Shift+C) does
	 */
	#embed(file: TFile, target: PdfTarget, withAnnotations?: boolean): string {
		const setting = this.ctx.plugin.settings.data.pdf.embedLayers[embedKindOf(target)]
		const place = withAnnotations === undefined ? target : embedTarget(target, withAnnotations, setting)
		return pdfLink(this.ctx.app, file, place, undefined, true)
	}

	/**
	 * *Copy embed link* and *Copy embed link without annotations* for a place in the open PDF.
	 * @param what - what the notice calls it (`Region of page 3`, `Page 3`)
	 */
	#linkActions(file: TFile, target: PdfTarget, what: string): RegionAction[] {
		return [
			{ title: 'Copy embed link', icon: 'lucide-link', run: () => this.ctx.copy(this.#embed(file, target, true), `${what}: embed link copied`) },
			{ title: 'Copy embed link without annotations', icon: 'lucide-eye-off', run: () => this.ctx.copy(this.#embed(file, target, false), `${what}: embed link without annotations copied`) }
		]
	}

	/** A drag ended: its region stays outlined and its menu opens where the pointer let go. */
	#dragged(from: DisplayPoint, to: DisplayPoint, e: PointerEvent): void {
		const pdf = this.ctx.pdf
		const region = pdf ? regionFromDrag(placedPages(pdf), from, to) : null
		this.#region = region
		this.#show()
		if (!this.ctx.file) return
		if (!region) {
			new Notice('Drag over a page to embed a part of it.')
			return
		}
		this.#regionMenu(region, e, false)
	}

	/** A click: on a picture, its box becomes the region and its menu opens; elsewhere, the region is let go. */
	async #clicked(world: DisplayPoint, e: PointerEvent): Promise<void> {
		const picture = await this.#pictureAt(world, true)
		this.#region = picture
		this.#show()
		if (picture) this.#regionMenu(picture, e, true)
	}

	/**
	 * The region's menu: its two embed links, then *Save as image*.
	 * @param picture - the region is a picture's box (the save item says *Save image*)
	 */
	#regionMenu(region: PageRegion, at: Pick<MouseEvent, 'clientX' | 'clientY'>, picture: boolean): void {
		const file = this.ctx.file
		if (!file) return
		const what = `${picture ? 'Picture' : 'Region'} of page ${labelOf(this.ctx.pdf?.labels, region.page)}`
		const save: RegionAction = {
			title: picture ? 'Save image (as a PNG attachment)' : 'Save as image (a PNG attachment)',
			icon: 'lucide-image-down',
			run: () => void this.#saveImage(file, region)
		}
		this.showMenu([...this.#linkActions(file, region, what), save], { x: at.clientX, y: at.clientY })
	}

	/**
	 * A right-click (or long-press) over the pages while the tool is in use: on the region just drawn, its menu;
	 * elsewhere on a page, that page's embed links.
	 * @returns whether it was taken (the editor's own menu doesn't open then)
	 */
	contextMenu(e: Pick<MouseEvent, 'clientX' | 'clientY'>, world: DisplayPoint): boolean {
		const pdf = this.ctx.pdf
		const file = this.ctx.file
		if (this.ctx.session.activeTool !== this.tool.id || !pdf || !file) return false
		const region = this.#region
		const box = region && this.ctx.worldBox(region.page, region.rect)
		if (region && box && world.x >= box.x && world.x <= box.x + box.w && world.y >= box.y && world.y <= box.y + box.h) {
			this.#regionMenu(region, e, false)
			return true
		}
		const on = placedAt(placedPages(pdf), world)
		if (!on) return false
		this.showMenu(this.#linkActions(file, { page: on.page }, `Page ${labelOf(pdf.labels, on.page)}`), { x: e.clientX, y: e.clientY })
		return true
	}

	/** *Save image* (*Save as image*): the picture or region as a PNG attachment; its embed and the source line are copied. */
	async #saveImage(file: TFile, picture: PageRegion): Promise<void> {
		const pdf = this.ctx.pdf
		if (!pdf) return
		const name = imageFileName(file.basename, labelOf(pdf.labels, picture.page))
		let saved: TFile
		try {
			saved = await saveRegionImage(this.ctx.app, pdf.doc, file, picture.page, picture.rect, name)
		} catch (error) {
			console.error('[Oxidian] PDFs: a region could not be saved as an image', error)
			new Notice('Couldn’t save the image. The console has the details.')
			return
		}
		const source = pdfLink(this.ctx.app, file, picture, labelFor(sourceOf(this.ctx, file), picture.page))
		this.ctx.copy(savedImageText(fileEmbed(this.ctx, saved), source), `Saved ${saved.name}; its embed and source were copied`)
	}

	/**
	 * The picture under a world point, from the page's pictures once read.
	 * @param wait - wait for them to be read; otherwise null while they are (they are asked for, for next time)
	 */
	#pictureAt(world: DisplayPoint, wait: true): Promise<PageRegion | null>
	#pictureAt(world: DisplayPoint, wait: false): PageRegion | null
	#pictureAt(world: DisplayPoint, wait: boolean): PageRegion | null | Promise<PageRegion | null> {
		const pdf = this.ctx.pdf
		const on = pdf ? placedAt(placedPages(pdf), world) : null
		if (!pdf || !on) return wait ? Promise.resolve(null) : null
		const point = toUser(on.matrix, { x: world.x - on.slot.x, y: world.y - on.slot.y })
		const find = (pictures: readonly UserRect[]): PageRegion | null => {
			const rect = pictureAt(pictures, point, on.visible)
			return rect && { page: on.page, rect }
		}
		const known = this.#pictures.get(on.page) ?? this.#read(pdf, on.page)
		if (Array.isArray(known)) return wait ? Promise.resolve(find(known)) : find(known)
		return wait ? known.then(find) : null
	}

	/** Reads a page's pictures once; a page that can't be read has none (reported once). */
	#read(pdf: OpenedPdf, page: number): Promise<UserRect[]> {
		const reading = pdf.layer.pictures(page).then(
			(pictures) => pictures,
			(error: unknown) => {
				console.error(`[Oxidian] PDFs: the pictures on page ${page} could not be read`, error)
				return []
			}
		)
		this.#pictures.set(page, reading)
		void reading.then((pictures) => {
			// (Only when still this PDF's: a PDF shown since starts afresh.)
			if (this.#pictures.get(page) === reading) this.#pictures.set(page, pictures)
		})
		return reading
	}

	/**
	 * A press of this tool lets go of text selected before it was picked, as a press beside text does in any
	 * reader: the selection pop-up (which hears Ctrl/Cmd+Shift+C first) then closes, so the key copies the region
	 * about to be drawn, not that text.
	 */
	#dropTextSelection(): void {
		const selection = this.ctx.el.ownerDocument.getSelection()
		if (selection && !selection.isCollapsed && selection.anchorNode && this.ctx.el.contains(selection.anchorNode)) selection.removeAllRanges()
	}

	/** Outlines what the tool shows now: the picture hovered, else the region just drawn. */
	#show(): void {
		const shown = this.#hovered ?? this.#region
		this.#outline(shown && this.ctx.worldBox(shown.page, shown.rect))
	}

	/** Shows a world box as the view's marquee; null takes it away. */
	#outline(box: { x: number; y: number; w: number; h: number } | null): void {
		this.ctx.pdf?.layer.setMarquee(box)
	}
}

/**
 * What the tool hears before the editor (`PdfViewContext.onKey`): Ctrl/Cmd+Shift+C copies an embed (in any
 * tool), Escape lets go of the region just drawn. Keys it doesn't take go on to the editor.
 * @param mac - Cmd is the modifier on macOS (`Platform.isMacOS`)
 */
export function regionKeys(region: Pick<RegionTool, 'copyEmbed' | 'clear'>, mac: boolean): PdfKeyHandler {
	return (e, down) => {
		if (!down) return false
		if (isCopyEmbedKey(e, mac)) return region.copyEmbed()
		return bareKey(e, 'escape') && region.clear()
	}
}

/** Each view's tool, made with its toolbar and found again when the view mounts its extensions. */
const tools = new WeakMap<PdfViewContext, RegionTool>()

/** The view's tool, made the first time it's asked for. */
function toolOf(ctx: PdfViewContext): RegionTool {
	let tool = tools.get(ctx)
	if (!tool) {
		tool = new RegionTool(ctx)
		tools.set(ctx, tool)
	}
	return tool
}

/** The *Embed region* tool and *Copy embed*, as a view extension (registered in `features/pdf/index.ts`). */
export const regionExtension: PdfViewExtension = {
	id: 'pdf-region',
	hostTools: (ctx) => [toolOf(ctx).tool],
	mount: (ctx) => {
		const region = toolOf(ctx)
		const stopTool = watch(
			() => ctx.session.activeTool,
			(tool) => {
				if (tool !== region.tool.id) region.leave()
			}
		)
		const stopPdf = watch(
			() => ctx.pdf,
			() => region.reset()
		)
		const stopKey = ctx.onKey(regionKeys(region, Platform.isMacOS))
		const stopPointer = ctx.onPagePointer({ hover: (_e, world) => region.hover(world) })
		// (Captured, before the editor's own menu hears it; only while this tool is in use, `contextMenu`.)
		const onMenu = (e: MouseEvent) => {
			const world = ctx.worldAt(e.clientX, e.clientY)
			if (!world || !region.contextMenu(e, world)) return
			e.preventDefault()
			e.stopPropagation()
		}
		ctx.el.addEventListener('contextmenu', onMenu, { capture: true })
		return () => {
			stopTool()
			stopPdf()
			stopKey()
			stopPointer()
			ctx.el.removeEventListener('contextmenu', onMenu, { capture: true })
			region.leave()
		}
	}
}
