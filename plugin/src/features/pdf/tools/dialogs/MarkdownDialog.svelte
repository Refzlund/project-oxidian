<!--
	*PDF to Markdown*: a new note next to the PDF from its text, with page links, pictures and
	highlights as chosen.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { markdownAction } from '../actions'
	import { MarkdownForm } from '../forms.svelte'
	import { ocrAvailable } from '../ocr'
	import { ToolRun, type InputPdf } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		finish: (done: true | null) => void
	}

	let { app, input, finish }: Props = $props()

	const form = new MarkdownForm()
	const run = new ToolRun()

	async function save() {
		const done = await run.run(`turning ${input.file.name} into a note`, async () => {
			await markdownAction(app, input, { pageLinks: form.pageLinks, pictures: form.pictures, highlights: form.highlights }, (text) => (run.progress = text))
		})
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	notes={[
		'Headings, paragraphs, lists and links come from the text’s sizes and positions; tables only when their columns line up clearly.',
		ocrAvailable() ? 'Scanned pages are read by text recognition.' : 'Scanned pages have no text to read, so each comes in as a picture of the page.'
	]}
	actions={[
		{ label: 'Make note', cta: true, onclick: () => void save() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<SettingItem name="Page links" description="A p. 3 link back to the PDF where each page starts.">
		<Toggle label="Page links" checked={form.pageLinks} onchange={(value) => (form.pageLinks = value)} />
	</SettingItem>
	<SettingItem name="Pictures" description="Saved as attachments and embedded where they are on the page.">
		<Toggle label="Pictures" checked={form.pictures} onchange={(value) => (form.pictures = value)} />
	</SettingItem>
	<SettingItem name="Highlights" description="Your highlights, as quotes with links, at the end of the note.">
		<Toggle label="Highlights" checked={form.highlights} onchange={(value) => (form.highlights = value)} />
	</SettingItem>
</ToolFrame>
