<!--
	The chats that use an access, the latest first, each opening to the files it changed; then the files of which nobody can
	say who changed them. Chats not heard of for a week are folded away: many come once.
-->
<script lang="ts">
	import type { Agent, AgentChange, AgentChat } from '@oxidian/protocol'
	import MadeFiles from './MadeFiles.svelte'
	import type { AgentsModel } from './model.svelte'
	import { CHATS, chatLine, chatsPart, chatTitle, count, noChats, splitQuiet } from './wording'

	interface Props {
		model: AgentsModel
		/** The access whose chats these are. */
		agent: Agent
	}
	let { model, agent }: Props = $props()

	/** Rows shown before "Show all": the files below stay in reach. */
	const FEW = 6

	const use = $derived(model.use)
	const split = $derived(splitQuiet(use.chats, (c) => c.last, model.now))
	let all = $state(false)
	const shown = $derived(all ? split.recent : split.recent.slice(0, FEW))
	const none = $derived(noChats(agent, { machines: use.machines.length, unknown: use.unknown }, model.now))
	let asking = $state(false)

	async function refresh() {
		asking = true
		try {
			await use.open(agent.agentId)
		} finally {
			asking = false
		}
	}
</script>

{#snippet files(id: string, label: string)}
	{@const made = use.files.get(id)}
	{#if made}
		<div class="oxidian-agent-made" role="group" aria-label={label}>
			{#if made.error}<p class="oxidian-agent-error">{made.error}</p>{/if}
			{#if !made.loaded}
				<p class="oxidian-agent-note">Loading…</p>
			{:else if made.changes.length}
				<MadeFiles files={made.changes} part={(change: AgentChange) => (id ? chatsPart(change, id, use.ref) : { who: null })} ports={model.ports} now={model.now} />
			{:else if !made.error}
				<p class="oxidian-agent-note">Nothing is listed any more.</p>
			{/if}
			{#if made.next !== undefined}
				<button onclick={() => void use.more(id)}>Show more</button>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet row(chat: AgentChat)}
	{@const title = chatTitle(chat)}
	{@const open = use.files.has(chat.id)}
	<div class="setting-item">
		<div class="setting-item-info">
			<div class="setting-item-name">
				{title}{#if chat.kind === 'chat'}<code class="oxidian-agent-id" title={chat.id}>{use.shorts.get(chat.id)}</code>{/if}
			</div>
			<div class="setting-item-description">{chatLine(chat, model.now)}</div>
			{#if open && chat.kind === 'chat'}
				<div class="setting-item-description oxidian-agent-full-id">Its id: {chat.id}</div>
			{/if}
		</div>
		<div class="setting-item-control">
			{#if chat.files || open}
				<button aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} what ${title} changed`} onclick={() => void use.toggle(chat.id)}>{open ? 'Hide' : `Show ${count(chat.files, 'file')}`}</button>
			{/if}
		</div>
	</div>
	{@render files(chat.id, `Changed by ${title}`)}
{/snippet}

<div class="oxidian-agent-heading">
	<h4>Chats that use it</h4>
	{#if use.known !== null}<button disabled={asking} onclick={() => void refresh()}>Refresh</button>{/if}
</div>
{#if use.known === null}
	<p class="oxidian-agent-note">Loading…</p>
{:else if use.error}
	<p class="oxidian-agent-error">{use.error}</p>
{:else if !use.chats.length && none}
	<p class="oxidian-agent-note">{none}</p>
{/if}
{#each shown as chat (chat.id)}{@render row(chat)}{/each}
{#if shown.length < split.recent.length}
	<button onclick={() => (all = true)}>Show all {split.recent.length}</button>
{/if}
{#if split.quiet.length}
	<details>
		<summary>{CHATS.quiet(split.quiet.length)}</summary>
		{#each split.quiet as chat (chat.id)}{@render row(chat)}{/each}
	</details>
{/if}
{#if use.unknown}
	{@const open = use.files.has('')}
	<div class="setting-item">
		<div class="setting-item-info">
			<div class="setting-item-name">Not known which chat</div>
			<div class="setting-item-description">{CHATS.unknown}</div>
		</div>
		<div class="setting-item-control">
			<button aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the files nobody can say the chat of`} onclick={() => void use.toggle('')}>{open ? 'Hide' : `Show ${count(use.unknown, 'file')}`}</button>
		</div>
	</div>
	{@render files('', 'Files nobody can say the chat of')}
{/if}

<style>
	.oxidian-agent-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: var(--size-4-5) 0 var(--size-4-2);
	}
	h4 {
		margin: 0;
	}
	.setting-item-name {
		overflow-wrap: anywhere;
	}
	.oxidian-agent-id {
		margin-inline-start: var(--size-4-2);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxidian-agent-full-id {
		overflow-wrap: anywhere;
		user-select: text;
	}
	.oxidian-agent-made {
		margin-bottom: var(--size-4-3);
		padding-inline-start: var(--size-4-3);
		border-inline-start: 2px solid var(--background-modifier-border);
	}
	.oxidian-agent-note {
		margin: var(--size-4-1) 0;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-agent-error {
		color: var(--text-error);
	}
	summary {
		padding: var(--size-4-2) 0;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
