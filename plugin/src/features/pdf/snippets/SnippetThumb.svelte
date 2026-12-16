<!--
	A snippet's picture in the palette: the drawing editor's own picture renderer (`Drawing.svelte` in
	`picture` mode) over the snippet's elements, so a snippet looks exactly as it will on the page.
-->
<script lang="ts">
	import Drawing from '../../drawings/Drawing.svelte'
	import type { DrawingHost } from '../../drawings/session.svelte'
	import type { Snippet } from './model'
	import { pictureSession } from './picture'

	let { snippet, host }: { snippet: Snippet; host: (snippet: Snippet) => DrawingHost } = $props()

	// A new session per version of the snippet: the renderer reads its host once, and the store replaces a
	// snippet whose note changed rather than changing it.
	const session = $derived(pictureSession(snippet, host(snippet)))
</script>

{#key session}
	<Drawing {session} mode="picture" />
{/key}
