<!--
	The tabs along the bottom: one per sheet, with + to add one. Click shows a sheet, double-click renames
	it, dragging reorders, and right-click (or long-press) opens its menu (rename, duplicate, colour,
	move, delete). Draws and passes events on only. At the right end, the selection's sum, average and
	count, as Sheets shows them there (in a spreadsheet's own view, not in an embed edited in place). In a live
	note, a dot in each person's colour on the tab they are on, when it isn't the one shown (`presence.ts`).
-->
<script lang="ts">
	import { addTab, moveTab, renameTab } from './commands'
	import { rememberMenuPosition, tabMenu } from './menus'
	import type { SheetSession } from './session.svelte'
	import { dropPlace, sortedSheets } from './tabs'
	import { icon, uniqueId } from './attachments'
	import { strokeCss } from '../../shared/colors'
	import { longPressMenu } from '../../shared/long-press'
	import type { Peer } from '../../shared/live-view'
	import { tabPeers } from './presence'
	import { holdsWork } from '../../shared/held-work'

	let { session, peers = [] }: { session: SheetSession; peers?: readonly Peer[] } = $props()

	const sheets = $derived(sortedSheets(session.spreadsheet))
	// Who is on each tab other than the one shown (the one shown draws them on the grid).
	const away = $derived(tabPeers(peers, session.sheetId))
	const sum = $derived.by(() => {
		void session.version
		return session.host.showsSum ? session.selectionStatus() : null
	})
	let renaming: string | null = $state(null)
	$effect(() => holdsWork('the name of a sheet', () => renaming !== null))
	/** A tab being dragged: which, from where, and the gap it would go to. */
	let drag: { id: string; from: number; x: number; moved: boolean } | null = $state.raw(null)
	let dropAt: number | null = $state(null)
	/** A drag just ended: the click that follows it isn't a click on the tab. */
	let dragged = false
	let list: HTMLElement | undefined = $state()
	const labelId = uniqueId('tabs')

	/** Shows a sheet. While a formula is picking cells, the typing moves to the formula bar and goes on. */
	function show(id: string) {
		if (session.editing && session.isPointing()) session.editIn('bar')
		else {
			session.commitEdit(null)
			// The keys stay with the grid, as in Sheets (Ctrl+Z, typing, arrows).
			list?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')?.focus({ preventScroll: true })
		}
		session.showSheet(id)
	}

	function middles(): number[] {
		return Array.from(list?.querySelectorAll<HTMLElement>('.oxidian-sheet-tab') ?? []).map((tab) => {
			const rect = tab.getBoundingClientRect()
			return rect.left + rect.width / 2
		})
	}

	function onpointerdown(e: PointerEvent, id: string, index: number) {
		if (e.button !== 0 || e.pointerType === 'touch') return
		drag = { id, from: index, x: e.clientX, moved: false }
		;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
	}

	function onpointermove(e: PointerEvent) {
		if (!drag) return
		if (!drag.moved && Math.abs(e.clientX - drag.x) < 6) return
		if (!drag.moved) drag = { ...drag, moved: true }
		dropAt = dropPlace(middles(), e.clientX, drag.from)
	}

	function onpointerup() {
		const done = drag
		drag = null
		const to = dropAt
		dropAt = null
		if (!done?.moved) return
		dragged = true
		setTimeout(() => (dragged = false), 0)
		if (to !== null && to !== done.from) moveTab(session, done.id, to)
	}

	function onclick(id: string) {
		if (dragged) return
		show(id)
	}

	function onkeydown(e: KeyboardEvent, index: number, id: string) {
		const go = (to: number) => {
			e.preventDefault()
			const target = sheets[(to + sheets.length) % sheets.length]
			show(target.sheet)
			queueMicrotask(() => list?.querySelector<HTMLElement>(`[data-sheet="${target.sheet}"]`)?.focus())
		}
		if (e.key === 'ArrowRight') go(index + 1)
		else if (e.key === 'ArrowLeft') go(index - 1)
	}

	/**
	 * F2, from the view's shortcuts (Obsidian's keymap takes F2 before the tab would see it): renames the
	 * focused tab. False when no tab has the focus.
	 */
	export function renameFocused(): boolean {
		const active = list?.ownerDocument.activeElement
		const id = active && list?.contains(active) ? active.closest<HTMLElement>('.oxidian-sheet-tab')?.dataset.sheet : undefined
		if (!id) return false
		rename(id)
		return true
	}

	/** Opens a tab's rename field; never while the note is read only (the new name couldn't be kept). */
	function rename(id: string) {
		if (!session.readOnly) renaming = id
	}

	function onmenu(e: MouseEvent, id: string) {
		e.preventDefault()
		rememberMenuPosition(e.clientX, e.clientY)
		tabMenu(session, id, () => rename(id)).showAtMouseEvent(e)
	}

	/** The rename field takes the focus with its text selected. */
	function focusAll(el: HTMLInputElement) {
		el.focus()
		el.select()
	}

	function finishRename(input: HTMLInputElement, id: string) {
		if (renaming !== id) return
		const name = input.value
		const current = sheets.find((s) => s.sheet === id)?.name
		renaming = null
		if (name.trim() && name.trim() !== current) renameTab(session, id, name)
		queueMicrotask(() => list?.querySelector<HTMLElement>(`[data-sheet="${id}"]`)?.focus())
	}
</script>

<div class="oxidian-sheet-tabs">
	<button type="button" class="clickable-icon oxidian-sheet-add-tab" aria-label="Add sheet" data-tooltip-position="top" onclick={() => addTab(session)} {@attach icon('lucide-plus')}></button>
	<span id={labelId} class="oxidian-sheet-sr-only" aria-hidden="true">Sheets</span>
	<div class="oxidian-sheet-tab-list" role="tablist" aria-labelledby={labelId} bind:this={list}>
		{#each sheets as sheet, i (sheet.sheet)}
			{#if renaming === sheet.sheet}
				<input
					class="oxidian-sheet-tab-rename"
					type="text"
					value={sheet.name}
					aria-label={`New name for ${sheet.name}`}
					onkeydown={(e) => {
						e.stopPropagation()
						if (e.key === 'Enter') finishRename(e.currentTarget, sheet.sheet)
						if (e.key === 'Escape') {
							renaming = null
							queueMicrotask(() => list?.querySelector<HTMLElement>(`[data-sheet="${sheet.sheet}"]`)?.focus())
						}
					}}
					onblur={(e) => finishRename(e.currentTarget, sheet.sheet)}
					{@attach focusAll}
				/>
			{:else}
				<button
					type="button"
					class={['oxidian-sheet-tab', { 'is-active': sheet.sheet === session.sheetId, 'is-drop-before': dropAt === i && i <= (drag?.from ?? -1), 'is-drop-after': dropAt === i && i > (drag?.from ?? Infinity) }]}
					role="tab"
					data-sheet={sheet.sheet}
					aria-selected={sheet.sheet === session.sheetId}
					tabindex={sheet.sheet === session.sheetId ? 0 : -1}
					style:--oxidian-sheet-tab-color={sheet.color ? strokeCss(sheet.color) : undefined}
					onmousedown={(e) => session.editing && e.preventDefault()}
					onclick={() => onclick(sheet.sheet)}
					ondblclick={() => rename(sheet.sheet)}
					oncontextmenu={(e) => onmenu(e, sheet.sheet)}
					onkeydown={(e) => onkeydown(e, i, sheet.sheet)}
					onpointerdown={(e) => onpointerdown(e, sheet.sheet, i)}
					{onpointermove}
					{onpointerup}
					onpointercancel={onpointerup}
					{@attach longPressMenu()}
				>
					{sheet.name}
					{#each away.get(sheet.sheet) ?? [] as peer (peer.key)}
						<!-- (Named, so a screen reader hears who is there, and the name shows on hover.) -->
						<span class="oxidian-sheet-tab-peer" role="img" aria-label={`${peer.name} is on this sheet`} data-tooltip-position="top" style:background={peer.color}></span>
					{/each}
				</button>
			{/if}
		{/each}
	</div>
	{#if session.host.showsSum}
		<!-- Always there, so a new sum is announced. -->
		<div class="oxidian-sheet-sum" aria-live="polite">{sum ?? ''}</div>
	{/if}
</div>

<style>
	.oxidian-sheet-tab-peer {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-inline-start: 4px;
		border-radius: 50%;
		vertical-align: middle;
		box-shadow: 0 0 0 1px var(--background-primary);
	}
</style>
