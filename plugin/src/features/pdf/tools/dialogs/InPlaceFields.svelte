<!--
	A page tool's in-place part: the owner password field for a protected file with permission limits,
	and the choice to rewrite it without them. The sentences themselves are the frame's notes.
-->
<script lang="ts">
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import type { InPlaceState } from '../in-place-state.svelte'

	interface Props {
		inPlace: InPlaceState
	}

	let { inPlace }: Props = $props()
	let checking = $state(false)

	async function confirm() {
		checking = true
		try {
			await inPlace.confirmOwner()
		} finally {
			checking = false
		}
	}
</script>

{#if inPlace.needsOwner}
	<SettingItem name="Owner password" description={inPlace.wrongOwner ? 'That isn’t this PDF’s owner password.' : 'Keeps its limits on printing and copying.'}>
		<input type="password" autocomplete="off" aria-label="Owner password" bind:value={inPlace.owner} />
		<button disabled={!inPlace.owner || checking} onclick={() => void confirm()}>Use</button>
	</SettingItem>
	<SettingItem name="Apply without its limits">
		<Toggle label="Apply without its limits" checked={inPlace.dropLimits} onchange={(value) => (inPlace.dropLimits = value)} />
	</SettingItem>
{/if}
