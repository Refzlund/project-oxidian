<!--
	*Scan to PDF* on desktop (and *Add scanned page* everywhere): photos picked or taken with the camera,
	each with its four corners dragged onto the page, a filter, a turn, and an order. *Done* straightens
	them and makes the PDF, made searchable (OCR) when asked and offered.
-->
<script lang="ts">
	import { scanFilters, type ScanFilter } from '../../convert/perspective'
	import Dropdown from '../../../../ui/Dropdown.svelte'
	import Toggle from '../../../../ui/Toggle.svelte'
	import { ocrAvailable } from '../../ocr/assets'
	import { pickSystemFiles } from '../pick'
	import { ScanState, type ScanSave } from '../scan-state.svelte'
	import { ToolRun } from '../session.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		/** What *Done* is called: `Make PDF`, or `Add pages` when adding to a PDF. */
		doneLabel: string
		/** Whether to offer the phone camera through the file picker (phones have no webcam view). */
		phone: boolean
		/** Gets the made PDF; the dialog closes once it resolves. */
		finish: (bytes: Uint8Array | null) => void
		/** Saves the PDF (or hands it to Organise); its errors show in the dialog. */
		save: ScanSave
		/** Photos to start with (dropped onto the tools page's card). */
		photos?: File[]
		/** Offer *Make searchable* (shown only once text recognition is available). */
		offerOcr?: boolean
	}

	let { doneLabel, phone, finish, save, photos = [], offerOcr = false }: Props = $props()

	// svelte-ignore state_referenced_locally
	const canRecognise = offerOcr && ocrAvailable()
	let searchable = $state(true)

	const scan = new ScanState()
	const run = new ToolRun()
	let skipped = $state<string[]>([])
	// svelte-ignore state_referenced_locally
	if (photos.length) void run.run('reading photos', async () => void (skipped = await scan.addFiles(photos)))
	let video = $state<HTMLVideoElement | null>(null)
	let dragging: number | null = null

	const filterNames: Record<ScanFilter, string> = { original: 'Original', grey: 'Grey', bw: 'Black and white', enhance: 'Enhance' }
	const filters = scanFilters.map((value) => ({ value, label: filterNames[value] }))

	$effect(() => {
		if (video && scan.camera) {
			video.srcObject = scan.camera
			void video.play()
		}
	})
	$effect(() => () => scan.stopCamera())

	/** Draws the current photo into the editor's canvas. */
	function picture(node: HTMLDivElement, canvas: HTMLCanvasElement) {
		node.replaceChildren(canvas)
		return { update: (next: HTMLCanvasElement) => node.replaceChildren(next) }
	}

	async function addPhotos(capture?: 'environment') {
		const files = await pickSystemFiles('image/*', !capture, capture)
		await run.run('reading photos', async () => {
			run.progress = 'Reading photos…'
			skipped = await scan.addFiles(files)
		})
	}

	async function camera() {
		if (scan.camera) return scan.stopCamera()
		await run.run('starting the camera', () => scan.startCamera())
	}

	/** A pointer's place on the editor, in editor pixels. */
	const at = (event: PointerEvent) => {
		const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
		return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
	}

	async function done() {
		await run.run('making the scan PDF', async () => {
			const bytes = await scan.build((page, of) => (run.progress = `Straightening page ${page} of ${of}…`))
			await save(bytes, canRecognise && searchable ? { progress: (text) => (run.progress = text) } : undefined)
			finish(bytes)
		})
	}
</script>

<ToolFrame
	inputs={[]}
	{run}
	notes={skipped.length ? [`${skipped.join(', ')} couldn’t be read as ${skipped.length === 1 ? 'a picture' : 'pictures'} and ${skipped.length === 1 ? 'was' : 'were'} skipped.`] : []}
	actions={[
		{ label: doneLabel, cta: true, disabled: !scan.photos.length, onclick: () => void done() },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<div class="oxidian-pdf-scan-bar">
		<button disabled={run.busy} onclick={() => void addPhotos()}>Add photos…</button>
		{#if phone}
			<button disabled={run.busy} onclick={() => void addPhotos('environment')}>Take a photo</button>
		{:else}
			<button disabled={run.busy} onclick={() => void camera()}>{scan.camera ? 'Turn camera off' : 'Use camera'}</button>
		{/if}
		{#if canRecognise}
			<span class="oxidian-pdf-scan-ocr">Make searchable <Toggle label="Make searchable" checked={searchable} onchange={(value) => (searchable = value)} /></span>
		{/if}
	</div>

	{#if scan.camera}
		<div class="oxidian-pdf-scan-camera">
			<!-- svelte-ignore a11y_media_has_caption -->
			<video bind:this={video} playsinline muted></video>
			<button class="mod-cta" onclick={() => video && scan.takePhoto(video)}>Take photo</button>
		</div>
	{/if}

	{#if scan.photo}
		{@const photo = scan.photo}
		<div class="oxidian-pdf-scan">
			<ol class="oxidian-pdf-scan-list">
				{#each scan.photos as item, i (item)}
					<li class={{ 'is-selected': i === scan.current }}>
						<button class="oxidian-pdf-scan-thumb" aria-label="Page {i + 1}" onclick={() => (scan.current = i)}>{i + 1}</button>
						<button aria-label="Move earlier" disabled={i === 0} onclick={() => scan.move(i, -1)}>↑</button>
						<button aria-label="Move later" disabled={i === scan.photos.length - 1} onclick={() => scan.move(i, 1)}>↓</button>
						<button aria-label="Remove page {i + 1}" onclick={() => scan.remove(i)}>✕</button>
					</li>
				{/each}
			</ol>
			<div class="oxidian-pdf-scan-editor" style:width="{photo.picture.width}px" style:height="{photo.picture.height}px">
				<div use:picture={photo.picture}></div>
				<svg
					width={photo.picture.width}
					height={photo.picture.height}
					role="presentation"
					onpointermove={(event) => dragging !== null && photo.moveCorner(dragging, at(event))}
					onpointerup={() => (dragging = null)}
				>
					<polygon points={photo.corners.map((c) => `${c.x * photo.scale},${c.y * photo.scale}`).join(' ')} />
					{#each photo.corners as corner, i (i)}
						<circle
							cx={corner.x * photo.scale}
							cy={corner.y * photo.scale}
							r="9"
							role="presentation"
							onpointerdown={(event) => {
								;(event.currentTarget as Element).closest('svg')?.setPointerCapture(event.pointerId)
								dragging = i
							}}
						/>
					{/each}
				</svg>
			</div>
			<div class="oxidian-pdf-scan-options">
				<Dropdown label="Filter" value={photo.filter} options={filters} onchange={(value) => (photo.filter = value)} />
				<button onclick={() => photo.turnRight()}>Turn ({photo.turn}°)</button>
				<button onclick={() => photo.wholePhoto()}>Whole photo</button>
			</div>
		</div>
		<p class="oxidian-pdf-tool-meta">Drag the four corners onto the page’s corners; it is straightened when the PDF is made.</p>
	{:else if !scan.camera}
		<p class="oxidian-pdf-tool-meta">Add photos of the pages, or take them with the camera.</p>
	{/if}
</ToolFrame>
