<!--
	Makes an access, or changes one: its name and colour, what chats may do in which folders, and when it ends. What each
	row of the folder list says and what a choice changes is worked out in `folders.ts`.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import TextInput from '../../../ui/TextInput.svelte'
	import Toggle from '../../../ui/Toggle.svelte'
	import { hasEnd } from '@oxidian/protocol'
	import { tick } from 'svelte'
	import { treeKey, type FolderChoice, type FolderRow } from './folders'
	import type { AgentsModel, FormEnd } from './model.svelte'
	import { CHOICES, cut, DAY_CHOICES, foldersSummary, FORM, HIDDEN, hiddenLine, LEFT_OUT, NO_END_UPDATE, runsOut, UPDATE_SERVER, whatComes, wholeVaultWarning } from './wording'

	interface Props {
		model: AgentsModel
	}
	let { model }: Props = $props()

	const form = $derived(model.form)
	/** The access being changed; null for a new one. */
	const agent = $derived(model.agent)

	function icon(el: HTMLElement, name: string) {
		setIcon(el, name)
		return { update: (next: string) => setIcon(el, next) }
	}
	const searching = $derived(!!form.query.trim())
	const isOpen = (row: FolderRow) => form.open.has(row.path) || searching

	let treeEl = $state<HTMLElement | null>(null)
	/** The row the keyboard was last on: Tab reaches the list there, once, rather than stopping at every folder. */
	let last = $state('')
	const active = $derived(form.rows.some((r) => r.path === last) ? last : (form.rows[0]?.path ?? ''))
	const warning = $derived(wholeVaultWarning(form.chosen))
	const keptOut = $derived(form.chosen.some((f) => f.level === 'hidden'))

	/** A folder's row on screen. */
	const rowOf = (path: string) => treeEl?.querySelectorAll<HTMLElement>('[role="treeitem"]')[form.rows.findIndex((r) => r.path === path)]

	/** The arrow keys and the rest, on a row itself: in its menu they are the menu's. */
	async function onKey(event: KeyboardEvent) {
		if ((event.target as HTMLElement).getAttribute('role') !== 'treeitem') return
		const move = treeKey(event.key, form.rows, active, (path) => form.open.has(path), searching)
		if (!move) return
		event.preventDefault()
		if ('toggle' in move) form.toggle(move.toggle)
		if ('go' in move) last = move.go
		await tick()
		const row = rowOf(active)
		if ('choose' in move) row?.querySelector('select')?.focus()
		else row?.focus()
	}

	let newButton = $state<HTMLButtonElement | null>(null)
	/** The path a new folder starts with is where the person is: the caret goes behind it. */
	function typing(el: HTMLInputElement) {
		el.focus()
		el.setSelectionRange(el.value.length, el.value.length)
	}
	/** Adds the folder and goes to its row, where what chats may do in it can be changed. */
	async function addFolder() {
		const path = form.addTyped()
		if (path === null) return
		last = path
		await tick()
		rowOf(path)?.focus()
	}
	async function noFolder() {
		form.typed = null
		await tick()
		newButton?.focus()
	}

	let hiddenInput = $state<HTMLInputElement | null>(null)
	/** Takes a hidden folder off the list; the row goes, so the keyboard goes to the field below it. */
	async function closeHidden(entry: string) {
		form.removeHidden(entry)
		await tick()
		hiddenInput?.focus()
	}

	/** The menu's value for when it ends, both ways. */
	const readEnd = (value: string): FormEnd => (value === 'never' || value === 'as-it-was' ? value : Number(value))
	const cancel = () => void (agent ? model.show({ at: 'agent', id: agent.agentId }) : model.back())
</script>

<h3 class="oxidian-agent-title" tabindex="-1">{agent ? `Change ${cut(agent.name)}` : 'New access'}</h3>
<SettingItem name="Name" description={FORM.name}>
	<input type="color" aria-label="Colour" bind:value={form.color} />
	<TextInput label="Name" value={form.name} placeholder="Claude" onchange={(v) => (form.name = v)} />
</SettingItem>

