<!--
	The key, once: what to give the chats that should use it, with the key in it or without. Nothing here is kept: the model drops the key as
	this screen is left.
-->
<script lang="ts">
	import SettingItem from '../../../ui/SettingItem.svelte'
	import type { AgentsModel } from './model.svelte'
	import { cut, KEY, whatComes } from './wording'

	interface Props {
		model: AgentsModel
	}
	let { model }: Props = $props()

	/** The person asked to see the instruction, to read it or copy it by hand. */
	let shown = $state(false)
</script>

{#if model.made}
	{@const agent = model.made.agent}
	<h3 class="oxidian-agent-title" tabindex="-1">{cut(agent.name)} is ready</h3>
	<p>{KEY.about}</p>
	{#if agent.folders.some((f) => f.path === '' && f.level !== 'hidden')}
		{#each whatComes(agent.hidden ?? [], agent.includePrivate) as said (said)}<p>{said}</p>{/each}
	{/if}
	{#if !model.safeAddress}
		<p class="oxidian-agent-warning">{KEY.unsafe}</p>
	{/if}
	<SettingItem name="Copy instruction" description={KEY.withKey}>
		<button class="mod-cta" onclick={() => void model.copy('instruction')}>Copy instruction</button>
	</SettingItem>
	<SettingItem name="Keep the key out of the chat" description={KEY.withoutKey}>
		<button onclick={() => void model.copy('instruction-without-key')}>Copy without the key</button>
		<button onclick={() => void model.copy('key')}>Copy the key</button>
	</SettingItem>
	<SettingItem name="Connect without a program (MCP)" description={KEY.mcp}>
		<button onclick={() => void model.copy('address')}>Copy the address</button>
	</SettingItem>
	<p class="oxidian-agent-once">{KEY.once}</p>
	{#if shown}
		<pre class="oxidian-agent-instruction">{model.instruction(true)}</pre>
	{/if}
	<div class="modal-button-container">
		<button onclick={() => (shown = !shown)}>{shown ? 'Hide the instruction' : 'Show the instruction'}</button>
		<button onclick={() => void model.show({ at: 'agent', id: agent.agentId })}>Done</button>
	</div>
{/if}

<style>
	.oxidian-agent-title {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.oxidian-agent-once {
		font-weight: var(--font-semibold);
	}
	.oxidian-agent-warning {
		color: var(--text-error);
	}
	.oxidian-agent-instruction {
		max-height: 18em;
		overflow: auto;
		padding: var(--size-4-3);
		font-size: var(--font-ui-smaller);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: text;
		background: var(--background-secondary);
		border-radius: var(--radius-m);
	}
</style>
