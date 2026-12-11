<!--
	"Insert chart" with more than one type that suits the selection (Excel's "Recommended charts"): each
	drawn small from the selection's own data, the guess first and focused, so Enter takes it. Draws and
	wires only; the choices are `chart-guess.ts`' `recommendCharts`.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import Chart from '../charts/Chart.svelte'
	import type { ChartTable } from '../charts/definition'
	import { typeChoices } from '../charts/editor-model'
	import type { GuessedChart } from './chart-guess'

	interface Props {
		/** The charts to choose from, best first. */
		choices: readonly GuessedChart[]
		/** The selection's data, to draw them. */
		table: ChartTable
		/** Called with the index of the chart chosen, or null to cancel. */
		finish: (index: number | null) => void
	}

	let { choices, table, finish }: Props = $props()

	/** How a chart type is named, as the chart editor names it. */
	const typeName = (type: string) => typeChoices.find((choice) => choice.value === type)?.label ?? type
	const buttons: HTMLButtonElement[] = $state([])
	onMount(() => buttons[0]?.focus())
</script>

<div class="oxidian-sheet-dialog">
	<p class="oxidian-sheet-chart-choice-hint">These suit the selected data. You can change everything afterwards.</p>
	<div class="oxidian-sheet-chart-choices">
		{#each choices as choice, i (choice.definition.type)}
			<button type="button" class="oxidian-sheet-chart-choice" bind:this={buttons[i]} onclick={() => finish(i)}>
				<Chart definition={{ ...choice.definition, title: '' }} {table} width={180} height={120} mode="picture" />
				<span>{typeName(choice.definition.type)}{#if i === 0}<span class="oxidian-sheet-chart-choice-best">recommended</span>{/if}</span>
			</button>
		{/each}
	</div>
	<div class="modal-button-container">
		<button type="button" onclick={() => finish(null)}>Cancel</button>
	</div>
</div>

<style>
	.oxidian-sheet-chart-choice-hint {
		margin-top: 0;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-sheet-chart-choices {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--size-4-3);
	}
	.oxidian-sheet-chart-choice {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--size-4-1);
		height: auto;
		padding: var(--size-4-2);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		background: var(--background-primary);
		box-shadow: none;
		cursor: pointer;
	}
	.oxidian-sheet-chart-choice:hover,
	.oxidian-sheet-chart-choice:focus-visible {
		border-color: var(--interactive-accent);
	}
	.oxidian-sheet-chart-choice-best {
		margin-inline-start: 0.4em;
		color: var(--text-accent);
		font-size: var(--font-ui-smaller);
	}
</style>
