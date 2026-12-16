<!--
	The organise toolbar: turn, move, duplicate and delete the picked pages; insert a blank page, pages from
	another PDF, or scanned pages after them; undo; and the change collected so far.
-->
<script lang="ts">
	import type { OrganiseSession } from '../organise-session.svelte'

	interface Props {
		session: OrganiseSession
		/** Makes scanned pages as a PDF (the scan screen), for *Scanned page*; absent hides it. */
		scanPages?: () => Promise<Uint8Array | null>
	}

	let { session, scanPages }: Props = $props()

	const grid = $derived(session.grid)
	const none = $derived(!grid.selected.length)
</script>

<div class="oxidian-pdf-organise-bar" role="toolbar" aria-label="Organise pages">
	<button aria-label="Turn left" disabled={none} onclick={() => grid.rotate(270)}>⟲</button>
	<button aria-label="Turn right" disabled={none} onclick={() => grid.rotate(90)}>⟳</button>
	<button disabled={none} onclick={() => grid.nudge(-1)}>Move earlier</button>
	<button disabled={none} onclick={() => grid.nudge(1)}>Move later</button>
	<button disabled={none} onclick={() => grid.duplicate()}>Duplicate</button>
	<button class="mod-warning" disabled={none || grid.selected.length >= grid.count} onclick={() => grid.remove()}>Delete</button>
	<button onclick={() => grid.insertBlank(session.insertAt)}>Blank page</button>
	<button disabled={session.run.busy} onclick={() => void session.insertFromPdf(session.insertAt)}>From a PDF…</button>
	{#if scanPages}
		<button disabled={session.run.busy} onclick={() => void session.insertScan(scanPages, session.insertAt)}>Scanned page…</button>
	{/if}
	<button disabled={!grid.steps.length} onclick={() => grid.undo()}>Undo</button>
	<span class="oxidian-pdf-tool-meta">{session.summary}</span>
</div>
