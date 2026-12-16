<script lang="ts">
	/*
		An embed element on the canvas (`embed.ts`): a title bar naming what it shows (with a button that
		opens it), the note, block, sheet or website itself, scrolling inside the box, and its caption.

		→ KEY: while `live` (the select tool, or a drawing that's only shown), the CONTENT is the person's:
		  the wheel scrolls it where it can scroll (the view moves otherwise), presses play, tick and select
		  text, keys typed in it stay in it, and a press in it also selects the embed. The title bar, the
		  caption and the edges stay the canvas's, so the embed is moved by them. Not live (drawing tools),
		  a clear cover lies over the content and every press is the canvas's.
		→ GOTCHA: a website's frame swallows its own presses and wheel before any of this sees them, so
		  clicking a video plays it without selecting the embed: its title bar (or, hidden, the grip that
		  shows on hover) is how it's picked up.
	*/
	import { Keymap, type PaneType } from 'obsidian'
	import { untrack } from 'svelte'
	import type { EmbedElement } from './model'
	import { embedTitle, isSafeVaultLink, isWebSrc, zoomOf } from './embed'
	import { webEmbed } from './web-embed'

	interface Props {
		element: EmbedElement
		/** Its content takes presses, the wheel and keys (see the KEY note). */
		live: boolean
		/** Its turn about its centre (an SVG transform), as the canvas gives every shape. */
		transform: string | undefined
		/** Draws a vault embed into an element; returns its cleanup. Missing where vault embeds can't be drawn. */
		renderEmbed?: (el: HTMLElement, link: string) => () => void
		/** Opens what it shows (the note, or the site in the browser). */
		open: (src: string, newTab: PaneType | boolean) => void
		/** A press in its content: selects the embed (added to the selection with Shift). */
		select: (additive: boolean) => void
		/** Escape in its content: the keyboard goes back to the drawing. */
		release: () => void
	}

	let { element, live, transform, renderEmbed, open, select, release }: Props = $props()

	const src = $derived(element.src.trim())
	const web = $derived(isWebSrc(src) ? webEmbed(src) : null)
	const title = $derived(embedTitle(src, web?.provider))
	const zoom = $derived(zoomOf(element))
	const caption = $derived(element.caption?.trim() ?? '')
	const header = $derived(element.header !== false)

	/** Draws the vault embed, again only when its link changes (not on every move of the box). */
	function vaultEmbed(link: string) {
		return (el: HTMLElement) => untrack(() => renderEmbed?.(el, link))
	}

	/** Keeps an event in the content from the canvas (it would move, zoom, delete or copy the drawing). */
	const keep = (e: Event) => e.stopPropagation()

	/** A press in the content: the content's (selecting the embed too). The middle button still pans the view. */
	function onBodyPointerDown(e: PointerEvent) {
		if (e.button === 1) return
		select(e.shiftKey)
		e.stopPropagation()
	}

	/** The wheel scrolls the content where it can go that way; past its end, or with Ctrl/Cmd, it's the view's. */
	function onBodyWheel(e: WheelEvent) {
		if (e.ctrlKey || e.metaKey) return
		if (scrollsToward(e.target as Element, e.currentTarget as Element, e.deltaX, e.deltaY)) e.stopPropagation()
	}

	/** Keys typed in the content are its own; Escape gives the keyboard back to the drawing. */
	function onBodyKey(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Escape' && e.type === 'keydown') release()
	}

	/** A right-click the content answers itself (a sheet's cell menu) is its own; any other opens the canvas's menu. */
	function onBodyMenu(e: MouseEvent) {
		if (e.defaultPrevented) e.stopPropagation()
	}

	/**
	 * Whether something between `target` and `boundary` (both included) can still scroll by (`dx`, `dy`):
	 * an element that scrolls that way and isn't at its end yet.
	 */
	function scrollsToward(target: Element | null, boundary: Element, dx: number, dy: number): boolean {
		for (let el = target; el; el = el === boundary ? null : el.parentElement) {
			const style = getComputedStyle(el)
			const canY = /auto|scroll|overlay/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1
			const canX = /auto|scroll|overlay/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1
			if (canY && dy < 0 && el.scrollTop > 0) return true
			if (canY && dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true
			if (canX && dx < 0 && el.scrollLeft > 0) return true
			if (canX && dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true
		}
		return false
	}

	/** The title bar's button: opens what it shows, here or where Obsidian's modifiers say (a tab, a split, a window). */
	function onOpen(e: MouseEvent) {
		e.preventDefault()
		e.stopPropagation()
		open(web?.page ?? src, Keymap.isModEvent(e))
	}
</script>

{#snippet openButton()}
	<!-- (Its press is its own: a click opens, rather than starting to move the box.) -->
	<button type="button" class="oxidian-drawing-embed-open clickable-icon" aria-label={web ? 'Open in the browser' : 'Open the note'} onpointerdown={keep} onclick={onOpen}>↗</button>
{/snippet}

<foreignObject x={element.x} y={element.y} width={Math.max(1, element.w)} height={Math.max(1, element.h)} {transform}>
	<div class={['oxidian-drawing-embed-card', { 'is-live': live, 'is-web': !!web, 'is-bare': element.border === false, 'is-headless': !header }]} role="presentation">
		{#if header}
			<div class="oxidian-drawing-embed-head">
				<span class="oxidian-drawing-embed-title" title={src}>{title}</span>
				{@render openButton()}
			</div>
		{/if}
		<div
			class="oxidian-drawing-embed-body"
			role="presentation"
			onpointerdown={live ? onBodyPointerDown : undefined}
			onpointermove={live ? keep : undefined}
			onpointerup={live ? keep : undefined}
			onclick={live ? keep : undefined}
			ondblclick={live ? keep : undefined}
			onwheel={live ? onBodyWheel : undefined}
			onkeydown={live ? onBodyKey : undefined}
			onkeyup={live ? onBodyKey : undefined}
			oncontextmenu={live ? onBodyMenu : undefined}
		>
			{#if web}
				<!-- → NOTE: no `allow-top-navigation`: a framed site can't take the whole window away from Obsidian. -->
				<iframe
					src={web.src}
					title={caption || title}
					allow={web.allow}
					allowfullscreen
					referrerpolicy="strict-origin-when-cross-origin"
					sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation"
					loading="lazy"
					style:zoom={zoom}
					style:width={`${100 / zoom}%`}
					style:height={`${100 / zoom}%`}
				></iframe>
			{:else if isWebSrc(src)}
				<div class="oxidian-drawing-embed-message">This address can’t be shown here.</div>
			{:else if renderEmbed && isSafeVaultLink(src)}
				{#key src}
					<!-- (Zoomed content is laid out at the box's size over its zoom, so drawn larger or smaller it still fills the box.) -->
					<div class="oxidian-drawing-embed-scroll" style:zoom={zoom} style:height={`${100 / zoom}%`} {@attach vaultEmbed(src)}></div>
				{/key}
			{:else}
				<div class="oxidian-drawing-embed-message">{title}</div>
			{/if}
			{#if !live}
				<!-- Over the content while another tool is in hand: its presses and the wheel are the canvas's. -->
				<div class="oxidian-drawing-embed-cover"></div>
			{/if}
		</div>
		{#if !header}
			<!-- The title bar hidden: a grip on hover to move it by (a website's frame keeps its own presses). -->
			<div class="oxidian-drawing-embed-grip" title={title}>
				<span class="oxidian-drawing-embed-grip-dots" aria-hidden="true">⠿</span>
				{@render openButton()}
			</div>
		{/if}
		{#if caption}
			<div class="oxidian-drawing-embed-caption">{caption}</div>
		{/if}
	</div>
</foreignObject>
