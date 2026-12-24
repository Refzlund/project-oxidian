<script lang="ts">
	import { Notice } from 'obsidian'
	import type { HeldFile } from '@oxidian/sync-client'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'
	import { describeHeld, groupText, heldGroups, shareAll, sharedText, shareAllQuestion, shareWarning } from './held'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	let files = $state<HeldFile[] | null>(null)
	let busy = $state(false)
	const groups = $derived(heldGroups(files ?? []))
	/** What came of the last sharing when that's more than that all went well: it stays said. */
	let said = $state('')

	/** Asks what waits now. When that can't be answered, what was listed stays: false. */
	async function load(): Promise<boolean> {
		try {
			files = (await sync.engine?.api.heldFiles()) ?? null
			return files !== null
		} catch {
			// RECOVER: whoever pressed something is told by what called this.
			return false
		}
	}
	$effect(() => void load())

	async function refresh() {
		said = ''
		// (Nothing is shared meanwhile: a list from before it would show it as held again.)
		busy = true
		if (!(await load())) new Notice("Sync: the server couldn't be asked. The list may be out of date.")
		busy = false
	}

	/** Shares files as they were listed when it was pressed, and none that came since. What is said of it goes by the list fetched after. */
	async function share(seen: HeldFile[], question: string | null) {
		const api = sync.engine?.api
		if (!api || (question && !confirm(question))) return
		busy = true
		const tried = await shareAll(seen, api.release)
		const asked = await load()
		const done = new Set(tried.done.map((f) => f.fileId))
		if (!asked) files = files?.filter((f) => !done.has(f.fileId)) ?? null
		const { text, stays } = sharedText(tried, asked ? new Set(files?.map((f) => f.fileId)) : null)
		said = stays ? text : ''
		new Notice(text)
		busy = false
	}
	const shareOne = (f: HeldFile) => {
		const warning = shareWarning(f)
		return share([f], warning && `${f.path}\n\n${warning}\n\nShare it now?`)
	}
</script>

{#snippet row(f: HeldFile, description: string)}
	<SettingItem name={f.path} {description}>
		<button onclick={() => sync.agents?.ports()?.open(f.path)}>Open</button>
		<button disabled={busy} onclick={() => shareOne(f)}>Share now</button>
	</SettingItem>
{/snippet}

{#if said || files?.length}
	<SettingItem name="Held back from others" heading description="Your files others don't get yet. Each waits for something only you can end.">
		<button disabled={busy} onclick={refresh}>Refresh</button>
	</SettingItem>
	{#if said}<SettingItem name="Look at these again" description={said} />{/if}
	{#each groups.rest as f (f.fileId)}{@render row(f, describeHeld(f))}{/each}
	{#each groups.made as group (group.id)}
		<SettingItem name={group.title} description={groupText(group.files.length)}>
			{#if group.files.length > 1}<button class="mod-cta" disabled={busy} onclick={() => share(group.files, shareAllQuestion(group.files))}>Share all {group.files.length}</button>{/if}
		</SettingItem>
		{#each group.files as f (f.fileId)}{@render row(f, '')}{/each}
	{/each}
{/if}
