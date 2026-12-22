<!--
	@component
	The start screen menu's rows beyond its own: "Update Oxidian from x to y" while an update is offered (its download's
	progress on the row, "Restart to update" once Google Play has it), then the phone's vault (VaultMenuRows).
-->
<script lang="ts">
	import Row from '../components/Row.svelte'
	import { updates } from '../settings/updates.svelte'
	import VaultMenuRows from '../vault/VaultMenuRows.svelte'

	interface Props {
		/** A row that leaves the menu was picked: the menu closes. */
		onpick: () => void
	}

	let { onpick }: Props = $props()
</script>

{#if updates.rowText}
	<!-- The menu stays open: the row shows the download's progress. -->
	<Row icon="refresh" label={updates.rowText} onclick={updates.info?.downloading || updates.busy ? undefined : () => void updates.install()} />
{/if}
<VaultMenuRows {onpick} />
