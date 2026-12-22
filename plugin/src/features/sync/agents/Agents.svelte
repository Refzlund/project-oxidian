<!--
	Settings → Sync → Agents: the list, each thing opening in the agents window. Fetched when the page opens and when the
	server says something changed.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import AgentsList from './AgentsList.svelte'
	import { AgentsModel, type Screen } from './model.svelte'
	import type { AgentPorts } from './ports'

	interface Props {
		ports: AgentPorts
		/** Opens the agents window at a screen. */
		onopen: (screen: Screen) => void
		onlanes: () => void
	}
	let { ports, onopen, onlanes }: Props = $props()

	const model = untrack(() => new AgentsModel(ports))
	onMount(() => {
		void model.load()
		return model.ports.onChanged(() => void model.refresh())
	})
</script>

<AgentsList {model} {onopen} {onlanes} />
