<!--
	The person's agents, one row each, with what each is doing and how much it made since they last looked. In settings
	and as the agents window's first screen. An admin also sees other people's agents, with End alone.
-->
<script lang="ts">
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { AgentsModel, Screen } from './model.svelte'
	import { safeColor } from './marks'
	import { agentLine, count, LANES_HELP, othersLine } from './wording'

	interface Props {
		model: AgentsModel
		/** Opens an agent, or the form for a new one. */
		onopen: (screen: Screen) => void
		/** Opens the lanes waiting. */
		onlanes: () => void
	}
	let { model, onopen, onlanes }: Props = $props()

	const text = "An AI agent, such as Claude, can work in this vault from its own computer. It sees only the folders you give it, and you can stop it at any time."
</script>

<SettingItem name="Agents" heading description={text}>
	{#if model.supported}
		<button disabled={model.busy} onclick={() => void model.refresh()}>Refresh</button>
		<button class="mod-cta" disabled={model.busy} onclick={() => onopen({ at: 'form', id: null })}>New agent</button>
	{/if}
</SettingItem>
{#if model.error}
	<SettingItem name={model.supported === false ? 'Your server is too old' : "Couldn't get your agents"} description={model.error} />
{:else if model.supported && !model.working.length}
	<SettingItem name="" description="You have no agents yet." />
{/if}
{#each model.working as agent (agent.agentId)}
	<div class="setting-item oxidian-agent-row">
		<div class="setting-item-info">
			<div class="setting-item-name">
				<span class="oxidian-agent-dot" style:background={safeColor(agent.color)}></span>{agent.name}
			</div>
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
	<SettingItem name={agent.name} description={othersLine(agent, model.ownerOf(agent), model.now)}>
		<button class="mod-warning" disabled={model.busy} onclick={() => void model.end(agent)}>End</button>
	</SettingItem>
{/each}
{#if model.over.length}
	<details class="oxidian-agents-over">
		<summary>Ended agents ({model.over.length})</summary>
		{#each model.over as agent (agent.agentId)}
			<SettingItem name={agent.name} description={agentLine(agent, model.now)}>
				<button onclick={() => onopen({ at: 'agent', id: agent.agentId })}>What it made</button>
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
	.oxidian-agents-over summary {
		padding: var(--size-4-2) 0;
		color: var(--text-muted);
		cursor: pointer;
	}
</style>
