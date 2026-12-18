<!--
	The bar above every calendar view: Today, the arrows, the title of what is shown, a date picker,
	the quick-add box, on the month Write, and last the layout switcher (Day, Week, Month, Schedule). Below it, the filter warning when there is one.
-->
<script lang="ts">
	import { icon } from './icon'
	import type { CalendarModel } from './model.svelte'
	import { openModeMenu } from './mode-menu'
	import { MODES } from '@oxidian/calendar'

	interface Props {
		model: CalendarModel
		/** Opens the handwriting screen (month view only). */
		onwrite?: () => void
	}

	let { model, onwrite }: Props = $props()

	let picker: HTMLInputElement | undefined = $state()
	const modeName = $derived(MODES.find((m) => m.mode === model.mode)?.name ?? '')

	/** Opens the browser's date picker; where `showPicker` is missing, the input takes focus instead. */
	function pick() {
		if (!picker) return
		picker.value = model.focusDay()
		try {
			picker.showPicker()
		} catch {
			// RECOVER: older WebViews have no showPicker (or refuse it outside a gesture): focusing the
			// field still lets the date be typed or picked.
			picker.focus()
		}
	}
</script>

<div class="oxc-toolbar" class:is-narrow={model.narrow}>
	<button class="oxc-today" onclick={() => model.nav.today()}>Today</button>
	<div class="oxc-arrows">
		<button class="clickable-icon" aria-label="Previous" onclick={() => model.nav.previous()} {@attach icon('lucide-chevron-left')}></button>
		<button class="clickable-icon" aria-label="Next" onclick={() => model.nav.next()} {@attach icon('lucide-chevron-right')}></button>
	</div>
	<div class="oxc-title">
		<span class="oxc-title-text">{model.title}</span>
		{#if model.badge}<span class="oxc-badge">{model.badge}</span>{/if}
	</div>
	<span class="oxc-picker">
		<button class="clickable-icon" aria-label="Go to a date" onclick={pick} {@attach icon('lucide-calendar-search')}></button>
		<input
			bind:this={picker}
			class="oxc-picker-input"
			type="date"
			tabindex="-1"
			aria-label="Date to go to"
			onchange={(e) => {
				const value = e.currentTarget.value
				if (/^\d{4}-\d{2}-\d{2}$/.test(value)) model.nav.jump(value)
			}}
		/>
	</span>
	<div class="oxc-spacer"></div>
	<button class="oxc-quick" onclick={() => model.quickAdd(model.focusDay())}>
		<span class="oxc-sr-only">Quick add an event</span>
		<span class="oxc-quick-hint">7 AM jogging</span>
		<span class="oxc-quick-plus" {@attach icon('lucide-plus')}></span>
	</button>
	{#if onwrite}
		<button class="oxc-write" onclick={onwrite}>
			<span class="oxc-sr-only">Write on the calendar</span>
			<span {@attach icon('lucide-pen-line')}></span>{#if !model.narrow}Write{/if}
		</button>
	{/if}
	<!--
		Last in the bar and as wide as the longest layout name, so it stays put when the layout changes
		and a second click lands on it again. Write, which only Month has, sits to its left for the same reason.
	-->
	<button class="oxc-mode" aria-haspopup="menu" aria-label="Layout: {modeName}" onclick={(e) => openModeMenu(model, e.currentTarget)}>
		<span class="oxc-mode-names">
			{#each MODES as m (m.mode)}
				<span class="oxc-mode-name" class:is-shown={m.mode === model.mode} aria-hidden="true">{m.name}</span>
			{/each}
		</span>
		<span class="oxc-mode-caret" {@attach icon('lucide-chevron-down')}></span>
	</button>
</div>
{#if model.warning}
	<div class="oxc-warning" role="note"><span {@attach icon('lucide-filter')}></span>{model.warning}</div>
{/if}

<style>
	.oxc-toolbar {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-2) var(--size-4-3);
		flex-wrap: wrap;
	}
	.oxc-today {
		border-radius: var(--radius-l);
	}
	.oxc-arrows {
		display: flex;
	}
	.oxc-title {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		min-width: 0;
	}
	.oxc-title-text {
		font-size: var(--font-ui-large);
		font-weight: var(--font-medium);
		white-space: nowrap;
	}
	.oxc-badge {
		font-size: var(--font-ui-smaller);
		padding: 1px var(--size-4-1);
		border-radius: var(--radius-s);
		background: var(--background-modifier-hover);
		color: var(--text-muted);
		white-space: nowrap;
	}
	.oxc-picker {
		position: relative;
		display: inline-flex;
	}
	/* Kept in the page (showPicker needs a rendered input) but out of sight under its button. */
	.oxc-picker-input {
		position: absolute;
		inset: 0;
		opacity: 0;
		pointer-events: none;
		width: 100%;
	}
	.oxc-spacer {
		flex: 1;
	}
	.oxc-quick {
		display: inline-flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--size-4-4);
		min-width: 11em;
		border-radius: var(--radius-xl, 999px);
		background: var(--background-modifier-form-field);
		color: var(--text-faint);
	}
	.oxc-quick-plus {
		display: inline-flex;
		color: var(--text-muted);
	}
	.oxc-mode {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		border-radius: var(--radius-l);
		--icon-size: var(--icon-xs);
	}
	/* Every name in one grid cell: the cell takes the widest, only the current one is visible. */
	.oxc-mode-names {
		display: inline-grid;
		text-align: start;
	}
	.oxc-mode-name {
		grid-area: 1 / 1;
		visibility: hidden;
	}
	.oxc-mode-name.is-shown {
		visibility: visible;
	}
	.oxc-mode-caret {
		display: inline-flex;
		color: var(--text-muted);
	}
	.oxc-write {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
	}
	.is-narrow .oxc-quick {
		min-width: 0;
		flex: 1 1 100%;
		order: 10;
	}
	.is-narrow .oxc-title-text {
		font-size: var(--font-ui-medium);
	}
	.oxc-warning {
		display: flex;
		align-items: center;
		gap: var(--size-4-1);
		padding: 0 var(--size-4-3) var(--size-4-2);
		font-size: var(--font-ui-smaller);
		color: var(--text-warning);
		--icon-size: var(--icon-xs);
	}
</style>
