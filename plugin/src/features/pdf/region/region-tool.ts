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
import { RectHandles } from '../view/rect-handles'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { labelFor, type QuoteSource } from '../view/quote-text'
import { regionOf } from '../view/selection-items'
import { watch } from '../view/watch.svelte'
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
	  (Escape lets go of it), and its menu opens: *Copy embed link* (`![[Paper.pdf#page=3&rect=72,300,410,460&annotations=highlights,ink,…]]`,
	  every layer named, so it shows them whatever the reader's embed setting), *Copy embed link without
	  annotations* (`&annotations=none`) and *Save as image*.
	- **Adjust** it before copying: knobs on its corners and sides resize it, and dragging inside it moves it
	  (`view/rect-handles.ts`), on its page; let go, its menu opens again for the region as it is now.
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

/**
 * Shows a menu of actions at a point on the screen (client coordinates).
 * @param doc - the document the view is in: a pop-out window's own, so the menu opens where the view is
 */
export type ShowRegionMenu = (actions: readonly RegionAction[], at: { x: number; y: number }, doc: Document) => void

/** The menu as Obsidian shows it. */
const obsidianMenu: ShowRegionMenu = (actions, at, doc) => {
	const menu = new Menu()
	for (const action of actions) menu.addItem((item) => item.setTitle(action.title).setIcon(action.icon).onClick(() => action.run()))
	// (Without the document Obsidian picks `activeDocument`: from a pop-out, the menu could open, unseen, in the main window.)
	menu.showAtPosition(at, doc)
}

/** How long a touch or pen tap's menu waits for the tap's click before opening anyway (ms): a moved touch sends none. */
const tapClickWait = 400

/** The window calls `afterGesture` needs. */
type GestureWindow = Pick<Window, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>

/**
 * Runs `open` once the gesture that ended with `e` (a pointerup) is over. A mouse's click is dispatched in the
 * same task as its pointerup, before a menu opened now listens for clicks; a touch or pen tap's click comes
 * later, as an event of its own, and Obsidian's menu (listening for a click outside it by then) would close at
 * once. So for those it opens as that click is dispatched (the menu starts listening only after it), or after
 * `wait` when none comes.
 * @param win - the window the gesture was in; null opens at once
 * @param wait - how long to wait for the tap's click (ms)
 */
export function afterGesture(e: Partial<Pick<PointerEvent, 'pointerType'>>, win: GestureWindow | null, open: () => void, wait = tapClickWait): void {
	if (!win || !e.pointerType || e.pointerType === 'mouse') return void open()
	const done = () => {
		win.removeEventListener('click', done, true)
		win.clearTimeout(timer)
		open()
	}
	const timer = win.setTimeout(done, wait)
	win.addEventListener('click', done, true)
}

/** How long a click waits for a page's pictures before it gives up on that read (ms); the next click reads again. */
const pictureReadWait = 4000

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
	/** Pages whose last read of pictures failed: hovering doesn't read them again (a click does), nor reports twice. */
	#failed = new Set<number>()
	/**
	 * Counts presses (and what else makes a pending click stale: Escape, another tool, a right-click, another
	 * PDF), so a click still waiting for its page's pictures, or a menu waiting for a tap's click, gives up.
	 */
	#press = 0

	/**
	 * The tool of one view: it draws, outlines and copies over that view's pages (`ctx`).
	 * @param showMenu - how its menu is shown: Obsidian's menu, or a stand-in in tests
	 * @param readWait - how long a click waits for a page's pictures (ms)
	 */
	constructor(
		private ctx: PdfViewContext,
		private showMenu: ShowRegionMenu = obsidianMenu,
		private readWait = pictureReadWait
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
			this.#press++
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

	/** The region's knobs and inside (see the file's notes), while one is shown; made when the view mounts the tool. */
	#handles: RectHandles | null = null

	/**
	 * Shows handles on the region just drawn while the tool is in use, to resize and move it before it's copied.
	 * @returns what takes them away
	 */
	listenHandles(): () => void {
		const handles = new RectHandles({
			el: this.ctx.el,
			// (The tool in use is followed; the region itself is told of in `#show`.)
			target: () => (this.ctx.session.activeTool === this.tool.id ? this.#region : null),
			camera: () => this.ctx.session.camera,
			pagesPlaced: () => this.ctx.pagesPlaced,
			page: (page) => {
				const arrangement = this.ctx.pdf?.arrangement
				const slot = arrangement?.slots[page - 1]?.page
				const matrix = arrangement?.matrices[page - 1]
				return slot && matrix ? { slot, matrix } : null
			},
			worldAt: (x, y) => this.ctx.worldAt(x, y),
			pan: (dx, dy) => {
				const { x, y, zoom } = this.ctx.session.camera
				this.ctx.session.setCamera?.({ x: x + dx, y: y + dy, zoom })
			},
			// (Let go or called off: the region as it is now, which `moved` has already set when it moved.)
			preview: (target, rect) => (rect ? this.#outline(this.ctx.worldBox(target.page, rect)) : this.#show()),
			moved: (target, rect, e) => {
				this.#press++
				this.#region = { page: target.page, rect }
				this.#show()
				if (this.ctx.file) this.#menuAfter(e, this.#regionActions(this.ctx.file, this.#region, false))
			}
		})
		this.#handles = handles
		const stop = handles.listen()
		// A press on the region's inside, with the tool in use, moves it (`RectHandles.pressInside`); the tool's own
		// drag, which would draw a new region, starts only outside it.
		const pressed = (e: PointerEvent) => {
			const region = this.#region
			const onCanvas = (e.target as Element | null)?.closest?.('.oxidian-drawing-canvas, .oxidian-drawing-background')
			const world = this.ctx.worldAt(e.clientX, e.clientY)
			const box = region && world && onCanvas && this.ctx.session.activeTool === this.tool.id ? this.ctx.worldBox(region.page, region.rect) : null
			if (!box || !world || world.x < box.x || world.x > box.x + box.w || world.y < box.y || world.y > box.y + box.h) return
			if (!handles.pressInside(e)) return
			// (A click still waiting for its page's pictures gives up.)
			this.#press++
			e.stopPropagation()
		}
		this.ctx.el.addEventListener('pointerdown', pressed, { capture: true })
		return () => {
			this.ctx.el.removeEventListener('pointerdown', pressed, { capture: true })
			stop()
			if (this.#handles === handles) this.#handles = null
		}
	}

	/** Forgets the region and the pictures read (another PDF is shown), and takes the outline away. */
	reset(): void {
		this.#pictures.clear()
		this.#failed.clear()
		this.leave()
	}

	/**
	 * Escape: lets go of the region just drawn (the tool stays in use).
	 * @returns whether there was one, so Escape went no further (the editor would pick *Select*, or leave an embed)
	 */
	clear(): boolean {
		this.#press++
		if (!this.#region) return false
		this.#region = null
		this.#show()
		return true
	}

	/** Another tool was picked: the region just drawn is let go. */
	leave(): void {
		this.#press++
		const had = this.#region || this.#hovered || this.#from
		this.#region = this.#hovered = this.#from = null
		if (had) this.ctx.pdf?.layer.setMarquee(null)
		this.#handles?.redraw()
	}

	/**
	 * The pointer moved over the pages (no press): outlines the picture under it while the tool is in use.
	 * @returns whether it is over a picture (the cursor becomes a pointer)
	 */
	hover(world: DisplayPoint): boolean {
		if (this.ctx.session.activeTool !== this.tool.id || this.#from) return false
		// (Over the region just drawn the pointer is on its inside, which moves it: no other picture in it is offered.)
		const region = this.#region
		const box = region && this.ctx.worldBox(region.page, region.rect)
		const inRegion = !!box && world.x >= box.x && world.x <= box.x + box.w && world.y >= box.y && world.y <= box.y + box.h
		const under = this.#pictureAt(world, false)
		const found = inRegion && under?.rect.join() !== region?.rect.join() ? null : under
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
	 * @param withAnnotations - pin whether its annotations show (`copy-text.ts` `embedTarget`); left out, the
	 *   link leaves that to the `embedLayers` setting, as *Copy embed* (Ctrl/Cmd+Shift+C) does
	 */
	#embed(file: TFile, target: PdfTarget, withAnnotations?: boolean): string {
		const place = withAnnotations === undefined ? target : embedTarget(target, withAnnotations)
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
		this.#menuAfter(e, this.#regionActions(this.ctx.file, region, false))
	}

	/** A click: on a picture, its box becomes the region and its menu opens; elsewhere, the region is let go. */
	async #clicked(world: DisplayPoint, e: PointerEvent): Promise<void> {
		const press = this.#press
		const picture = await this.#pictureAt(world, true)
		// (Pressed again, Escape or another tool since: the newer region stays, and no menu opens over it.)
		if (press !== this.#press) return
		this.#region = picture
		this.#show()
		if (picture && this.ctx.file) this.#menuAfter(e, this.#regionActions(this.ctx.file, picture, true))
	}

	/**
	 * The region's menu: its two embed links, then *Save as image*.
	 * @param picture - the region is a picture's box (the save item says *Save image*)
	 */
	#regionActions(file: TFile, region: PageRegion, picture: boolean): RegionAction[] {
		const what = `${picture ? 'Picture' : 'Region'} of page ${labelOf(this.ctx.pdf?.labels, region.page)}`
		const save: RegionAction = {
			title: picture ? 'Save image (as a PNG attachment)' : 'Save as image (a PNG attachment)',
			icon: 'lucide-image-down',
			run: () => void this.#saveImage(file, region)
		}
		return [...this.#linkActions(file, region, what), save]
	}

	/** Shows a menu where a pointer let go, in the view's own window: at once, or after a tap's click (`afterGesture`). */
	#menuAfter(e: Pick<PointerEvent, 'clientX' | 'clientY'> & Partial<Pick<PointerEvent, 'pointerType'>>, actions: readonly RegionAction[]): void {
		const press = this.#press
		const doc = this.ctx.el.ownerDocument
		afterGesture(e, doc.defaultView, () => {
			// (A press, Escape or another tool while it waited: not opened over what came since.)
			if (press === this.#press) this.#menuAt(e, actions)
		})
	}

	/** Shows a menu at a pointer's place, in the view's own document. */
	#menuAt(e: Pick<MouseEvent, 'clientX' | 'clientY'>, actions: readonly RegionAction[]): void {
		this.showMenu(actions, { x: e.clientX, y: e.clientY }, this.ctx.el.ownerDocument)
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
		// (A click still waiting for its page's pictures doesn't open its menu over this one.)
		this.#press++
		const region = this.#region
		const box = region && this.ctx.worldBox(region.page, region.rect)
		if (region && box && world.x >= box.x && world.x <= box.x + box.w && world.y >= box.y && world.y <= box.y + box.h) {
			this.#menuAt(e, this.#regionActions(file, region, false))
			return true
		}
		const on = placedAt(placedPages(pdf), world)
		if (!on) return false
		this.#menuAt(e, this.#linkActions(file, { page: on.page }, `Page ${labelOf(pdf.labels, on.page)}`))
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
		// (Hovering doesn't read again a page whose read failed, or it would on every move; a click does.)
		const known = this.#pictures.get(on.page) ?? (wait || !this.#failed.has(on.page) ? this.#read(pdf, on.page) : [])
		if (Array.isArray(known)) return wait ? Promise.resolve(find(known)) : find(known)
		return wait ? known.then(find) : null
	}

	/**
	 * Reads a page's pictures, kept once read. A read that fails, or takes longer than `readWait`, gives none for
	 * now and is forgotten, so the next click reads again: a page proxy cleaned up while being read, say, must
	 * not leave every later click on that page waiting, or finding nothing, until the PDF is opened again.
	 */
	#read(pdf: OpenedPdf, page: number): Promise<UserRect[]> {
		let timer: ReturnType<typeof setTimeout> | undefined
		const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), this.readWait)))
		// (Only while still this read's entry: a PDF shown since, or a read started since, is left alone.)
		const forget = () => {
			if (this.#pictures.get(page) === reading) this.#pictures.delete(page)
		}
		const reading: Promise<UserRect[]> = Promise.race([pdf.layer.pictures(page), late]).then(
			(pictures) => {
				clearTimeout(timer)
				if (pictures === 'late') {
					console.warn(`[Oxidian] PDFs: the pictures on page ${page} took over ${this.readWait} ms to read; reading them again next time`)
					forget()
					return []
				}
				this.#failed.delete(page)
				if (this.#pictures.get(page) === reading) this.#pictures.set(page, pictures)
				return pictures
			},
			(error: unknown) => {
				clearTimeout(timer)
				if (!this.#failed.has(page)) console.error(`[Oxidian] PDFs: the pictures on page ${page} could not be read`, error)
				this.#failed.add(page)
				forget()
				return []
			}
		)
		this.#pictures.set(page, reading)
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

	/** Outlines what the tool shows now: the picture hovered, else the region just drawn (with its handles). */
	#show(): void {
		const shown = this.#hovered ?? this.#region
		this.#outline(shown && this.ctx.worldBox(shown.page, shown.rect))
		this.#handles?.redraw()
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
		const stopHandles = region.listenHandles()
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
			stopHandles()
			ctx.el.removeEventListener('contextmenu', onMenu, { capture: true })
			region.leave()
		}
	}
}
