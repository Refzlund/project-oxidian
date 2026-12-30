<script lang="ts">
	import { Notice } from 'obsidian'
	import type { HeldFile } from '@oxidian/sync-client'
	import type { MarkedFolder, UnreadNote } from '@oxidian/protocol'
	import SettingItem from '../../ui/SettingItem.svelte'
	import type { ConfirmChoice } from '../../shared/confirm-choice'
	import { listed } from './agents/wording'
	import { askSync } from './ask'
	import type { SyncController } from './index'
	import { likeText } from './notice-text'
	import { describeHeld, foldersText, heldGroups, shareAll, sharedText, shareAllQuestion, shareWarning, unmarkQuestion, UNREAD_TITLES, unreadNotesText } from './held'
	import { UNREADABLE_WHYS } from './notice-text'
	import { whileWorking } from '../../shared/held-work'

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

	/** Does one thing at a time, its question too: a press meanwhile does nothing. Shows its error as a notice. */
	async function run(action: () => Promise<void>) {
		if (busy) return
		busy = true
		try {
			await whileWorking('files being shared', action)
		} catch (e) {
			// REPORT: shown to the person.
			new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
		} finally {
			busy = false
		}
	}

	// (Nothing is shared meanwhile: a list from before it would show it as held again.)
	const refresh = () =>
		run(async () => {
			said = ''
			if (!(await load())) new Notice("Sync: the server couldn't be asked. The list may be out of date.")
		})

	/** Says what was left as it is, since it isn't on the list any more as the question named it. */
	const tellChanged = (names: string[]) => {
		if (names.length) new Notice(`Sync: ${listed(names, 10)} changed before you answered, so nothing was done there.`, 0)
	}

	/**
	 * Shares files as they were listed when it was pressed, and none that came since. What is said of it goes by the list fetched after.
	 * → KEY: a yes is for the names that were asked about. Where one was asked, the list is fetched again: a file that has another name by then is left.
	 */
	const share = (seen: HeldFile[], question: ConfirmChoice | null) =>
		run(async () => {
			const api = sync.engine?.api
			if (!api || (question && !(await askSync(sync, question)))) return
			let those = seen
			if (question) {
				const { files: now } = await api.held()
				those = seen.filter((f) => now.some((n) => n.fileId === f.fileId && n.path === f.path))
				tellChanged(seen.filter((f) => !those.includes(f)).map((f) => f.path))
				// (What was said of an earlier press may be about just these.)
				if (!those.length) return void ((said = ''), await load())
			}
			const tried = await shareAll(those, api.release)
			const asked = await load()
			const done = new Set(tried.done.map((f) => f.fileId))
			if (!asked) files = files?.filter((f) => !done.has(f.fileId)) ?? null
			const { text, stays } = sharedText(tried, asked ? new Set(files?.map((f) => f.fileId)) : null)
			said = stays ? text : ''
			new Notice(text)
		})

	/** Makes a mark the person's own: the folder is done with here. */
	const keepPrivate = (folder: MarkedFolder) =>
		run(async () => {
			try {
				await sync.engine?.api.setPathSetting('folder', folder.folder, 'hidden')
			} finally {
				await load()
			}
		})

	/** Takes the marks off, once the person says so. The list is fetched again then: what isn't on it any more as it was asked about is left, and named. */
	const unmark = (those: MarkedFolder[], label: string) =>
		run(async () => {
			const api = sync.engine?.api
			if (!api || !(await askSync(sync, { title: 'Take the Private mark off?', message: unmarkQuestion(those.map((f) => f.folder)), confirm: label }))) return
			try {
				const { folders: now } = await api.held()
				const isAsItWas = (f: MarkedFolder) => now.some((n) => n.folder === f.folder && n.was === f.was)
				tellChanged(those.filter((f) => !isAsItWas(f)).map((f) => f.folder))
				for (const { folder } of those.filter(isAsItWas)) await api.setPathSetting('folder', folder, null)
			} finally {
				await load()
			}
		})
	/** Which file it may be a copy of, where that's known. */
	const likeWhat = (f: HeldFile): string => {
		const path = f.like && sync.engine?.pathOfFile(f.like)
		return path ? `${likeText(path)}.` : ''
	}
	const shareOne = (f: HeldFile) => {
		const warning = shareWarning(f)
		return share([f], warning === null ? null : { title: `Share ${f.path} now?`, message: warning, confirm: 'Share now' })
	}
</script>

{#snippet row(f: HeldFile, description: string)}
	<SettingItem name={f.path} {description}>
		<button onclick={() => sync.agents?.ports()?.open(f.path)}>Open</button>
		<button disabled={busy} onclick={() => shareOne(f)}>Share now</button>
	</SettingItem>
{/snippet}

{#if said || files?.length || folders.length || unread.length}
	<SettingItem name="Held back from others" heading description="Your files others don't get yet.">
		<button disabled={busy} onclick={refresh}>Refresh</button>
	</SettingItem>
	{#if said}<SettingItem name="Look at these again" description={said} />{/if}
	{#if folders.length}
		<SettingItem name="Private under a new name" description={foldersText(folders.length)}>
			{#if folders.length > 1}<button disabled={busy} onclick={() => unmark(folders, `Share all ${folders.length}`)}>Share all {folders.length}</button>{/if}
		</SettingItem>
		{#each folders as folder (folder.folder)}
			<SettingItem name={folder.folder} description={`It was “${folder.was}” before.`}>
				<button disabled={busy} onclick={() => unmark([folder], 'Share it')}>Share it</button>
				<button disabled={busy} onclick={() => keepPrivate(folder)}>Keep it Private</button>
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
			{#if group.files.length > 1}<button class="mod-cta" disabled={busy} onclick={() => share(group.files, { title: 'Share these files?', message: shareAllQuestion(group.files), confirm: `Share all ${group.files.length}` })}>Share all {group.files.length}</button>{/if}
		</SettingItem>
		{#each group.files as f (f.fileId)}{@render row(f, likeWhat(f))}{/each}
	{/each}
{/if}
