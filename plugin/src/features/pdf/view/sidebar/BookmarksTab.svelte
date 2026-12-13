<!--
	The Bookmarks tab (design → Bookmarks): the companion note's bookmarks in their stored order. Click goes
	there; rename in place (double-click, F2 or the menu); drag to reorder, or Alt+Up/Down; delete with the
	row's button, Delete, or the menu. Right-click or a long-press opens the menu, which also moves rows on
	phones, where dragging isn't offered.
-->
<script lang="ts">
	import { Menu, Platform, setIcon } from 'obsidian'
	import { tick } from 'svelte'
	import { longPressMenu } from '../../../../shared/long-press'
	import { dropIndex, moveItem } from './reorder'
	import type { SidebarBookmark, SidebarSource } from './source'

	let {
		source,
		went
	}: {
		source: SidebarSource
		/** Called after a jump to a bookmark. */
		went: () => void
	} = $props()

	const uid = $props.id()
	const labelId = `${uid}-label`
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	const bookmarks = $derived(source.bookmarks)

	/** The id of the bookmark being renamed. */
	let renaming = $state<string | null>(null)
	/** The name typed so far. */
	let draft = $state('')
	/** The row being dragged, and where it would land. */
	let dragging = $state<{ from: number; over: number; lower: boolean } | null>(null)
	/** The rows' buttons by bookmark id, for keeping the focus on a row when it is drawn again. */
	const rowButtons: Record<string, HTMLElement> = {}

	/** Keeps a row's button in `rowButtons` while it is mounted (a plain object: nothing reacts to it). */
	const keep = (id: string) => (el: HTMLElement) => {
		rowButtons[id] = el
		return () => {
			if (rowButtons[id] === el) delete rowButtons[id]
		}
	}

	const label = (page: number) => source.pageLabel?.(page) ?? String(page)

	function go(bookmark: SidebarBookmark): void {
		source.goTo(bookmark.page, bookmark.y)
		went()
	}

	function startRename(bookmark: SidebarBookmark): void {
		renaming = bookmark.id
		draft = bookmark.name
	}

	/** Ends a rename; stores the name when it was kept, changed and isn't blank. */
	async function endRename(keep: boolean): Promise<void> {
		const id = renaming
		if (id === null) return
		renaming = null
		const name = draft.trim()
		const old = bookmarks.find((bookmark) => bookmark.id === id)
		if (keep && old && name && name !== old.name) source.renameBookmark(id, name)
		await tick()
		rowButtons[id]?.focus()
	}

	/** Moves a bookmark to an index and stores the new order. */
	function move(from: number, to: number): void {
		if (from === to) return
		const id = bookmarks[from]?.id
		source.reorderBookmarks(moveItem(bookmarks.map((bookmark) => bookmark.id), from, to))
		// (The row is drawn again at its new place; keep the focus on it.)
		if (id) void tick().then(() => rowButtons[id]?.focus())
	}

	function rowKey(e: KeyboardEvent, bookmark: SidebarBookmark, index: number): void {
		if (e.key === 'F2') startRename(bookmark)
		else if (e.key === 'Delete' || e.key === 'Backspace') source.removeBookmark(bookmark.id)
		else if (e.altKey && e.key === 'ArrowUp') move(index, index - 1)
		else if (e.altKey && e.key === 'ArrowDown') move(index, index + 1)
		else return
		e.preventDefault()
	}

	function openMenu(e: MouseEvent, bookmark: SidebarBookmark, index: number): void {
		e.preventDefault()
		const menu = new Menu()
		menu.addItem((item) => item.setTitle('Rename').setIcon('lucide-pencil').onClick(() => startRename(bookmark)))
		menu.addItem((item) =>
			item
				.setTitle('Move up')
				.setIcon('lucide-arrow-up')
				.setDisabled(index === 0)
				.onClick(() => move(index, index - 1))
		)
		menu.addItem((item) =>
			item
				.setTitle('Move down')
				.setIcon('lucide-arrow-down')
				.setDisabled(index === bookmarks.length - 1)
				.onClick(() => move(index, index + 1))
		)
		menu.addSeparator()
		menu.addItem((item) => item.setTitle('Delete').setIcon('lucide-trash-2').setWarning(true).onClick(() => source.removeBookmark(bookmark.id)))
		menu.showAtMouseEvent(e)
	}

	/** Whether a drag event is over the lower half of its row. */
	const lowerHalf = (e: DragEvent) => {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		return e.clientY > rect.top + rect.height / 2
	}

	const focusInput = (el: HTMLInputElement) => {
		el.focus()
		el.select()
	}
