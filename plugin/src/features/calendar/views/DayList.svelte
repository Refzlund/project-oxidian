<!--
	A day's events as a list: time (or "All day"), colour, title and place. Used by "+N more" and by
	the narrow month's list below the grid. Clicking a row opens its preview; Ctrl/Cmd-click its note.
-->
<script lang="ts">
	import type { Day } from '@oxidian/calendar'
	import { icon } from './icon'
	import EntryTitle from './EntryTitle.svelte'
	import InkPicture from './InkPicture.svelte'
	import type { CalendarModel } from './model.svelte'
	import type { Shown } from './occurrences'
	import { timeText } from './format'

	interface Props {
		model: CalendarModel
		day: Day
		items: readonly Shown[]
		/** The view's root, to place previews relative to it. */
		origin: () => Element | undefined
	}

	let { model, day, items, origin }: Props = $props()

	/** Opens a row's preview (or note), from a click or the keyboard. */
	function open(shown: Shown, e: MouseEvent | KeyboardEvent) {
		const root = origin()
		if (!root) return
		if (e instanceof MouseEvent) model.activate(shown, e, root)
		else {
			const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
			model.activate(shown, new MouseEvent('click', { clientX: rect.left, clientY: rect.bottom, ctrlKey: e.ctrlKey, metaKey: e.metaKey }), root)
		}
	}
</script>

{#if items.length}
	<ul class="oxc-daylist">
		{#each items as shown (shown.key)}
			{@const ink = shown.entry.event.ink}
			<li>
				<button class="oxc-daylist-row" class:oxc-draft={shown.draft} tabindex={shown.draft ? -1 : undefined} aria-hidden={shown.draft ? 'true' : undefined} onclick={(e) => open(shown, e)} onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), open(shown, e))}>
					<span class="oxc-daylist-time">{timeText(shown.occurrence, model.options.hour12, day)}</span>
					<span class="oxc-daylist-bar" style:background={shown.color}></span>
					<span class="oxc-daylist-text">
						<span class="oxc-daylist-title"><EntryTitle text={ink ? 'Handwriting' : shown.entry.event.title || '(No title)'} style={shown.entry.style} /></span>
						{#if shown.entry.event.location}
							<span class="oxc-daylist-place"><span {@attach icon('lucide-map-pin')}></span>{shown.entry.event.location}</span>
						{/if}
					</span>
					{#if ink}
						<span class="oxc-daylist-ink"><InkPicture ink={model.ink} file={shown.entry.file} /></span>
					{/if}
				</button>
			</li>
		{/each}
	</ul>
{:else}
	<div class="oxc-daylist-empty">No events</div>
{/if}

<style>
	.oxc-daylist {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.oxc-daylist-row {
		all: unset;
		box-sizing: border-box;
		width: 100%;
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-1) var(--size-4-2);
		border-radius: var(--radius-s);
		cursor: var(--cursor);
	}
	.oxc-daylist-row:hover,
	.oxc-daylist-row:focus-visible {
		background: var(--background-modifier-hover);
	}
	.oxc-daylist-time {
		flex: none;
		width: 6.5em;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		font-variant-numeric: tabular-nums;
	}
	.oxc-daylist-bar {
		flex: none;
		width: 4px;
		align-self: stretch;
		min-height: 1.2em;
		border-radius: 2px;
	}
	.oxc-daylist-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	.oxc-daylist-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxc-daylist-place {
		display: inline-flex;
		gap: 2px;
		align-items: center;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		--icon-size: 12px;
	}
	.oxc-daylist-ink {
		flex: none;
		width: 48px;
		height: 32px;
	}
	.oxc-daylist-empty {
		color: var(--text-faint);
		padding: var(--size-4-2);
	}
</style>
