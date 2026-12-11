<!--
	The Properties panel's editor for `Reminders`, `Repeat Pauses` and `Repeat Changes`:
	the entries with remove buttons, and an adder that only offers valid entries.
	Entries typed elsewhere that the engine can't read stay, underlined in red.
-->
<script lang="ts" module>
	/** Which list this edits. */
	export type ListKind = 'reminders' | 'pauses' | 'changes'

	/** What Obsidian can call on a rendered property editor. */
	export interface ListEditorHandle {
		setValue(value: unknown): void
		focus(): void
	}
</script>

<script lang="ts">
	import { listOf, parseChange, parsePause } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import ChangeAdder from './ChangeAdder.svelte'
	import ListField from './ListField.svelte'
	import PauseAdder from './PauseAdder.svelte'
	import ReminderAdder from './ReminderAdder.svelte'
	import { isReminderText } from './reminder-choices'

	interface Props {
		kind: ListKind
		value: unknown
		/** The note's event, read when the editor opens: its first day and times (null when it has no Start). */
		event: () => { day: string; allDay: boolean; times: { start: number; end: number } | null } | null
		onchange: (items: string[]) => void
		handle: Partial<ListEditorHandle>
	}

	let { kind, value, event, onchange, handle }: Props = $props()

	let items = $state(untrack(() => listOf(value)))
	const info = $state(untrack(() => event()))
	let root: HTMLElement

	Object.assign(
		untrack(() => handle),
		{
			setValue: (next: unknown) => (items = listOf(next)),
			focus: () => root?.querySelector<HTMLElement>('select, button, input')?.focus()
		} satisfies ListEditorHandle
	)

	const valid = (item: string) => (kind === 'reminders' ? isReminderText(item) : kind === 'pauses' ? !!parsePause(item) : !!parseChange(item))
	const labels: Record<ListKind, string> = { reminders: 'Reminders', pauses: 'Repeat pauses', changes: 'Repeat changes' }

	function change(next: string[]) {
		items = next
		onchange(next)
	}

	/** The device's today, where the date fields start when the note has no Start. */
	const now = new Date()
	const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
</script>

<div class="oxc-list-property" bind:this={root}>
	<ListField label={labels[kind]} {items} {valid} onchange={change} empty={kind === 'reminders' ? 'None' : undefined}>
		{#snippet adder()}
			{#if kind === 'reminders'}
				<ReminderAdder {items} allDay={info?.allDay ?? false} onchange={change} />
			{:else if kind === 'pauses'}
				<PauseAdder {items} day={info?.day ?? today} onchange={change} />
			{:else}
				<ChangeAdder {items} day={info?.day ?? today} times={info?.times ?? null} onchange={change} />
			{/if}
		{/snippet}
	</ListField>
</div>

<style>
	.oxc-list-property {
		width: 100%;
		padding: var(--size-4-1) 0;
	}
</style>
