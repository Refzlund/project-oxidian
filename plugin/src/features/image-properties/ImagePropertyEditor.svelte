<script lang="ts" module>
	import type { PictureStyle } from './parse'
	import { whileWorking } from '../../shared/held-work'

	/** What Obsidian can call on a rendered property editor. */
	export interface ImageEditorHandle {
		setValue(value: unknown): void
		focus(mode?: 'both' | 'start' | 'end'): void
	}

	/** The shape dropdown's link to the note the editor currently sits in (worked out live, see property-widget.ts). */
	export interface ShapeControl {
		/** The current note's shape for this property, or null when there's no note to save it in. */
		current(): PictureStyle | null
		defaultStyle(): PictureStyle
		/** Saves the shape in the current note; false if there is none. */
		set(style: PictureStyle): boolean
		/** Calls `update` once the editor is on the page and whenever the shape might have changed; returns a function that stops it. */
		subscribe(update: () => void): () => void
	}
</script>

<script lang="ts">
	import { Notice, setIcon, type App, type TFile } from 'obsidian'
	import { untrack } from 'svelte'
	import { ImagePickerModal, ImageSuggest, imageLink, importImage, uploadAccept } from './image-files'
	import { pictureStyles } from './parse'
	import { styleLabel } from './style'

	interface Props {
		app: App
		value: unknown
		sourcePath: string
		/** The image the value points at, or null when it isn't one. */
		resolve: (value: string) => string | null
		onchange: (value: string | null) => void
		/** Hands focus back to Obsidian's Properties panel / Bases cell, like its own Text type. */
		onblur: () => void
		/** Filled in by this component so Obsidian can update or focus it. */
		handle: Partial<ImageEditorHandle>
		/** The image's shape, saved in its own (hidden) style property only when it isn't the default. */
		shape: ShapeControl
	}

	let { app, value, sourcePath, resolve, onchange, onblur, handle, shape: shapeControl }: Props = $props()

	// Re-read whenever the note or its properties change: Obsidian keeps this editor when switching to a
	// note with the same value, and doesn't redraw it when only the (hidden) style property changes.
	// Null hides the dropdown (no note to save in: Bases cells, filters, hover previews).
	let shape = $state<PictureStyle | null>(null)
	let defaultStyle = $state<PictureStyle>(untrack(() => shapeControl.defaultStyle()))
	const readShape = () => {
		shape = shapeControl.current()
		defaultStyle = shapeControl.defaultStyle()
	}
	$effect(() => shapeControl.subscribe(readShape))

	const asText = (v: unknown) => (typeof v === 'string' ? v : '')

	let text = $state(untrack(() => asText(value)))
	let saved = untrack(() => asText(value))
	/** The thumbnail failed to load: a web address that isn't an image, or a broken file. */
	let broken = $state(false)

	// The thumbnail follows the text after a short pause, so a web address isn't fetched on every keystroke.
	let settled = $state(untrack(() => text))
	$effect(() => {
		const current = text
		const timer = window.setTimeout(() => (settled = current), 300)
		return () => window.clearTimeout(timer)
	})

	const src = $derived(settled.trim() ? resolve(settled.trim()) : null)
	const invalid = $derived(settled.trim() !== '' && (src === null || broken))

	$effect(() => {
		void src
		broken = false
	})

	let input: HTMLInputElement
	let fileInput: HTMLInputElement

	// Filled in once, when the editor is created; Obsidian keeps the handle for this editor's lifetime.
	Object.assign(
		untrack(() => handle),
		{
			setValue: (next: unknown) => {
				text = asText(next)
				settled = text
				saved = text
			},
			focus: (mode: 'both' | 'start' | 'end' = 'both') => {
				if (!input) return
				input.focus()
				if (mode === 'start') input.setSelectionRange(0, 0)
				else if (mode === 'end') input.setSelectionRange(input.value.length, input.value.length)
				else input.select()
			}
		} satisfies ImageEditorHandle
	)

	function commit() {
		const next = text.trim()
		if (next === saved) return
		saved = next
		onchange(next || null)
	}

	function pick(file: TFile) {
		text = imageLink(app, file, sourcePath)
		settled = text
		commit()
	}

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	$effect(() => {
		const suggest = new ImageSuggest(app, input, pick)
		return () => suggest.close()
	})

	async function upload(event: Event) {
		const file = (event.currentTarget as HTMLInputElement).files?.[0]
		fileInput.value = ''
		if (!file) return
		try {
			const added = await whileWorking('a picture being added', () => importImage(app, file, sourcePath))
			// Obsidian may have reused this row for another note while the file was copied.
			if (!input.isConnected) {
				new Notice(`Added ${added.path}, but the note changed before it could be set as its image.`)
				return
			}
			pick(added)
		} catch (error) {
			console.error('[Oxidian] Could not add image', error)
			new Notice(`Could not add ${file.name}: ${error instanceof Error ? error.message : String(error)}`)
		}
	}
</script>

<div class="oxidian-image-property">
	<span class={['oxidian-image-property-thumb', `oxidian-picture--${shape ?? defaultStyle}`, { 'is-empty': !src || broken }]}>
		{#if src && !broken}<img {src} alt="" onerror={() => (broken = true)} />{/if}
	</span>
	<input
		bind:this={input}
		class={['metadata-input', 'metadata-input-text', 'oxidian-image-property-input', { 'is-invalid': invalid }]}
		type="text"
		placeholder="Image"
		aria-label={invalid ? 'Image: not an image in this vault, or the address of an image' : 'Image'}
		aria-invalid={invalid}
		spellcheck="false"
		bind:value={text}
		onblur={commit}
		onkeydown={(event) => {
			if (event.isComposing) return
			if (event.key === 'Enter') {
				event.preventDefault()
				commit()
				onblur()
			} else if (event.key === 'Escape' && !event.defaultPrevented) {
				// (An open suggestion list handles Escape itself, to just close the list.)
				event.preventDefault()
				text = saved
				onblur()
			}
		}}
	/>
	{#if shape}
		<select
			class="oxidian-image-property-style"
			aria-label="Shape"
			value={shape}
			onchange={(event) => {
				const chosen = event.currentTarget.value as PictureStyle
				if (shapeControl.set(chosen)) shape = chosen
				else readShape()
			}}
		>
			{#each pictureStyles as option (option)}
				<option value={option}>{styleLabel(option)}{option === defaultStyle ? ' (default)' : ''}</option>
			{/each}
		</select>
	{/if}
	<button
		class="clickable-icon"
		aria-label="Choose an image from the vault"
		{@attach icon('lucide-image')}
		onclick={() => new ImagePickerModal(app, pick).open()}
	></button>
	<button
		class="clickable-icon"
		aria-label="Add an image from this device"
		{@attach icon('lucide-upload')}
		onclick={() => fileInput.click()}
	></button>
	<input bind:this={fileInput} type="file" accept={uploadAccept} hidden onchange={upload} />
</div>
