<!--
	@component
	The quick-add bar ("7 AM jogging") floating at the bottom. Shows what it understood
	(`describeQuick`) as you type; Enter or + makes the event (`add-note` with the title, so the
	server names the note by the same rule as Obsidian).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { describeQuick, newEventProperties, parseQuickAdd, rangeEnd } from '@oxidian/calendar'
	import Icon from '../components/Icon.svelte'
	import { reportResult } from '../notices.svelte'
	import { app } from '../state.svelte'

	let text = $state('')
	let busy = $state(false)
	const quick = $derived(text.trim() ? parseQuickAdd(text, app.today, app.nowMinutes) : null)

	async function add() {
		if (!quick || busy) return
		busy = true
		try {
			const end = quick.startMinutes !== null && quick.endMinutes !== null ? rangeEnd(quick.start, quick.startMinutes, quick.endMinutes) : null
			const properties = newEventProperties({ start: quick.start, startMinutes: quick.startMinutes, end, repeat: quick.repeat, reminders: quick.reminders, location: quick.location })
			const result = await app.send({ t: 'add-note', folder: app.settings.newEventsFolder, title: quick.title, properties })
			if (reportResult(result, `Added: ${describeQuick(quick)}`)) text = ''
		} catch (error) {
			// REPORT: the bridge failed; keep the text so nothing typed is lost.
			console.error('[oxidian-companion] quick add failed', error)
			reportResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
		} finally {
			busy = false
		}
	}
</script>

<form
	class="quick-add"
	onsubmit={(e) => {
		e.preventDefault()
		void add()
	}}
>
	{#if quick}<p class="preview" aria-live="polite">{describeQuick(quick)}</p>{/if}
	<div class="bar">
		<label class="visually-hidden" for="quick-add-input">Quick add an event</label>
		<input id="quick-add-input" bind:value={text} placeholder="7 AM jogging" enterkeyhint="done" autocomplete="off" />
		{#if text.trim()}
			<button type="submit" class="go" aria-label="Add event" disabled={!quick || busy}><Icon name="plus" /></button>
		{:else}
			<button type="button" class="go" aria-label="New event" onclick={() => void goto('/edit')}><Icon name="plus" /></button>
		{/if}
	</div>
</form>

<style>
	.quick-add {
		position: fixed;
		left: 50%;
		bottom: calc(16px + var(--safe-bottom));
		transform: translateX(-50%);
		width: min(560px, calc(100% - 48px));
		z-index: 20;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
	}
	.preview {
		margin: 0;
		align-self: center;
		max-width: 100%;
		padding: 6px 12px;
		border-radius: var(--radius-s);
		background: var(--on-bg);
		color: var(--bg);
		font-size: 13px;
		box-shadow: var(--shadow);
	}
	.bar {
		display: flex;
		align-items: center;
		min-height: 56px;
		padding: 4px 4px 4px 20px;
		border-radius: 999px;
		background: var(--surface-3);
		box-shadow: var(--shadow);
	}
	input {
		flex: 1;
		min-width: 0;
		border: none;
		background: transparent;
		font-size: 17px;
		outline: none;
	}
	input::placeholder {
		color: var(--faint);
	}
	.go {
		width: 48px;
		height: 48px;
		display: grid;
		place-items: center;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--on-bg);
		cursor: pointer;
	}
	.go:disabled {
		opacity: 0.4;
	}
</style>
