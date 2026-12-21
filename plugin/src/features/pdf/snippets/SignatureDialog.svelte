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
	import { PickedPicture } from './picture-choice.svelte'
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
	const picked = new PickedPicture()

	const ready = $derived(way === 'draw' ? strokes.length > 0 : way === 'type' ? text.trim() !== '' : picked.choice !== null && !picked.reading)

	/** An attachment drawing an Obsidian icon into its element. */
	const icon = (id: string) => (el: HTMLElement) => setIcon(el, id)

	/** Changes how it's made; a picture asks for its file (nothing changes when none is picked). */
	async function go(to: SnippetWay) {
		if (to === 'device') {
			const [file] = await pickSystemFiles('image/*', false)
			if (!file) return
			way = to
			await picked.use(readPicture(file, file.name))
		} else if (to === 'vault') {
			const file = await pickPicture(app, 'Pick the picture of your signature')
			if (!file) return
			way = to
			const type = file.extension.toLowerCase() === 'svg' ? 'image/svg+xml' : ''
			await picked.use(app.vault.readBinary(file).then((bytes) => readPicture(new Blob([bytes], { type }), file.name)))
		} else {
			way = to
			picked.error = ''
		}
	}

	// svelte-ignore state_referenced_locally
	if (picture) void picked.use(readPicture(picture, picture.name))
	// svelte-ignore state_referenced_locally
	else if (start === 'vault') void go('vault')

	/** Finishes with what was made. */
	function done() {
		if (!ready) return
		const as = named.trim()
		if (way === 'draw') finish({ name: as, elements: strokes })
		else if (way === 'type') finish({ name: as, text: text.trim() })
		else if (picked.choice) finish({ name: as, picture: picked.choice.result() })
	}

	/** Draws the preview as it changes. */
	const shown = (canvas: HTMLCanvasElement) => {
		if (picked.choice) onCanvas(picked.choice.preview, canvas)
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

	{#if picked.error}
		<p class="oxidian-pdf-tool-error" role="alert">{picked.error}</p>
	{/if}

	{#if way === 'draw'}
		<SignaturePad {strokes} onchange={(drawn) => (strokes = drawn)} />
	{:else if way === 'type'}
		<SettingItem name="Text" description="Your name, or your initials.">
			<TextInput label="Text" value={text} onchange={(value) => (text = value)} />
		</SettingItem>
	{:else if picked.reading}
		<p class="oxidian-pdf-tool-progress" aria-live="polite">Reading the picture…</p>
	{:else if picked.choice}
		{@const choice = picked.choice}
		<div class="oxidian-pdf-signature-preview" role="img" aria-label="How it will look on a page">
			<canvas {@attach shown}></canvas>
		</div>
		<SettingItem
			name="Remove the paper"
			description={choice.found ? 'Keeps only the ink. Turn it off to keep the picture as it is.' : 'No ink stands out from its paper in this picture, so it’s kept as it is.'}
		>
			<Toggle label="Remove the paper" checked={choice.removePaper} onchange={(on) => (choice.removePaper = on)} />
		</SettingItem>
		{#if choice.removePaper}
			<SettingItem name="Strength" description="Higher keeps fainter ink, lower leaves out more of the paper.">
				<Slider label="Strength" value={Math.round(choice.strength * 100)} min={0} max={100} step={5} onchange={(value) => (choice.strength = value / 100)} />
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
