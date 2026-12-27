<script lang="ts">
	import { Notice } from 'obsidian'
	import type { HeldFile } from '@oxidian/sync-client'
	import type { MarkedFolder, UnreadNote } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { SyncController } from './index'
	import { likeText } from './notice-text'
	import { describeHeld, foldersText, heldGroups, shareAll, sharedText, shareAllQuestion, shareWarning, unmarkQuestion, UNREAD_TITLES, unreadNotesText } from './held'
	import { UNREADABLE_WHYS } from './notice-text'

	interface Props {
		sync: SyncController
	}

	let { sync }: Props = $props()

	let files = $state<HeldFile[] | null>(null)
	/** Folders that are Private since they were found under another name. */
	let folders = $state<MarkedFolder[]>([])
	/** Notes that others don't get as they can't be read as a whole. */
	let unread = $state<UnreadNote[]>([])
	const unreadBy = $derived(UNREADABLE_WHYS.map((why) => ({ why, notes: unread.filter((note) => note.why === why) })).filter(({ notes }) => notes.length))
	let busy = $state(false)
	const held = $derived(heldGroups(files ?? []))
	/** What came of the last sharing when that's more than that all went well: it stays said. */
	let said = $state('')

	/** Asks what waits now. When that can't be answered, what was listed stays: false. */
	async function load(): Promise<boolean> {
		try {
			const held = await sync.engine?.api.held()
			files = held?.files ?? null
			folders = held?.folders ?? []
			unread = held?.unread ?? []
			return !!held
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
	/** Takes the marks off, or makes them the person's own: either way the folders are done with here. */
	async function decide(those: MarkedFolder[], level: 'hidden' | null) {
		const api = sync.engine?.api
		if (!api || (!level && !confirm(unmarkQuestion(those.map((f) => f.folder))))) return
		busy = true
		try {
			for (const { folder } of those) await api.setPathSetting('folder', folder, level)
		} catch (e) {
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		}
		await load()
		busy = false
	}
	/** Which file it may be a copy of, where that's known. */
	const likeWhat = (f: HeldFile): string => {
		const path = f.like && sync.engine?.pathOfFile(f.like)
		return path ? `${likeText(path)}.` : ''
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

{#if said || files?.length || folders.length || unread.length}
	<SettingItem name="Held back from others" heading description="Your files others don't get yet. Each waits for something only you can end.">
		<button disabled={busy} onclick={refresh}>Refresh</button>
	</SettingItem>
	{#if said}<SettingItem name="Look at these again" description={said} />{/if}
	{#if folders.length}
		<SettingItem name="Private under a new name" description={foldersText(folders.length)}>
			{#if folders.length > 1}<button disabled={busy} onclick={() => decide(folders, null)}>Share all {folders.length}</button>{/if}
		</SettingItem>
		{#each folders as folder (folder.folder)}
			<SettingItem name={folder.folder} description={`It was “${folder.was}” before.`}>
				<button disabled={busy} onclick={() => decide([folder], null)}>Share it</button>
				<button disabled={busy} onclick={() => decide([folder], 'hidden')}>Keep it Private</button>
			</SettingItem>
		{/each}
	{/if}
	{#each unreadBy as { why, notes } (why)}
		<SettingItem name={UNREAD_TITLES[why]} description={unreadNotesText(notes.length, why)} />
		{#each notes as note (note.fileId)}
			<SettingItem name={note.path}>
				<button onclick={() => sync.agents?.ports()?.open(note.path)}>Open</button>
			</SettingItem>
		{/each}
	{/each}
	{#each held.rest as f (f.fileId)}{@render row(f, describeHeld(f))}{/each}
	{#each held.groups as group (group.id)}
		<SettingItem name={group.title} description={group.why}>
			{#if group.files.length > 1}<button class="mod-cta" disabled={busy} onclick={() => share(group.files, shareAllQuestion(group.files))}>Share all {group.files.length}</button>{/if}
		</SettingItem>
		{#each group.files as f (f.fileId)}{@render row(f, likeWhat(f))}{/each}
	{/each}
{/if}
