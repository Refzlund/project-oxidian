<!--
	*Make searchable*: the text of scanned pages read (OCR) and written under them, invisibly, in a copy
	next to the PDF (`Paper (searchable).pdf`). Pages that already have text are left as they are.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import { ocrAvailable } from '../../ocr/assets'
	import { ocrPlace } from '../../ocr/place'
	import { searchableAction } from '../actions'
	import { SearchableForm } from '../forms.svelte'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new SearchableForm(() => input.pages, ocrPlace()?.languages ?? '')
	const run = new ToolRun()
	/** Its files are pinned whole (`ocr/assets.ts`); otherwise the dialog says so and reads nothing. */
	const available = ocrAvailable()

	const notes = $derived([
		available
			? 'Text recognition is downloaded once, the first time, and kept in Oxidian’s folder. Pages that already have text are left as they are.'
			: 'Text recognition isn’t available yet: its files haven’t been published with Oxidian.',
		'The pages look exactly as before; their words become searchable, selectable and quotable.'
	])

	async function save() {
		const read = form.read
		if (read.error !== undefined) return
		const done = await run.run(`making ${input.file.name} searchable`, async () => {
			await searchableAction(app, input, read.value, (text) => (run.progress = text))
		})
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{notes}
	actions={[
		{ label: 'Make searchable', cta: true, disabled: !available || form.read.error !== undefined, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<SettingItem name="Pages" description="Empty for every page, or pages and ranges like 1-3, 5.">
		<TextInput label="Pages" value={form.pages} placeholder="All pages" onchange={(value) => (form.pages = value)} />
	</SettingItem>
	<SettingItem name="Languages" description="Tesseract codes separated by commas, such as dan, eng. The default is the Languages setting under PDFs.">
		<TextInput label="Languages" value={form.languages} placeholder="dan,eng" onchange={(value) => (form.languages = value)} />
	</SettingItem>
	{#if form.read.error !== undefined}
		<p class="oxidian-pdf-tool-error">{form.read.error}</p>
	{/if}
</ToolFrame>
