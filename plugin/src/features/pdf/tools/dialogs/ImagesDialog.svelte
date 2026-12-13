<!--
	*PDF to images*: pages (all, a range, or the current page) as PNG or JPEG at a resolution, into a new
	folder next to the PDF, with or without annotations.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { imagesAction } from '../actions'
	import { ImagesForm } from '../forms.svelte'
	import { canPaintAnnotations } from '../pdfjs-pages'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		/** The page the PDF view shows, offered as *This page*. */
		currentPage?: number
		finish: (done: true | null) => void
	}

	let { app, input, currentPage, finish }: Props = $props()

	const form = new ImagesForm(() => input.pages)
	// svelte-ignore state_referenced_locally
	if (currentPage) form.pages = String(currentPage)
	const run = new ToolRun()

	const notes = $derived.by(() => {
		const out: string[] = []
		if (form.read.error === undefined) out.push(`${form.read.value.pages.length} ${form.read.value.pages.length === 1 ? 'picture' : 'pictures'}, into a new folder next to the PDF.`)
		if (form.annotations && !canPaintAnnotations()) out.push('Annotations include the PDF’s own (comments and stamps made in other readers); your highlights and drawings aren’t drawn into pictures yet.')
		return out
	})

	async function save() {
		const read = form.read
		if (read.error !== undefined) return
		const done = await run.run(`saving the pages of ${input.file.name} as pictures`, async () => {
			await imagesAction(app, input, { ...read.value, format: form.format, annotations: form.annotations }, (text) => (run.progress = text))
		})
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{notes}
	actions={[
		{ label: 'Save pictures', cta: true, disabled: form.read.error !== undefined, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<SettingItem name="Pages" description="Empty for every page, or pages and ranges like 1-3, 5.">
		<TextInput label="Pages" value={form.pages} placeholder="All pages" onchange={(value) => (form.pages = value)} />
	</SettingItem>
	<SettingItem name="Format">
		<Dropdown
			label="Format"
			value={form.format}
			options={[
				{ value: 'png', label: 'PNG (sharp text)' },
				{ value: 'jpeg', label: 'JPEG (smaller photos)' }
			]}
			onchange={(value) => (form.format = value)}
		/>
	</SettingItem>
	<SettingItem name="Resolution" description="Dots per inch: 150 for screens, 300 for print.">
		<TextInput label="Resolution" value={form.dpi} onchange={(value) => (form.dpi = value)} />
	</SettingItem>
	<SettingItem name="With annotations">
		<Toggle label="With annotations" checked={form.annotations} onchange={(value) => (form.annotations = value)} />
	</SettingItem>
	{#if form.read.error !== undefined}
		<p class="oxidian-pdf-tool-error">{form.read.error}</p>
	{/if}
</ToolFrame>
