<!--
	*Merge*: PDFs in the order chosen, a page range for each, and the merged file's name. Annotations come
	along, renumbered; the merged outline has an entry per file. Optionally the originals go to the trash
	and links to their pages point at the merged file.
-->
<script lang="ts">
	import type { App, TFile } from 'obsidian'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { mergeAction } from '../actions'
	import { protectionSource } from '../engine'
	import { MergeForm } from '../forms.svelte'
	import { askPassword, pickPdf } from '../pick'
	import { loadUnlocked, ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		inputs: InputPdf[]
		finish: (done: true | null) => void
	}

	let { app, inputs, finish }: Props = $props()

	const form = new MergeForm()
	// svelte-ignore state_referenced_locally
	for (const input of inputs) form.add(input)
	const run = new ToolRun()

	const retireNote =
		'The originals go to the trash after merging, and links to their pages point at the merged PDF. An original is kept (and nothing is merged) when some of its pages aren’t merged, or its annotations note holds comments or text of its own.'

	const notes = $derived([...(form.entries.length < 2 ? ['Add at least one more PDF to merge.'] : []), ...protectionNotes(form.entries.map((entry) => entry.input)), ...(form.retire ? [retireNote] : [])])

	/** What the dialog says about the merged file's password (`engine.mergeProtection`). */
	function protectionNotes(inputs: InputPdf[]): string[] {
		const source = protectionSource(inputs)
		const others = inputs.filter((input) => input.encryption.encrypted && input.file !== source?.file).length
		const rest = others ? [`The ${others === 1 ? 'other protected PDF’s password and limits don’t' : 'other protected PDFs’ passwords and limits don’t'} carry over.`] : []
		if (!source) return others ? ['The merged PDF has no password: the protected PDFs here open without one, and their owner passwords aren’t known.'] : []
		const name = source.file.name
		if (!source.passwords?.user) return [`The merged PDF opens without a password and keeps ${name}’s limits.`, ...rest]
		const limits = source.passwords.owner ? ' and its limits' : source.limitsAtRisk ? ', but not its limits (its owner password isn’t known)' : ''
		return [`The merged PDF opens with ${name}’s password${limits}.`, ...rest]
	}

	/** Adds PDFs from the vault, one pick at a time. */
	async function addFile() {
		await run.run('adding a PDF to merge', async () => {
			const file: TFile | null = await pickPdf(app, 'Pick a PDF to add')
			if (!file) return
			const input = await loadUnlocked(app, file, (pdf) => askPassword(app, pdf.file.name, pdf.prompt))
			if (input) form.add(input)
		})
	}

	async function merge() {
		const read = form.read
		if (read.error !== undefined) return
		const entries = form.entries.map((entry, i) => ({ input: entry.input, pages: read.value.pages[i] }))
		const done = await run.run('merging PDFs', () => mergeAction(app, entries, read.value.name, form.retire))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[]}
	{run}
	{notes}
	actions={[
		{ label: 'Merge', cta: true, disabled: form.read.error !== undefined, onclick: () => void merge() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<ol class="oxidian-pdf-merge-list">
		{#each form.entries as entry, i (entry)}
			<li>
				<span class="oxidian-pdf-tool-file">{entry.input.file.name}</span>
				<span class="oxidian-pdf-tool-meta">{entry.input.pages} {entry.input.pages === 1 ? 'page' : 'pages'}</span>
				<TextInput label="Pages of {entry.input.file.name}" value={entry.pages} placeholder="All pages" onchange={(value) => (entry.pages = value)} />
				<button aria-label="Move up" disabled={i === 0} onclick={() => form.move(i, -1)}>↑</button>
				<button aria-label="Move down" disabled={i === form.entries.length - 1} onclick={() => form.move(i, 1)}>↓</button>
				<button aria-label="Remove {entry.input.file.name}" onclick={() => form.remove(i)}>✕</button>
				{#if entry.read.error !== undefined}
					<p class="oxidian-pdf-tool-error">{entry.read.error}</p>
				{/if}
			</li>
		{/each}
	</ol>
	<button disabled={run.busy} onclick={() => void addFile()}>Add a PDF…</button>
	<SettingItem name="Name">
		<TextInput label="Name" value={form.name} onchange={(value) => (form.name = value)} />
	</SettingItem>
	<SettingItem name="Trash the originals" description="And point links to their pages at the merged PDF.">
		<Toggle label="Trash the originals" checked={form.retire} onchange={(value) => (form.retire = value)} />
	</SettingItem>
	{#if form.read.error !== undefined && form.entries.length >= 2}
		<p class="oxidian-pdf-tool-error">{form.read.error}</p>
	{/if}
</ToolFrame>
