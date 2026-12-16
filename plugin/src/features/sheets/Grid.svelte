<!--
	The grid: one scroll area holding the four panes (`grid-view.svelte.ts`), the charts floating over
	them and the comment pins, the editor over the cell being typed in, and the wiring of pointer, key and clipboard events to
	`grid-input.ts`. Draws only.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import CellEditor from './CellEditor.svelte'
	import ChartLayer from './ChartLayer.svelte'
	import Pane from './Pane.svelte'
	import type { GridInput } from './grid-input'
	import type { GridView } from './grid-view.svelte'
	import { TextMeasure } from './text-measure'
	import { longPressMenu } from '../../shared/long-press'
	import { uniqueId } from './attachments'

	let { view, input, label }: { view: GridView; input: GridInput; label: string } = $props()

	const session = $derived(view.session)
	const layout = $derived(view.layout)
	const labelId = uniqueId('grid')
	let grid: HTMLElement | undefined = $state()
	let scroller: HTMLElement | undefined = $state()
	let probe: HTMLElement | undefined = $state()

	onMount(() => {
		if (!scroller || !probe) return
		view.scroller = scroller
		// Measured once the grid is in the page with its font (a hover preview builds it detached first).
		let measured = false
		const measureFont = () => {
			const style = getComputedStyle(probe!)
			if (!style.fontSize) return
			measured = true
			const lineHeight = probe!.firstElementChild?.getBoundingClientRect().height || parseFloat(style.fontSize) * 1.3
			view.metrics = new TextMeasure(scroller!.ownerDocument, `${style.fontSize} ${style.fontFamily}`, lineHeight)
		}
		measureFont()
		const observer = new ResizeObserver(() => {
			if (!measured) measureFont()
			view.viewport = { width: scroller!.clientWidth, height: scroller!.clientHeight }
		})
		observer.observe(scroller)
		view.viewport = { width: scroller.clientWidth, height: scroller.clientHeight }
		return () => {
			observer.disconnect()
			view.scroller = null
		}
	})

	// Comments on the cells (the sheet view's): anchored to this grid's rows and columns while it is drawn.
	$effect(() => session.host.comments?.connect(view))

	// This device's last scroll position, once the grid has its size.
	$effect(() => {
		const target = session.pendingScroll
		const el = scroller
		if (!target || !el || !view.viewport.height) return
		untrack(() => {
			el.scrollTo({ top: target.top, left: target.left })
			view.scroll = { top: el.scrollTop, left: el.scrollLeft }
			session.pendingScroll = null
		})
	})

	// A cell a link pointed at, and a chart: in view once the grid has its size.
	$effect(() => {
		const target = session.pendingReveal
		const chart = session.pendingChart
		if ((!target && !chart) || !scroller || !view.viewport.height) return
		untrack(() => {
			if (target) view.reveal(target)
			if (chart) view.charts.selected = chart
			session.pendingReveal = null
			session.pendingChart = null
		})
	})

	// When typing ends, the keys go back to the grid: from the cell's editor (gone now) or the formula bar
	// (which stays, showing the cell). Not when the focus went somewhere else on purpose.
	let wasEditing = false
	$effect(() => {
		const editing = !!session.editing
		if (wasEditing && !editing) {
			untrack(() => {
				const active = grid?.ownerDocument.activeElement
				const inFormulaBar = !!active?.closest('.oxidian-sheet-formula-field') && !!grid?.closest('.oxidian-sheet')?.contains(active)
				if (!active || active === grid?.ownerDocument.body || grid?.contains(active) || inFormulaBar) grid?.focus({ preventScroll: true })
			})
		}
		wasEditing = editing
	})

	function onscroll() {
		if (scroller) view.scroll = { top: scroller.scrollTop, left: scroller.scrollLeft }
	}
</script>

<div
	bind:this={grid}
	class={['oxidian-sheet-grid', { 'is-commenting': session.commentTool }]}
	role="grid"
	tabindex="0"
	aria-labelledby={labelId}
	aria-rowcount={layout.rows.count + 1}
	aria-colcount={layout.cols.count + 1}
	aria-multiselectable="true"
	aria-activedescendant={session.editing ? undefined : view.activeId}
	onkeydown={(e) => input.onKeyDown(e)}
	oncopy={(e) => input.onCopy(e)}
	oncut={(e) => input.onCopy(e, true)}
	onpaste={(e) => input.onPaste(e)}
>
	<!-- svelte-ignore a11y_no_static_element_interactions (the grid above takes the keys; this is its scroll area) -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_mouse_events_have_key_events -->
	<div
		bind:this={scroller}
		class={['oxidian-sheet-scroller', { 'is-touch': view.touch }]}
		tabindex="-1"
		{onscroll}
		onmousedown={(e) => input.onMouseDown(e)}
		onpointerdown={(e) => input.onPointerDown(e)}
		onpointermove={(e) => input.onPointerMove(e)}
		onpointerup={(e) => input.onPointerUp(e)}
		onpointercancel={(e) => input.onPointerCancel(e)}
		ondblclick={(e) => input.onDoubleClick(e)}
		oncontextmenu={(e) => input.onContextMenu(e)}
		onclick={(e) => input.onClick(e)}
		onauxclick={(e) => input.onAuxClick(e)}
		onmouseover={(e) => input.onMouseOver(e)}
		{@attach longPressMenu()}
	>
		<div class="oxidian-sheet-sizer" style:width={`${layout.width}px`} style:height={`${layout.height}px`}>
			<Pane {view} pane="main" />
			<ChartLayer {view} />
			{#if session.host.comments}
				<!-- Comment pins: over the cells and charts, under the frozen panes (`comment-host.ts`). -->
				<div class="oxidian-sheet-comment-layer" role="presentation" {@attach session.host.comments.mountContent}></div>
			{/if}
			<Pane {view} pane="left" />
			<Pane {view} pane="top" />
			<Pane {view} pane="corner" />
		</div>
	</div>
	<CellEditor {view} {input} />
	<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">{label}</span>
	<div bind:this={probe} class="oxidian-sheet-cell oxidian-sheet-probe" aria-hidden="true"><span class="oxidian-sheet-text">Xg</span></div>
</div>
