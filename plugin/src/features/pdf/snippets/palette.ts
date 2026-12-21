import type { App } from 'obsidian'
import { mount, unmount } from 'svelte'
import type { DrawingElement } from '../../drawings/model'
import type { Snippet } from './model'
import { pictureHost } from './picture'
import { dropSnippet, type Point } from './place'
import SnippetPalette from './SnippetPalette.svelte'
import type { NewSnippet } from './register'
import type { SnippetStore } from './store.svelte'
import { resolveSnippetText, type SnippetTextContext } from './text'

/*
	The snippets palette in a PDF view (`SnippetPalette.svelte`), and what it asks of the view. The view
	mounts it into the element above its tools; this file turns a tap or a drop into placed elements.
*/

/** What the palette needs from the PDF view it's in. */
export interface PaletteView {
	/** The world point under a pointer, or null when it isn't over the editor (nothing is placed then). */
	worldAt(clientX: number, clientY: number): Point | null
	/** The world point in the middle of the view: where a tapped snippet goes. */
	centre(): Point
	/** Adds placed elements to the page under them (as `SignView.place`). */
	place(elements: DrawingElement[]): void
	/** For texts' variables: now, and the PDF's companion note's properties (`snippetTextContext`). */
	text(): SnippetTextContext
	/** Starts *Sign* in this view (`SnippetsApi.sign`), with the default signature or the one given. */
	sign(using?: Snippet): void
}

/** What the palette shows and does besides the view. */
export interface PaletteOptions {
	app: App
	store: SnippetStore
	view: PaletteView
	/** *New snippet* (`SnippetsApi.newSnippet`). */
	onNew: (kind: NewSnippet) => void
	/** Shows *Sign*'s menu (which signature, the date); `signWith` signs with the one picked. */
	signMenu: (at: MouseEvent, signWith: (snippet: Snippet) => void) => void
	/** Shows a snippet's own menu. */
	snippetMenu: (at: MouseEvent, snippet: Snippet) => void
}

/**
 * Shows the palette in `target`.
 * @returns a function that removes it
 */
export function mountSnippetPalette(target: HTMLElement, options: PaletteOptions): () => void {
	const { app, store, view } = options
	const component = mount(SnippetPalette, {
		target,
		props: {
			// (A getter, so the palette follows the store.)
			get snippets() {
				return store.snippets
			},
			host: (snippet: Snippet) => pictureHost(app, snippet),
			onplace: (snippet: Snippet, at: { clientX: number; clientY: number } | null) => placeInView(view, snippet, at),
			onsign: () => view.sign(),
			onsignmenu: (at: MouseEvent) => options.signMenu(at, (snippet) => view.sign(snippet)),
			onmenu: options.snippetMenu,
			onnew: options.onNew
		}
	})
	return () => void unmount(component)
}

/** Places a snippet where it was dropped, or in the middle of the view for a tap. */
function placeInView(view: PaletteView, snippet: Snippet, at: { clientX: number; clientY: number } | null): void {
	const point = at ? view.worldAt(at.clientX, at.clientY) : view.centre()
	if (!point) return
	const context = view.text()
	view.place(dropSnippet(snippet, point, (text) => resolveSnippetText(text, context)))
}
