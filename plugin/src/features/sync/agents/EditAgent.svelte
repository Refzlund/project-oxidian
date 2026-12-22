<!--
	Makes an agent, or changes one: its name and colour, what it may do in which folders, and how long it lasts. What each
	row of the folder list says and what a choice changes is worked out in `folders.ts`.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import TextInput from '../../../ui/TextInput.svelte'
	import Toggle from '../../../ui/Toggle.svelte'
	import type { Level } from '@oxidian/protocol'
	import type { FolderRow } from './folders'
	import type { AgentsModel } from './model.svelte'
	import { DAY_CHOICES, foldersSummary, FORM, LEVELS, runsOut } from './wording'

	interface Props {
		model: AgentsModel
	}
	let { model }: Props = $props()

	const form = $derived(model.form)
	/** The agent being changed; null for a new one. */
	const agent = $derived(model.agent)

	function icon(el: HTMLElement, name: string) {
		setIcon(el, name)
		return { update: (next: string) => setIcon(el, next) }
	}
	const isOpen = (row: FolderRow) => form.open.has(row.path) || !!form.query.trim()
	const cancel = () => void (agent ? model.show({ at: 'agent', id: agent.agentId }) : model.back())
</script>

<h3 class="oxidian-agent-title">{agent ? `Change ${agent.name}` : 'New agent'}</h3>
<SettingItem name="Name" description={FORM.name}>
	<input type="color" aria-label="Colour" bind:value={form.color} />
	<TextInput label="Name" value={form.name} placeholder="Claude" onchange={(v) => (form.name = v)} />
</SettingItem>

<SettingItem name="Folders" description={FORM.folders} />
<div class="oxidian-agent-folders">
	<input type="search" placeholder="Search folders" aria-label="Search folders" bind:value={form.query} />
	<div class="oxidian-agent-tree" role="tree" aria-label="Folders">
		{#each form.rows as row (row.path)}
			<div
				class={['oxidian-agent-folder', `is-${row.level}`, { 'is-chosen': row.from === row.path }]}
				role="treeitem"
				aria-selected={row.level !== 'hidden'}
				aria-level={row.depth + 1}
				aria-expanded={row.parent ? isOpen(row) : undefined}
				style:padding-left="{8 + row.depth * 16}px"
			>
				{#if row.parent}
					<button class="oxidian-agent-chevron clickable-icon" aria-label={isOpen(row) ? 'Close folder' : 'Open folder'} onclick={() => form.toggle(row.path)} use:icon={isOpen(row) ? 'chevron-down' : 'chevron-right'}
					></button>
				{:else}
					<span class="oxidian-agent-chevron"></span>
				{/if}
				<span class="oxidian-agent-folder-name" aria-label={row.path || row.name}>{row.name}{#if row.missing}<span class="oxidian-agent-missing">not in the vault yet</span>{/if}</span>
				<select class="dropdown" aria-label={`What the agent may do in ${row.path || 'the whole vault'}`} value={row.level} onchange={(e) => form.choose(row.path, e.currentTarget.value as Level)}>
					{#each LEVELS as choice (choice.level)}
						<option value={choice.level}>{choice.label}</option>
					{/each}
				</select>
			</div>
		{:else}
			<p class="oxidian-agent-hint">No folder matches.</p>
		{/each}
	</div>
	<p class="oxidian-agent-hint">{foldersSummary(form.chosen)}</p>
</div>
<SettingItem name="A folder of its own" description={FORM.newFolder}>
	<input
		type="text"
		spellcheck="false"
		aria-label="New folder"
		placeholder="Agents/Claude"
		bind:value={form.typed}
		onkeydown={(e) => {
			if (e.key === 'Enter') form.addTyped()
		}}
	/>
	<button disabled={!form.typed.trim()} onclick={() => form.addTyped()}>Add</button>
</SettingItem>
<SettingItem name="Also my Private notes" description={FORM.includePrivate}>
	<Toggle label="Also my Private notes" checked={form.includePrivate} onchange={(v) => (form.includePrivate = v)} />
</SettingItem>
<SettingItem name="How long it lasts" description={FORM.days}>
	<select class="dropdown" aria-label="How long it lasts" value={form.days === null ? '' : String(form.days)} onchange={(e) => (form.days = e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}>
		{#if agent}
			<option value="">{agent.expires > model.now ? `As it is (runs out ${runsOut(agent.expires, model.now)})` : 'As it is (ran out)'}</option>
		{/if}
		{#each DAY_CHOICES as choice (choice.days)}
			<option value={String(choice.days)}>{agent ? `${choice.label} from now` : choice.label}</option>
		{/each}
	</select>
</SettingItem>
<div class="modal-button-container">
	{#if form.problem}
		<span class="oxidian-agent-hint">{form.problem}</span>
	{/if}
	<button onclick={cancel}>Cancel</button>
	<button class="mod-cta" disabled={model.busy || !!form.problem} onclick={() => void model.save()}>{agent ? 'Save' : 'Make the agent'}</button>
</div>

<style>
	.oxidian-agent-title {
		margin: 0 0 var(--size-4-2);
		overflow-wrap: anywhere;
	}
	.oxidian-agent-folders {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		padding-bottom: var(--size-4-3);
	}
	.oxidian-agent-tree {
		max-height: min(38vh, 22em);
		overflow-y: auto;
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
	}
	.oxidian-agent-folder {
		display: flex;
		align-items: center;
		gap: var(--size-2-3);
		min-height: 34px;
		padding-inline-end: var(--size-4-2);
	}
	.oxidian-agent-folder:hover {
		background: var(--background-modifier-hover);
	}
	.oxidian-agent-folder.is-hidden .oxidian-agent-folder-name {
		color: var(--text-faint);
	}
	.oxidian-agent-folder.is-chosen .oxidian-agent-folder-name {
		font-weight: var(--font-semibold);
	}
	.oxidian-agent-folder:not(.is-chosen) select {
		color: var(--text-muted);
		box-shadow: none;
		background-color: transparent;
	}
	.oxidian-agent-chevron {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 18px;
		height: 18px;
		padding: 0;
	}
	.oxidian-agent-chevron :global(svg) {
		width: 14px;
		height: 14px;
	}
	.oxidian-agent-folder-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxidian-agent-missing {
		margin-inline-start: var(--size-4-2);
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
		font-weight: var(--font-normal);
	}
	.oxidian-agent-hint {
		margin: 0;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-agent-tree .oxidian-agent-hint {
		padding: var(--size-4-3);
	}
	.modal-button-container .oxidian-agent-hint {
		margin-inline-end: auto;
		align-self: center;
	}
</style>
