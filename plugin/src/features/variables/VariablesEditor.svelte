<script lang="ts" module>
	/** Which notes have their variables expanded, kept while Obsidian redraws the Properties panel. */
	const expandedNotes = new Set<string>()
</script>

<script lang="ts">
	import { setIcon } from 'obsidian'
	import { untrack } from 'svelte'
	import { isPlainObject } from '../../shared/frontmatter'
	import { formatValue } from './expression'

	/** Read-only: variables are assigned in the note's text (`**$x = 1**`), never here. */
	interface Props {
		value: unknown
		/** The note these variables belong to (remembers whether the list is open). */
		sourcePath: string
	}

	let { value, sourcePath }: Props = $props()

	// Obsidian re-renders the whole editor when the saved value changes, so the initial value is enough.
	const rows = untrack(() =>
		isPlainObject(value)
			? Object.entries(value).map(([name, val]) => ({ name: name.replace(/^\$/, ''), text: formatValue(val) }))
			: []
	)
	let open = $state(untrack(() => expandedNotes.has(sourcePath)))

	function toggle() {
		open = !open
		if (open) expandedNotes.add(sourcePath)
		else expandedNotes.delete(sourcePath)
	}

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
</script>

<div class={['oxidian-variables', { 'is-open': open }]}>
	<div class="oxidian-variables-summary">
		<button type="button" class="oxidian-variables-toggle" aria-expanded={open} onclick={toggle}>
			<span class="oxidian-variables-count">({rows.length} {rows.length === 1 ? 'variable' : 'variables'})</span>
			<span class="oxidian-variables-chevron" {@attach icon('lucide-chevron-right')}></span>
		</button>
	</div>

	{#if open}
		<div class="oxidian-variables-list">
			{#each rows as row}
				<div class="oxidian-variables-row">
					<span class="oxidian-variables-name"><span class="oxidian-variables-dollar">$</span>{row.name}</span>
					<span class="oxidian-variables-value" aria-label={row.text}>{row.text}</span>
				</div>
			{:else}
				<div class="oxidian-variables-empty">No variables yet.</div>
			{/each}
		</div>
	{/if}
</div>
