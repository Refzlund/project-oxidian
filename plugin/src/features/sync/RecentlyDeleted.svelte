<script lang="ts">
	import { Notice } from 'obsidian'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'
	import { formatAgo, formatBytes } from './status-text'
	import { whileWorking } from '../../shared/held-work'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	let files = $state<{ fileId: string; path: string; size: number; deleted: number; kind?: 'blob' | 'note' }[] | null>(null)
	let busy = $state(false)

	async function load() {
		busy = true
		try {
			files = (await sync.engine?.api.deletedFiles()) ?? null
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	const restore = (f: { fileId: string; path: string; kind?: 'blob' | 'note' }) => whileWorking('a file being brought back', () => restoreNow(f))

	async function restoreNow(f: { fileId: string; path: string; kind?: 'blob' | 'note' }) {
		busy = true
		try {
			const engine = sync.engine!
			let path: string
			if (f.kind === 'note') path = await engine.restoreDeletedNote(f.fileId)
			else {
				const newest = (await engine.api.versions(f.fileId)).versions[0]
				path = await engine.restoreVersion(f.fileId, newest.version)
			}
			new Notice(`Restored ${path}.`)
			await load()
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}
</script>

<SettingItem
	name="Recently deleted"
	description="Your deleted notes and files are kept for 30 days and can be brought back on every device. Restore takes the last text a note had; under Versions are its earlier ones."
>
	<button disabled={busy} onclick={load}>{files ? 'Refresh' : 'Show'}</button>
</SettingItem>
{#if files}
	{#if !files.length}
		<SettingItem name="" description="Nothing deleted in the last 30 days." />
	{/if}
	{#each files as f (f.fileId)}
		<SettingItem name={f.path} description={`${formatBytes(f.size)} · deleted ${formatAgo(f.deleted, Date.now())}`}>
			{#if f.kind === 'note'}
				<button disabled={busy} onclick={() => sync.showDeletedHistory({ ...f, restored: () => void load() })}>Versions</button>
			{/if}
			<button disabled={busy} onclick={() => restore(f)}>Restore</button>
		</SettingItem>
	{/each}
{/if}
