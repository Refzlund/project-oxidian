<!--
	A Note widget's note, read simply: its title, then its text. To-dos can be ticked
	(`toggle-task`, naming the to-do by its index and its text as shown) and added (`add-task`,
	after the last to-do). Tapping the title opens the note in Obsidian.
-->
<script lang="ts">
	import { page } from '$app/state'
	import Button from '#lib/components/Button.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import NoteText from '#lib/components/NoteText.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { noteNameOf } from '#lib/calendar/entries.ts'
	import { call } from '#lib/native/index.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { app } from '#lib/state.svelte.ts'
	import { goto } from '$app/navigation'

	const id = $derived(page.url.searchParams.get('id') ?? '')
	const note = $derived(app.snapshot.notes[id] ?? app.snapshot.events.find((e) => e.fileId === id) ?? null)
	let adding = $state('')
	let busy = $state(false)

	async function toggle(task: { index: number; done: boolean; text: string }): Promise<boolean> {
		if (!note) return false
		try {
			const result = await app.send({ t: 'toggle-task', fileId: note.fileId, n: task.index, done: task.done, expect: task.text })
			if (result.ok) return true
			notices.show(result.error === 'conflict' ? 'That list changed on another device. It’s been updated; try again.' : commandErrorText(result.error), { tone: 'error' })
			return false
		} catch (error) {
			// REPORT: the box goes back; the cause goes to the log.
			console.error('[oxidian-companion] toggle-task failed', error)
			notices.show('The to-do couldn’t be ticked. Try again.', { tone: 'error' })
			return false
		}
	}

	async function add() {
		const text = adding.trim()
		if (!note || !text || busy) return
		busy = true
		try {
			const result = await app.send({ t: 'add-task', fileId: note.fileId, text })
			if (result.ok) adding = ''
			else notices.show(commandErrorText(result.error), { tone: 'error' })
		} catch (error) {
			// REPORT: the typed to-do stays in the field.
			console.error('[oxidian-companion] add-task failed', error)
			notices.show('The to-do couldn’t be added. Try again.', { tone: 'error' })
		} finally {
			busy = false
		}
	}
</script>

<TopBar onback={() => (history.length > 1 ? history.back() : void goto('/'))}>
	{#snippet center()}
		{#if note}<button type="button" class="title" onclick={() => void call('openInObsidian', { path: note.path })}>{noteNameOf(note.path)}</button>{/if}
	{/snippet}
	{#snippet actions()}
		{#if note}<IconButton icon="open" label="Open in Obsidian" onclick={() => void call('openInObsidian', { path: note.path })} />{/if}
	{/snippet}
</TopBar>

{#if !note || note.text === undefined}
	<main class="missing">
		<h1>This note isn’t available</h1>
		<p>It may have become private, been deleted, or left the folders this phone can see. Choose another note for the widget, or change the folders in Obsidian under Settings → Project Oxidian → Sync → your phone.</p>
		<Button variant="tonal" onclick={() => void goto('/')}>Back to the calendar</Button>
	</main>
{:else}
	<main class="note">
		<NoteText text={note.text} ontoggle={toggle} />
		<form
			class="add"
			onsubmit={(e) => {
				e.preventDefault()
				void add()
			}}
		>
			<label class="visually-hidden" for="add-task">Add a to-do</label>
			<input id="add-task" bind:value={adding} placeholder="Add a to-do" enterkeyhint="done" autocomplete="off" />
			<IconButton icon="plus" label="Add to-do" type="submit" disabled={!adding.trim() || busy} />
		</form>
		<p class="hint">Plain bullets can’t be ticked. Write them as to-dos (<code>- [ ] milk</code>) to tick them here.</p>
	</main>
{/if}

<style>
	.note,
	.missing {
		max-width: 720px;
		margin: 0 auto;
		padding: 8px 20px calc(32px + var(--safe-bottom));
	}
	.title {
		max-width: 100%;
		border: none;
		background: transparent;
		padding: 0;
		font-size: 22px;
		font-weight: 700;
		text-align: left;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.add {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 20px;
		padding: 4px 4px 4px 16px;
		border-radius: 999px;
		background: var(--surface-2);
	}
	.add input {
		flex: 1;
		min-width: 0;
		min-height: 44px;
		border: none;
		background: transparent;
		font-size: 16px;
		outline: none;
	}
	.hint {
		margin: 12px 4px 0;
		font-size: 13px;
		color: var(--muted);
	}
</style>
