<!--
	*Split*: by ranges, every N pages, or at the outline's headings, into files next to the original, each
	with its annotations and its part of the outline. Optionally the original goes to the trash and links
	to its pages point at the parts.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { splitAction } from '../actions'
	import { SplitForm } from '../forms.svelte'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new SplitForm(() => input.pages)
	const run = new ToolRun()

	/** How many files the split makes, for the note. */
	const parts = $derived.by(() => {
		const read = form.read
		if (read.error !== undefined) return 0
		if (read.value.kind === 'ranges') return read.value.ranges.length
		if (read.value.kind === 'every') return Math.ceil(input.pages / read.value.size)
		const starts = new Set(input.headings.map((h) => h.page))
		return Math.max(1, starts.size + (starts.has(1) ? 0 : 1))
	})

	const notes = $derived([
		...(form.kind === 'outline' && !input.headings.length ? ['This PDF has no outline, so it stays in one piece.'] : []),
		...(parts ? [`${parts} ${parts === 1 ? 'file' : 'files'}, next to the original.`] : []),
		...(form.retire ? ['The original goes to the trash afterwards, and links to its pages point at the parts. It is kept (and nothing is split) when some of its pages aren’t in any part, or its annotations note holds comments or text of its own.'] : [])
	])

	async function split() {
		const read = form.read
		if (read.error !== undefined) return
		const done = await run.run(`splitting ${input.file.name}`, () => splitAction(app, input, read.value, form.retire))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{notes}
	actions={[
		{ label: 'Split', cta: true, disabled: form.read.error !== undefined, onclick: () => void split() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<SettingItem name="Split">
		<Dropdown
			label="Split"
			value={form.kind}
			options={[
				{ value: 'every', label: 'Every few pages' },
				{ value: 'ranges', label: 'Into ranges' },
				{ value: 'outline', label: 'At the outline’s headings' }
			]}
			onchange={(value) => (form.kind = value)}
		/>
	</SettingItem>
	{#if form.kind === 'every'}
		<SettingItem name="Pages in each file">
			<TextInput label="Pages in each file" value={form.every} onchange={(value) => (form.every = value)} />
		</SettingItem>
	{:else if form.kind === 'ranges'}
		<SettingItem name="Ranges" description="One file each, separated by semicolons: 1-3; 4-6; 7-">
			<TextInput label="Ranges" value={form.ranges} placeholder="1-3; 4-" onchange={(value) => (form.ranges = value)} />
		</SettingItem>
	{/if}
	<SettingItem name="Trash the original" description="And point links to its pages at the parts.">
		<Toggle label="Trash the original" checked={form.retire} onchange={(value) => (form.retire = value)} />
	</SettingItem>
	{#if form.read.error !== undefined && (form.kind !== 'ranges' || form.ranges)}
		<p class="oxidian-pdf-tool-error">{form.read.error}</p>
	{/if}
</ToolFrame>
