<!--
	*Organise pages*: a grid of the pages to move (drag, or the arrows), delete, duplicate, rotate, and
	insert blank pages, pages from another PDF, or scanned pages. *Apply* rewrites the PDF (old version to
	the trash, annotations and links follow their pages); *Save as new PDF* is always offered.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import { describeChange } from '../organise-plan'
	import { organiseAction, type PagesTarget } from '../actions'
	import { InPlaceState } from '../in-place-state.svelte'
	import { OrganiseState } from '../organise-state.svelte'
	import { askPassword, pickPdf } from '../pick'
	import { openPreview } from '../pdfjs-pages'
	import { loadUnlocked, ToolRun, type InputPdf, type PreviewHolder } from '../session.svelte'
	import InPlaceFields from './InPlaceFields.svelte'
	import PageCanvas from './PageCanvas.svelte'
	import ToolFrame from './ToolFrame.svelte'

	interface Props {
		app: App
		input: InputPdf
		preview: PreviewHolder
		/** Makes scanned pages as a PDF (the scan screen), for *Add scanned page*. */
		scanPages?: () => Promise<Uint8Array | null>
		finish: (done: true | null) => void
	}

	let { app, input, preview, scanPages, finish }: Props = $props()

	const grid = new OrganiseState(() => input.pages)
	// svelte-ignore state_referenced_locally
	const inPlace = new InPlaceState(input)
	const run = new ToolRun()
	let dragging: number[] = []
	let dropAt = $state<number | null>(null)
	let extraNotes = $state<string[]>([])

	$effect(() => {
		if (!input.locked && inPlace.due) void run.run(`checking ${input.file.name}`, () => inPlace.load())
	})
	$effect(() => () => grid.close())

	const summary = $derived(describeChange(input.pages, grid.view.slots, grid.view.map))
	/** Where inserted pages go: after the last selected page, or at the end. */
	const insertAt = $derived(grid.selected.length ? Math.max(...grid.selected) + 1 : null)

	/** Inserts every page of a PDF given as bytes (picked, or scanned). */
	async function insertBytes(bytes: Uint8Array, name: string, password?: string) {
		const doc = (await openPreview(bytes, password)).doc
		// A protected PDF's pages keep a password only inside a file that keeps a non-empty open password.
		const dropPassword = password !== undefined && !input.passwords?.user
		if (dropPassword) extraNotes = [...extraNotes, `Pages from ${name} lose its protection in this PDF.`]
		const before = insertAt !== null && insertAt <= grid.count ? insertAt : null
		grid.insertFrom(before, { bytes, doc, name, pages: doc.numPages }, password, dropPassword)
	}

	async function insertFromPdf() {
		await run.run('adding pages from another PDF', async () => {
			const file = await pickPdf(app, 'Pick the PDF whose pages to add')
			if (!file) return
			// Its pages take this PDF's protection, never its own: its owner password alone is enough.
			const source = await loadUnlocked(app, file, (pdf) => askPassword(app, pdf.file.name, pdf.prompt), true)
			if (source) await insertBytes(source.bytes, file.name, source.password)
		})
	}

	async function insertScan() {
		if (!scanPages) return
		await run.run('adding scanned pages', async () => {
			const bytes = await scanPages()
			if (bytes) await insertBytes(bytes, 'the scan')
		})
	}

	async function save(target: PagesTarget) {
		const done = await run.run(`organising ${input.file.name}`, () => organiseAction(app, input, grid.steps, grid.count, target))
		if (done) finish(true)
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Delete' || event.key === 'Backspace') grid.remove()
		else if (event.key === 'ArrowLeft' && event.altKey) grid.nudge(-1)
		else if (event.key === 'ArrowRight' && event.altKey) grid.nudge(1)
		else if ((event.key === 'z' || event.key === 'Z') && (event.ctrlKey || event.metaKey)) grid.undo()
		else return
		event.preventDefault()
	}

	/** The drop place for a pointer over a page: before it, or after it when over its right half. */
	function dropPlace(event: DragEvent, position: number) {
		const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
		return event.clientX > bounds.left + bounds.width / 2 ? position + 1 : position
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{preview}
	notes={[...inPlace.notes, ...extraNotes]}
	actions={[
		...(inPlace.check?.kind === 'allowed' ? [{ label: 'Apply', cta: true, disabled: !inPlace.canApply || !grid.steps.length, onclick: () => void save('apply') }] : []),
		{ label: 'Save as new PDF', cta: inPlace.check?.kind !== 'allowed', disabled: !grid.steps.length, onclick: () => void save('new') },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<div class="oxidian-pdf-organise-bar" role="toolbar" aria-label="Pages">
		<button aria-label="Turn left" disabled={!grid.selected.length} onclick={() => grid.rotate(270)}>⟲</button>
		<button aria-label="Turn right" disabled={!grid.selected.length} onclick={() => grid.rotate(90)}>⟳</button>
		<button disabled={!grid.selected.length} onclick={() => grid.nudge(-1)}>Move earlier</button>
		<button disabled={!grid.selected.length} onclick={() => grid.nudge(1)}>Move later</button>
		<button disabled={!grid.selected.length} onclick={() => grid.duplicate()}>Duplicate</button>
		<button class="mod-warning" disabled={!grid.selected.length || grid.selected.length >= grid.count} onclick={() => grid.remove()}>Delete</button>
		<button onclick={() => grid.insertBlank(insertAt !== null && insertAt <= grid.count ? insertAt : null)}>Blank page</button>
		<button disabled={run.busy} onclick={() => void insertFromPdf()}>From a PDF…</button>
		{#if scanPages}
			<button disabled={run.busy} onclick={() => void insertScan()}>Scanned page…</button>
		{/if}
		<button disabled={!grid.steps.length} onclick={() => grid.undo()}>Undo</button>
		<span class="oxidian-pdf-tool-meta">{summary}</span>
	</div>
	<InPlaceFields {inPlace} />
	{#if preview.doc}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="oxidian-pdf-organise" role="listbox" aria-multiselectable="true" aria-label="Pages" tabindex="0" {onkeydown}>
			{#each grid.view.slots as slot, i (`${i}:${slot.kind}:${'index' in slot ? slot.index : ''}:${'step' in slot ? slot.step : ''}:${slot.turn ?? 0}`)}
				{@const position = i + 1}
				{@const source = slot.kind === 'inserted' ? grid.sources.get(slot.step) : undefined}
				<div
					class={['oxidian-pdf-organise-page', { 'is-selected': grid.selected.includes(position), 'is-drop-before': dropAt === position, 'is-drop-after': dropAt === position + 1 && position === grid.count }]}
					role="option"
					aria-selected={grid.selected.includes(position)}
					tabindex="-1"
					draggable="true"
					onclick={(event) => grid.pick(position, event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'only')}
					onkeydown={(event) => event.key === ' ' && (event.preventDefault(), grid.pick(position, 'toggle'))}
					ondragstart={() => (dragging = grid.selected.includes(position) ? grid.chosen : [position])}
					ondragover={(event) => (event.preventDefault(), (dropAt = dropPlace(event, position)))}
					ondragleave={() => (dropAt = null)}
					ondrop={(event) => {
						event.preventDefault()
						grid.move(dragging, dropPlace(event, position))
						dropAt = null
						dragging = []
					}}
				>
					{#if slot.kind === 'original'}
						<PageCanvas doc={preview.doc} page={slot.index + 1} width={110} height={150} turn={slot.turn} />
					{:else if slot.kind === 'inserted' && source}
						<PageCanvas doc={source.doc} page={slot.index + 1} width={110} height={150} turn={slot.turn ?? 0} />
					{:else}
						<div class="oxidian-pdf-organise-blank" style:width="110px" style:height="150px">Blank</div>
					{/if}
					<span class="oxidian-pdf-organise-number">{position}{slot.kind === 'original' && slot.index + 1 !== position ? ` (was ${slot.index + 1})` : slot.kind !== 'original' ? ' (new)' : ''}</span>
				</div>
			{/each}
		</div>
	{/if}
</ToolFrame>
