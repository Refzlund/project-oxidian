<!--
	The collapsed toolbar's toggle (`DrawingOptions.collapseTools`, a PDF's *Collapse the tools (expand on
	hover)*). Collapsed, the tool in use and an arrow, either of which opens every tool (a mouse pointing at the
	toolbar opens them too: `tools-hover.ts`); opened, an arrow at the end that collapses them again. Both say whether the tools are shown (`aria-expanded`). Markup and wiring only: `Drawing.svelte` holds
	whether they're open. Collapsed, the pair is `is-collapsed-tools`: two whole buttons whose corners follow the
	bar's (styles.css), not a tool and its group's arrow sitting flush.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'

	let {
		open,
		tool,
		ontoggle
	}: {
		/** Every tool is shown. */
		open: boolean
		/** The tool in use, shown while collapsed: its button's name (`Pen (P)`) and icon. */
		tool: { title: string; icon: string }
		/** Opens or collapses the tools; `viaKeyboard` when pressed from the keyboard (no pointer). */
		ontoggle: (viaKeyboard: boolean) => void
	} = $props()

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
</script>

{#if open}
	<button
		type="button"
		class="clickable-icon oxidian-drawing-tool-caret oxidian-drawing-tools-toggle"
		aria-label="Show only the tool in use"
		aria-expanded={open}
		data-tooltip-position="top"
		onclick={(e) => ontoggle(e.detail === 0)}
		{@attach icon('lucide-chevron-left')}
	></button>
{:else}
	<div class="oxidian-drawing-tool-group is-collapsed-tools">
		<button
			type="button"
			class="clickable-icon oxidian-drawing-tool is-active"
			aria-label={`${tool.title}: show every tool`}
			aria-expanded={open}
			data-tooltip-position="top"
			onclick={(e) => ontoggle(e.detail === 0)}
			{@attach icon(tool.icon)}
		></button>
		<button
			type="button"
			class="clickable-icon oxidian-drawing-tool-caret oxidian-drawing-tools-toggle"
			aria-label="Show every tool"
			aria-expanded={open}
			data-tooltip-position="top"
			onclick={(e) => ontoggle(e.detail === 0)}
			{@attach icon('lucide-chevron-right')}
		></button>
	</div>
{/if}
