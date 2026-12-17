<!--
	A spreadsheet shown read-only in a note (`![[Budget]]`, an `oxidian-sheet` block): the same grid as the
	sheet view, so it looks exactly like the sheet, limited to an area of one tab and as tall as its rows up
	to `maxHeight`, past which it scrolls. Links in cells open; double-click or the pencil (the host's)
	starts editing in place. Draws only.
-->
<script lang="ts">
	import { untrack } from 'svelte'
	import Grid from './Grid.svelte'
	import { GridInput } from './grid-input'
	import { GridView } from './grid-view.svelte'
	import { systemClipboard } from './menus'
	import type { CellRange } from './address'
	import type { SheetSession } from './session.svelte'

	interface Props {
		session: SheetSession
		/** The cells to show (read as it changes). */
		area: () => CellRange | null
		/** The most it grows to, in px, before it scrolls (read as it changes: the sheet's headings shown or hidden). */
		maxHeight: () => number
	}

	let { session, area, maxHeight }: Props = $props()

	// (One grid for the component's life; the area is read anew as the spreadsheet changes.)
	const view = new GridView(untrack(() => session), { readonly: true, area: () => area() })
	const input = new GridInput(view, systemClipboard)
	let width = $state(0)

	/** Room for a scrollbar when the table is wider than the note. */
	const scrollbar = $derived(width > 0 && view.layout.width > width ? 14 : 0)
	const height = $derived(Math.min(maxHeight(), view.layout.height + 2 + scrollbar))
</script>

<!-- (A spreadsheet is a size container, so it has no width of its own to fit: it's given the grid's.) -->
<div class="oxidian-sheet oxidian-sheet-table" style:height={`${height}px`} style:width={`${view.layout.width + 2}px`} bind:clientWidth={width}>
	<Grid {view} {input} label={session.sheet.name} />
</div>
