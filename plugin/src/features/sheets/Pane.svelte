<!--
	One of the grid's four panes (see `grid-view.svelte.ts`): its gridlines, rows and cells, headers,
	outlines, other people's places and the filter's buttons, all placed by the grid's view. Draws only.
-->
<script lang="ts">
	import type { GridView, PaneName } from './grid-view.svelte'
	import { cellText, icon } from './attachments'
	import { columnName } from './address'
	import { emphasisLayers, wrapInEmphasis } from './emphasis'
	import type { EmphasisMark } from './engine/input'
	import type { Snippet } from 'svelte'
	import { fillUiFor } from './fill-ui.svelte'
	import { openFillMenu } from './fill-menu'
	import type { JobRef } from '../math/jobs'
	import { tryAgainButton } from '../variables/render'
	import PeerPlaces from './PeerPlaces.svelte'

	let { view, pane }: { view: GridView; pane: PaneName } = $props()

	const layout = $derived(view.layout)
	const rows = $derived(view.rowsIn(pane))
	const lines = $derived(view.gridlines(pane))
	const span = $derived(view.rowSpan(pane))
	const columnHeaders = $derived(pane === 'top' || pane === 'corner' ? view.columnHeaders(pane) : [])
	const rowHeaders = $derived(pane === 'left' || pane === 'corner' ? view.rowHeaders(pane) : [])
	const showsColumns = $derived(pane === 'top' || pane === 'corner')
	const showsRows = $derived(pane === 'left' || pane === 'corner')
	const width = $derived(pane === 'main' || pane === 'top' ? layout.width : layout.headerWidth + layout.frozenWidth)
	const height = $derived(pane === 'main' || pane === 'left' ? layout.height : layout.headerHeight + layout.frozenHeight)
	const editing = $derived(!!view.session.editing)
	const handle = $derived(view.fillHandle)
	const range = $derived(view.session.range)
	const touchHandles = $derived(view.touch && !editing ? view.rectOf(range) : null)
	const filterButtons = $derived(view.filterButtons(pane))
	// (Drawn over the scrolling cells only: the fill options button and Flash Fill's preview.)
	const fillUi = $derived(pane === 'main' && !view.readonly ? fillUiFor(view.session) : null)
	const drag = $derived(fillUi?.shownDrag ?? null)
	const dragRect = $derived(drag ? view.rectOf(drag.to) : null)
	const preview = $derived(fillUi?.preview ?? null)
	// (Only the rows on screen: a long column's preview is thousands of cells.)
	const previewCells = $derived.by(() => {
		if (!preview) return []
		const onScreen = new Set(rows.map((shown) => shown.row))
		const cell = (row: number) => ({ start: { row, col: preview.col }, end: { row, col: preview.col } })
		return preview.writes.filter((write) => onScreen.has(write.row)).map((write) => ({ ...write, rect: view.rectOf(cell(write.row)) }))
	})
</script>

<!--
	`content` inside the elements a note renders its emphasis as, outermost first. Real elements rather
	than cell CSS: themes style `strong`/`em`/`mark` (Things colours bold and italic pink), and cells
	should look like the note's text.
