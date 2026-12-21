<!--
	Making a signature (or replacing a snippet): sign on the pad, use a picture from this device or the vault, or type it.
	A picture shows over white paper, its own paper removed or as it is (`picture-choice.svelte.ts`). Finishes with what
	was made; saving it is the caller's (`create.ts`).
-->
<script lang="ts">
	import { setIcon, type App } from 'obsidian'
	import type { StrokeElement } from '@oxidian/drawing/model'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import Slider from '../../../ui/Slider.svelte'
	import TextInput from '../../../ui/TextInput.svelte'
	import Toggle from '../../../ui/Toggle.svelte'
	import { pickPicture, pickSystemFiles } from '../tools/pick'
	import type { Snippet } from './model'
	import type { MadeSnippet, SnippetWay } from './create'
	import { PictureChoice } from './picture-choice.svelte'
	import { onCanvas, readPicture } from './picture-file'
	import SignaturePad from './SignaturePad.svelte'

	interface Props {
		app: App
		/** The name offered; null when there's nothing to name (replacing one). */
		name: string | null
		/** What it opens on; the pad without one. */
		start?: SnippetWay
		/** The picture to open on, already picked (with `start: 'device'`). */
		picture?: File
		/** Said above the ways, when there's something to say (no signature yet). */
		intro?: string
		/** The button that finishes. */
		doneLabel: string
		/** Snippets there are already, offered instead of making one. */
		existing?: readonly Snippet[]
		finish: (made: MadeSnippet | { existing: Snippet } | null) => void
	}

	let { app, name, start = 'draw', picture, intro, doneLabel, existing = [], finish }: Props = $props()

	const ways: { way: SnippetWay; icon: string; label: string }[] = [
		{ way: 'draw', icon: 'lucide-pen-tool', label: 'Draw it' },
		{ way: 'device', icon: 'lucide-image-up', label: 'Picture from this device' },
		{ way: 'vault', icon: 'lucide-image', label: 'Picture from the vault' },
		{ way: 'type', icon: 'lucide-type', label: 'Type it' }
	]

	// (Each starts from its prop and is the person's from then on.)
	// svelte-ignore state_referenced_locally
	let way: SnippetWay = $state(start)
	// svelte-ignore state_referenced_locally
	let named = $state(name ?? '')
	let strokes: StrokeElement[] = $state.raw([])
	let text = $state('')
	let choice: PictureChoice | null = $state.raw(null)
	let reading = $state(false)
	let error = $state('')

	const ready = $derived(way === 'draw' ? strokes.length > 0 : way === 'type' ? text.trim() !== '' : choice !== null && !reading)

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (id: string) => (el: HTMLElement) => setIcon(el, id)

	/** Reads a picture and shows it; says why when it can't be. */
	async function use(file: Blob, fileName: string) {
		reading = true
		error = ''
		try {
			const pixels = await readPicture(file, fileName)
			choice = new PictureChoice(pixels)
		} catch (failure) {
			console.error('[Oxidian] PDF snippets: the picture could not be read', failure)
			choice = null
			error = failure instanceof Error ? failure.message : String(failure)
		} finally {
			reading = false
		}
	}

	/** Changes how it's made; a picture asks for its file (nothing changes when none is picked). */
	async function go(to: SnippetWay) {
		if (to === 'device') {
			const [file] = await pickSystemFiles('image/*', false)
			if (!file) return
			way = to
			await use(file, file.name)
		} else if (to === 'vault') {
			const file = await pickPicture(app, 'Pick the picture of your signature')
			if (!file) return
			way = to
			const type = file.extension.toLowerCase() === 'svg' ? 'image/svg+xml' : ''
			await use(new Blob([await app.vault.readBinary(file)], { type }), file.name)
		} else {
			way = to
			error = ''
		}
	}

	// svelte-ignore state_referenced_locally
	if (picture) void use(picture, picture.name)
	// svelte-ignore state_referenced_locally
	else if (start === 'vault') void go('vault')

	/** Finishes with what was made. */
	function done() {
		if (!ready) return
		const as = named.trim()
		if (way === 'draw') finish({ name: as, elements: strokes })
		else if (way === 'type') finish({ name: as, text: text.trim() })
		else if (choice) finish({ name: as, picture: choice.result() })
	}

	/** Draws the preview as it changes. */
	const shown = (canvas: HTMLCanvasElement) => {
		if (choice) onCanvas(choice.preview, canvas)
	}
</script>

<div class="oxidian-pdf-signature">
	{#if intro}
		<p class="oxidian-pdf-tool-note">{intro}</p>
	{/if}

	<div class="oxidian-pdf-signature-ways" role="group" aria-label="How to make it">
		{#each ways as { way: to, icon: id, label } (to)}
			<button class={{ 'is-active': way === to }} aria-pressed={way === to} onclick={() => void go(to)}>
				<span aria-hidden="true" {@attach icon(id)}></span>
				{label}
			</button>
		{/each}
	</div>

	{#if error}
		<p class="oxidian-pdf-tool-error" role="alert">{error}</p>
	{/if}

	{#if way === 'draw'}
		<SignaturePad {strokes} onchange={(drawn) => (strokes = drawn)} />
	{:else if way === 'type'}
		<SettingItem name="Text" description="Your name, or your initials.">
			<TextInput label="Text" value={text} onchange={(value) => (text = value)} />
		</SettingItem>
	{:else if reading}
		<p class="oxidian-pdf-tool-progress" aria-live="polite">Reading the picture…</p>
	{:else if choice}
		{@const picked = choice}
		<div class="oxidian-pdf-signature-preview" role="img" aria-label="How it will look on a page">
			<canvas {@attach shown}></canvas>
		</div>
		<SettingItem
			name="Remove the paper"
			description={picked.found ? 'Keeps only the ink. Turn it off to keep the picture as it is.' : 'No ink stands out from its paper in this picture, so it’s kept as it is.'}
		>
			<Toggle label="Remove the paper" checked={picked.removePaper} onchange={(on) => (picked.removePaper = on)} />
		</SettingItem>
		{#if picked.removePaper}
			<SettingItem name="Strength" description="Higher keeps fainter ink, lower leaves out more of the paper.">
				<Slider label="Strength" value={Math.round(picked.strength * 100)} min={0} max={100} step={5} onchange={(value) => (picked.strength = value / 100)} />
			</SettingItem>
		{/if}
	{/if}

	{#if name !== null}
		<SettingItem name="Name" description="Sign places the one named Signature, unless you choose another.">
			<TextInput label="Name" value={named} onchange={(value) => (named = value)} />
		</SettingItem>
	{/if}

	{#if existing.length}
		<SettingItem name="Or use one you have">
			{#each existing as snippet (snippet.path)}
				<button onclick={() => finish({ existing: snippet })}>{snippet.name}</button>
			{/each}
		</SettingItem>
	{/if}

	<div class="modal-button-container">
		<button class="mod-cta" disabled={!ready} onclick={done}>{doneLabel}</button>
		<button onclick={() => finish(null)}>Cancel</button>
	</div>
</div>
