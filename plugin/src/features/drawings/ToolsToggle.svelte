<!--
	The collapsed toolbar's toggle (`DrawingOptions.collapseTools`, a PDF's *Collapse the tools (expand on
	hover)*). Collapsed, the tool in use and an arrow, either of which opens every tool (a mouse pointing at the
	toolbar opens them too: `tools-hover.ts`), and between them, when the tool is one of a group, the group's own
	arrow: its menu, to go from the pen to the eraser and back without opening every tool; opened, an arrow at the end that collapses them again. Both say whether the tools are shown (`aria-expanded`). Markup and wiring only: `Drawing.svelte` holds
	whether they're open. Collapsed, they are `is-collapsed-tools`: whole buttons whose corners follow the
	bar's (styles.css), not a tool and its group's arrow sitting flush.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'

	let {
		open,
		tool,
		group = null,
		ontoggle,
		ongroup,
		hoverGroup = null
	}: {
		/** Every tool is shown. */
		open: boolean
		/** The tool in use, shown while collapsed: its button's name (`Pen (P)`) and icon. */
		tool: { title: string; icon: string }
		/** The group that tool is in (its id, name, and whether its menu is open), offered while collapsed; none for a tool by itself. */
		group?: { id: string; label: string; open: boolean } | null
		/** Opens or collapses the tools; `viaKeyboard` when pressed from the keyboard (no pointer). */
		ontoggle: (viaKeyboard: boolean) => void
		/** The group's arrow (`caret`) was pressed: opens its menu there, or closes it. */
		ongroup?: (group: string, caret: HTMLElement, viaKeyboard: boolean) => void
		/** An attachment for the group's arrow: a mouse on it opens the menu, as on any group's. */
		hoverGroup?: ((el: HTMLElement) => void | (() => void)) | null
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
	<div class="oxidian-drawing-tool-group is-collapsed-tools" data-tool-group={group?.id}>
		<button
			type="button"
			class="clickable-icon oxidian-drawing-tool is-active"
			aria-label={`${tool.title}: show every tool`}
			aria-expanded={open}
			data-tooltip-position="top"
			onclick={(e) => ontoggle(e.detail === 0)}
			{@attach icon(tool.icon)}
		></button>
		{#if group && ongroup}
			<button
				type="button"
				class={['clickable-icon', 'oxidian-drawing-tool-caret', { 'is-open': group.open }]}
				aria-label={`${group.label}: more tools`}
				aria-haspopup="menu"
				aria-expanded={group.open}
				data-tooltip-position="top"
				onclick={(e) => ongroup(group.id, e.currentTarget, e.detail === 0)}
				{@attach icon('lucide-chevron-up')}
				{@attach hoverGroup}
			></button>
		{/if}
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
