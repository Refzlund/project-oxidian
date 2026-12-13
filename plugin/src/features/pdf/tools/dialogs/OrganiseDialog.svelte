<!--
	*Organise pages* as a dialog (from the tools page and commands; the view organises in its sidebar): a
	grid of the pages to move (drag, or the arrows), delete, duplicate, rotate, and insert blank pages, pages
	from another PDF, or scanned pages. *Apply* rewrites the PDF (old version to the trash, annotations and
	links follow their pages); *Save as new PDF* is always offered.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import type { PagesTarget } from '../actions'
	import { OrganiseSession } from '../organise-session.svelte'
	import type { InputPdf, PreviewHolder } from '../session.svelte'
	import InPlaceFields from './InPlaceFields.svelte'
	import OrganiseBar from './OrganiseBar.svelte'
	import OrganiseGrid from './OrganiseGrid.svelte'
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

	// svelte-ignore state_referenced_locally
	const session = new OrganiseSession(app, input)
	const { grid, inPlace, run } = session

	$effect(() => session.checkOnce())
	$effect(() => () => session.close())

	async function save(target: PagesTarget) {
		if (await session.save(target)) finish(true)
	}
</script>

<ToolFrame
	inputs={[input]}
	{run}
	{preview}
	notes={[...inPlace.notes, ...session.extraNotes]}
	actions={[
		...(session.applyOffered ? [{ label: 'Apply', cta: true, disabled: !inPlace.canApply || !grid.steps.length, onclick: () => void save('apply') }] : []),
		{ label: 'Save as new PDF', cta: !session.applyOffered, disabled: !grid.steps.length, onclick: () => void save('new') },
		{ label: 'Cancel', onclick: () => finish(null) }
	]}
>
	<OrganiseBar {session} {scanPages} />
	<InPlaceFields {inPlace} />
	{#if preview.doc}
		<OrganiseGrid {grid}>
			{#snippet original(page, turn)}
				<PageCanvas doc={preview.doc!} {page} path={input.file.path} width={110} height={150} {turn} />
			{/snippet}
		</OrganiseGrid>
	{/if}
</ToolFrame>
