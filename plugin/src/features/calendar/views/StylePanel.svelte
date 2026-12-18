<!--
	The Style panel, opened from the Style button in a calendar's Bases toolbar (style-button.ts): the
	view's Style rules (@oxidian/calendar views/style-rules.ts), each built like a filter ("Nationality is Danish", or none for
	every entry) with what it does to the entries it matches: icons and text before the title, and a
	colour. Every change is saved into the view; the calendar redraws as it is saved.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import { untrack } from 'svelte'
	import { drawIcon, pickIcon } from '../../drawings/icon-picker'
	import { FLAG_FONT } from './flag-font'
	import { icon } from './icon'
	import ConditionsEditor from './ConditionsEditor.svelte'
	import { newRule, type StyleRule } from '@oxidian/calendar'

	interface Props {
		app: App
		/** The rules as saved. */
		rules: StyleRule[]
		/** The properties a condition can compare: Bases ids with their names as Bases shows them. */
		properties: { id: string; name: string }[]
		/** Saves every rule, in order. */
		onchange: (rules: StyleRule[]) => void
	}

	let { app, rules: saved, properties, onchange }: Props = $props()

	// The panel edits its own copy of the rules it opened with, and saves it whole after each change.
	let rules = $state<StyleRule[]>(untrack(() => structuredClone(saved)))

	const save = () => onchange($state.snapshot(rules) as StyleRule[])

	async function addIcon(rule: StyleRule) {
		const picking = pickIcon(app)
		// The picker opens at once; give it the flag font too, so its flags aren't letters on Windows.
		const modal = [...activeDocument.querySelectorAll<HTMLElement>('.modal-container')].at(-1)
		modal?.style.setProperty('font-family', `"${FLAG_FONT}", var(--font-interface)`)
		const picked = await picking
		if (!picked) return
		rule.icons.push(picked)
		save()
	}

	function move(index: number, by: number) {
		const to = index + by
		if (to < 0 || to >= rules.length) return
		const [rule] = rules.splice(index, 1)
		rules.splice(to, 0, rule)
		save()
	}
</script>

<div class="oxc-style">
	{#if !rules.length}
		<p class="oxc-style-empty">No styles yet. A style changes the entries it matches: an icon or text before their title, or their colour.</p>
	{/if}

	{#each rules as rule, r (r)}
		<section class="oxc-style-rule">
			<div class="oxc-style-head">
				<span class="oxc-style-title">Style {r + 1}</span>
				<span class="oxc-style-spacer"></span>
				<button class="clickable-icon" aria-label="Move up" disabled={r === 0} onclick={() => move(r, -1)} {@attach icon('lucide-arrow-up')}></button>
				<button class="clickable-icon" aria-label="Move down" disabled={r === rules.length - 1} onclick={() => move(r, 1)} {@attach icon('lucide-arrow-down')}></button>
				<button
					class="clickable-icon"
					aria-label="Delete style"
					onclick={() => {
						rules.splice(r, 1)
						save()
					}}
					{@attach icon('lucide-trash-2')}
				></button>
			</div>

			<ConditionsEditor {rule} {properties} onchange={save} />

			<div class="oxc-style-then">
				<div class="oxc-style-row">
					<span class="oxc-style-label">Icons</span>
					<div class="oxc-style-icons">
						{#each rule.icons as value, i (i)}
							<button
								class="oxc-style-icon"
								aria-label="Remove icon"
								title="Remove"
								onclick={() => {
									rule.icons.splice(i, 1)
									save()
								}}><span {@attach (el) => drawIcon(el, value)}></span></button
							>
						{/each}
						<button class="clickable-icon" aria-label="Add icon" onclick={() => void addIcon(rule)} {@attach icon('lucide-smile-plus')}></button>
					</div>
				</div>
				<label class="oxc-style-row">
					<span class="oxc-style-label">Text before</span>
					<input type="text" placeholder="None" bind:value={rule.prefix} oninput={save} />
				</label>
				<div class="oxc-style-row">
					<span class="oxc-style-label">Colour</span>
					<input type="color" value={rule.color || '#4f6bed'} oninput={(e) => ((rule.color = e.currentTarget.value), save())} aria-label="Colour" class:is-unset={!rule.color} />
					{#if rule.color}
						<button
							class="clickable-icon"
							aria-label="Keep the entry's own colour"
							onclick={() => {
								rule.color = ''
								save()
							}}
							{@attach icon('lucide-x')}
						></button>
					{:else}
						<span class="oxc-style-hint">Unchanged</span>
					{/if}
				</div>
			</div>
		</section>
	{/each}

	<button
		class="oxc-style-add"
		onclick={() => {
			rules.push(newRule())
			save()
		}}><span {@attach icon('lucide-plus')}></span>Add style</button
	>
</div>

<style>
	.oxc-style {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-style-empty {
		margin: 0;
		color: var(--text-muted);
	}
	.oxc-style-rule {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		padding: var(--size-4-2);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		background: var(--background-secondary);
	}
	.oxc-style-head,
	.oxc-style-row {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-style-spacer {
		flex: 1;
	}
	.oxc-style-title {
		font-weight: var(--font-semibold);
	}
	.oxc-style-then {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		padding-top: var(--size-4-2);
		border-top: 1px solid var(--background-modifier-border);
	}
	.oxc-style-label {
		flex: none;
		width: 6.5em;
		color: var(--text-muted);
	}
	.oxc-style-row input[type='text'] {
		flex: 1;
	}
	.oxc-style-icons {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--size-4-1);
	}
	.oxc-style-icon {
		padding: 2px 6px;
		font-size: 1.2em;
		--icon-size: var(--icon-s);
	}
	input[type='color'].is-unset {
		opacity: 0.4;
	}
	.oxc-style-hint {
		color: var(--text-faint);
	}
	.oxc-style-add {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		background: none;
		box-shadow: none;
		color: var(--text-muted);
		--icon-size: var(--icon-xs);
	}
	.oxc-style-add:hover {
		color: var(--text-normal);
	}
</style>
