<!--
	The drawing's command palette (`command-palette.ts` orders it): a field and the commands under it, near the
	top of the editor and centred. Typing filters, the arrow keys move the highlight (over disabled commands),
	Enter or a click runs one, Escape or a press outside closes. A combobox with a listbox, as screen readers know
	it: the focus stays in the field and the highlighted row is its active descendant.
	It keeps its keys: the canvas would read a bare letter typed here as a tool's shortcut.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import { rankCommands, stepHighlight, type DrawingCommand } from './command-palette'

	interface Props {
		/** Every command there is (`relevant` and `disabled` set for the selection now). */
		commands: readonly DrawingCommand[]
		/** Ids of the commands used lately, most recent first. */
		recent: readonly string[]
		/** Runs a command; the parent then closes the palette (and adds the id to `recent`). */
		run(id: string): void
		/** Closes the palette, nothing run. */
		close(): void
	}

	let { commands, recent, run, close }: Props = $props()

	const uid = $props.id()
	let query = $state('')
	/** The highlighted command's id, as the arrow keys or the pointer chose it; null for the first that can run. */
	let chosen = $state<string | null>(null)
	let list: HTMLElement | undefined = $state()

	const ranked = $derived(rankCommands(commands, query, recent))
	const highlight = $derived.by(() => {
		const at = chosen === null ? -1 : ranked.findIndex((c) => c.id === chosen && !c.disabled)
		return at >= 0 ? at : stepHighlight(ranked, -1, 1)
	})
	const optionId = (i: number) => `${uid}-option-${i}`

	// The highlighted row kept in sight as the arrow keys move it through a list longer than the box.
	$effect(() => {
		list?.children[highlight]?.scrollIntoView?.({ block: 'nearest' })
	})

	/** Runs a command that can run. */
	function choose(command: DrawingCommand | undefined) {
		if (command && !command.disabled) run(command.id)
	}

	function onInput(e: Event) {
		query = (e.currentTarget as HTMLInputElement).value
		chosen = null
	}

	/** The arrow keys, Enter and Escape (see the top); every key stays in the palette. */
	function onKeyDown(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.isComposing) return
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault()
			const to = stepHighlight(ranked, highlight, e.key === 'ArrowDown' ? 1 : -1)
			if (to >= 0) chosen = ranked[to].id
		} else if (e.key === 'Enter') {
			e.preventDefault()
			// (A held one runs none: it may still be the Enter that opened this.)
			if (!e.repeat) choose(ranked[highlight])
		} else if (e.key === 'Escape') {
			e.preventDefault()
			close()
		}
	}

	/** Focuses the field as the palette opens. */
	const focusOnOpen = (input: HTMLInputElement) => input.focus()
</script>

<div class="oxidian-drawing-commands-layer">
	<div class="oxidian-drawing-commands-backdrop" role="presentation" onpointerdown={() => close()}></div>
	<div class="oxidian-drawing-commands" role="dialog" aria-label="Drawing commands" tabindex="-1" onkeydown={onKeyDown}>
		<input
			class="oxidian-drawing-commands-input"
			type="text"
			placeholder="Type a command…"
			aria-label="Command"
			role="combobox"
			aria-expanded="true"
			aria-autocomplete="list"
			aria-controls={`${uid}-list`}
			aria-activedescendant={highlight >= 0 ? optionId(highlight) : undefined}
			spellcheck="false"
			value={query}
			oninput={onInput}
			{@attach focusOnOpen}
		/>
		<!-- (A press on a row mustn't take the focus from the field: the keys and the active row live there.) -->
		<ul class="oxidian-drawing-commands-list" id={`${uid}-list`} role="listbox" aria-label="Commands" bind:this={list} onpointerdown={(e) => e.preventDefault()}>
			{#each ranked as command, i (command.id)}
				<!-- svelte-ignore a11y_click_events_have_key_events (the keys are the combobox's: the focus never leaves the field) -->
				<li
					class={['oxidian-drawing-command', { 'is-highlighted': i === highlight, 'is-disabled': command.disabled, 'is-relevant': command.relevant }]}
					id={optionId(i)}
					role="option"
					aria-selected={i === highlight}
					aria-disabled={command.disabled ? 'true' : undefined}
					onpointermove={() => {
						if (!command.disabled) chosen = command.id
					}}
					onclick={() => choose(command)}
				>
					<span class="oxidian-drawing-command-icon" aria-hidden="true" {@attach (span: HTMLElement) => setIcon(span, command.icon ?? '')}></span>
					<span class="oxidian-drawing-command-title">{command.title}</span>
					{#if command.shortcut}
						<kbd class="oxidian-drawing-command-shortcut">{command.shortcut}</kbd>
					{/if}
				</li>
			{/each}
		</ul>
		{#if !ranked.length}
			<div class="oxidian-drawing-commands-empty">No matching commands</div>
		{/if}
	</div>
</div>

<style>
	.oxidian-drawing-commands-layer {
		position: absolute;
		inset: 0;
		z-index: 5;
	}

	.oxidian-drawing-commands-backdrop {
		position: absolute;
		inset: 0;
	}

	.oxidian-drawing-commands {
		position: absolute;
		top: 12%;
		left: 50%;
		transform: translateX(-50%);
		width: min(480px, calc(100% - 32px));
		display: flex;
		flex-direction: column;
		padding: 6px;
		gap: 4px;
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		box-shadow: var(--shadow-s);
		font-size: var(--font-ui-small);
	}

	.oxidian-drawing-commands-input {
		width: 100%;
	}

	/* About ten rows, then it scrolls. */
	.oxidian-drawing-commands-list {
		margin: 0;
		padding: 0;
		list-style: none;
		max-height: calc(10 * 2.25em);
		overflow-y: auto;
	}

	.oxidian-drawing-command {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 2.25em;
		padding: 0 8px;
		border-radius: var(--radius-s);
		cursor: pointer;
	}

	.oxidian-drawing-command.is-highlighted {
		background: var(--background-modifier-hover);
		/* (An edge as well as a tint: the highlight must show where the tint is faint, in high contrast.) */
		box-shadow: inset 2px 0 0 var(--interactive-accent);
	}

	.oxidian-drawing-command.is-disabled {
		color: var(--text-faint);
		cursor: default;
	}

	.oxidian-drawing-command-icon {
		display: flex;
		flex: none;
		width: 16px;
		color: var(--text-muted);
		--icon-size: 16px;
	}

	.oxidian-drawing-command-title {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.oxidian-drawing-command-shortcut {
		flex: none;
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}

	.oxidian-drawing-commands-empty {
		padding: 6px 8px;
		color: var(--text-muted);
	}
</style>
