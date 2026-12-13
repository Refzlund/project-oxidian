<!--
	The view sidebar's *Organise pages* tab, widened into a grid (design → Changing the original): the pages
	as the collected changes make them, the organise toolbar, and *Apply*, *Save as new PDF* and *Discard*.
	The Pages tab's page menu collects into the same grid (`organise-sidebar.svelte.ts`).
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import type { SidebarSource } from '../../view/sidebar/source'
	import type { PagesTarget } from '../actions'
	import type { SidebarOrganise, ViewLink } from '../organise-sidebar.svelte'
	import InPlaceFields from './InPlaceFields.svelte'
	import OrganiseBar from './OrganiseBar.svelte'
	import OrganiseGrid from './OrganiseGrid.svelte'
	import ToolFrame from './ToolFrame.svelte'
	import ViewThumb from './ViewThumb.svelte'
	import { scanPagesFor } from './open'

	interface Props {
		organise: SidebarOrganise
		source: SidebarSource
		/** The PDF the view shows now. */
		link: () => ViewLink | null
	}

	let { organise, source, link }: Props = $props()

	const session = $derived(organise.session)

	/** Reads the PDF the view shows, unless the session held is still its. */
	function load(): void {
		const now = link()
		if (!now) return
		organise.current(now).catch((error: unknown) => {
			// REPORT: the tab shows why (`organise.error`); the rest of the sidebar works.
			console.error('[Oxidian] PDF tools: the PDF couldn’t be read for organising', error)
		})
	}

	// When the view shows the PDF again (after *Apply*, a sync) or another PDF, the grid follows it. (The
	// thumbnails' version moves whenever the view lays out the pages of a PDF it opens, even one as long.)
	$effect(() => {
		void source.pageCount
		void source.thumbnailVersion(1)
		untrack(load)
	})
	$effect(() => session?.checkOnce())

	/**
	 * Writes the collected changes, then starts again from the PDF as it is now. Never into a PDF the view no
	 * longer shows: the grid follows the view's PDF instead.
	 */
	async function save(target: PagesTarget): Promise<void> {
		if (!session) return
		if (link()?.file.path !== session.input.file.path) return load()
		if (!(await session.save(target))) return
		organise.discard()
		load()
	}

	/** Lets the collected changes go, and shows the PDF as it is. */
	function discard(): void {
		organise.discard()
		load()
	}

	/** The scan screen, for *Scanned page*. */
	const scanPages = () => {
		const now = link()
		return now ? scanPagesFor(organise.app, now.phone)() : Promise.resolve(null)
	}
</script>

<div class="oxidian-pdf-organise-panel">
	{#if organise.error}
		<p class="oxidian-pdf-tool-error" role="alert">{organise.error}</p>
	{:else if !session}
		<p class="oxidian-pdf-tool-progress">Reading the PDF…</p>
	{:else}
		{#key session}
			<ToolFrame
				inputs={[session.input]}
				run={session.run}
				notes={[...session.inPlace.notes, ...session.extraNotes]}
				actions={[
					...(session.applyOffered ? [{ label: 'Apply', cta: true, disabled: !session.inPlace.canApply || !session.grid.steps.length, onclick: () => void save('apply') }] : []),
					{ label: 'Save as new PDF', cta: !session.applyOffered, disabled: !session.grid.steps.length, onclick: () => void save('new') },
					{ label: 'Discard', disabled: !session.grid.steps.length, onclick: discard }
				]}
			>
				<OrganiseBar {session} {scanPages} />
				<InPlaceFields inPlace={session.inPlace} />
				<OrganiseGrid grid={session.grid}>
					{#snippet original(page, turn)}
						<ViewThumb {source} {page} {turn} width={110} />
					{/snippet}
				</OrganiseGrid>
			</ToolFrame>
		{/key}
	{/if}
</div>
