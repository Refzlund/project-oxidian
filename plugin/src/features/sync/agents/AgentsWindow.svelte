<!--
	The agents window: the list, one agent, the form, or the key just made. Which one is the model's (`Screen`).
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import AgentKey from './AgentKey.svelte'
	import AgentPage from './AgentPage.svelte'
	import AgentsList from './AgentsList.svelte'
	import EditAgent from './EditAgent.svelte'
	import { AgentsModel, type Screen } from './model.svelte'
	import type { AgentPorts } from './ports'

	interface Props {
		ports: AgentPorts
		/** The screen it opens at. */
		at: Screen
		onlanes: () => void
	}
	let { ports, at, onlanes }: Props = $props()

	const model = untrack(() => new AgentsModel(ports, at))

	onMount(() => {
		void model.start()
		const stop = model.ports.onChanged(() => void model.refresh())
		return () => {
			stop()
			model.close()
		}
	})
</script>

<div class="oxidian-agents">
	{#if model.screen.at === 'key' && model.made}
		<AgentKey {model} />
	{:else if model.supported === null}
		<p class="oxidian-agents-note">{model.error ?? 'Loading…'}</p>
	{:else if model.screen.at === 'form' && model.supported}
		<EditAgent {model} />
	{:else if model.screen.at === 'agent' && model.supported}
		<AgentPage {model} />
	{:else}
		<AgentsList {model} {onlanes} onopen={(screen) => void model.show(screen)} />
	{/if}
</div>

<style>
	/* As wide as the folder list and the file list need. */
	:global(.modal.oxidian-agents-modal) {
		width: min(760px, 94vw);
	}
	.oxidian-agents-note {
		color: var(--text-muted);
	}
</style>
