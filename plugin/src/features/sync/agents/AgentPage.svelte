<!--
	One agent: what it made since the person last looked, its folders and computers, what is written down about it, and
	what can be done with it.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { AgentChange } from '@oxidian/protocol'
	import type { AgentsModel } from './model.svelte'
	import { actionWord, agentLine, agentState, changeLine, DELETES_HELD, folderLines, LEFT_OUT, limitedText, logLine, machineLine, splitChanges } from './wording'
	import { safeColor } from './marks'
	import { formatAgo } from '../status-text'

	interface Props {
		model: AgentsModel
	}
	let { model }: Props = $props()

	const agent = $derived(model.agent)
	const work = $derived(model.work)
	const split = $derived(splitChanges(work.changes, work.seen))

	function icon(el: HTMLElement, name: string) {
		setIcon(el, name)
		return {}
	}
	const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
</script>

{#snippet files(changes: AgentChange[])}
	<ul class="oxidian-agent-files">
		{#each changes as change (change.fileId)}
			<li>
				<span class={['oxidian-agent-action', `is-${change.action}`]}>{actionWord(change)}</span>
				<span class="oxidian-agent-file">
					{#if change.action === 'deleted'}
						<span class="oxidian-agent-gone">{nameOf(change.path)}</span>
					{:else}
						<button class="oxidian-agent-open" onclick={() => model.ports.open(change.path)}>{nameOf(change.path)}</button>
					{/if}
					<span class="oxidian-agent-where">{changeLine(change, model.now)}</span>
				</span>
				{#if change.action !== 'deleted'}
					<button class="clickable-icon" aria-label="Its earlier versions" onclick={() => model.ports.history(change.path)} use:icon={'history'}></button>
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<button class="oxidian-agent-back" onclick={() => void model.back()}>All agents</button>
{#if !agent}
	<p class="oxidian-agent-note">{model.error ?? "That agent isn't there any more."}</p>
{:else}
	{@const state = agentState(agent, model.now)}
	<h3 class="oxidian-agent-title"><span class="oxidian-agent-dot" style:background={safeColor(agent.color)}></span>{agent.name}</h3>
	<p class="oxidian-agent-note">{agentLine(agent, model.now)}</p>
	{#if state === 'deletes-held'}
		<SettingItem name="Its deletes are stopped" description={DELETES_HELD}>
			<button disabled={model.busy} onclick={() => void model.allowDeletes(agent)}>Allow deletes</button>
		</SettingItem>
	{:else if state === 'limited'}
		<SettingItem name="It has to wait" description={limitedText(agent.limitedUntil!)} />
	{/if}

	<h4>What it made since you last looked</h4>
	{#if work.error}
		<p class="oxidian-agent-error">{work.error}</p>
	{:else if !work.loaded}
		<p class="oxidian-agent-note">Loading…</p>
	{:else if split.fresh.length}
		{@render files(split.fresh)}
	{:else}
		<p class="oxidian-agent-note">Nothing new.</p>
	{/if}
	{#if split.earlier.length}
		<details open={!split.fresh.length}>
			<summary>Before that ({split.earlier.length}{work.next === undefined ? '' : '+'})</summary>
			{@render files(split.earlier)}
		</details>
	{/if}
	{#if work.next !== undefined}
		<button onclick={() => void work.more()}>Show more</button>
	{/if}
	{#if work.changes.some((c) => c.action === 'deleted')}
		<p class="oxidian-agent-note">Deleted files are under Settings → Oxidian → Sync → Recently deleted for 30 days.</p>
	{/if}

	<h4>Its folders</h4>
	<ul class="oxidian-agent-lines">
		{#each folderLines(agent.folders) as line (line.path)}<li>{line.text}</li>{/each}
	</ul>
	{#if work.leftOutOf === agent.agentId}<p class="oxidian-agent-note">{LEFT_OUT}</p>{/if}
	<p class="oxidian-agent-note">{agent.includePrivate ? 'It also sees your notes marked Private there.' : 'It never sees your notes marked Private.'}</p>

	<h4>Its computers</h4>
	{#each agent.machines as machine (machine.deviceId)}
		{@const line = machineLine(machine, model.now)}
		<SettingItem name={line.name} description={line.desc} />
	{:else}
		<p class="oxidian-agent-note">None has joined with its key yet.</p>
	{/each}
	{#if agent.machines.length && agent.ended === null}
		<p class="oxidian-agent-note">One you don't know? Give it a new key: every computer is signed out, and only the new key works.</p>
	{/if}

	{#if work.log.length}
		<details>
			<summary>What happened to it ({work.log.length})</summary>
			<ul class="oxidian-agent-lines">
				{#each work.log as entry, i (i)}<li>{logLine(entry)} <span class="oxidian-agent-where">{formatAgo(entry.at, model.now)}</span></li>{/each}
			</ul>
		</details>
	{/if}

	{#if agent.ended === null}
		<div class="modal-button-container">
			<button class="mod-warning" disabled={model.busy} onclick={() => void model.end(agent)}>End it</button>
			<button disabled={model.busy} onclick={() => void model.newKey(agent)}>New key</button>
			<button class="mod-cta" disabled={model.busy} onclick={() => void model.show({ at: 'form', id: agent.agentId })}>Change it</button>
		</div>
	{/if}
{/if}

<style>
	.oxidian-agent-back {
		margin-bottom: var(--size-4-2);
	}
	.oxidian-agent-title {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.oxidian-agent-dot {
		display: inline-block;
		width: 12px;
		height: 12px;
		margin-inline-end: var(--size-4-2);
		border-radius: 50%;
	}
	h4 {
		margin: var(--size-4-5) 0 var(--size-4-2);
	}
	.oxidian-agent-note {
		margin: var(--size-4-1) 0;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-agent-error {
		color: var(--text-error);
	}
	.oxidian-agent-lines {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.oxidian-agent-files {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.oxidian-agent-files li {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-1) 0;
	}
	.oxidian-agent-file {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: flex-start;
		min-width: 0;
	}
	.oxidian-agent-open {
		height: auto;
		padding: 0;
		color: var(--link-color);
		text-align: start;
		white-space: normal;
		overflow-wrap: anywhere;
		background: none;
		box-shadow: none;
		cursor: pointer;
	}
	.oxidian-agent-open:hover {
		text-decoration: underline;
	}
	.oxidian-agent-gone {
		text-decoration: line-through;
	}
	.oxidian-agent-where {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		overflow-wrap: anywhere;
	}
	.oxidian-agent-action {
		flex: none;
		width: 5.5em;
		padding: 0 var(--size-4-2);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		text-align: center;
		background: var(--background-modifier-hover);
		border-radius: var(--radius-l);
	}
	.oxidian-agent-action.is-new {
		color: var(--color-green);
		background: rgba(var(--color-green-rgb), 0.15);
	}
	.oxidian-agent-action.is-deleted {
		color: var(--color-red);
		background: rgba(var(--color-red-rgb), 0.15);
	}
	summary {
		padding: var(--size-4-2) 0;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
