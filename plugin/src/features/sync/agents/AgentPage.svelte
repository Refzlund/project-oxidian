<!--
	One access: the chats that use it, what was made with it since the person last looked, its folders and computers, what is
	written down about it, and what can be done with it.
-->
<script lang="ts">
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { AgentChange, AgentMachine } from '@oxidian/protocol'
	import AgentChats from './AgentChats.svelte'
	import MadeFiles from './MadeFiles.svelte'
	import type { AgentsModel } from './model.svelte'
	import { agentLine, agentState, CHATS, cut, DELETES_HELD, folderLines, hiddenLine, LEFT_OUT, logLine, machineLine, NEW_KEY, noComputers, NOT_PRIVATE, requestsLine, splitChanges, splitQuiet, waitsUntil, waitText, whatComes, whoText } from './wording'
	import { safeColor } from './marks'
	import { formatAgo } from '../status-text'

	interface Props {
		model: AgentsModel
	}
	let { model }: Props = $props()

	const agent = $derived(model.agent)
	const work = $derived(model.work)
	const use = $derived(model.use)
	const split = $derived(splitChanges(work.changes, work.seen))
	/** Every computer, where the server lists them; else the latest, which come with the access itself. */
	const machines = $derived(splitQuiet(use.machines.length ? use.machines : (agent?.machines ?? []), (m) => m.lastSeen, model.now))
	/** Chats are on the page once the server knows them, and while one that will is asked: it's the kind that counts requests. */
	const chats = $derived(use.known ?? agent?.requestsToday !== undefined)
	const who = (change: AgentChange) => ({ who: whoText(change.by, use.ref) })
</script>

{#snippet files(changes: AgentChange[])}
	<MadeFiles files={changes} part={who} ports={model.ports} now={model.now} />
{/snippet}

{#snippet computer(machine: AgentMachine)}
	{@const line = machineLine(machine, model.now)}
	<SettingItem name={line.name} description={line.desc} />
{/snippet}

<button class="oxidian-agent-back" onclick={() => void model.back()}>Back to the list</button>
{#if !agent}
	<p class="oxidian-agent-note">{model.error ?? "That access isn't there any more."}</p>
{:else}
	{@const state = agentState(agent, model.now)}
	<h3 class="oxidian-agent-title" tabindex="-1"><span class="oxidian-agent-dot" style:background={safeColor(agent.color)}></span>{cut(agent.name)}</h3>
	<p class="oxidian-agent-note">{agentLine(agent, model.now)}</p>
	{#if requestsLine(agent)}<p class="oxidian-agent-note">{requestsLine(agent)}</p>{/if}
	{#if state === 'deletes-held'}
		<SettingItem name="Its deletes are stopped" description={DELETES_HELD}>
			<button disabled={model.busy} onclick={() => void model.allowDeletes(agent)}>Allow deletes</button>
		</SettingItem>
	{:else if state === 'waiting'}
		<SettingItem name="It has to wait" description={waitText(waitsUntil(agent, model.now)!)} />
	{/if}

	{#if chats}<AgentChats {model} {agent} />{/if}

	<h4>{chats ? 'All together, since you last looked' : 'What was made since you last looked'}</h4>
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
		{#each agent.hidden ?? [] as entry (entry)}<li>{hiddenLine(entry)}: a hidden folder{agent.hiddenExact ? ', files kept exactly' : ''}</li>{/each}
	</ul>
	{#if work.leftOutOf === agent.agentId && !agent.includePrivate}<p class="oxidian-agent-note">{LEFT_OUT}</p>{/if}
	{#if agent.includePrivate}
		{#each whatComes(agent.hidden ?? [], true) as said (said)}<p class="oxidian-agent-note">{said}</p>{/each}
	{:else if model.notPrivate.includes(agent)}
		<SettingItem name={NOT_PRIVATE.name} description={NOT_PRIVATE.about(agent.hidden)}>
			<button disabled={model.busy} onclick={() => void model.givePrivate(agent)}>{NOT_PRIVATE.button}</button>
		</SettingItem>
	{:else if !model.privateToo}
		<p class="oxidian-agent-note">{NOT_PRIVATE.never}</p>
	{/if}

	<h4>Its computers</h4>
	{#each machines.recent as machine (machine.deviceId)}{@render computer(machine)}{/each}
	{#if machines.quiet.length}
		<details>
			<summary>{CHATS.quiet(machines.quiet.length)}</summary>
			{#each machines.quiet as machine (machine.deviceId)}{@render computer(machine)}{/each}
		</details>
	{:else if !machines.recent.length}
		<p class="oxidian-agent-note">{noComputers(agent, model.now)}</p>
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
		<p class="oxidian-agent-note">{NEW_KEY}</p>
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
		margin: 0 0 var(--size-4-2);
		overflow-wrap: anywhere;
	}
	.oxidian-agent-where {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
		overflow-wrap: anywhere;
	}
	summary {
		padding: var(--size-4-2) 0;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