<SettingItem name="Folders" description={FORM.folders} />
<div class="oxidian-agent-folders">
	<input type="search" placeholder="Search folders" aria-label="Search folders" bind:value={form.query} />
	<div class="oxidian-agent-tree" role="tree" tabindex="-1" aria-label="Folders" bind:this={treeEl} onkeydown={(e) => void onKey(e)}>
		{#each form.rows as row (row.path)}
			<div
				class={['oxidian-agent-folder', `is-${row.choice}`, { 'is-chosen': row.from === row.path }]}
				role="treeitem"
				tabindex={row.path === active ? 0 : -1}
				onfocusin={() => (last = row.path)}
				aria-selected={row.choice !== 'hidden'}
				aria-level={row.depth + 1}
				aria-expanded={row.parent ? isOpen(row) : undefined}
				style:--depth={row.depth}
			>
				{#if row.parent}
					<button class="oxidian-agent-chevron clickable-icon" tabindex="-1" aria-label={isOpen(row) ? 'Close folder' : 'Open folder'} onclick={() => form.toggle(row.path)} use:icon={isOpen(row) ? 'chevron-down' : 'chevron-right'}
					></button>
				{:else}
					<span class="oxidian-agent-chevron"></span>
				{/if}
				<span class="oxidian-agent-folder-name" aria-label={row.path || row.name}>{row.name}{#if row.missing}<span class="oxidian-agent-missing">not in the vault yet</span>{/if}</span>
				<select class="dropdown" tabindex={row.path === active ? 0 : -1} aria-label={`What chats may do in ${row.path || 'the whole vault'}`} value={row.choice} onchange={(e) => form.choose(row.path, e.currentTarget.value as FolderChoice)}>
					{#each CHOICES as { choice, label } (choice)}
						<option value={choice} disabled={choice === 'read' && row.proposedAbove}>{label}</option>
					{/each}
				</select>
			</div>
		{:else}
			<p class="oxidian-agent-hint">No folder matches.</p>
		{/each}
	</div>
	<div class="oxidian-agent-new">
		{#if form.typed === null}
			<button bind:this={newButton} onclick={() => form.newFolder(active)}>New folder…</button>
		{:else}
			<input
				type="text"
				spellcheck="false"
				aria-label="New folder"
				aria-describedby="oxidian-agent-new-hint"
				placeholder="Projects/Site"
				bind:value={form.typed}
				use:typing
				onkeydown={(e) => {
					// (Not a held one: it may still be the Enter on "New folder…", and the field starts with the folder above.)
					if (e.key === 'Enter' && !e.repeat && !e.isComposing) void addFolder()
				}}
			/>
			<button disabled={!form.typed.trim()} onclick={() => void addFolder()}>Add</button>
			<button onclick={() => void noFolder()}>Cancel</button>
			<span class="oxidian-agent-hint" id="oxidian-agent-new-hint">{FORM.newFolder}</span>
		{/if}
	</div>
	<p class="oxidian-agent-hint" aria-live="polite">{foldersSummary(form.chosen)}</p>
	{#if warning}<p class="oxidian-agent-hint is-warning">{warning}</p>{/if}
	{#each whatComes(form.hidden, agent ? agent.includePrivate : model.privateToo) as said (said)}<p class="oxidian-agent-hint">{said}</p>{/each}
	{#if form.rows.some((r) => r.proposedAbove)}<p class="oxidian-agent-hint">{FORM.proposedAbove}</p>{/if}
	{#if keptOut}<p class="oxidian-agent-hint">{FORM.rename}</p>{/if}
	{#if agent && model.work.leftOutOf === agent.agentId && !agent.includePrivate}<p class="oxidian-agent-hint">{LEFT_OUT}</p>{/if}
</div>

<SettingItem name="Hidden folders" description={HIDDEN.about} />
<div class="oxidian-agent-folders">
	{#if model.knowsHidden === false}
		<p class="oxidian-agent-hint">{UPDATE_SERVER}</p>
	{:else}
		{#if form.hidden.length}
			<ul class="oxidian-agent-hidden">
				{#each form.hidden as entry (entry)}
					<li>
						<span class="oxidian-agent-folder-name" aria-label={entry}>{hiddenLine(entry)}</span>
						<button aria-label={`Remove ${entry}`} onclick={() => void closeHidden(entry)}>Remove</button>
					</li>
				{/each}
			</ul>
			<p class="oxidian-agent-hint">{HIDDEN.inside}</p>
		{/if}
		<div class="oxidian-agent-new">
			<input
				bind:this={hiddenInput}
				type="text"
				spellcheck="false"
				autocapitalize="off"
				aria-label="Hidden folder"
				aria-describedby="oxidian-agent-hidden-hint"
				placeholder=".scratch"
				bind:value={form.hiddenTyped}
				onkeydown={(e) => {
					if (e.key === 'Enter' && !e.repeat && !e.isComposing) form.addHidden()
				}}
			/>
			<button aria-label="Add hidden folder" disabled={!form.hiddenTyped.trim()} onclick={() => form.addHidden() && hiddenInput?.focus()}>Add</button>
		</div>
		<p class="oxidian-agent-hint" id="oxidian-agent-hidden-hint">{HIDDEN.hint}</p>
		<p class="oxidian-agent-hint">{HIDDEN.runs}</p>
	{/if}
</div>
{#if form.hidden.length}
	<SettingItem name="Keep files there exactly as written" description={HIDDEN.exact}>
		<Toggle label="Keep files in hidden folders exactly as written" checked={form.hiddenExact} onchange={(v) => (form.hiddenExact = v)} />
	</SettingItem>
{/if}
<SettingItem name="Ends" description={FORM.end}>
	<select class="dropdown" aria-label="When it ends" value={String(form.end)} onchange={(e) => (form.end = readEnd(e.currentTarget.value))}>
		{#if agent && hasEnd(agent.expires)}
			<option value="as-it-was">{agent.expires > model.now ? `As it is (${runsOut(agent.expires, model.now)})` : 'As it is (ended)'}</option>
		{/if}
		<option value="never">Never</option>
		{#each DAY_CHOICES as choice (choice.days)}
			<option value={String(choice.days)}>{agent ? `${choice.label} from now` : `After ${choice.label.toLowerCase()}`}</option>
		{/each}
	</select>
</SettingItem>
{#if model.noEndRefused && form.end === 'never'}
	<p class="oxidian-agent-hint is-warning" role="status">{NO_END_UPDATE}</p>
{/if}
<div class="modal-button-container">
	{#if form.problem}
		<span class="oxidian-agent-hint">{form.problem}</span>
	{/if}
	<button onclick={cancel}>Cancel</button>
	<button class="mod-cta" disabled={model.busy || !!form.problem} onclick={() => void model.save()}>{agent ? 'Save' : 'Give access'}</button>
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
	.oxidian-agent-new {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxidian-agent-new input {
		flex: 1 1 12em;
		min-width: 0;
	}
	.oxidian-agent-hidden {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.oxidian-agent-hidden li {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		min-height: 34px;
		padding-block: var(--size-2-1);
	}
	/* Its last part says which folder it is: whole, on a phone too. */
	.oxidian-agent-hidden .oxidian-agent-folder-name {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	:global(body.is-mobile) .oxidian-agent-hidden li {
		min-height: 44px;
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
		padding-inline: calc(8px + var(--depth) * 16px) var(--size-4-2);
	}
	.oxidian-agent-folder:focus-visible {
		outline: 2px solid var(--background-modifier-border-focus);
		outline-offset: -2px;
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
	/* On a phone: buttons a finger can hit, and the room for them taken from the steps and the menus, not the names. */
	:global(body.is-mobile) .oxidian-agent-folder {
		gap: 0;
		min-height: 44px;
		padding-inline: calc(var(--depth) * 8px) var(--size-4-1);
	}
	:global(body.is-mobile) .oxidian-agent-chevron {
		width: 36px;
		height: 44px;
	}
	:global(body.is-mobile) .oxidian-agent-folder select {
		width: auto;
		padding-inline: var(--size-4-2) var(--size-4-5);
		font-size: var(--font-ui-smaller);
		background-position: right var(--size-2-2) center;
	}
	:global(body.is-mobile) .oxidian-agent-chevron :global(svg) {
		width: 18px;
		height: 18px;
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
	.oxidian-agent-hint.is-warning {
		color: var(--text-warning);
	}
	.oxidian-agent-tree .oxidian-agent-hint {
		padding: var(--size-4-3);
	}
	.modal-button-container .oxidian-agent-hint {
		margin-inline-end: auto;
		align-self: center;
	}
</style>
