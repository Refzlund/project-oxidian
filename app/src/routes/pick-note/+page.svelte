<!--
	The Note widget's picker (`/pick-note?widget=ID`): notes within the folders this phone may see,
	searched by name, recently opened first. Choosing one sets the widget (`setNoteWidget`) and
	returns.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import Icon from '#lib/components/Icon.svelte'
	import Row from '#lib/components/Row.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { noteNameOf } from '#lib/calendar/entries.ts'
	import { call } from '#lib/native/index.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { app } from '#lib/state.svelte.ts'
	import { widgetIdFrom } from '#lib/settings/widget-options.ts'

	const RECENT_KEY = 'oxidian-companion-recent-notes'
	// Derived, not read once: when the app is already open, picking for a second widget arrives as a new
	// `?widget=` on this same page, which SvelteKit keeps, and the note must go to that widget.
	const widgetId = $derived(widgetIdFrom(page.url))

	let query = $state('')
	let results = $state<{ fileId: string; path: string }[]>([])
	let loading = $state(false)
	let error = $state<string | null>(null)
	let recent = $state<{ fileId: string; path: string }[]>(readRecent())

	function readRecent(): { fileId: string; path: string }[] {
		try {
			return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
		} catch (e) {
			// RECOVER: unreadable recents only means none are listed.
			console.warn('[oxidian-companion] recent notes unreadable', e)
			return []
		}
	}

	// Search as you type, a moment after the last key.
	$effect(() => {
		const q = query
		const timer = setTimeout(async () => {
			loading = true
			try {
				results = await call('findNotes', { q })
				error = null
			} catch (e) {
				// REPORT: shown plainly; the recent notes still work.
				console.error('[oxidian-companion] findNotes failed', e)
				error = 'The notes couldn’t be listed. Check the connection and try again.'
			} finally {
				loading = false
			}
		}, 250)
		return () => clearTimeout(timer)
	})

	async function choose(note: { fileId: string; path: string }) {
		if (!Number.isFinite(widgetId)) {
			await goto(`/note?id=${encodeURIComponent(note.fileId)}`)
			return
		}
		try {
			await call('setNoteWidget', { widgetId, fileId: note.fileId })
			recent = [note, ...recent.filter((r) => r.fileId !== note.fileId)].slice(0, 8)
			localStorage.setItem(RECENT_KEY, JSON.stringify(recent))
			await app.reloadSnapshot()
			notices.show(`The widget shows “${noteNameOf(note.path)}”`)
			if (history.length > 1) history.back()
			else await goto(`/note?id=${encodeURIComponent(note.fileId)}`, { replace: true })
		} catch (e) {
			// REPORT: the widget keeps what it showed.
			console.error('[oxidian-companion] setNoteWidget failed', e)
			notices.show('The widget couldn’t be set. Try again.', { tone: 'error' })
		}
	}

	const shownRecent = $derived(query.trim() ? [] : recent)
	const folders = $derived(app.status?.pairing?.folders ?? [])
</script>

<TopBar title="Choose a note" onback={() => (history.length > 1 ? history.back() : void goto('/'))} />

<main class="picker">
	<div class="search">
		<Icon name="search" />
		<input bind:value={query} type="search" placeholder="Search notes" aria-label="Search notes" />
	</div>
	{#if folders.length}<p class="folders">Notes in {folders.join(', ')}. Other folders can be added in Obsidian under Settings → Project Oxidian → Sync → your phone.</p>{/if}

	{#if shownRecent.length}
		<h2>Recent</h2>
		{#each shownRecent as note (note.fileId)}
			<Row icon="clock" label={noteNameOf(note.path)} detail={note.path} onclick={() => void choose(note)} />
		{/each}
	{/if}

	<h2>{query.trim() ? 'Found' : 'All notes'}</h2>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#each results.filter((r) => !shownRecent.some((n) => n.fileId === r.fileId)) as note (note.fileId)}
		<Row icon="notes" label={noteNameOf(note.path)} detail={note.path} onclick={() => void choose(note)} />
	{:else}
		{#if !loading && !error}<p class="empty">{query.trim() ? `No notes match “${query.trim()}”.` : 'No notes in the folders this phone can see.'}</p>{/if}
	{/each}
</main>

<style>
	.picker {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 8px calc(32px + var(--safe-bottom));
	}
	.search {
		display: flex;
		align-items: center;
		gap: 12px;
		margin: 0 8px;
		padding: 0 16px;
		border-radius: 999px;
		background: var(--surface-2);
		color: var(--muted);
	}
	.search input {
		flex: 1;
		min-height: 48px;
		border: none;
		background: transparent;
		color: var(--on-bg);
		font-size: 17px;
		outline: none;
	}
	.folders {
		margin: 10px 16px;
		font-size: 13px;
		color: var(--muted);
	}
	h2 {
		margin: 16px 16px 4px;
		font-size: 13px;
		font-weight: 700;
		color: var(--muted);
		text-transform: uppercase;
	}
	.empty,
	.error {
		margin: 12px 16px;
		color: var(--muted);
	}
	.error {
		color: var(--danger);
	}
</style>
