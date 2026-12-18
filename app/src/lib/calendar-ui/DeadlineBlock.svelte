<!--
	@component
	A deadline on its event page, as the desktop shows it: an overdue one opens with the Event card's
	banner ("2d late · Was due …", when its lead-up started, Mark done and New date…); any other shows the
	pop-up's block (the countdown line in its stage colour, a ring and a bar of the lead-up used, the lead-up's
	dates). Both count the note's to-dos when the phone has its text.

	→ Overdue keeps the entry's own colour; only the solid pill says it's late (never a red outline), as on
	  the desktop.
-->
<script lang="ts">
	import { parts, type DeadlineState } from '@oxidian/calendar'
	import { deadlineWords, overdueBanner, taskCount } from '../calendar/deadlines'
	import Button from '../components/Button.svelte'
	import Icon from '../components/Icon.svelte'
	import { app } from '../state.svelte'

	interface Props {
		deadline: DeadlineState
		/** The entry's colour (the banner's edge). */
		color: string
		/** The note's text, for counting its to-dos; undefined when the phone doesn't have it. */
		text: string | undefined
		/** Marks it done; null when it can't be (a repeating entry). */
		ondone: (() => void) | null
		/** Opens the editor to give it a new date (the overdue banner's New date…); null when it can't be changed here. */
		onnewdate: (() => void) | null
	}

	let { deadline, color, text, ondone, onnewdate }: Props = $props()

	const thisYear = $derived(parts(app.today).y)
	const words = $derived(deadlineWords(deadline, app.zone, thisYear))
	const banner = $derived(overdueBanner(deadline, app.zone, thisYear))
	const urgency = $derived(deadline.color ?? 'var(--muted)')
	const tasks = $derived(taskCount(text))
</script>

{#if banner}
	<section class="overdue" style:--entry={color} role="status" aria-label="Overdue deadline">
		<p class="head">
			<span class="flag" aria-hidden="true">⚑</span>
			<span class="late">{banner.late}</span>
			<span>{banner.due}</span>
		</p>
		<p class="line">{banner.leadUp}</p>
		{#if tasks}<p class="line tasks"><Icon name="check" size={18} />{tasks.done} of {tasks.total} tasks</p>{/if}
		<div class="buttons">
			{#if ondone}<Button onclick={ondone}>Mark done</Button>{/if}
			{#if onnewdate}<Button variant="outline" onclick={onnewdate}>New date…</Button>{/if}
		</div>
	</section>
{:else}
	<section class="deadline" aria-label="Deadline">
		<div class="due">
			<p class="words" style:color={urgency}>
				<span class="flag" aria-hidden="true">⚑</span>
				{words.line}
			</p>
			<svg class="ring" viewBox="0 0 36 36" width="48" height="48" aria-hidden="true">
				<circle cx="18" cy="18" r="15" class="track" />
				<!-- `pathLength` 100 makes the dash the share used; the arc starts at the top. -->
				<circle cx="18" cy="18" r="15" class="arc" stroke={urgency} pathLength="100" stroke-dasharray="{deadline.progress * 100} 100" transform="rotate(-90 18 18)" />
				<text x="18" y="18" dominant-baseline="central" text-anchor="middle" fill={urgency}>{words.ring}</text>
			</svg>
		</div>
		<p class="leadup"><span>{words.leadUp}</span><span>{words.used}</span></p>
		<div class="bar" aria-hidden="true"><span style:width="{Math.round(deadline.progress * 100)}%" style:background={urgency}></span></div>
		{#if tasks}<p class="line tasks"><Icon name="check" size={18} />{tasks.done} of {tasks.total} tasks</p>{/if}
		{#if ondone}<div class="buttons"><Button variant="tonal" icon="check" onclick={ondone}>Mark done</Button></div>{/if}
	</section>
{/if}

<style>
	section {
		margin: 0 8px 12px;
		padding: 14px 16px;
		border-radius: var(--radius-m);
		background: var(--surface);
	}
	.overdue {
		border-left: 4px solid var(--entry);
	}
	p {
		margin: 0;
	}
	.head {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		font-weight: 600;
	}
	.flag {
		color: var(--entry, currentColor);
	}
	/* `LATE_PILL`, as on the desktop and in the widgets: white on red, never a red outline. */
	.late {
		padding: 1px 8px;
		border-radius: 9px;
		background: #ff4d5e;
		color: #ffffff;
		font-size: 14px;
	}
	.line {
		margin-top: 6px;
		color: var(--muted);
		font-size: 14px;
	}
	.tasks {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.due {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	.words {
		font-size: 17px;
		font-weight: 600;
	}
	.ring .track {
		fill: none;
		stroke: color-mix(in srgb, var(--muted) 25%, transparent);
		stroke-width: 4;
	}
	.ring .arc {
		fill: none;
		stroke-width: 4;
		stroke-linecap: round;
	}
	.ring text {
		font-size: 9px;
		font-weight: 700;
	}
	.leadup {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-top: 8px;
		color: var(--muted);
		font-size: 13px;
	}
	.bar {
		height: 4px;
		margin-top: 6px;
		border-radius: 2px;
		background: color-mix(in srgb, var(--muted) 25%, transparent);
		overflow: hidden;
	}
	.bar span {
		display: block;
		height: 100%;
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 12px;
	}
</style>
