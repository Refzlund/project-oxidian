<!--
	The PDFs page: Oxidian's PDF view, how pages look, companion notes, quotes and copy formats, snippets and
	signatures, how redaction boxes look, what embeds show, and OCR. One control per `PdfSettings` field (a test
	checks none is missing).
-->
<script lang="ts">
	import { Notice, type App, type TFile } from 'obsidian'
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Slider from '../../ui/Slider.svelte'
	import TextArea from '../../ui/TextArea.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import { hasDrawingFlag } from '../../features/drawings/format'
	import { embedKinds, embedLayers, type EmbedKind, type EmbedLayer } from '../../features/pdf/core/types'
	import { ocrAvailable, ocrManifest, readLanguages } from '../../features/pdf/ocr/assets'
	import { keptText } from '../../features/pdf/ocr/kept-text'
	import { formatSize } from '../../features/pdf/tools/options'
	import { sourceLabel } from '../../features/pdf/core/source'
	import { embedKindNames, layerNames, layersFromSetting, layersSetting, toggledLayers } from '../../features/pdf/embed/plan'
	import { copyFormatProblems } from '../../features/pdf/quote/copy'
	import { inFolder } from '../../features/pdf/snippets/model'
	import { defaultDateFormat } from '../../features/pdf/snippets/text'
	import { formatDate, formatProblem } from '../../shared/date-format'
	import { folderSuggest, noteSuggest } from '../../shared/path-suggest'
	import { wheelSteps, type PdfLayout, type PdfScrolling, type PdfSettings, type PdfThemeMode } from '../settings'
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

	const scrollingOptions: { value: PdfScrolling; label: string }[] = [
		{ value: 'center', label: 'Keep pages centred' },
		{ value: 'free', label: 'Move freely' }
	]

	/** The source label's example, from a made-up book, as the setting reads now. */
	const example = $derived(sourceLabel(pdf.sourceLabel, { author: 'David Halliday', title: 'Physics', page: 3, file: 'Physics.pdf' }))
	const formatProblems = $derived(copyFormatProblems(pdf.copyFormats))
	/** Each kind of embed's default layers, as the setting reads now. */
	const layersByKind = $derived(Object.fromEntries(embedKinds.map((kind) => [kind, new Set(layersFromSetting(pdf.embedLayers[kind]))])) as Record<EmbedKind, Set<EmbedLayer>>)

	/** Sets one kind of embed's default layers (a new record: the saved one is never changed in place). */
	function setLayers(kind: EmbedKind, layers: readonly EmbedLayer[]) {
		setPdf('embedLayers', { ...pdf.embedLayers, [kind]: layersSetting(layers) })
	}
	/** What's wrong with the OCR languages (a code Oxidian has no model for, or none), if anything. */
	const languagesProblem = $derived(readLanguages(pdf.ocrLanguages).error)

	/** How much recognised text this computer or phone keeps; null while that isn't known. */
	let kept: { pdfs: number; size: number } | null = $state(null)

	/** Asks how much recognised text is kept (the page shows it once it's known). */
	async function countKept() {
		try {
			kept = await keptText.total()
		} catch (error) {
			console.error('[Oxidian] PDFs: how much recognised text is kept could not be read', error)
		}
	}
	$effect(() => void countKept())

	/** *Clear recognised text*: all of it, from this device. */
	async function clearKept() {
		try {
			await keptText.clear()
			new Notice('Recognised text cleared. A PDF that’s open keeps its text until you close it.')
		} catch (error) {
			console.error('[Oxidian] PDFs: recognised text could not be cleared', error)
			new Notice('The recognised text couldn’t be cleared. See the console for details.')
		}
		await countKept()
	}

	/** Whether a note can be a snippet: a drawing note in the snippets folder (what the snippet store reads). */
	function isSnippetNote(file: TFile): boolean {
		return inFolder(file.path, settings.data.pdf.snippetsFolder) && hasDrawingFlag(app.metadataCache.getFileCache(file)?.frontmatter)
	}

	/** Whether *Sign* finds the chosen signature; it compares the exact path, as `defaultSignature` does. */
	const signatureFound = $derived.by(() => {
		if (!pdf.signatureSnippet) return true
		const file = app.vault.getFileByPath(pdf.signatureSnippet)
		return !!file && isSnippetNote(file)
	})

	/**
	 * Wires the snippets folder field: suggestions, and a save once the folder is typed (Enter, leaving the
	 * field, or the page closing). Saving on every key would reload the snippets each time, and the empty
	 * field on the way to a new name is the vault's root, which reads every note.
	 * @returns the save, run when the field goes away
	 */
	function snippetsFolderField(input: HTMLInputElement): () => void {
		folderSuggest(app, input, (path) => setPdf('snippetsFolder', path))
		const save = () => {
			if (input.value !== settings.data.pdf.snippetsFolder) setPdf('snippetsFolder', input.value)
		}
		input.addEventListener('change', save)
		return save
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

	<SettingItem
		name="Pages in dark themes"
		description="How pages look when a PDF has no look of its own (a PDF's display menu sets one, kept in its companion note). Original shows them as any PDF reader does; everything around the pages follows the theme either way. Theme colours turn the paper dark and the text light."
	>
		<Dropdown label="Pages in dark themes" value={pdf.darkMode} options={modeOptions} onchange={(v) => setPdf('darkMode', v)} />
	</SettingItem>

	<SettingItem name="Pages in light themes" description="How pages look in light themes when a PDF has no look of its own. Theme colours only swap white paper for the theme's background.">
		<Dropdown label="Pages in light themes" value={pdf.lightMode} options={modeOptions} onchange={(v) => setPdf('lightMode', v)} />
	</SettingItem>

	<SettingItem name="Keep photos in colour" description="In Theme colours, photos and pictures keep their own colours. Scanned pages take the theme's colours either way.">
		<Toggle label="Keep photos in colour" checked={pdf.keepPictures} onchange={(v) => setPdf('keepPictures', v)} />
	</SettingItem>

	<SettingItem name="Page layout" description="How a PDF opens when this device hasn't shown it before. Each PDF remembers its own.">
		<Dropdown label="Page layout" value={pdf.layout} options={layoutOptions} onchange={(v) => setPdf('layout', v)} />
	</SettingItem>

	<SettingItem
		name="Scrolling"
		description="How a PDF scrolls when you haven't chosen for it in its display menu. Keep pages centred: the pages stay in the middle while they fit across, and scrolling stops at the first and last page. Move freely: the view goes anywhere, as on a drawing."
	>
		<Dropdown label="Scrolling" value={pdf.scrolling} options={scrollingOptions} onchange={(v) => setPdf('scrolling', v)} />
	</SettingItem>

	<SettingItem name="Wheel step" description="How far one notch of a mouse wheel scrolls a PDF, gliding there, on Windows and Linux. A touchpad scrolls as far as you move, and on a Mac, iPhone or iPad the wheel scrolls as the system sends it.">
		<Slider label="Wheel step" min={wheelSteps.min} max={wheelSteps.max} step={wheelSteps.step} value={pdf.wheelStep} format={(v) => `${v} px`} onchange={(v) => setPdf('wheelStep', v)} />
	</SettingItem>

	<SettingItem
		name="Hide annotation notes"
		description={"Hides the notes that hold PDFs' annotations (Paper.pdf.annotations.md, and the parts a big one is split into) in the file explorer, and in Notebook Navigator while Oxidian's Notebook Navigator integration is on (Other plugins). Moving or renaming a PDF moves its notes with it."}
	>
		<Toggle label="Hide annotation notes" checked={pdf.hideCompanions} onchange={(v) => setPdf('hideCompanions', v)} />
	</SettingItem>

	<SettingItem name="Bookmarks in Obsidian's Bookmarks" description="A bookmark you add in a PDF is also added to Obsidian's Bookmarks.">
		<Toggle label="Bookmarks in Obsidian's Bookmarks" checked={pdf.coreBookmarks} onchange={(v) => setPdf('coreBookmarks', v)} />
	</SettingItem>

	<SettingItem name="Snap the highlighter to text lines" description="A highlighter stroke held roughly straight over a line of text becomes straight, as tall as the line, when you lift the pen.">
		<Toggle label="Snap the highlighter to text lines" checked={pdf.snapToLines} onchange={(v) => setPdf('snapToLines', v)} />
	</SettingItem>

	<SettingItem
		name="Collapse the tools (expand on hover)"
		description="The tools at the bottom left show only the tool you're using. Point at it to see every tool; they collapse again when the pointer leaves or you pick one. Click or tap it to keep them open until you pick one. Off: every tool always shows."
	>
		<Toggle label="Collapse the tools (expand on hover)" checked={pdf.collapseTools} onchange={(v) => setPdf('collapseTools', v)} />
	</SettingItem>

	<SettingItem name="Quotes" heading />

	<SettingItem
		name="Source label"
		description={`The source a copied quote names: in the selection pop-up's Copy quote, Copy link and Copy as footnote, in your copy formats' {source}, and when the sidebar's Notes tab copies a PDF's notes as Markdown. {author}, {title}, {file} and {page} are filled in from the PDF; the title is the file's name when the PDF has none, and a part whose fields are empty is left out. Example: ${example || '(nothing)'}`}
	>
		<TextInput label="Source label" placeholder={'{author}, {title}, p. {page}'} value={pdf.sourceLabel} onchange={(v) => setPdf('sourceLabel', v)} />
	</SettingItem>

	<SettingItem
		name="Copy formats"
		description={"More ways to copy selected text, offered in the selection pop-up: one per line, as Name: template. {text} is the selected text, {link} a link to the passage and {source} the source label; {page}, {title}, {author} and {file} work too."}
	>
		<div class="oxidian-pdf-field">
			<TextArea label="Copy formats" placeholder={'Cite: "{text}" ({source})\nLinked: {text} {link}'} value={pdf.copyFormats} onchange={(v) => setPdf('copyFormats', v)} />
			{#if formatProblems.length}
				<ul class="oxidian-pdf-problems" role="status">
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
			{@attach (input) => snippetsFolderField(input as HTMLInputElement)}
		/>
	</SettingItem>

	<SettingItem name="Signature" description="The snippet Sign places: pick one from the snippets folder. Leave empty to use the snippet named Signature.">
		<div class="oxidian-pdf-field">
			<input
				type="text"
				spellcheck="false"
				aria-label="Signature"
				placeholder="Signature"
				value={pdf.signatureSnippet}
				oninput={(event) => setPdf('signatureSnippet', event.currentTarget.value)}
				{@attach (input) => void noteSuggest(app, input as HTMLInputElement, isSnippetNote, (path) => setPdf('signatureSnippet', path))}
			/>
			{#if !signatureFound}
				<p class="oxidian-pdf-problems" role="status">No snippet has this path, so Sign uses the snippet named Signature.</p>
			{/if}
		</div>
	</SettingItem>

	<SettingItem name="Date with the signature" description="Sign writes today’s date beside the signature. It’s a text of its own, so you can move or delete it.">
		<Toggle label="Date with the signature" checked={pdf.signatureDate} onchange={(on) => setPdf('signatureDate', on)} />
	</SettingItem>
	{#if pdf.signatureDate}
		{@const problem = formatProblem(pdf.signatureDateFormat)}
		<SettingItem name="Date format" description={`DD-MM-YYYY or D MMMM YYYY, as in daily notes. Today: ${formatDate(new Date(), pdf.signatureDateFormat.trim() || defaultDateFormat)}`}>
			<div class="oxidian-pdf-field">
				<TextInput label="Date format" placeholder={defaultDateFormat} value={pdf.signatureDateFormat} onchange={(v) => setPdf('signatureDateFormat', v)} />
				{#if problem}
					<p class="oxidian-pdf-problems" role="status">{problem}</p>
				{/if}
			</div>
		</SettingItem>
	{/if}

	<SettingItem name="Redaction" heading />

	<SettingItem name="Box colour" description="What covers each area marked with Redact in a redacted copy. Areas already marked keep their own colour.">
		<input type="color" aria-label="Box colour" value={pdf.redactColour} onchange={(event) => setPdf('redactColour', event.currentTarget.value)} />
	</SettingItem>

	<SettingItem name="Box label" description="Drawn in each new box, such as Redacted. Leave empty for plain boxes.">
		<TextInput label="Box label" placeholder="Redacted" value={pdf.redactLabel} onchange={(v) => setPdf('redactLabel', v)} />
	</SettingItem>

	<SettingItem name="Embeds" heading />

	<SettingItem
		name="Shown in embeds"
		description="What each kind of PDF embed shows over its pages, unless the embed says otherwise. An embed's right-click menu changes it for that embed."
	/>
	{#each embedKinds as kind (kind)}
		{@const layers = layersByKind[kind]}
		<SettingItem name={embedKindNames[kind].name} description={embedKindNames[kind].example}>
			<div class="oxidian-pdf-layers" role="group" aria-label={`Shown in ${embedKindNames[kind].name.toLowerCase()}`}>
				{#each embedLayers as layer (layer)}
					<label><input type="checkbox" checked={layers.has(layer)} onchange={() => setLayers(kind, toggledLayers(layers, layer))} />{layerNames[layer]}</label>
				{/each}
				<label><input type="checkbox" checked={layers.size === 0} onchange={(event) => setLayers(kind, event.currentTarget.checked ? [] : [...embedLayers])} />None</label>
			</div>
		</SettingItem>
	{/each}

	<SettingItem name="Text recognition" heading />

	<SettingItem
		name="Languages"
		description={`The languages scanned pages are read in, as Tesseract codes separated by commas (${Object.keys(ocrManifest.languages).join(', ')}).${ocrAvailable() ? ' Each is downloaded once, the first time it is used.' : " Text recognition isn't available yet; this is what it will use."}`}
	>
		<div class="oxidian-pdf-field">
			<TextInput label="Languages" placeholder="dan,eng" value={pdf.ocrLanguages} onchange={(v) => setPdf('ocrLanguages', v)} />
			{#if languagesProblem}
				<p class="oxidian-pdf-problems" role="status">{languagesProblem}</p>
			{/if}
		</div>
	</SettingItem>

	<SettingItem
		name="Recognised text"
		description={`Kept on this device only, outside your vaults, so a PDF is read once. It goes when you delete the PDF.${kept ? (kept.pdfs ? ` Now: ${formatSize(kept.size)} from ${kept.pdfs} ${kept.pdfs === 1 ? 'PDF' : 'PDFs'}, in all your vaults here.` : ' Nothing is kept now.') : ''}`}
	>
		<button disabled={!kept?.pdfs} onclick={() => void clearKept()}>Clear recognised text</button>
	</SettingItem>
{/if}

<style>
	/* A field with what's wrong with it underneath. */
	.oxidian-pdf-field {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: var(--size-4-1);
	}

	.oxidian-pdf-problems {
		max-width: 26em;
		margin: 0;
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
		text-align: left;
	}

	ul.oxidian-pdf-problems {
		padding-left: 1.2em;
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
