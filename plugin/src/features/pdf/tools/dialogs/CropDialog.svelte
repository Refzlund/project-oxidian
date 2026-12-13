<!--
	*Crop*: draw the visible box on a page and apply it to that page, all, odd or even pages; *Auto-crop*
	finds the content's bounds. Only the crop box changes, so annotations stay put, and the box from before
	is kept in the companion note for *Remove crop*.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import SettingItem from '../../../../ui/SettingItem.svelte'
	import { cropAction, croppedPages, removeCropAction, type PagesTarget } from '../actions'
	import { dragBox } from '../crop-math'
	import { CropState, hiddenTextNote, type CropScope } from '../crop-state.svelte'
	import { InPlaceState } from '../in-place-state.svelte'
	import { ToolRun, type InputPdf, type PreviewHolder } from '../session.svelte'
	import InPlaceFields from './InPlaceFields.svelte'
	import PageCanvas from './PageCanvas.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		preview: PreviewHolder
		/** The page the PDF view shows. */
		currentPage?: number
		finish: (done: true | null) => void
	}

	let { app, input, preview, currentPage, finish }: Props = $props()

	const crop = new CropState(() => preview.doc, () => input.pages)
	// svelte-ignore state_referenced_locally
	if (currentPage) crop.goTo(currentPage)
	// svelte-ignore state_referenced_locally
	const inPlace = new InPlaceState(input)
	const run = new ToolRun()
	let size = $state({ width: 0, height: 0 })
	let start: { x: number; y: number } | null = null
	let message = $state('')

	$effect(() => {
		if (input.locked || !inPlace.due) return
		void run.run(`checking ${input.file.name}`, async () => {
			await inPlace.load()
			crop.cropped = await croppedPages(app, input.file)
		})
	})

	const scopes: { value: CropScope; label: string }[] = [
		{ value: 'this', label: 'This page' },
		{ value: 'all', label: 'All pages' },
		{ value: 'odd', label: 'Odd pages' },
		{ value: 'even', label: 'Even pages' }
	]

	/** Where the pointer is on the page, in preview pixels. */
	const at = (event: PointerEvent) => {
		const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
		return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
	}

	function down(event: PointerEvent) {
		;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
		start = at(event)
		crop.box = null
	}

	function move(event: PointerEvent) {
		if (start) crop.box = dragBox(start, at(event), size)
	}

	async function auto() {
		message = ''
		await run.run(`finding the content of ${input.file.name}`, async () => {
			run.progress = 'Looking for the content’s edges…'
			if (!(await crop.autoCrop())) message = 'No content found to crop to.'
		})
	}

	async function apply(target: PagesTarget) {
		const rect = crop.rect
		if (!rect) return
		const done = await run.run(`cropping ${input.file.name}`, () => cropAction(app, input, crop.pages, rect, target))
		if (done) finish(true)
	}

	async function removeCrop() {
		const done = await run.run(`removing the crop of ${input.file.name}`, () => removeCropAction(app, input))
		if (done) finish(true)
	}

	// The pages where the box hides text, looked for once a drawn or dragged box has stayed put a moment.
	$effect(() => {
		void crop.rect
		void crop.pages
		const timer = setTimeout(() => {
			crop.findHiddenText().catch((error: unknown) => console.error(`[Oxidian] PDF tools: looking for text the crop box hides in ${input.file.name} failed`, error))
		}, 200)
		return () => clearTimeout(timer)
	})

	const notes = $derived([...inPlace.notes, ...(message ? [message] : []), ...(crop.box && !crop.rect ? ['The box is too small to crop to.'] : []), ...(crop.rect ? hiddenTextNote(crop.hiding) : [])])
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{preview}
	{notes}
	actions={[
		...(inPlace.check?.kind === 'allowed' ? [{ label: 'Apply', cta: true, disabled: !inPlace.canApply || !crop.rect, onclick: () => void apply('apply') }] : []),
		{ label: 'Save as new PDF', cta: inPlace.check?.kind !== 'allowed', disabled: !crop.rect, onclick: () => void apply('new') },
		...(crop.cropped.length && inPlace.check?.kind === 'allowed' ? [{ label: 'Remove crop', warning: true, disabled: !inPlace.canApply, onclick: () => void removeCrop() }] : []),
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<div class="oxidian-pdf-tool-columns">
		<div class="oxidian-pdf-tool-fields">
			<SettingItem name="Apply to">
				<Dropdown label="Apply to" value={crop.scope} options={scopes} onchange={(value) => (crop.scope = value)} />
			</SettingItem>
			<SettingItem name="Page shown">
				<button aria-label="Previous page" disabled={crop.page <= 1} onclick={() => crop.goTo(crop.page - 1)}>‹</button>
				<span class="oxidian-pdf-tool-meta">{crop.page} of {input.pages}</span>
				<button aria-label="Next page" disabled={crop.page >= input.pages} onclick={() => crop.goTo(crop.page + 1)}>›</button>
			</SettingItem>
			<SettingItem name="Auto-crop" description="Fits the box to what the pages show, with a little margin.">
				<button disabled={run.busy} onclick={() => void auto()}>Fit to content</button>
			</SettingItem>
			{#if crop.rect}
				<p class="oxidian-pdf-tool-meta">
					Box: {Math.round(crop.rect[2] - crop.rect[0])} × {Math.round(crop.rect[3] - crop.rect[1])} pt
				</p>
			{/if}
			<InPlaceFields {inPlace} />
		</div>
		{#if preview.doc}
		<div class="oxidian-pdf-tool-preview">
			<div
				class="oxidian-pdf-tool-preview-page oxidian-pdf-crop"
				style:width="{size.width || 300}px"
				style:height="{size.height || 400}px"
				role="presentation"
				onpointerdown={down}
				onpointermove={move}
				onpointerup={() => (start = null)}
			>
				{#key crop.page}
					<PageCanvas
						doc={preview.doc}
						page={crop.page}
						path={input.file.path}
						width={300}
						height={400}
						onrendered={(rendered, scale) => {
							size = { width: parseFloat(rendered.canvas.style.width), height: parseFloat(rendered.canvas.style.height) }
							void crop.shown(scale)
						}}
					/>
				{/key}
				{#if crop.box}
					<div class="oxidian-pdf-crop-box" style:left="{crop.box.x}px" style:top="{crop.box.y}px" style:width="{crop.box.width}px" style:height="{crop.box.height}px"></div>
				{/if}
			</div>
			<p class="oxidian-pdf-tool-meta">Drag on the page to draw the box.</p>
		</div>
		{/if}
	</div>
</ToolFrame>
