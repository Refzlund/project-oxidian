<!--
	The person's AI accesses, one row each, with what each reaches, what it's doing and how much was made since they last
	looked. In settings and as the AI access window's first screen. An admin also sees other people's, with End alone.
-->
<script lang="ts">
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { AgentsModel, Screen } from './model.svelte'
	import { safeColor } from './marks'
	import { ABOUT, agentLine, count, cut, give, LANES_HELP, notPrivateHint, othersLine, reachLine } from './wording'

	interface Props {
		model: AgentsModel
		/** Opens an access, the form for a new one, or makes one to the whole vault. */
		onopen: (screen: Screen) => void
		/** Opens the lanes waiting. */
		onlanes: () => void
	}
	let { model, onopen, onlanes }: Props = $props()
	const hint = $derived(notPrivateHint(model.notPrivate.map((a) => a.name)))
</script>

<SettingItem name="AI access" heading description={ABOUT}>
	{#if model.supported}
		<button disabled={model.busy} onclick={() => void model.refresh()}>Refresh</button>
	{/if}
</SettingItem>
{#if model.supported}
	<SettingItem name="Give access" description={give(model.privateToo)}>
		<div class="oxidian-agents-give">
			<button class="mod-cta" disabled={model.busy} onclick={() => onopen({ at: 'whole', privateToo: model.privateToo })}>Whole vault</button>
			<button disabled={model.busy} onclick={() => onopen({ at: 'form', id: null })}>Choose folders…</button>
		</div>
	</SettingItem>
{/if}
{#if model.error}
	<SettingItem name={model.supported === false ? 'Your server is too old' : "Couldn't get them"} description={model.error} />
{:else if model.supported && !model.working.length}
	<SettingItem name="" description="You haven't given any access yet." />
{/if}
{#if hint}<SettingItem name="" description={hint} />{/if}
{#each model.working as agent (agent.agentId)}
	<div class="setting-item oxidian-agent-row">
		<div class="setting-item-info">
			<div class="setting-item-name">
				<span class="oxidian-agent-dot" style:background={safeColor(agent.color)}></span>{cut(agent.name)}
			</div>
			<div class="setting-item-description">{reachLine(agent.folders)}</div>
			<div class="setting-item-description">{agentLine(agent, model.now)}</div>
		</div>
		<div class="setting-item-control">
			<button class={{ 'mod-cta': agent.unseen > 0 }} onclick={() => onopen({ at: 'agent', id: agent.agentId })}
				>{agent.unseen ? `See ${count(agent.unseen, 'file')}` : 'Open'}</button
			>
		</div>
	</div>
{/each}
{#if model.supported}
	<SettingItem name="Lanes" description={LANES_HELP}>
		<button onclick={onlanes}>Look at lanes</button>
	</SettingItem>
{/if}
{#each model.others as agent (agent.agentId)}
	<SettingItem name={cut(agent.name)} description={othersLine(agent, model.ownerOf(agent), model.now)}>
		<button class="mod-warning" disabled={model.busy} onclick={() => void model.end(agent)}>End</button>
	</SettingItem>
{/each}
{#if model.over.length}
	<details class="oxidian-agents-over">
		<summary>Ended ({model.over.length})</summary>
		{#each model.over as agent (agent.agentId)}
			<SettingItem name={cut(agent.name)} description={agentLine(agent, model.now)}>
				<button onclick={() => onopen({ at: 'agent', id: agent.agentId })}>What was made</button>
			</SettingItem>
		{/each}
	</details>
{/if}

<style>
	.oxidian-agent-dot {
		display: inline-block;
		width: 10px;
		height: 10px;
		margin-inline-end: var(--size-4-2);
		border-radius: 50%;
	}
	/* Below each other where a narrow phone has no room for both. */
	.oxidian-agents-give {
		display: flex;
		flex: 1;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--size-4-2);
	}
	:global(body.is-mobile) .oxidian-agents-give button {
		flex: 1 1 auto;
	}
	.setting-item-name {
		overflow-wrap: anywhere;
	}
	.oxidian-agents-over summary {
		padding: var(--size-4-2) 0;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
