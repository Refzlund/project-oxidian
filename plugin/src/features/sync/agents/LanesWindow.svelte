<!--
	The lanes waiting: which, what each file in one changes, whose version to keep where both sides changed, then merge or
	discard. Everything it decides is in `lanes-model.svelte.ts` and `lane-diff.ts`.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { DiffLine } from './lane-diff'
	import { LanesModel, type LanePorts } from './lanes-model.svelte'
	import { count, cut, keepChoices, laneChangeWord, laneLine, LANES_HELP, laneStateText, mergeButton, MOVED_ON } from './wording'

	interface Props {
		ports: LanePorts
		/** The lane, or the folder whose lane, to open first. */
		at?: { laneId?: string; base?: string }
	}
	let { ports, at = {} }: Props = $props()

	const model = untrack(() => new LanesModel(ports, at))
	onMount(() => {
		void model.load()
		return ports.onChanged(() => {
			if (!model.busy) void model.load()
		})
	})

	const mark = { added: '+', removed: '−', same: ' ', gap: '' } as const
	const said = { added: 'added', removed: 'removed', same: undefined, gap: undefined } as const
	const lineText = (line: DiffLine) => (line.kind === 'gap' ? `${count(Number(line.text), 'line')} the same` : line.text)
</script>

<p class="oxidian-lane-note">{LANES_HELP}</p>
{#if model.error}
	<p class="oxidian-lane-error">{model.error}</p>
{:else if !model.loaded}
	<p class="oxidian-lane-note">Loading…</p>
{:else if !model.lanes.length}
	<p class="oxidian-lane-note">No lanes are waiting.</p>
{/if}
{#each model.lanes as lane (lane.laneId)}
	<SettingItem name={cut(lane.name)} description={laneLine(lane, model.now)}>
		{#if lane.laneId !== model.selected}
			<button disabled={model.busy} onclick={() => void model.open(lane.laneId)}>Look</button>
		{/if}
	</SettingItem>
	{#if lane.laneId === model.selected}
		<ul class="oxidian-lane-files">
			{#each model.files as file (file.path)}
				{@const shown = model.shown.get(file.path)}
				<li>
					<div class="oxidian-lane-file">
						<input type="checkbox" aria-label={`Merge ${file.path}`} checked={!model.left.has(file.path)} onchange={(e) => model.include(file.path, e.currentTarget.checked)} />
						<span class={['oxidian-lane-change', `is-${file.change}`]}>{laneChangeWord(file)}</span>
						<span class="oxidian-lane-path">
							{file.path}
							{#if model.movedOn.has(file.path)}<span class="oxidian-lane-state is-moved">{MOVED_ON}</span>{/if}
							{#if laneStateText(file, lane.base)}<span class="oxidian-lane-state">{laneStateText(file, lane.base)}</span>{/if}
						</span>
						{#if file.state === 'conflict'}
							<select class="dropdown" aria-label={`Which version of ${file.path} to keep`} value={model.keep.get(file.path) ?? ''} onchange={(e) => model.choose(file.path, e.currentTarget.value)}>
								{#each keepChoices(file, lane.base) as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
							</select>
						{/if}
						<button aria-expanded={!!shown} onclick={() => void model.toggle(file)}>{shown ? 'Hide' : 'Show'}</button>
						{#if file.change !== 'deleted'}<button onclick={() => model.openFile(file)}>Open</button>{/if}
					</div>
					{#if shown?.error}
						<p class="oxidian-lane-error">{shown.error}</p>
					{:else if shown && !shown.parts}
						<p class="oxidian-lane-note">Loading…</p>
					{:else if shown?.parts}
						{#each shown.parts as part, p (p)}
							{#if part.title}<h5>{part.title}</h5>{/if}
							{#if !part.lines}
								<p class="oxidian-lane-note">Too much changed to show here. Open it instead.</p>
							{:else if part.lines.length}
								<div class="oxidian-lane-diff">
									{#each part.lines as line, i (i)}
										<div class={`is-${line.kind}`}><span class="oxidian-lane-mark" aria-label={said[line.kind]}>{mark[line.kind]}</span><span>{lineText(line)}</span></div>
									{/each}
								</div>
							{/if}
						{:else}
							<p class="oxidian-lane-note">This isn't a text, so its change can't be shown here. Open it instead.</p>
						{/each}
					{/if}
				</li>
			{:else}
				<li class="oxidian-lane-note">It has changed nothing yet.</li>
			{/each}
		</ul>
		<div class="modal-button-container">
			<button class="mod-warning" disabled={model.busy} onclick={() => void model.discard()}>Discard</button>
			<button class="mod-cta" disabled={model.busy || !model.ready.length} onclick={() => void model.merge()}>{mergeButton(model.ready.length)}</button>
		</div>
	{/if}
{/each}

<style>
	/* As the AI access window has it: only one of the two is ever loaded with its styles for sure. */
	:global(.modal.oxidian-agents-modal) {
		width: min(760px, 94vw);
	}
	.oxidian-lane-file select {
		max-width: 15em;
	}
	.modal-button-container {
		margin-bottom: var(--size-4-3);
	}
	.oxidian-lane-note,
	.oxidian-lane-state {
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-lane-state {
		display: block;
	}
	.oxidian-lane-state.is-moved {
		color: var(--text-warning);
	}
	.oxidian-lane-error {
		color: var(--text-error);
	}
	.oxidian-lane-files {
		margin: 0 0 var(--size-4-3);
		padding: 0;
		list-style: none;
	}
	.oxidian-lane-file {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-1) 0;
	}
	.oxidian-lane-path {
		flex: 1 1 12em;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.oxidian-lane-change {
		flex: none;
		padding: 0 var(--size-4-2);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		background: var(--background-modifier-hover);
		border-radius: var(--radius-l);
	}
	.oxidian-lane-change.is-new {
		color: var(--color-green);
		background: rgba(var(--color-green-rgb), 0.15);
	}
	.oxidian-lane-change.is-deleted {
		color: var(--color-red);
		background: rgba(var(--color-red-rgb), 0.15);
	}
	h5 {
		margin: var(--size-4-2) 0 var(--size-4-1);
		font-size: var(--font-ui-small);
	}
	.oxidian-lane-diff {
		max-height: 24em;
		margin-bottom: var(--size-4-2);
		overflow: auto;
		font-family: var(--font-monospace);
		font-size: var(--font-ui-smaller);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		user-select: text;
	}
	.oxidian-lane-diff > div {
		display: flex;
		padding: 0 var(--size-4-2);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.oxidian-lane-mark {
		flex: none;
		width: 1.4em;
		user-select: none;
	}
	.oxidian-lane-diff > .is-added {
		background: rgba(var(--color-green-rgb), 0.15);
	}
	.oxidian-lane-diff > .is-removed {
		background: rgba(var(--color-red-rgb), 0.15);
	}
	.oxidian-lane-diff > .is-gap {
		color: var(--text-muted);
		background: var(--background-secondary);
	}
</style>
