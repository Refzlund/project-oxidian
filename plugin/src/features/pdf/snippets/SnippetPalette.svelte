<!--
	The snippets palette above the PDF view's tools (design → Snippets and signatures): *Sign* first, then
	every snippet as a small picture, and *New snippet*. Tap a snippet to place it in the middle of the view,
	or drag it onto the page; its right-click menu (a long press) replaces it or makes it the signature. Markup and wiring only: the snippets come from `store.svelte.ts`, and placing
	is the view's (`palette.ts`).
-->
<script lang="ts">
	import { Menu, setIcon } from 'obsidian'
	import { mount, unmount } from 'svelte'
	import type { DrawingHost } from '../../drawings/session.svelte'
	import { longPressMenu } from '../../../shared/long-press'
	import type { Snippet } from './model'
	import type { NewSnippet } from './register'
	import SnippetThumb from './SnippetThumb.svelte'

	let {
		snippets,
		host,
		onplace,
		onsign,
		onsignmenu,
		onmenu,
		onnew
	}: {
		snippets: readonly Snippet[]
		/** What a snippet's picture needs from Obsidian (`picture.ts`). */
		host: (snippet: Snippet) => DrawingHost
		/** Places a snippet: where it was dropped (client coordinates), or null for a tap (the middle of the view). */
		onplace: (snippet: Snippet, at: { clientX: number; clientY: number } | null) => void
		onsign: () => void
		/** Shows *Sign*'s menu: which signature, and the date. */
		onsignmenu: (at: MouseEvent) => void
		/** Shows a snippet's own menu. */
		onmenu: (at: MouseEvent, snippet: Snippet) => void
		onnew: (kind: NewSnippet) => void
	} = $props()

	/** A press must move this far (CSS pixels) to be a drag rather than a tap. */
	const dragFrom = 6

	let palette: HTMLElement | null = $state(null)
	/**
	 * The snippet being pressed, where the press began, and whether it has moved far enough to be a drag.
	 * (Raw: a proxied copy of the snippet wouldn't be the one in the list.)
	 */
	let drag: { snippet: Snippet; moved: boolean; startX: number; startY: number } | null = $state.raw(null)

	/*
		The snippet's picture following the pointer while it's dragged. It lives in the document's body: a pane
		(`.workspace-leaf`) is `contain: strict`, so a fixed element inside it is placed from the pane's corner,
		not the window's. Made from the pointer's events, never from an effect (where mounting may not flush).
	*/
	let ghost: { el: HTMLElement; component: ReturnType<typeof mount> } | null = null

	/** Shows the dragged snippet's picture under the pointer (made on the first move). */
	function showGhost(snippet: Snippet, x: number, y: number) {
		if (!ghost) {
			const el = (palette?.ownerDocument ?? document).body.createSpan({ cls: 'oxidian-pdf-snippet-ghost', attr: { 'aria-hidden': 'true' } })
			ghost = { el, component: mount(SnippetThumb, { target: el, props: { snippet, host } }) }
		}
		ghost.el.style.left = `${x}px`
		ghost.el.style.top = `${y}px`
	}

	/** Removes the dragged snippet's picture, if it's shown. */
	function hideGhost() {
		if (!ghost) return
		void unmount(ghost.component)
		ghost.el.remove()
		ghost = null
	}

	// (Closed mid-drag: the picture goes with the palette.)
	$effect(() => hideGhost)

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	/** A press on a snippet: a tap or the start of a drag, told apart on release. */
	function press(e: PointerEvent, snippet: Snippet) {
		if (e.button !== 0) return
		// (Captured, so the drag goes on over the page and its release comes back here.)
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
		drag = { snippet, moved: false, startX: e.clientX, startY: e.clientY }
	}

	/** The pointer moved while pressing: past `dragFrom` it's a drag, and the picture follows it. */
	function move(e: PointerEvent) {
		if (!drag) return
		if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > dragFrom) drag = { ...drag, moved: true }
		if (drag.moved) showGhost(drag.snippet, e.clientX, e.clientY)
	}

	/** The press ended without placing anything (or before placing). */
	function cancel() {
		drag = null
		hideGhost()
	}

	/** Released: a tap places in the middle of the view, a drag where it was dropped (unless back on the palette). */
	function release(e: PointerEvent) {
		const ended = drag
		cancel()
		if (!ended) return
		if (!ended.moved) return onplace(ended.snippet, null)
		// Dropped back on the palette: nothing is placed.
		const rect = palette?.getBoundingClientRect()
		const onPalette = !!rect && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
		if (!onPalette) onplace(ended.snippet, { clientX: e.clientX, clientY: e.clientY })
	}

	/** *New snippet*'s menu: a signature, or draw, type or photograph anything else. */
	function newMenu(e: MouseEvent) {
		const menu = new Menu()
		menu.addItem((item) => item.setTitle('Signature…').setIcon('lucide-signature').onClick(() => onnew('signature')))
		menu.addSeparator()
		menu.addItem((item) => item.setTitle('Draw a snippet').setIcon('lucide-pen-tool').onClick(() => onnew('drawn')))
		menu.addItem((item) => item.setTitle('Text snippet (a stamp, a date)').setIcon('lucide-type').onClick(() => onnew('text')))
		menu.addItem((item) => item.setTitle('Picture from this device').setIcon('lucide-image-up').onClick(() => onnew('image')))
		menu.addItem((item) => item.setTitle('Picture from the vault').setIcon('lucide-image').onClick(() => onnew('vault-image')))
		menu.showAtMouseEvent(e)
	}
</script>

<div class="oxidian-pdf-snippets" bind:this={palette} role="toolbar" aria-label="Snippets">
	<button type="button" class="clickable-icon" aria-label="Sign: drag over the place to sign, or click it" onclick={() => onsign()} oncontextmenu={onsignmenu} {@attach longPressMenu()} {@attach icon('lucide-signature')}></button>
	<button type="button" class="clickable-icon oxidian-pdf-sign-menu" aria-label="Signature and date" aria-haspopup="menu" onclick={onsignmenu} {@attach icon('lucide-chevron-down')}></button>
	{#each snippets as snippet (snippet.path)}
		<button
			type="button"
			class={['oxidian-pdf-snippet', { 'is-image': snippet.kind === 'image', 'is-dragged': drag?.snippet === snippet && drag.moved }]}
			aria-label={`${snippet.name}: tap to place, or drag onto the page`}
			onpointerdown={(e) => press(e, snippet)}
			onpointermove={move}
			onpointerup={release}
			onpointercancel={cancel}
			oncontextmenu={(e) => {
				cancel()
				onmenu(e, snippet)
			}}
			{@attach longPressMenu()}
			onkeydown={(e) => {
				if (e.key !== 'Enter' && e.key !== ' ') return
				e.preventDefault()
				onplace(snippet, null)
			}}
		>
			<SnippetThumb {snippet} {host} />
		</button>
	{/each}
	{#if !snippets.length}
		<span class="oxidian-pdf-snippets-empty">No snippets yet</span>
	{/if}
	<button type="button" class="clickable-icon" aria-label="New snippet" onclick={newMenu} {@attach icon('lucide-plus')}></button>
</div>
