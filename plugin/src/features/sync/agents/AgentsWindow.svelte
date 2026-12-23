<!--
	The AI access window: the list, one access, the form, or the key just made. Which one is the model's (`Screen`).
-->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte'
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

	let el = $state<HTMLElement | null>(null)
	/** Which screen is on, as one value that news from the server doesn't change; null while there is none yet. */
	const on = $derived.by(() => {
		const { screen } = model
		return model.supported === null && screen.at !== 'key' ? null : `${screen.at} ${'id' in screen ? screen.id : ''}`
	})
	/** What was pressed went away with its screen: the keyboard goes to the new one's title, or to the window's content. */
	$effect(() => {
		if (on !== null) void tick().then(() => (el?.querySelector<HTMLElement>('h3[tabindex]') ?? el)?.focus())
	})

	onMount(() => {
		void model.start()
		const stop = model.ports.onChanged(() => void model.refresh())
		return () => {
			stop()
			model.close()
		}
	})
</script>

<div class="oxidian-agents" tabindex="-1" role="region" aria-label="AI access" bind:this={el}>
	{#if model.screen.at === 'key' && model.made}
		<AgentKey {model} />
	{:else if model.supported === null}
		<p class="oxidian-agents-note">{model.error ?? 'Loading…'}</p>
	{:else if model.screen.at === 'whole'}
		<p class="oxidian-agents-note">Making it…</p>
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
	/* Only a place for the keyboard to go on from: nothing there to press. */
	.oxidian-agents:focus,
	.oxidian-agents :global(h3[tabindex]:focus) {
		outline: none;
	}
	.oxidian-agents-note {
		color: var(--text-muted);
	}
</style>
