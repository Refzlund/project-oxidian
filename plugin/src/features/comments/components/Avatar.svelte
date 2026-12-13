<script lang="ts">
	import type { AuthorLook } from '../authors'

	/** An author's initial on their colour, beside a message or a thread. */
	interface Props {
		author: AuthorLook
	}

	let { author }: Props = $props()

	const initial = $derived(Array.from(author.name.trim())[0]?.toLocaleUpperCase() ?? '?')
</script>

<span class={['oxidian-comments-avatar', { 'is-removed': author.removed }]} style:--oxidian-comments-author={author.color} aria-hidden="true">{initial}</span>
