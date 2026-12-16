<!--
	*PDF to Markdown*: a new note next to the PDF from its text, with page links, pictures, highlights and
	comments as chosen.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { ocrAvailable } from '../../ocr/assets'
	import { markdownAction } from '../actions'
	import { MarkdownForm } from '../forms.svelte'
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
	/** Text recognition is offered once its files are published (`ocr/assets.ts`). */
	const canRecognise = ocrAvailable()

	async function save() {
		const done = await run.run(`turning ${input.file.name} into a note`, async () => {
			await markdownAction(app, input, { pageLinks: form.pageLinks, pictures: form.pictures, highlights: form.highlights, comments: form.comments, recognise: canRecognise && form.recognise }, (text) => (run.progress = text))
		})
		if (done) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	notes={[
		'Headings, paragraphs, lists and links come from the text’s sizes and positions; tables only when their columns line up clearly.',
		canRecognise && form.recognise
			? 'Scanned pages are read by text recognition (downloaded once, the first time): check what it read against the PDF.'
			: 'Scanned pages have no text to read, so each comes in as a picture of the page.'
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
	<SettingItem name="Comments" description="Each comment thread with its replies, under the highlight or text it is on, or with a link to its page.">
		<Toggle label="Comments" checked={form.comments} onchange={(value) => (form.comments = value)} />
	</SettingItem>
	{#if canRecognise}
		<SettingItem name="Read scanned pages" description="Pages with no text are read by text recognition, in the languages set under Settings → PDFs.">
			<Toggle label="Read scanned pages" checked={form.recognise} onchange={(value) => (form.recognise = value)} />
		</SettingItem>
	{/if}
</ToolFrame>
