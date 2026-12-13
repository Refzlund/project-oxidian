<!--
	The PDFs page: Oxidian's PDF view, how pages look, companion notes, quotes and copy formats, snippets and
	signatures, what embeds show, and OCR. One control per `PdfSettings` field (a test checks none is missing).
-->
<script lang="ts">
	import type { App, TFile } from 'obsidian'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import TextArea from '../../ui/TextArea.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import { embedLayers, type EmbedLayer } from '../../features/pdf/core/types'
	import { sourceLabel } from '../../features/pdf/core/source'
	import { layerNames, layersFromSetting, layersSetting } from '../../features/pdf/embed/plan'
	import { copyFormatProblems } from '../../features/pdf/quote/copy'
	import { inFolder } from '../../features/pdf/snippets/model'
	import { folderSuggest, noteSuggest } from '../../shared/path-suggest'
	import type { PdfLayout, PdfSettings, PdfThemeMode } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'

	interface Props {
		app: App
		settings: SettingsStore
	}

	let { app, settings }: Props = $props()

	const pdf = $derived(settings.data.pdf)

	/** Writes one PDF setting and saves the settings. */
	function setPdf<K extends keyof PdfSettings>(key: K, value: PdfSettings[K]) {
		settings.data.pdf[key] = value
		settings.changed()
	}

	const modeOptions: { value: PdfThemeMode; label: string }[] = [
		{ value: 'theme', label: 'Theme colours' },
		{ value: 'original', label: 'Original' },
		{ value: 'sepia', label: 'Sepia' }
	]

	const layoutOptions: { value: PdfLayout; label: string }[] = [
		{ value: 'column', label: 'One page at a time' },
		{ value: 'spread', label: 'Two pages' },
		{ value: 'spread-cover', label: 'Two pages, cover alone' },
		{ value: 'row', label: 'One row' },
		{ value: 'grid', label: 'Grid' }
	]

	/** The source label's example, from a made-up book, as the setting reads now. */
	const example = $derived(sourceLabel(pdf.sourceLabel, { author: 'David Halliday', title: 'Physics', page: 3, file: 'Physics.pdf' }))
	const formatProblems = $derived(copyFormatProblems(pdf.copyFormats))
	const layers = $derived(new Set(layersFromSetting(pdf.embedLayers)))

	/** Shows or hides one layer in embeds; with the last one off the setting reads `none`. */
	function setLayer(layer: EmbedLayer, on: boolean) {
		setPdf('embedLayers', layersSetting(embedLayers.filter((l) => (l === layer ? on : layers.has(l)))))
	}
</script>

<SettingItem name="PDFs" heading>
	<Toggle label="Open PDFs in Oxidian" checked={pdf.enabled} onchange={(v) => setPdf('enabled', v)} />
</SettingItem>

