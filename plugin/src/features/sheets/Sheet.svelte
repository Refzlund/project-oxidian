<!--
	A spreadsheet as shown in its view (or edited in place in a note): undo and redo, the formula bar and
	the note's controls along the top (as drawings have them; Done and "Move to its own spreadsheet note"
	when edited in place), the grid with its charts, the chart editor beside or under it, the tabs along
	the bottom (with the selection's sum and dots for who is on another tab), the style button, sync's notice (or "Read only") at
	the top middle, and other people's places while the note is live. Draws and wires only; the session holds the state and
	`grid-input.ts` answers the input.
-->
<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte'
	import ChartPanel from './ChartPanel.svelte'
	import FilterPanel from './FilterPanel.svelte'
	import FormulaBar from './FormulaBar.svelte'
	import Grid from './Grid.svelte'
	import MobileKeys from './MobileKeys.svelte'
	import StyleBar from './StyleBar.svelte'
	import Tabs from './Tabs.svelte'
	import CommentButton from '../comments/components/CommentButton.svelte'
	import SyncNotice from '../../shared/SyncNotice.svelte'
	import { GridInput } from './grid-input'
	import { GridView } from './grid-view.svelte'
	import { systemClipboard } from './menus'
	import type { SheetSession } from './session.svelte'
	import { icon } from './attachments'
	import { shownText } from './commands'
	import { SheetPresence } from './peers.svelte'
	import { holdsCut } from '../../shared/held-work'

	let { session }: { session: SheetSession } = $props()

	// (The session is the view's for the component's whole life.)
	// Other people in the live note and what they type, and this person's sent to them (`peers.svelte.ts`).
	const presence = new SheetPresence(untrack(() => session), undefined, () => !!root?.ownerDocument.hasFocus())
	onDestroy(() => presence.stop())
	const view = new GridView(untrack(() => session), { peers: () => presence.peers, typing: () => presence.typing })
	const input = new GridInput(view, systemClipboard)
	const uid = view.uid
	let root: HTMLElement | undefined = $state()
	let tabs: Tabs | undefined = $state()
	let propertiesOpen = $state(false)

	// This pane is the one in use: it, not another pane of the note, says where this person is.
	const inUse = () => presence.focus()

	onMount(() => {
		root?.addEventListener('focusin', inUse)
		root?.addEventListener('pointerdown', inUse)
		// Keys count as the sheet's while the focus is in its grid or one of its formula fields.
		session.hasFocus = () => {
			const active = root?.ownerDocument.activeElement
			return !!active && !!root?.contains(active) && !!active.closest('.oxidian-sheet-grid, .oxidian-sheet-formula-field')
		}
		session.renameFocusedTab = () => tabs?.renameFocused() ?? false
		session.handleShortcut = (key, shift, alt) => input.handleShortcut(key, shift, alt)
		session.gridActions = { insertChart: () => view.charts.insert(), insertPlot: () => view.charts.insertPlot(), openFilter: () => input.openFilterAtActive() }
	})
	onDestroy(() => {
		session.handleShortcut = null
		session.gridActions = null
		session.hasFocus = () => false
		session.renameFocusedTab = () => false
	})

	// This device's view (tab, selection, scroll) remembered a moment after it changes.
	let saveTimer = 0
	$effect(() => {
		const saved = session.savedView(view.scroll)
		window.clearTimeout(saveTimer)
		saveTimer = window.setTimeout(() => session.host.saveView?.(saved), 500)
	})
	onDestroy(() => window.clearTimeout(saveTimer))

	// What a screen reader hears as the active cell moves.
	const announcement = $derived.by(() => {
		void session.version
		const { row, col } = session.selection.active
		const text = shownText(session, row, col)
		return `${view.addressOf(row, col)}, ${text || 'empty'}`
	})

	$effect(() => holdsCut('cells that were cut, to be moved', () => (session.copied?.cut ? session.copied : null)))
	const canUndo = $derived(session.historyVersion >= 0 && session.history.canUndo)
	const canRedo = $derived(session.historyVersion >= 0 && session.history.canRedo)
</script>

<div bind:this={root} class="oxidian-sheet" role="application" aria-roledescription="spreadsheet" aria-labelledby={`${uid}-label`}>
	<div class="oxidian-sheet-top">
		<div class="oxidian-sheet-bar" role="toolbar" aria-labelledby={`${uid}-history`}>
			<!-- (A press keeps the focus where it was, so the keys stay with the grid.) -->
			<button type="button" class="clickable-icon" aria-label="Undo (Ctrl/Cmd+Z)" disabled={!canUndo} onmousedown={(e) => e.preventDefault()} onclick={() => session.undo()} {@attach icon('lucide-undo-2')}></button>
			<button type="button" class="clickable-icon" aria-label="Redo (Ctrl/Cmd+Y)" disabled={!canRedo} onmousedown={(e) => e.preventDefault()} onclick={() => session.redo()} {@attach icon('lucide-redo-2')}></button>
		</div>
		<FormulaBar {input} />
		{#if session.commenting}
			{@const comments = session.commenting}
			<div class="oxidian-sheet-bar" role="toolbar" aria-labelledby={`${uid}-comments`}>
				<!-- The Comment tool: click a cell to place a comment (Shift+F2 comments on the cell); right-click
				     opens the comments panel. -->
				<CommentButton
					look="bar"
					does="Add comment: click a cell (Shift+F2 comments on the cell)"
					active={session.commentTool}
					onadd={() => (session.commentTool ? input.cancelComment() : (session.commentTool = true))}
					onpanel={() => comments.openPanel()}
				/>
				<button
					type="button"
					class={['clickable-icon', { 'is-active': comments.shown() }]}
					aria-label="Show comments"
					aria-pressed={comments.shown()}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => comments.toggle()}
					{@attach icon('lucide-messages-square')}
				></button>
			</div>
		{/if}
		{#if session.host.done}
			<div class="oxidian-sheet-bar" role="toolbar" aria-labelledby={`${uid}-place`}>
				{#if session.host.moveToNote}
					<button type="button" class="clickable-icon" aria-label="Move to its own spreadsheet note" onclick={() => session.host.moveToNote!()} {@attach icon('lucide-file-output')}></button>
				{/if}
				<button type="button" class="mod-cta oxidian-sheet-done" onclick={() => session.host.done!()}>Done</button>
			</div>
		{/if}
		{#if session.host.renderProperties || session.host.openProperties || session.host.openAsMarkdown}
			<div class="oxidian-sheet-bar" role="toolbar" aria-labelledby={`${uid}-note`}>
				{#if session.host.renderProperties}
					<button type="button" class={['oxidian-drawing-properties-toggle', { 'is-open': propertiesOpen }]} aria-expanded={propertiesOpen} aria-controls={`${uid}-properties`} onclick={() => (propertiesOpen = !propertiesOpen)}>
						<span>Properties</span>
						<span class="oxidian-drawing-chevron" aria-hidden="true" {@attach icon('lucide-chevron-down')}></span>
					</button>
				{/if}
				{#if session.host.openProperties}
					<button type="button" class="clickable-icon" aria-label="Open properties in the sidebar" onclick={() => session.host.openProperties!()} {@attach icon('lucide-info')}></button>
				{/if}
				{#if session.host.openAsMarkdown}
					<button type="button" class="clickable-icon" aria-label="Open as Markdown" onclick={() => session.host.openAsMarkdown!()} {@attach icon('lucide-file-text')}></button>
				{/if}
			</div>
		{/if}
	</div>

	{#if propertiesOpen && session.host.renderProperties}
		{#key session.path}
			<div class="oxidian-drawing-properties-panel oxidian-sheet-properties" id={`${uid}-properties`} role="region" aria-labelledby={`${uid}-properties-label`} {@attach (el) => session.host.renderProperties!(el)}></div>
		{/key}
	{/if}

	<div class="oxidian-sheet-main">
		<Grid {view} {input} label={session.sheet.name} />
		<!-- Top middle, over the column letters, as drawings show it (the status bar is hidden here). -->
		<SyncNotice notice={session.notice} class="oxidian-sheet-sync-notice" />
		{#if view.charts.editing}
			<ChartPanel charts={view.charts} />
		{/if}
	</div>
	{#if view.filterPanel}
		{#key view.filterPanel}
			<FilterPanel {view} />
		{/key}
	{/if}
	<Tabs {session} peers={presence.peers} bind:this={tabs} />
	<!-- (The chart editor's buttons sit where the style button does.) -->
	{#if !view.charts.editing}
		<StyleBar {session} />
	{/if}
	{#if input.showKeysRow}
		<MobileKeys {input} />
	{/if}

	<span class="oxidian-sheet-sr-only" aria-hidden="true">
		<span id={`${uid}-label`}>Spreadsheet</span>
		<span id={`${uid}-history`}>History</span>
		<span id={`${uid}-comments`}>Comments</span>
		<span id={`${uid}-note`}>Note</span>
		<span id={`${uid}-place`}>Editing in place</span>
		<span id={`${uid}-properties-label`}>Properties</span>
	</span>
	<!-- Always there, so a move of the active cell is announced. -->
	<div class="oxidian-sheet-sr-only" role="status" aria-live="polite">{announcement}</div>
</div>
