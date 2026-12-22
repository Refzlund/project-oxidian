<!--
	@component
	The offer shown when the app opens and a newer version exists ("Ask to update immediately when opening the app"):
	"Update Oxidian from 0.2.2 to 0.3.0", with Install now and Later, and the download's progress while it runs.
	Once per version per app start (update-flow.ts `promptDue`).
-->
<script lang="ts">
	import Button from '../components/Button.svelte'
	import Sheet from '../components/Sheet.svelte'
	import { updateTitle } from './update-flow'
	import { progressText } from './updates'
	import { updates } from './updates.svelte'

	const title = $derived(updateTitle(updates.info) ?? 'Update Oxidian')

	/** @description "Install now": the update starts; the offer closes once it is handed on (installer, Play). */
	async function installNow() {
		await updates.install()
		updates.later()
	}
</script>

<Sheet open={updates.prompt} {title} onclose={() => updates.later()}>
	<p class="line">A newer version of the app is available.</p>
	{#if updates.progress}<p class="line" role="status">{progressText(updates.progress)}</p>{/if}
	{#snippet actions()}
		<Button wide disabled={updates.busy} onclick={() => void installNow()}>{updates.busy ? 'Downloading…' : 'Install now'}</Button>
		<Button wide variant="text" onclick={() => updates.later()}>Later</Button>
	{/snippet}
</Sheet>

<style>
	.line {
		margin: 0;
		padding: 4px 0;
		color: var(--muted);
	}
</style>
