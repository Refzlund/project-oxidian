<script lang="ts">
	import emojiKeywords from 'emojilib'
	import { emojiEntries, searchIcons } from '../../drawings/icon-search'

	/** The reply box's emoji picker: a search field over emojilib's names, and the emojis found (faces first). */
	interface Props {
		onpick: (emoji: string) => void
		onclose: () => void
	}

	let { onpick, onclose }: Props = $props()

	const entries = emojiEntries(emojiKeywords)
	let query = $state('')
	const shown = $derived(query.trim() ? searchIcons(entries, query, 'emoji', 64) : entries.slice(0, 64))
</script>

<div class="oxidian-comments-emoji" role="dialog" aria-label="Emoji">
	<!-- svelte-ignore a11y_autofocus -->
	<input
		class="oxidian-comments-emoji-search"
		type="search"
		placeholder="Search emoji"
		autofocus
		bind:value={query}
		onkeydown={(event) => {
			if (event.key === 'Escape') {
				event.preventDefault()
				event.stopPropagation()
				onclose()
			} else if (event.key === 'Enter' && shown[0]) {
				event.preventDefault()
				onpick(shown[0].value)
			}
		}}
	/>
	<div class="oxidian-comments-emoji-grid">
		{#each shown as entry (entry.value)}
			<button class="oxidian-comments-emoji-item" title={entry.name} aria-label={entry.name} onclick={() => onpick(entry.value)}>{entry.value}</button>
		{:else}
			<span class="oxidian-comments-empty">No emoji found</span>
		{/each}
	</div>
</div>
