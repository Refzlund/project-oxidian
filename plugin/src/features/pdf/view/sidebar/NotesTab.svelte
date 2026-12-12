<!--
	The Notes tab (design → The sidebar, item 4): every highlight, quote, drawing, bookmark, cover and comment
	in reading order, then the PDF's own annotations under *From the PDF*. Filter by colour and kind; click
	goes there; *Copy all as Markdown* copies what is listed. Comments come from a registered provider
	(the shared comments system), not from here.
-->
<script lang="ts">
	import { Notice, setIcon } from 'obsidian'
	import { strokeCss } from '../../../../shared/colors'
	import { notesMarkdown } from './markdown'
	import { anyNote, groupNotes, kindNames, noteFacets, toggleFilter } from './notes'
	import type { SidebarState } from './sidebar-state.svelte'
	import type { NoteKind, SidebarNote, SidebarSource } from './source'

	let {
		source,
		sidebar,
		went
	}: {
		source: SidebarSource
		sidebar: SidebarState
		/** Called after a jump to a note. */
		went: () => void
	} = $props()

	const uid = $props.id()
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	/** Each kind's icon. */
	const kindIcons: Record<NoteKind, string> = {
		highlight: 'lucide-highlighter',
		quote: 'lucide-quote',
		drawing: 'lucide-pen-tool',
		bookmark: 'lucide-bookmark',
		cover: 'lucide-eraser',
		comment: 'lucide-message-square'
	}

	const lists = $derived([source.notes, ...source.registry.notesProviders.map((provider) => provider.notes)])
	const facets = $derived(noteFacets(lists))
	const groups = $derived(groupNotes(lists, sidebar.notesFilter))
	const filtering = $derived(sidebar.notesFilter.colors.size > 0 || sidebar.notesFilter.kinds.size > 0)
	const total = $derived(groups.ours.length + groups.pdf.length)

	const label = (page: number) => source.pageLabel?.(page) ?? String(page)
	/** A colour key as people say it: `yellow` → `Yellow`; hex codes as they are. */
	const colorName = (key: string) => (key.startsWith('#') ? key : key[0].toUpperCase() + key.slice(1))

	function go(note: SidebarNote): void {
		source.goToNote(note)
		went()
	}

	function copy(): void {
		const markdown = notesMarkdown(groups, { linkpath: source.linkpath, sourceLabel: (page) => source.sourceLabel(page) })
		navigator.clipboard.writeText(markdown).then(
			() => new Notice(`Copied ${total} ${total === 1 ? 'note' : 'notes'} as Markdown.`),
			(error: unknown) => {
				// REPORT: a button click is a boundary.
				console.error('[Oxidian] PDF sidebar: could not copy the notes', error)
				new Notice('Oxidian: the notes could not be copied. See the console for details.')
			}
		)
	}
</script>

{#snippet list(notes: SidebarNote[], labelledBy: string)}
	<ul class="oxidian-pdf-sidebar-list" aria-labelledby={labelledBy}>
		{#each notes as note (note.id)}
			<li class="oxidian-pdf-sidebar-note" style:--oxidian-pdf-note-color={note.color ? strokeCss(note.color) : undefined}>
				<button type="button" class="oxidian-pdf-sidebar-row" onclick={() => go(note)}>
					<span class="oxidian-pdf-sidebar-row-icon" aria-hidden="true" {@attach icon(kindIcons[note.kind])}></span>
					<span class="oxidian-pdf-sidebar-note-body">
						<span class="oxidian-drawing-sr-only">{kindNames[note.kind].one}: </span>
						<span class="oxidian-pdf-sidebar-note-text">{note.text.trim() || kindNames[note.kind].one}</span>
						<span class="oxidian-pdf-sidebar-muted">
							<span class="oxidian-drawing-sr-only">, page </span>{label(note.page)}{#if note.author}<span aria-hidden="true"> · </span><span class="oxidian-drawing-sr-only">, by </span>{note.author}{/if}
						</span>
					</span>
				</button>
			</li>
		{/each}
	</ul>
{/snippet}

<div class="oxidian-pdf-sidebar-header">
	<span id={`${uid}-ours`} class="oxidian-pdf-sidebar-heading">Notes</span>
	<button type="button" class="clickable-icon" aria-label="Copy all as Markdown" disabled={!total} onclick={copy} {@attach icon('lucide-copy')}></button>
</div>

{#if facets.colors.length > 1 || facets.kinds.length > 1}
	<div class="oxidian-pdf-sidebar-filters" role="group" aria-labelledby={`${uid}-filter`}>
		<span id={`${uid}-filter`} class="oxidian-drawing-sr-only">Show only</span>
		{#each facets.colors as color (color)}
			<button
				type="button"
				class={['oxidian-pdf-sidebar-swatch', { 'is-active': sidebar.notesFilter.colors.has(color) }]}
				style:--oxidian-pdf-note-color={strokeCss(color)}
				aria-label={colorName(color)}
				aria-pressed={sidebar.notesFilter.colors.has(color)}
				onclick={() => (sidebar.notesFilter = toggleFilter(sidebar.notesFilter, 'colors', color))}
			></button>
		{/each}
		{#each facets.kinds as kind (kind)}
			<button
				type="button"
				class={['clickable-icon', { 'is-active': sidebar.notesFilter.kinds.has(kind) }]}
				aria-label={kindNames[kind].many}
				aria-pressed={sidebar.notesFilter.kinds.has(kind)}
				onclick={() => (sidebar.notesFilter = toggleFilter(sidebar.notesFilter, 'kinds', kind))}
				{@attach icon(kindIcons[kind])}
			></button>
		{/each}
	</div>
{/if}

<div class="oxidian-pdf-sidebar-scroll">
	{#if total}
		{#if groups.ours.length}{@render list(groups.ours, `${uid}-ours`)}{/if}
		{#if groups.pdf.length}
			<h3 id={`${uid}-pdf`} class="oxidian-pdf-sidebar-subheading">From the PDF</h3>
			{@render list(groups.pdf, `${uid}-pdf`)}
		{/if}
	{:else if filtering}
		<!-- (The filter's buttons may be gone with the notes they matched, so it can be cleared here.) -->
		<p class="oxidian-pdf-sidebar-empty">
			No notes match the filter. <button type="button" class="mod-muted" onclick={() => (sidebar.notesFilter = anyNote)}>Show all</button>
		</p>
	{:else}
		<p class="oxidian-pdf-sidebar-empty">No notes yet. Highlights, quotes, drawings, comments and bookmarks show here.</p>
	{/if}
</div>
