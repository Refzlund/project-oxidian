<!--
	A widget's live preview at the top of its settings page: the home-screen widget drawn on a wallpaper,
	following the options as they are now. Decorative (the options themselves are the page's controls), so
	the whole preview is hidden from assistive tech.

	→ KEY: each kind's card has its own fixed height, so changing an option never moves the page below it;
	  what doesn't fit is cut off at the card's foot, as a real widget's list scrolls.
-->
<script lang="ts">
	import type { WidgetKind, WidgetOptions } from '#lib/native/contract.ts'
	import DayPreview from './DayPreview.svelte'
	import MonthPreview from './MonthPreview.svelte'
	import NotePreview from './NotePreview.svelte'
	import { cardColor, needsTextShadow } from './sample.ts'
	import SchedulePreview from './SchedulePreview.svelte'
	import StripPreview from './StripPreview.svelte'

	/** The preview's one input: the widget's current options (its kind picks the body). */
	interface Props {
		/** The widget's options as the page holds them now; the preview redraws as they change. */
		options: WidgetOptions
	}

	let { options }: Props = $props()

	/** The card's height per kind, px: the Schedule's list needs room for its Deadlines section and a day or two. */
	const CARD_HEIGHT: Record<WidgetKind, number> = {
		list: 236,
		month: 200,
		strip: 148,
		note: 148,
		day: 148
	}

	// Read once: the preview's days are the real current ones, and a settings visit doesn't span midnight.
	const today = new Date()

	const card = $derived(cardColor(options.opacity))
	const shadow = $derived(needsTextShadow(options.opacity))
</script>

<div class="wallpaper" aria-hidden="true">
	<div class="card" class:shadow style:background-color={card} style:height="{CARD_HEIGHT[options.kind]}px">
		{#if options.kind === 'list'}
			<SchedulePreview {options} {today} />
		{:else if options.kind === 'month'}
			<MonthPreview deadlines={options.deadlines} {today} />
		{:else if options.kind === 'strip'}
			<StripPreview deadlines={options.deadlines} />
		{:else if options.kind === 'note'}
			<NotePreview note={options.note} {today} />
		{:else}
			<DayPreview {today} />
		{/if}
	</div>
</div>

<style>
	/* A wallpaper like the approved design's: purple at the top left to peach at the bottom right. */
	.wallpaper {
		border-radius: 26px;
		padding: 14px;
		background: linear-gradient(135deg, #5a3fb0 0%, #8a5bb0 45%, #c9809a 75%, #e7a385 100%);
	}

	/* The widget's own text colour and font size live here; each body sizes its lines from it. */
	.card {
		box-sizing: border-box;
		overflow: hidden;
		border-radius: 18px;
		padding: 10px 12px;
		color: #f2f2f2;
		font-family: var(--font);
		font-size: 12px;
		line-height: 1.3;
	}

	/* The design's `0 1px 3px #00000080`: the real widget's light text over a see-through card (DeadlineKit.kt). */
	.card.shadow {
		text-shadow: 0 1px 3px rgb(0 0 0 / 0.5);
	}
</style>
