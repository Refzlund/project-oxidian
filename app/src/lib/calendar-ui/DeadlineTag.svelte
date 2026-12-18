<!--
	@component
	A deadline's countdown beside an entry, as the desktop's tag shows it: ⚑ and `14d`, `Tomorrow`, `Today`,
	`Now` in the stage's colour (the muted text colour while it's far off), and a solid red `2d late` pill
	when it's overdue. On an entry's own colour (week blocks, all-day chips) the stage colour is the pill's
	background instead, so the text stays readable.
-->
<script lang="ts">
	import type { DeadlineState } from '@oxidian/calendar'

	interface Props {
		deadline: DeadlineState
		/** Drawn on the entry's colour rather than the page's background. */
		onColor?: boolean
	}

	let { deadline, onColor = false }: Props = $props()

	const late = $derived(deadline.stage === 'overdue')
	const label = $derived(late ? `Deadline, ${deadline.countdown}` : `Deadline: ${deadline.countdown}`)
</script>

<span
	class="tag"
	class:late
	class:on-color={onColor}
	style:--stage={deadline.color ?? (onColor ? 'rgb(0 0 0 / 0.35)' : 'var(--muted)')}
	role="img"
	aria-label={label}
	title={label}
>
	<span aria-hidden="true">⚑ {deadline.countdown}</span>
</span>

<style>
	.tag {
		flex: none;
		display: inline-flex;
		align-items: center;
		font-size: 13px;
		font-weight: 700;
		line-height: 1.3;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
		color: var(--stage);
	}
	/* In a narrow week block or chip it gives way to the name: clipped rather than pushing it out. */
	.tag.on-color {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		padding: 0 5px;
		border-radius: 7px;
		background: var(--stage);
		color: #ffffff;
		font-size: 11px;
	}
	/* `LATE_PILL`: white on red, never a red outline (the entry keeps its own colour). */
	.tag.late {
		padding: 0 6px;
		border-radius: 8px;
		background: #ff4d5e;
		color: #ffffff;
	}
</style>
