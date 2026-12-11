<script lang="ts">
	import { Notice } from 'obsidian'
	import type { HeldFile } from '@oxidian/sync-client'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'
	import { describeHeld, shareWarning } from './held'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	let files = $state<HeldFile[] | null>(null)
	let busy = $state(false)

	async function load() {
		try {
			files = (await sync.engine?.api.heldFiles()) ?? null
		} catch {
			files = null
		}
	}
	$effect(() => void load())

	async function share(f: HeldFile) {
		const warning = shareWarning(f)
		if (warning && !confirm(`${f.path}\n\n${warning}\n\nShare it now?`)) return
		busy = true
		try {
			await sync.engine!.api.release(f.fileId)
			new Notice(`${f.path} is shared as it is now (after the usual 30 seconds).`)
			await load()
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}
</script>

{#if files && files.length}
	<SettingItem name="Held back from others" heading description="Your files others don't get yet. Each waits for something only you can end.">
		<button disabled={busy} onclick={load}>Refresh</button>
	</SettingItem>
	{#each files as f (f.fileId)}
		<SettingItem name={f.path} description={describeHeld(f)}>
			<button disabled={busy} onclick={() => share(f)}>Share now</button>
		</SettingItem>
	{/each}
{/if}
