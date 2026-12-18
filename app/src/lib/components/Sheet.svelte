<!--
	@component
	A modal bottom sheet over a dimmed screen. Closes on the scrim, on Escape and on the
	phone's back gesture (it pushes a history entry while open).
-->
<script module lang="ts">
	/** How many sheets are open now: one history entry stands for them all. */
	let openSheets = 0
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte'
	import { pushState } from '$app/navigation'
	import { navigating, page } from '$app/state'

	interface Props {
		open: boolean
		title?: string
		/** Called when the person dismisses the sheet (scrim, Escape, back). */
		onclose: () => void
		children: Snippet
		/** Buttons pinned under the content. */
		actions?: Snippet
	}

	let { open, title, onclose, children, actions }: Props = $props()

	// The phone's back gesture closes the sheet rather than leaving the screen.
	$effect(() => {
		if (!open) return
		// A shallow history entry (SvelteKit's own pushState, so its router stays in step). A sheet opened
		// as another closes (a "Custom…" choice) takes over that one's entry instead of pushing its own.
		if (!untrack(() => page.state.sheet)) pushState('', { sheet: true })
		openSheets++
		let closedByBack = false
		const onPop = () => {
			closedByBack = true
			onclose()
		}
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') onclose()
		}
		window.addEventListener('popstate', onPop)
		window.addEventListener('keydown', onKey)
		return () => {
			window.removeEventListener('popstate', onPop)
			window.removeEventListener('keydown', onKey)
			openSheets--
			if (closedByBack) return
			// → GOTCHA: going back at once closed the NEXT sheet: `history.back()` lands after the next sheet's
			//   push, and its popstate reads as that sheet's back gesture (every "Custom…" sheet shut as it
			//   opened). So it waits a turn, and is skipped while another sheet holds the entry.
			// → GOTCHA: not while a navigation is starting (a choice that opens another screen), or
			//   going back would undo that navigation.
			setTimeout(() => {
				if (openSheets === 0 && page.state.sheet && !navigating.to) history.back()
			})
		}
	})
</script>

{#if open}
	<div class="scrim" role="presentation" onclick={onclose}></div>
	<div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
		<div class="handle" aria-hidden="true"></div>
		{#if title}<h2>{title}</h2>{/if}
		<div class="content">{@render children()}</div>
		{#if actions}<div class="actions">{@render actions()}</div>{/if}
	</div>
{/if}

<style>
	.scrim {
		position: fixed;
		inset: 0;
		background: var(--scrim);
		z-index: 40;
		animation: fade 160ms ease-out;
	}
	.sheet {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 41;
		max-height: 88vh;
		display: flex;
		flex-direction: column;
		background: var(--surface);
		border-radius: var(--radius-l) var(--radius-l) 0 0;
		padding: 8px 0 calc(12px + var(--safe-bottom));
		box-shadow: var(--shadow);
		animation: rise 200ms cubic-bezier(0.2, 0, 0, 1);
	}
	.handle {
		width: 32px;
		height: 4px;
		border-radius: 2px;
		background: var(--outline);
		margin: 4px auto 8px;
	}
	h2 {
		margin: 4px 24px 12px;
		font-size: 20px;
		font-weight: 600;
	}
	.content {
		overflow-y: auto;
		padding: 0 8px;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding: 12px 16px 0;
	}
	@keyframes rise {
		from {
			transform: translateY(100%);
		}
	}
	@keyframes fade {
		from {
			opacity: 0;
		}
	}
</style>
