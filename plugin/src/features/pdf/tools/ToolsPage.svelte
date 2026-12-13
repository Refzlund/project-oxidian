<!--
	The *PDF tools* page's cards: one per tool, which opens it on click or takes files dropped on it.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import { toolList, type ToolId } from './catalog'

	interface Props {
		run: (id: ToolId) => void
		drop: (id: ToolId, event: DragEvent) => void
	}

	let { run, drop }: Props = $props()

	/** The card a drag is over, to light it up. */
	let over = $state<ToolId | null>(null)

	/** Draws a Lucide icon into the element. */
	function icon(node: HTMLElement, name: string) {
		setIcon(node, name)
	}
</script>

<div class="oxidian-pdf-tools-intro">
	<h2>PDF tools</h2>
	<p>Everything runs on this device; nothing is uploaded. Click a tool, or drag PDFs from the file list onto one.</p>
</div>
<div class="oxidian-pdf-tools-cards">
	{#each toolList as tool (tool.id)}
		<button
			class={['oxidian-pdf-tools-card', { 'is-drop-target': over === tool.id }]}
			onclick={() => run(tool.id)}
			ondragover={(event) => {
				event.preventDefault()
				over = tool.id
			}}
			ondragleave={() => (over = null)}
			ondrop={(event) => {
				event.preventDefault()
				over = null
				drop(tool.id, event)
			}}
		>
			<span class="oxidian-pdf-tools-card-icon" use:icon={tool.icon}></span>
			<span class="oxidian-pdf-tools-card-name">{tool.name}</span>
			<span class="oxidian-pdf-tools-card-text">{tool.description}</span>
		</button>
	{/each}
</div>
