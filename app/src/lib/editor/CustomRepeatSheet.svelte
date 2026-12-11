<!--
	@component
	"Custom…" repeat: every N days/weeks/months/years, the weekdays (weekly), how a month repeats,
	and an optional last day (Until).
-->
<script lang="ts">
	import { WEEKDAYS, type Day } from '@oxidian/calendar'
	import { dayText } from '../calendar/format'
	import { customFrom, customRule, nthWeekdayOf, type CustomRepeat } from '../calendar/repeat-choices'
	import Button from '../components/Button.svelte'
	import Segmented from '../components/Segmented.svelte'
	import Sheet from '../components/Sheet.svelte'
	import Toggle from '../components/Toggle.svelte'

	interface Props {
		open: boolean
		/** The event's first day. */
		day: Day
		/** The current `Repeat` text, to start from. */
		current: string | null
		until: Day | null
		onsave: (repeat: string, until: Day | null) => void
		onclose: () => void
	}

	let { open, day, current, until, onsave, onclose }: Props = $props()

	let form = $state<CustomRepeat>({ interval: 1, freq: 'week', weekdays: [], monthMode: 'day' })
	let hasUntil = $state(false)
	let untilDay = $state('')

	// Start from the event's rule each time the sheet opens.
	$effect(() => {
		if (!open) return
		form = customFrom(current, day)
		hasUntil = until !== null
		untilDay = until ?? day
	})

	const nth = $derived(nthWeekdayOf(day))
	const preview = $derived(customRule(form, day))
	const units = $derived(
		(['day', 'week', 'month', 'year'] as const).map((value) => ({ value, label: form.interval === 1 ? value : `${value}s` }))
	)

	function toggleWeekday(w: number) {
		form.weekdays = form.weekdays.includes(w) ? form.weekdays.filter((x) => x !== w) : [...form.weekdays, w]
	}
</script>

<Sheet {open} title="Custom repeat" {onclose}>
	<div class="custom">
		<div class="every">
			<label for="repeat-interval">Every</label>
			<input id="repeat-interval" type="number" min="1" max="999" inputmode="numeric" bind:value={form.interval} />
		</div>
		<Segmented label="Unit" options={units} bind:value={form.freq} />

		{#if form.freq === 'week'}
			<div class="weekdays" role="group" aria-label="On these days">
				{#each WEEKDAYS as name, i (name)}
					<button type="button" aria-pressed={form.weekdays.includes(i + 1)} aria-label={name} onclick={() => toggleWeekday(i + 1)}>{name[0]}</button>
				{/each}
			</div>
		{:else if form.freq === 'month'}
			<Segmented
				label="On"
				options={[
					{ value: 'day', label: `The ${+day.slice(8)}.` },
					{ value: 'nth', label: `${nth.n > 4 ? 'Last' : ['1st', '2nd', '3rd', '4th'][nth.n - 1]} ${WEEKDAYS[nth.weekday - 1].slice(0, 3)}` },
					{ value: 'lastDay', label: 'Last day' }
				]}
				bind:value={form.monthMode}
			/>
		{/if}

		<div class="until">
			<span>Ends on a day</span>
			<Toggle bind:checked={hasUntil} label="Ends on a day" />
		</div>
		{#if hasUntil}
			<label class="until-day">Last day <input type="date" bind:value={untilDay} min={day} /></label>
			<p class="hint">Until {dayText(untilDay || day)}</p>
		{/if}
		<p class="preview">{preview}</p>
	</div>
	{#snippet actions()}
		<Button variant="text" onclick={onclose}>Cancel</Button>
		<Button onclick={() => onsave(preview, hasUntil && untilDay ? untilDay : null)}>Done</Button>
	{/snippet}
</Sheet>

<style>
	.custom {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 0 16px 8px;
	}
	.every {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 17px;
	}
	.every input {
		width: 90px;
		min-height: 48px;
		padding: 0 12px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
		font-size: 17px;
	}
	.weekdays {
		display: flex;
		justify-content: space-between;
		gap: 4px;
	}
	.weekdays button {
		width: 42px;
		height: 42px;
		border-radius: 50%;
		border: 1px solid var(--outline);
		background: transparent;
		font-weight: 700;
		cursor: pointer;
	}
	.weekdays button[aria-pressed='true'] {
		background: var(--primary);
		border-color: var(--primary);
		color: var(--on-primary);
	}
	.until {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.until-day {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.until-day input {
		min-height: 44px;
		padding: 0 10px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
	}
	.hint {
		margin: -8px 0 0;
		color: var(--muted);
		font-size: 14px;
	}
	.preview {
		margin: 0;
		padding: 10px 14px;
		border-radius: var(--radius-s);
		background: var(--primary-container);
		color: var(--on-primary-container);
		font-weight: 600;
	}
</style>