-->
<!-- An answer that gave up: the note's own Try again button (`tryAgainButton`), which the grid never takes a press on. -->
{#snippet tryAgain(job: JobRef)}
	{#if job.state === 'gave-up'}{' '}<span {@attach (slot) => slot.replaceChildren(tryAgainButton(job))}></span>{/if}
{/snippet}

<!-- An answer after its ` =`, in the colour and weight of a note's answer; muted while it is worked out. -->
{#snippet answerAfter(answer: string, pending: JobRef | null)}
	{' '}{#if pending}<span class="oxidian-sheet-pending">{answer}{@render tryAgain(pending)}</span
		>{:else}<span class="oxidian-sheet-answer" style="color: var(--oxidian-answer-color, var(--color-orange)); font-weight: 600; font-variant-numeric: tabular-nums"
			>{answer}</span
		>{/if}
{/snippet}

{#snippet emphasized(marks: readonly EmphasisMark[], at: number, content: Snippet)}
	{#if at >= marks.length}{@render content()}{:else if marks[at] === 'highlight'}<mark>{@render emphasized(marks, at + 1, content)}</mark
		>{:else if marks[at] === 'strike'}<del>{@render emphasized(marks, at + 1, content)}</del
		>{:else if marks[at] === 'italic'}<em>{@render emphasized(marks, at + 1, content)}</em
		>{:else}<strong>{@render emphasized(marks, at + 1, content)}</strong>{/if}
{/snippet}

<div
	class={['oxidian-sheet-pane', `is-${pane}`, { 'has-frozen-rows': showsColumns && layout.frozenRows > 0, 'has-frozen-cols': showsRows && layout.frozenCols > 0 }]}
	style:width={`${width}px`}
	style:height={`${height}px`}
	role="presentation"
>
	{#each lines as x (x)}
		<div class="oxidian-sheet-vline" style:left={`${x}px`} style:top={`${span.top}px`} style:height={`${span.height}px`}></div>
	{/each}

	{#each rows as row (row.row)}
		<!-- (A row's bottom edge is its gridline: kept in its place, only not drawn, while the sheet hides its gridlines.) -->
		<div
			class="oxidian-sheet-row"
			role="row"
			aria-rowindex={row.row + 2}
			style:top={`${row.top}px`}
			style:height={`${row.height}px`}
			style:width={`${width}px`}
			style:border-bottom-color={layout.gridlines ? undefined : 'transparent'}
		>
			{#each row.cells as cell (cell.key)}
				<div
					id={cell.id}
					class={[
						'oxidian-sheet-cell',
						`is-${cell.align}`,
						`is-v${cell.valign}`,
						{ 'is-wrapped': cell.wrap, 'is-number': cell.numeric, 'is-error': !!cell.error, 'is-opaque': cell.opaque, 'has-color': cell.colored, 'is-pending': !!cell.pending }
					]}
					role="gridcell"
					aria-colindex={cell.col + 2}
					aria-selected={cell.selected}
					aria-label={cell.error ?? cell.steps ?? undefined}
					data-tooltip-position={cell.error || cell.steps ? 'top' : undefined}
					style={cell.css}
					style:left={`${cell.left}px`}
					style:width={`${cell.width - 1}px`}
					style:height={`${cell.height - 1}px`}
				>
					{#if cell.pending && cell.answer === null}
						<!-- An answer still being worked out: "working…" or "gave up", muted, as in a note. -->
						<span class="oxidian-sheet-text oxidian-sheet-pending">{cell.text}{@render tryAgain(cell.pending)}</span>
					{:else if cell.markdown && cell.answer !== null}
						<!-- Maths asking for its answer (`$1+1=$`): drawn typeset, the answer after it, as a note shows it. -->
						{#snippet answer()}{@render answerAfter(cell.answer ?? '', cell.pending)}{/snippet}
						<span class="oxidian-sheet-text"
							><span class="oxidian-sheet-md" {@attach cellText(view.markdown, wrapInEmphasis(cell.text, cell.emphasis))}></span>{@render emphasized(
								emphasisLayers(cell.emphasis),
								0,
								answer
							)}</span
						>
					{:else if cell.markdown}
						<!-- (The emphasis goes back round the text, so Obsidian renders it as it would in a note.) -->
						<span class={['oxidian-sheet-text', 'oxidian-sheet-md']} {@attach cellText(view.markdown, wrapInEmphasis(cell.typeset ?? cell.text, cell.emphasis), cell.text)}></span>
					{:else}
						<!-- A named cell's or a calculation's answer after its ` =`. -->
						{#snippet written()}{cell.text}{#if cell.answer !== null}{@render answerAfter(cell.answer, cell.pending)}{/if}{/snippet}
						<span class="oxidian-sheet-text">{@render emphasized(emphasisLayers(cell.emphasis), 0, written)}</span>
					{/if}
					{#if cell.source}
						<!-- A quote cell's source (`pdf-parts.ts`): small in the corner, named on hover, opened by a click (`GridInput.onClick`). -->
						<a class="internal-link oxidian-sheet-quote-source" data-href={cell.source.href} href={cell.source.href} aria-label={cell.source.label} data-tooltip-position="top">{cell.source.label}</a>
					{/if}
					{#if cell.inconsistent}
						<!-- Excel's green corner mark for a formula breaking its neighbours' pattern; the reason shows on hover. -->
						<span
							class="oxidian-sheet-inconsistent"
							aria-label={cell.inconsistent}
							data-tooltip-position="top"
							style="position: absolute; top: 0; width: 0; height: 0; border-top: 7px solid var(--color-green); border-right: 7px solid transparent"
							style:left={`${cell.overflowLeft}px`}
						></span>
					{/if}
				</div>
			{/each}
		</div>
	{/each}

	{#if showsColumns}
		<div class="oxidian-sheet-header-row" role="row" aria-rowindex={1} style:width={`${width}px`}>
			{#each columnHeaders as header (header.index)}
				<div
					class={['oxidian-sheet-col-header', { 'is-selected': header.selected, 'is-whole': header.whole }]}
					role="columnheader"
					aria-colindex={header.index + 2}
					style:left={`${header.start}px`}
					style:width={`${header.size}px`}
				>
					{header.label}
				</div>
			{/each}
		</div>
	{/if}

	{#if showsRows}
		{#each rowHeaders as header (header.index)}
			<div class="oxidian-sheet-header-line" role="row" aria-rowindex={header.index + 2} style:top={`${header.start}px`} style:height={`${header.size}px`}>
				<div class={['oxidian-sheet-row-header', { 'is-selected': header.selected, 'is-whole': header.whole }]} role="rowheader" aria-colindex={1}>{header.label}</div>
			</div>
		{/each}
	{/if}

	{#if pane === 'corner' && layout.headings}
		<div class="oxidian-sheet-corner-button" aria-hidden="true"></div>
	{/if}

	{#each view.outlines as outline (outline.key)}
		<div
			class={['oxidian-sheet-outline', `is-${outline.kind}`]}
			style:--oxidian-sheet-ref-color={outline.color ? `var(--color-${outline.color})` : undefined}
			style:left={`${outline.rect.x}px`}
			style:top={`${outline.rect.y}px`}
			style:width={`${outline.rect.width}px`}
			style:height={`${outline.rect.height}px`}
		></div>
	{/each}

	<!-- Other people in the live note: where they are on this tab (`peers.svelte.ts`). -->
	<PeerPlaces marks={view.peerMarks} />

	{#each filterButtons as button (button.col)}
		<!-- (Reached from the cell menu by keyboard: "Filter column …".) -->
		{#key button.active}
			<button
				type="button"
				class={['oxidian-sheet-filter-button', { 'is-active': button.active }]}
				tabindex="-1"
				data-filter-col={button.col}
				aria-label={`Filter column ${columnName(button.col)}`}
				style:left={`${button.x}px`}
				style:top={`${button.y}px`}
				{@attach icon(button.active ? 'lucide-filter' : 'lucide-list-filter')}
			></button>
		{/key}
	{/each}

	{#each previewCells as cell (cell.row)}
		<!-- Flash Fill's suggestion, faint until Enter or Tab accepts it. -->
		<div
			class="oxidian-sheet-flash-preview"
			aria-hidden="true"
			style:left={`${cell.rect.x}px`}
			style:top={`${cell.rect.y}px`}
			style:width={`${cell.rect.width - 1}px`}
			style:height={`${cell.rect.height - 1}px`}
		>
			{cell.value}
		</div>
	{/each}
	{#if preview}
		<div class="oxidian-sheet-sr-only" role="status">Flash Fill suggests {preview.writes.length} cells: Enter or Tab fills them.</div>
	{/if}

	{#if drag && dragRect && fillUi}
		<button
			type="button"
			class="oxidian-sheet-fill-options clickable-icon"
			aria-label="Fill options"
			aria-haspopup="menu"
			data-fill-options
			style:left={`${dragRect.x + dragRect.width + 2}px`}
			style:top={`${dragRect.y + dragRect.height + 2}px`}
			onpointerdown={(e) => e.stopPropagation()}
			onmousedown={(e) => e.preventDefault()}
			onclick={(e) => {
				e.stopPropagation()
				openFillMenu(view.session, fillUi, e)
			}}
			{@attach icon('lucide-clipboard-list')}
		></button>
	{/if}

	{#if handle && !view.touch}
		<div class="oxidian-sheet-fill-handle" data-fill-handle style:left={`${handle.x}px`} style:top={`${handle.y}px`}></div>
	{/if}
	{#if touchHandles}
		<div class="oxidian-sheet-touch-handle" data-handle="start" style:left={`${touchHandles.x}px`} style:top={`${touchHandles.y}px`}></div>
		<div class="oxidian-sheet-touch-handle" data-handle="end" style:left={`${touchHandles.x + touchHandles.width}px`} style:top={`${touchHandles.y + touchHandles.height}px`}></div>
	{/if}
</div>
