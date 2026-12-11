<!--
	A list of entries (reminders, pauses, changes), each with a remove button.
	Entries the engine can't read stay as written, underlined in red; entries that
	match nothing any more say so ("no longer used") and are only removed when asked.
	What adds an entry is the `adder` snippet, so each list offers only valid ones.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'

	interface Props {
		/** The entries as written. */
		items: string[]
		/** What the list holds, for screen readers ("Reminders"). */
		label: string
		/** Whether the engine can read an entry. */
		valid: (item: string) => boolean
		/** A short note after an entry ("no longer used"), or null. */
		note?: (item: string) => string | null
		/** How an entry is shown; as written when absent. */
		describe?: (item: string) => string
		/** Called with the list without the entry at `index`. */
		onchange: (items: string[]) => void
		/** Shown when the list is empty. */
		empty?: string
		adder?: Snippet
	}

	let { items, label, valid, note, describe, onchange, empty, adder }: Props = $props()

	const remove = (index: number) => onchange(items.filter((_, i) => i !== index))
</script>

<div class="oxc-list" role="group" aria-label={label}>
	{#each items as item, index (`${index}|${item}`)}
		{@const ok = valid(item)}
		{@const extra = note?.(item) ?? null}
		<div class={['oxc-list-item', { 'is-invalid': !ok, 'is-unused': !!extra }]}>
			<span class="oxc-list-text" title={ok ? undefined : 'Not understood; kept as written'}>{ok && describe ? describe(item) : item}</span>
			{#if extra}<span class="oxc-list-note">{extra}</span>{/if}
			<button class="clickable-icon oxc-list-remove" type="button" aria-label={`Remove ${item}`} onclick={() => remove(index)}>×</button>
		</div>
	{:else}
		{#if empty}<div class="oxc-list-empty">{empty}</div>{/if}
	{/each}
	{@render adder?.()}
</div>

<style>
	.oxc-list {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
		min-width: 0;
	}
	.oxc-list-item {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: 2px var(--size-4-1) 2px var(--size-4-2);
		border-radius: var(--radius-s);
		background: var(--background-modifier-hover);
		font-size: var(--font-ui-small);
	}
	.oxc-list-text {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.is-invalid .oxc-list-text {
		text-decoration: underline wavy var(--text-error);
		text-underline-offset: 3px;
	}
	.is-unused .oxc-list-text {
		color: var(--text-muted);
	}
	.oxc-list-note {
		flex: none;
		color: var(--text-warning);
		font-size: var(--font-ui-smaller);
	}
	.oxc-list-remove {
		flex: none;
		font-size: 1.1em;
		line-height: 1;
		padding: 2px 6px;
	}
	.oxc-list-empty {
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
</style>
