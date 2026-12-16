<!--
	A `pdf` element on the canvas: the region or page its link names, drawn from the PDF (`features/pdf/embed/
	part.ts`) in a `foreignObject` filling the element's box, with the page's annotations over it.

	→ KEY: sharp at any zoom: the part renders at the density the box is shown at (its screen scale × the pixel
	  ratio), again once the zoom or size has been still for a moment; meanwhile the last drawing is stretched.
	→ NOTE: it's a picture: presses reach the canvas (select, move, resize), double-click opens the PDF there.
-->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte'
	import { mountPdfPart, type PdfPart } from '../pdf/embed/part'
	import type { PdfElement } from './model'
	import { linkLabel } from './pdf-element'

	interface Props {
		element: PdfElement
		/** The note holding the drawing, for resolving the link. */
		sourcePath: string
		/** The editor's zoom (1 in pictures): when it settles, the part is drawn at the new density. */
		zoom: number
		/** The element's turn (the drawing's `rotate(...)` about its centre), if any. */
		transform?: string
	}

	let { element, sourcePath, zoom, transform }: Props = $props()

	let holder: HTMLDivElement | undefined = $state()
	let part: PdfPart | null = null
	let timer: number | null = null

	/** Device pixels per CSS pixel of the box as shown: its scale on screen (zoom, turn, picture size) × the pixel ratio. */
	function scale(): number {
		const object = holder?.parentElement as unknown as SVGGraphicsElement | null
		const matrix = object?.getScreenCTM?.()
		const onScreen = matrix ? Math.hypot(matrix.a, matrix.b) : zoom
		return onScreen * (holder?.ownerDocument.defaultView?.devicePixelRatio ?? 1)
	}

	/** Draws again at the density shown, `delay` ms after the last change. */
	function settle(delay: number) {
		if (timer !== null) window.clearTimeout(timer)
		timer = window.setTimeout(() => {
			timer = null
			part?.update(scale())
		}, delay)
	}

	// Made again only when its link (or the note) changes; moves, turns and resizes keep it.
	$effect(() => {
		const link = element.link
		const source = sourcePath
		const el = holder
		if (!el) return
		const made = untrack(() => mountPdfPart(el, link, source, { label: linkLabel(link) }))
		part = made
		untrack(() => settle(0))
		return () => {
			made.destroy()
			if (part === made) part = null
		}
	})

	$effect(() => {
		void zoom
		void element.w
		void element.h
		untrack(() => settle(250))
	})

	onDestroy(() => {
		if (timer !== null) window.clearTimeout(timer)
	})
</script>

<foreignObject x={element.x} y={element.y} width={Math.max(1, element.w)} height={Math.max(1, element.h)} {transform} class="oxidian-drawing-pdf-picture">
	<div class="oxidian-drawing-pdf-part" bind:this={holder}></div>
</foreignObject>