</script>

<div class="oxidian-pdf-sidebar-header">
	<span id={labelId} class="oxidian-pdf-sidebar-heading">Bookmarks</span>
	<button type="button" class="clickable-icon" aria-label="Bookmark this page (Ctrl/Cmd+Shift+B)" onclick={() => source.addBookmark()} {@attach icon('lucide-bookmark-plus')}></button>
</div>

<div class="oxidian-pdf-sidebar-scroll">
	{#if bookmarks.length}
		<ul class="oxidian-pdf-sidebar-list" aria-labelledby={labelId} {@attach longPressMenu()}>
			{#each bookmarks as bookmark, index (bookmark.id)}
				<li
					class={[
						'oxidian-pdf-sidebar-bookmark',
						{
							'is-dragging': dragging?.from === index,
							'is-drop-before': dragging && dragging.over === index && !dragging.lower,
							'is-drop-after': dragging && dragging.over === index && dragging.lower
						}
					]}
					draggable={!Platform.isMobile && renaming !== bookmark.id}
					oncontextmenu={(e) => openMenu(e, bookmark, index)}
					ondragstart={(e) => {
						dragging = { from: index, over: index, lower: false }
						e.dataTransfer?.setData('text/plain', bookmark.name)
						if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
					}}
					ondragover={(e) => {
						if (!dragging) return
						e.preventDefault()
						dragging = { ...dragging, over: index, lower: lowerHalf(e) }
					}}
					ondrop={(e) => {
						if (!dragging) return
						e.preventDefault()
						const from = dragging.from
						dragging = null
						move(from, dropIndex(from, index, lowerHalf(e)))
					}}
					ondragend={() => (dragging = null)}
				>
					<span class="oxidian-pdf-sidebar-row-icon" aria-hidden="true" {@attach icon('lucide-bookmark')}></span>
					{#if renaming === bookmark.id}
						<input
							class="oxidian-pdf-sidebar-rename"
							type="text"
							aria-label="Bookmark name"
							bind:value={draft}
							onkeydown={(e) => {
								if (e.key === 'Enter') void endRename(true)
								else if (e.key === 'Escape') void endRename(false)
								else return
								e.preventDefault()
								e.stopPropagation()
							}}
							onblur={() => void endRename(true)}
							{@attach focusInput}
						/>
					{:else}
						<button
							{@attach keep(bookmark.id)}
							type="button"
							class="oxidian-pdf-sidebar-row"
							onclick={() => go(bookmark)}
							ondblclick={() => startRename(bookmark)}
							onkeydown={(e) => rowKey(e, bookmark, index)}
						>
							<span class="oxidian-pdf-sidebar-row-text">{bookmark.name}</span>
							<span class="oxidian-pdf-sidebar-muted"><span class="oxidian-drawing-sr-only">, page </span>{label(bookmark.page)}</span>
						</button>
						<button type="button" class="clickable-icon oxidian-pdf-sidebar-row-action" aria-label="Delete bookmark" onclick={() => source.removeBookmark(bookmark.id)} {@attach icon('lucide-x')}></button>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="oxidian-pdf-sidebar-empty">
			No bookmarks yet. Press Ctrl/Cmd+Shift+B, or {Platform.isMobile ? 'long-press' : 'right-click'} a page in the Pages tab, to add one.
		</p>
	{/if}
</div>
