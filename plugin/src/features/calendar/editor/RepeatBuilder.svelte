<!--
	The Repeat list's "Custom…": every rule in the design (interval, weekdays,
	the monthly kinds), written with the engine's `formatRule` on every change.
-->
<script lang="ts">
	import { formatRule, parseRule, WEEKDAYS } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import { modelFromRule, monthModeLabels, ruleFromModel, type MonthMode, type RepeatModel } from './repeat-model'

	interface Props {
		/** The event's first day: the monthly kinds and the default weekday come from it. */
		start: string
		/** The `Repeat` text now. */
		value: string
		onchange: (text: string) => void
	}

	let { start, value, onchange }: Props = $props()

	let model = $state<RepeatModel>(untrack(() => modelFromRule(parseRule(value), start)))
	const labels = $derived(monthModeLabels(start))
	const units = [
		{ value: 'day', one: 'day', many: 'days' },
		{ value: 'week', one: 'week', many: 'weeks' },
		{ value: 'month', one: 'month', many: 'months' },
		{ value: 'year', one: 'year', many: 'years' }
	] as const
	const modes: MonthMode[] = ['day', 'nth', 'lastDay', 'lastWeekday']

	function update(change: Partial<RepeatModel>) {
		model = { ...model, ...change }
		onchange(formatRule(ruleFromModel(model, start)))
	}

	function toggleWeekday(day: number) {
		const has = model.weekdays.includes(day)
		// At least one weekday stays chosen.
		if (has && model.weekdays.length === 1) return
		update({ weekdays: has ? model.weekdays.filter((d) => d !== day) : [...model.weekdays, day] })
	}
</script>

<div class="oxc-builder">
	<div class="oxc-builder-row">
		<span>Every</span>
		<input
			type="number"
			min="1"
			max="999"
			inputmode="numeric"
			aria-label="Every how many"
			disabled={model.freq === 'day' && model.workdays}
			value={model.interval}
			onchange={(event) => update({ interval: Number(event.currentTarget.value) || 1 })}
		/>
		<select class="dropdown" aria-label="Unit" value={model.freq} onchange={(event) => update({ freq: event.currentTarget.value as RepeatModel['freq'] })}>
			{#each units as unit (unit.value)}
				<option value={unit.value}>{model.interval === 1 ? unit.one : unit.many}</option>
			{/each}
		</select>
	</div>

	{#if model.freq === 'day'}
		<label class="oxc-builder-check">
			<input type="checkbox" checked={model.workdays} onchange={(event) => update({ workdays: event.currentTarget.checked })} />
			Weekdays only (Monday to Friday)
		</label>
	{:else if model.freq === 'week'}
		<div class="oxc-builder-days" role="group" aria-label="On these days">
			{#each WEEKDAYS as name, i (name)}
				<button
					type="button"
					class={['oxc-builder-day', { 'is-on': model.weekdays.includes(i + 1) }]}
					aria-pressed={model.weekdays.includes(i + 1)}
					aria-label={name}
					onclick={() => toggleWeekday(i + 1)}>{name.slice(0, 2)}</button
				>
			{/each}
		</div>
	{:else if model.freq === 'month'}
		<select class="dropdown" aria-label="Which day of the month" value={model.monthMode} onchange={(event) => update({ monthMode: event.currentTarget.value as MonthMode })}>
			{#each modes as mode (mode)}
				<option value={mode}>{labels[mode]}</option>
			{/each}
		</select>
	{/if}
</div>

<style>
	.oxc-builder {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		padding: var(--size-4-2);
		border-radius: var(--radius-m);
		background: var(--background-secondary);
	}
	.oxc-builder-row {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-builder-row input {
		width: 5em;
	}
	.oxc-builder-check {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-builder-days {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-1);
	}
	.oxc-builder-day {
		min-width: 2.4em;
		border-radius: var(--radius-l);
	}
	.oxc-builder-day.is-on {
		background: var(--interactive-accent);
		color: var(--text-on-accent);
	}
</style>