{#if pdf.enabled}
	<SettingItem
		name="How it works"
		description={"PDFs open in Oxidian's view, with the drawing tools over the pages. Highlights, ink, comments and bookmarks are saved in a note beside the PDF (Paper.pdf.annotations.md), so the PDF itself never changes. ![[Paper.pdf#page=3]] shows a page in a note, and a PDF's menu still opens it in Obsidian's own viewer."}
	/>

	<SettingItem name="Pages in dark themes" description="How pages look when a PDF has no look of its own. Theme colours turn the paper dark and the text light.">
		<Dropdown label="Pages in dark themes" value={pdf.darkMode} options={modeOptions} onchange={(v) => setPdf('darkMode', v)} />
	</SettingItem>

	<SettingItem name="Pages in light themes" description="How pages look in light themes. Theme colours only swap white paper for the theme's background.">
		<Dropdown label="Pages in light themes" value={pdf.lightMode} options={modeOptions} onchange={(v) => setPdf('lightMode', v)} />
	</SettingItem>

	<SettingItem name="Keep photos in colour" description="In Theme colours, photos and pictures keep their own colours. Scanned pages take the theme's colours either way.">
		<Toggle label="Keep photos in colour" checked={pdf.keepPictures} onchange={(v) => setPdf('keepPictures', v)} />
	</SettingItem>

	<SettingItem name="Page layout" description="How a PDF opens when this device hasn't shown it before. Each PDF remembers its own.">
		<Dropdown label="Page layout" value={pdf.layout} options={layoutOptions} onchange={(v) => setPdf('layout', v)} />
	</SettingItem>

	<SettingItem name="Hide annotation notes" description="Hides the notes that hold PDFs' annotations (Paper.pdf.annotations.md) in the file explorer and Notebook Navigator.">
		<Toggle label="Hide annotation notes" checked={pdf.hideCompanions} onchange={(v) => setPdf('hideCompanions', v)} />
	</SettingItem>

	<SettingItem name="Bookmarks in Obsidian's Bookmarks" description="A bookmark you add in a PDF is also added to Obsidian's Bookmarks.">
		<Toggle label="Bookmarks in Obsidian's Bookmarks" checked={pdf.coreBookmarks} onchange={(v) => setPdf('coreBookmarks', v)} />
	</SettingItem>

	<SettingItem name="Quotes" heading />

	<SettingItem
		name="Source label"
		description={`The source under a copied quote. {author}, {title}, {file} and {page} are filled in from the PDF; the title is the file's name when the PDF has none, and a part whose fields are empty is left out. Example: ${example || '(nothing)'}`}
	>
		<TextInput label="Source label" placeholder={'{author}, {title}, p. {page}'} value={pdf.sourceLabel} onchange={(v) => setPdf('sourceLabel', v)} />
	</SettingItem>

	<SettingItem
		name="Copy formats"
		description={'More ways to copy selected text, shown in the selection pop-up: one per line, as Name: template. {text} is the selected text, {link} a link to the passage and {source} the source label.'}
	>
		<div class="oxidian-pdf-formats">
			<TextArea label="Copy formats" placeholder={'Cite: "{text}" ({source})\nLinked: {text} {link}'} value={pdf.copyFormats} onchange={(v) => setPdf('copyFormats', v)} />
			{#if formatProblems.length}
				<ul class="oxidian-pdf-format-problems" role="status">
					{#each formatProblems as problem (problem)}<li>{problem}</li>{/each}
				</ul>
			{/if}
		</div>
	</SettingItem>

	<SettingItem name="Snippets and signatures" heading />

	<SettingItem name="Snippets folder" description="Signatures and stamps are drawings in this folder, so they sync to every device.">
		<input
			type="text"
			spellcheck="false"
			aria-label="Snippets folder"
			placeholder="Oxidian/Snippets"
			value={pdf.snippetsFolder}
			oninput={(event) => setPdf('snippetsFolder', event.currentTarget.value)}
			{@attach (input) => void folderSuggest(app, input as HTMLInputElement, (path) => setPdf('snippetsFolder', path))}
		/>
	</SettingItem>

	<SettingItem name="Signature" description="The snippet Sign places. Leave empty to use the snippet named Signature.">
		<input
			type="text"
			spellcheck="false"
			aria-label="Signature"
			placeholder="Signature"
			value={pdf.signatureSnippet}
			oninput={(event) => setPdf('signatureSnippet', event.currentTarget.value)}
			{@attach (input) => void noteSuggest(app, input as HTMLInputElement, (file: TFile) => inFolder(file.path, settings.data.pdf.snippetsFolder), (path) => setPdf('signatureSnippet', path))}
		/>
	</SettingItem>

	<SettingItem name="Embeds" heading />

	<SettingItem
		name="Shown in embeds"
		description="What ![[Paper.pdf]] embeds show over the pages, unless the embed says otherwise. An embed's right-click menu changes it for that embed."
	>
		<div class="oxidian-pdf-layers" role="group" aria-label="Shown in embeds">
			{#each embedLayers as layer (layer)}
				<label><input type="checkbox" checked={layers.has(layer)} onchange={(event) => setLayer(layer, event.currentTarget.checked)} />{layerNames[layer]}</label>
			{/each}
			<label><input type="checkbox" checked={layers.size === 0} onchange={(event) => setPdf('embedLayers', layersSetting(event.currentTarget.checked ? [] : [...embedLayers]))} />None</label>
		</div>
	</SettingItem>

	<SettingItem name="Text recognition" heading />

	<SettingItem
		name="Languages"
		description="The languages scanned pages are read in, as Tesseract codes separated by commas (eng, dan, deu). Text recognition isn't available yet; this is what it will use."
	>
		<TextInput label="Languages" placeholder="dan,eng" value={pdf.ocrLanguages} onchange={(v) => setPdf('ocrLanguages', v)} />
	</SettingItem>
{/if}

<style>
	.oxidian-pdf-formats {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: var(--size-4-1);
	}

	.oxidian-pdf-format-problems {
		max-width: 26em;
		margin: 0;
		padding-left: 1.2em;
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
		text-align: left;
	}

	/* Two even columns: a wrapping row left the boxes in ragged lines of one, two or three. */
	.oxidian-pdf-layers {
		display: grid;
		grid-template-columns: repeat(2, auto);
		justify-items: start;
		flex-shrink: 0;
		gap: var(--size-4-1) var(--size-4-4);
	}

	.oxidian-pdf-layers label {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		white-space: nowrap;
	}
</style>
