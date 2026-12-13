<!--
	*Page numbers*: position, first page and number, format, size and margin, with a live preview of the page in
	view (or the first numbered page, when the page in view gets none). Writes a new file with the companion note
	copied.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import TextInput from '../../../../ui/TextInput.svelte'
	import { pageNumbersAction } from '../actions'
	import { NumbersForm, overlayPlacement, positionOptions } from '../forms.svelte'
	import { numbersPreviewPage, pageNumberLabel } from '../options'
	import { ToolRun, type InputPdf, type PreviewHolder } from '../session.svelte'
	import PageCanvas from './PageCanvas.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		preview: PreviewHolder
		/** The page the PDF view shows, when the tool was opened from it: the preview shows it. */
		currentPage?: number
		finish: (done: true | null) => void
	}

	let { app, input, preview, currentPage, finish }: Props = $props()

	const form = new NumbersForm(() => input.pages)
	const run = new ToolRun()
	let scale = $state(0)

	const formats = [
		{ value: 'number', label: '1, 2, 3' },
		{ value: 'page-of', label: 'Page 1 of 24' },
		{ value: 'roman', label: 'i, ii, iii' }
	] as const

	/** The page previewed: the page in view when it gets a number, else the first numbered page. */
	const shown = $derived(form.read.error === undefined ? numbersPreviewPage(form.read.value.from, input.pages, currentPage) : 1)

	/** The label on the previewed page: its own number, in the chosen format. */
	const label = $derived(form.read.error === undefined ? pageNumberLabel(shown, { ...form.read.value, format: form.format }, input.pages) : '')

	/** Where the label sits on the preview. */
	const place = $derived(form.read.error === undefined ? overlayPlacement(form.position, form.read.value.margin * scale) : null)

	async function save() {
		const read = form.read
		if (read.error !== undefined) return
		const done = await run.run(`numbering the pages of ${input.file.name}`, () => pageNumbersAction(app, input, { ...read.value, position: form.position, format: form.format }))
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{preview}
	actions={[
		{ label: 'Save as new PDF', cta: true, disabled: form.read.error !== undefined, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<div class="oxidian-pdf-tool-columns">
		<div class="oxidian-pdf-tool-fields">
			<SettingItem name="Position">
				<Dropdown label="Position" value={form.position} options={positionOptions} onchange={(value) => (form.position = value)} />
			</SettingItem>
			<SettingItem name="Format">
				<Dropdown label="Format" value={form.format} options={formats} onchange={(value) => (form.format = value)} />
			</SettingItem>
			<SettingItem name="First numbered page">
				<TextInput label="First numbered page" value={form.from} onchange={(value) => (form.from = value)} />
			</SettingItem>
			<SettingItem name="Its number">
				<TextInput label="Its number" value={form.firstNumber} onchange={(value) => (form.firstNumber = value)} />
			</SettingItem>
			<SettingItem name="Size" description="In points.">
				<TextInput label="Size" value={form.fontSize} onchange={(value) => (form.fontSize = value)} />
			</SettingItem>
			<SettingItem name="Margin" description="From the page’s edges, in points.">
				<TextInput label="Margin" value={form.margin} onchange={(value) => (form.margin = value)} />
			</SettingItem>
			{#if form.read.error !== undefined}
				<p class="oxidian-pdf-tool-error">{form.read.error}</p>
			{/if}
		</div>
		{#if preview.doc && form.read.error === undefined}
			<div class="oxidian-pdf-tool-preview">
				<div class="oxidian-pdf-tool-preview-page">
					<PageCanvas doc={preview.doc} page={shown} path={input.file.path} width={220} height={300} onrendered={(_, s) => (scale = s)} />
					{#if scale && place}
						<span class="oxidian-pdf-tool-overlay" style:font-size="{form.read.value.fontSize * scale}px" style:top={place.top} style:bottom={place.bottom} style:left={place.left} style:right={place.right} style:transform={place.transform}>{label}</span>
					{/if}
				</div>
				<p class="oxidian-pdf-tool-meta">Page {shown}</p>
			</div>
		{/if}
	</div>
</ToolFrame>
