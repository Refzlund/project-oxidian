<!--
	A `piece` element on the canvas: a part of the host's page put somewhere else, drawn by the host (`piece-element.ts`
	`HostPieces`) into two `foreignObject`s filling its box: its paper and ink, blended with what's under them, and its
	pictures over that.

	→ KEY: the blend, the opacity and the turn are on the group itself, and nothing around it may isolate it (an
	  opacity, a clip, a filter), or it would blend with nothing.
	→ KEY: sharp at any zoom: the host is told the size it's shown at once the zoom or size has been still for a moment;
	  meanwhile the last drawing is stretched.
-->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte'
	import type { PieceElement } from './model'
	import type { HostPieces, PieceDrawing } from './piece-element'

	interface Props {
		element: PieceElement
		/** The host's; without it (a drawing given one by hand) only its place shows. */
		pieces: HostPieces | undefined
		/** The editor's zoom: when it settles, the piece is drawn at the new size. */
		zoom: number
		/** The element's turn (the drawing's `rotate(...)` about its centre), if any. */
		transform?: string
	}

	let { element, pieces, zoom, transform }: Props = $props()

	let paper: HTMLDivElement | undefined = $state()
	let over: HTMLDivElement | undefined = $state()
	let drawing: PieceDrawing | null = null
	let timer: number | null = null

	const box = $derived({ width: Math.max(1, element.w), height: Math.max(1, element.h) })
	/**
	 * Where it is, as a transform rather than `x` and `y` of the `foreignObject`: the browser rounds those to whole
	 * units before the zoom, and a part would sit beside its original by up to half a point.
	 */
	const at = $derived(`translate(${element.x} ${element.y})`)
	const blend = $derived(pieces?.blend(element) ?? 'normal')
	/** What it shows, as text: another drawing is asked for only when this changes, not as it moves. */
	const source = $derived(JSON.stringify([element.from, element.paper, element.gaps ?? null]))

	/** Tells the host the size shown, `delay` ms after the last change. */
	function settle(delay: number) {
		if (timer !== null) window.clearTimeout(timer)
		timer = window.setTimeout(() => {
			timer = null
			drawing?.update(element, zoom * (paper?.ownerDocument.defaultView?.devicePixelRatio ?? 1))
		}, delay)
	}

	$effect(() => {
		void source
		if (!paper || !over || !pieces) return
		const holders = { paper, over }
		const made = untrack(() => pieces.draw(holders, element))
		drawing = made
		untrack(() => settle(0))
		return () => {
			made.destroy()
			if (drawing === made) drawing = null
		}
	})

	$effect(() => {
		void zoom
		const el = element
		untrack(() => {
			drawing?.fit(el)
			settle(250)
		})
	})

	onDestroy(() => {
		if (timer !== null) window.clearTimeout(timer)
	})
</script>

<g {transform} opacity={element.opacity ?? 1} style:mix-blend-mode={blend} data-blend={blend} class="oxidian-drawing-piece">
	<g transform={at}>
		<foreignObject {...box}><div class="oxidian-drawing-piece-paper" bind:this={paper}></div></foreignObject>
	</g>
</g>
<g {transform} opacity={element.opacity ?? 1}>
	<g transform={at}>
		<foreignObject {...box}><div class="oxidian-drawing-piece-over" bind:this={over}></div></foreignObject>
		{#if !pieces}<rect {...box} class="oxidian-drawing-piece-missing" />{/if}
	</g>
</g>
