<!--
	@component
	"Custom…" deadline: any lead-up before the start, typed as the desktop takes it (a number of days,
	or text like `2 weeks` or `3 hours`). Done stays off while the text can't be read, and the line
	under it says when the entry starts counting down.
-->
<script lang="ts">
	import { parseDeadline, type Day } from '@oxidian/calendar'
	import { deadlineHintText } from '../calendar/deadlines'
	import Button from '../components/Button.svelte'
	import Field from '../components/Field.svelte'
	import Sheet from '../components/Sheet.svelte'

	interface Props {
		open: boolean
		/** The lead-up as the field holds it ('' for none). */
		current: string
		/** The entry's start, for the hint: its day and minutes (null when all-day). */
		start: Day
		startMinutes: number | null
		/** The year now, so dates in it leave the year out. */
		thisYear: number
		onsave: (text: string) => void
		onclose: () => void
	}

	let { open, current, start, startMinutes, thisYear, onsave, onclose }: Props = $props()
	let text = $state('')

	// Each opening starts from the field's value (a week when it has none, as the desktop's Custom does).
	$effect(() => {
		if (open) text = current.trim() || '7'
	})

	const readable = $derived(!!text.trim() && parseDeadline(text.trim()) !== null)
	const hint = $derived(readable ? deadlineHintText(text, start, startMinutes, thisYear) : null)
	const error = $derived(!text.trim() || readable ? null : `"${text.trim()}" isn't understood. Write a number of days, or text like "2 weeks" or "3 hours".`)
</script>

<Sheet {open} title="Custom deadline" {onclose}>
	<div class="custom">
		<Field label="Lead-up before the start" bind:value={text} placeholder="7, 2 weeks, 3 hours" {error} hint={hint ?? undefined} enterkeyhint="done" autocomplete="off" />
	</div>
	{#snippet actions()}
		<Button variant="text" onclick={onclose}>Cancel</Button>
		<Button disabled={!readable} onclick={() => onsave(text.trim())}>Done</Button>
	{/snippet}
</Sheet>

<style>
	.custom {
		padding: 0 16px 8px;
	}
</style>
