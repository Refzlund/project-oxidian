<!--
	"Choose what to keep" (vault/install/keep.svelte.ts): the vault's folders and files, a level at a time or by search,
	each with what this phone does with it: Keep on this device, On demand, or Don't keep. A row's own choice is shown
	plainly; what it inherits from its folder, dimmed. Only "Keep" comes down with the install; Oxidian applies the rest
	when it joins.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import Button from '#lib/components/Button.svelte'
	import Field from '#lib/components/Field.svelte'
	import Icon from '#lib/components/Icon.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { install } from '#lib/vault/install/install.svelte.ts'
	import { keepSummary, megabytes } from '#lib/vault/install/install-text.ts'
	import { KEEP_CHOICES, QUIET_CHOICES } from '#lib/vault/install/keep-tree.ts'
	import { keep } from '#lib/vault/install/keep.svelte.ts'
	import type { KeepEntry, KeepMode } from '#lib/native/contract.ts'

	$effect(() => install.follow())
	$effect(() => void keep.start())

	const choices = $derived(install.state?.keep ?? [])
	const anyDemand = $derived(choices.some((c) => c.mode === 'demand'))
	let query = $state('')

	/** @description A row's second line: what a folder holds, or a file's size. */
	function detail(entry: KeepEntry): string {
		if (!entry.folder) return megabytes(entry.size)
		const files = entry.files === 1 ? '1 file' : `${entry.files.toLocaleString('en-US')} files`
		return `${files} · ${megabytes(entry.size)}`
	}

	/** @description Back to the confirm screen. */
	function back() {
		if (history.length > 1) history.back()
		else void goto('/vault/install')
	}
</script>

<TopBar title="What to keep" onback={back} />

<main class="keep">
	<p class="small">Choose what this phone keeps. <strong>On demand</strong> files download when you open them; <strong>Don’t keep</strong> leaves them off this phone. Oxidian keeps to this when it starts.</p>
	<div class="head">
		<span>{keepSummary(choices)}</span>
		{#if choices.length}<Button variant="text" onclick={() => void keep.everything()}>Keep everything</Button>{/if}
	</div>
	<Field label="Search the vault" bare type="search" placeholder="Search folders and files" bind:value={query} oninput={() => void keep.search(query)} autocomplete="off" />

	{#if keep.error}<p class="error" role="alert">{keep.error}</p>{/if}

	<ul class="tree" aria-label="The vault's folders and files">
		{#if keep.found}
			{#each keep.found as entry (entry.path)}
				{@render row(entry, 0, false, true)}
			{:else}
				<li class="small">Nothing by that name.</li>
			{/each}
			{#if keep.more}<li class="small">More match: type more of the name.</li>{/if}
		{:else}
			{#each keep.rows as r (r.entry.path)}
				{@render row(r.entry, r.depth, r.open, false)}
			{/each}
		{/if}
	</ul>

	{#if anyDemand}
		<label class="quiet">
			<span>On demand files go back to placeholders after</span>
			<select
				value={String(install.state?.quietDays ?? '')}
				onchange={(e) => {
					const raw = e.currentTarget.value
					void keep.quietDays(raw === '' ? null : Number(raw))
				}}
			>
				{#each QUIET_CHOICES as choice (choice.label)}
					<option value={choice.value === null ? '' : String(choice.value)}>{choice.label}</option>
				{/each}
			</select>
		</label>
	{/if}
	<Button wide onclick={back}>Done</Button>
</main>

{#snippet row(entry: KeepEntry, depth: number, open: boolean, flat: boolean)}
	<li class="row" style:padding-left="{depth * 18}px">
		{#if entry.folder && !flat}
			<button type="button" class="name" aria-expanded={open} onclick={() => void keep.toggle(entry.path)}>
				<span class="arrow" class:open><Icon name="forward" /></span>
				<span>{entry.name}</span>
			</button>
		{:else}
			<span class="name"><Icon name={entry.folder ? 'folder' : 'notes'} /><span>{flat ? entry.path : entry.name}</span></span>
		{/if}
		<span class="detail">{detail(entry)}</span>
		<select
			class:inherited={!entry.own}
			aria-label="What this phone keeps of {entry.name}{entry.own ? '' : ' (as its folder)'}"
			value={entry.mode}
			onchange={(e) => void keep.choose(entry.path, e.currentTarget.value as KeepMode)}
		>
			{#each KEEP_CHOICES as choice (choice.value)}
				<option value={choice.value}>{choice.label}</option>
			{/each}
		</select>
	</li>
{/snippet}

<style>
	.keep {
		max-width: 560px;
		margin: 0 auto;
		padding: 8px 20px calc(var(--safe-bottom) + 24px);
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-weight: 600;
	}
	.tree {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}
	.row {
		display: grid;
		grid-template-columns: 1fr auto;
		grid-template-rows: auto auto;
		column-gap: 10px;
		align-items: center;
		padding-top: 8px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--outline-variant, var(--outline));
	}
	.name {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		border: none;
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		padding: 0;
	}
	.name span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.detail {
		grid-column: 1;
		font-size: 13px;
		color: var(--muted);
	}
	select {
		grid-column: 2;
		grid-row: 1 / span 2;
		min-height: 40px;
		border-radius: var(--radius-s);
		border: 1px solid var(--outline);
		background: var(--bg);
		color: inherit;
		padding: 0 8px;
	}
	/* Inherited from its folder: the same choice, dimmed. */
	select.inherited {
		color: var(--muted);
		border-style: dashed;
	}
	.quiet {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font-size: 14px;
	}
	.small {
		font-size: 14px;
		color: var(--muted);
		margin: 0;
	}
	.error {
		padding: 12px 14px;
		border-radius: var(--radius-s);
		background: var(--danger-container);
		color: var(--danger);
		margin: 0;
	}

	/* Right while closed, down while open. */
	.arrow {
		display: inline-flex;
	}

	.arrow.open {
		transform: rotate(90deg);
	}
</style>
