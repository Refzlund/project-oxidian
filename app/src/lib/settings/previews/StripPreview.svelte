<!--
	The deadline strip's body (StripWidget.kt): 1–3 deadlines as bar rows, 4 or more (or any, with "Always
	show rings") as one row of rings, the rest folded into "+N more".
-->
<script lang="ts">
	import type { DeadlineOptions } from '#lib/native/contract.ts'
	import DeadlineBarRow from './DeadlineBarRow.svelte'
	import RingRow from './RingRow.svelte'
	import { moreLine, pickDeadlines, SAMPLE_DEADLINES, stripSection } from './sample.ts'

	/** What the strip preview follows. */
	interface Props {
		/** `within`, `timeUsed`, `urgency`, `overdueFirst` and `alwaysRings`. */
		deadlines: DeadlineOptions
	}

	let { deadlines }: Props = $props()

	const section = $derived(stripSection(pickDeadlines(SAMPLE_DEADLINES, deadlines), deadlines))
	const more = $derived(moreLine(section.folded))
</script>

<div class="label">DEADLINES</div>
{#if section.rings}
	<RingRow deadlines={section.shown} />
{:else}
	{#each section.shown as deadline (deadline.title)}
		<DeadlineBarRow {deadline} dot={false} />
	{/each}
{/if}
{#if more}<div class="more">{more}</div>{/if}

<style>
	.label {
		padding-bottom: 2px;
		color: #a4a4a8;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.06em;
	}

	.more {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: #a4a4a8;
		font-size: 11px;
	}
</style>
