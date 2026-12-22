<script lang="ts">
	import { pinReach, popoverAt } from '../layout'
	import type { PaneComments } from '../pane.svelte'
	import { measure } from './measure'
	import PreviewCard from './PreviewCard.svelte'
	import ThreadCard from './ThreadCard.svelte'

	/**
	 * The pane layer, fixed over the pane: a pin's open card (or a new thread's) as a pop-over beside it, and the
	 * hover preview, both kept inside the pane's visible box. Also closes the open card on a click elsewhere,
	 * once per pane (the gutter's cards live in the content layer).
	 */
	interface Props {
		pane: PaneComments
	}

	let { pane }: Props = $props()

	let cardSize = $state({ w: 300, h: 200 })
	let previewSize = $state({ w: 260, h: 80 })

	const ctx = $derived(pane.ctx)
	const popover = $derived(pane.mode !== 'gutter')
	const target = $derived(popover ? pane.popoverTarget : null)
	/** How far right of its tip a thread's pin reaches (wider with replies): a card beside it starts past that. */
	const reachOf = (replies: number | undefined) => pinReach(Math.max(0, (replies ?? 1) - 1))
	const cardAt = $derived(target ? popoverAt(target, cardSize, pane.host.visible(), 8, reachOf(pane.draft ? 0 : pane.openThread?.messages.length)) : null)

	const hovered = $derived.by(() => {
		const preview = pane.preview
		if (!preview) return null
		return { ...preview, at: popoverAt(preview.tip, previewSize, pane.host.visible(), 8, reachOf(preview.thread.messages.length)) }
	})

	/** A pointer down outside every card and pin closes the open card; an empty draft leaves nothing behind. */
	function closeOnOutside(event: PointerEvent) {
		if (pane.open === null && pane.draft === null) return
		// (Not `instanceof Element`: a pop-out window's elements belong to its own window's classes.)
		const target = event.target as Element | null
		if (target?.closest?.('.oxidian-comments-card, .oxidian-comments-pin, .oxidian-comments-emoji, .menu, .modal-container')) return
		pane.close()
	}

	/** Escape closes the open card wherever focus is, unless something else used it first. */
	function closeOnEscape(event: KeyboardEvent) {
		// (Used: the view under it mustn't act on it too.)
		if (event.key === 'Escape' && !event.defaultPrevented && pane.escape(event.target)) event.preventDefault()
	}

	/** The pointer leaving the pane ends a hover preview. */
	function leaveOnPointerOver(event: PointerEvent) {
		pane.pointerOver(event.target)
	}
</script>

<!-- Listens on the pane's own document, so a pop-out window's clicks, keys and pointer count too. -->
<span
	hidden
	{@attach (el) => {
		const doc = el.ownerDocument
		doc.addEventListener('pointerdown', closeOnOutside, true)
		doc.addEventListener('keydown', closeOnEscape)
		doc.addEventListener('pointerover', leaveOnPointerOver, { passive: true })
		return () => {
			doc.removeEventListener('pointerdown', closeOnOutside, true)
			doc.removeEventListener('keydown', closeOnEscape)
			doc.removeEventListener('pointerover', leaveOnPointerOver)
		}
	}}
></span>

{#if pane.shown}
	{#if cardAt && (pane.draft || pane.openThread)}
		<div class="oxidian-comments-popover" style:left="{cardAt.x}px" style:top="{cardAt.y}px" {@attach measure((size) => (cardSize = size))}>
			<!-- (Made anew for each thread, so a card opened by another pin focuses its reply box again.) -->
			{#key pane.draft ? null : pane.open}
				<ThreadCard {pane} thread={pane.draft ? null : pane.openThread} />
			{/key}
		</div>
	{/if}
	{#if hovered}
		<div class="oxidian-comments-popover is-preview" style:left="{hovered.at.x}px" style:top="{hovered.at.y}px" {@attach measure((size) => (previewSize = size))}>
			<PreviewCard thread={hovered.thread} {ctx} unread={hovered.unread} />
		</div>
	{/if}
{/if}
