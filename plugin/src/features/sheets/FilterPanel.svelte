<!--
	A filter column's panel, under its button in the header cell, as Sheets has it: sort the filter's rows
	by this column, filter by a condition, and filter by values (a list to tick, with a search). OK applies;
	Cancel, Escape or a press outside closes it as it was. Draws and wires only: the rules are `filter.ts`.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import { columnName } from './address'
	import { sortBy } from './commands'
	import { columnValues, filterConditions, filterRange, setColumnFilter, type FilterCondition } from './filter'
	import type { GridView } from './grid-view.svelte'
	import { icon, uniqueId } from './attachments'
	import { holdsWork } from '../../shared/held-work'

	let { view }: { view: GridView } = $props()

	const session = $derived(view.session)
	const titleId = uniqueId('filter')
	// (The panel is made afresh for each column it opens on, so it reads the column once.)
	const grid = untrack(() => view)
	const opened = grid.filterPanel!
	const col = opened.col
	const sheetId = grid.session.sheetId
	const current = grid.session.sheet.filter?.columns?.[String(col)]
	const values = columnValues(grid.session.sheet, col, { value: (r, c) => grid.session.value(r, c), shown: (r, c) => grid.session.shown(r, c) })

	let search = $state('')
	/** The values ticked: shown. */
	let ticked = $state(new Set(values.map((v) => v.text).filter((text) => !current?.hidden?.includes(text))))
	let op = $state<FilterCondition['op'] | 'none'>(current?.condition?.op ?? 'none')
	let wanted = $state(current?.condition?.value ?? '')
	let panel: HTMLElement | undefined = $state()
	/** Where the panel sits in the spreadsheet (which is its containing block); null until measured. */
	let place: { x: number; y: number } | null = $state(null)

	const listed = $derived(search.trim() ? values.filter((v) => v.text.toLowerCase().includes(search.trim().toLowerCase())) : values)
	const needsValue = $derived(filterConditions.find((c) => c.op === op)?.needsValue ?? false)

	// (There for as long as it's open.)
	$effect(() => holdsWork('a filter being set'))

	onMount(() => {
		// Under its button, kept inside the spreadsheet: moved left or up when it would run off.
		const el = panel
		const root = el?.closest('.oxidian-sheet')
		if (!el || !root) return
		const box = root.getBoundingClientRect()
		const rect = el.getBoundingClientRect()
		place = {
			x: Math.max(4, Math.min(opened.x - box.left, box.width - rect.width - 4)),
			y: Math.max(4, Math.min(opened.y - box.top, box.height - rect.height - 4))
		}
		el.querySelector<HTMLElement>('select, input')?.focus()
	})

	/** Closes the panel; the keys go back to the grid. */
	function close() {
		view.filterPanel = null
		;(panel?.closest('.oxidian-sheet')?.querySelector('.oxidian-sheet-grid') as HTMLElement | null)?.focus({ preventScroll: true })
	}

	/** OK: the ticked values and the condition become the column's filter. */
	function apply() {
		const listedTexts = new Set(values.map((v) => v.text))
		// Values hidden before but not listed now (other columns hide their rows) stay hidden.
		const hidden = [...values.map((v) => v.text).filter((text) => !ticked.has(text)), ...(current?.hidden ?? []).filter((text) => !listedTexts.has(text))]
		const condition = op === 'none' ? undefined : needsValue ? { op, value: wanted } : { op }
		session.apply((s) => setColumnFilter(s, sheetId, col, { hidden, condition }))
		close()
	}

	/** Sorts the filter's rows by this column, the header row kept on top. */
	function sort(descending: boolean) {
		const range = filterRange(session.sheet)
		if (range) sortBy(session, range, [{ col, descending }], true)
		close()
	}

	function toggle(text: string, on: boolean) {
		const next = new Set(ticked)
		if (on) next.add(text)
		else next.delete(text)
		ticked = next
	}

	/** Ticks (or clears) every value the search shows. */
	function tickAll(on: boolean) {
		const next = new Set(ticked)
		for (const v of listed) {
			if (on) next.add(v.text)
			else next.delete(v.text)
		}
		ticked = next
	}

	function onKeyDown(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Escape') {
			e.preventDefault()
			close()
		} else if (e.key === 'Enter' && !(e.target as Element | null)?.closest('button, select')) {
			e.preventDefault()
			apply()
		}
	}
</script>

<!-- A press outside closes the panel without changing the filter. -->
<div class="oxidian-sheet-filter-backdrop" aria-hidden="true" onpointerdown={close}></div>
<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape and Enter, as dialogs take them) -->
<div bind:this={panel} class="oxidian-sheet-filter-panel" role="dialog" tabindex="-1" aria-labelledby={titleId} style:left={`${place?.x ?? 0}px`} style:top={`${place?.y ?? 0}px`} style:visibility={place ? undefined : 'hidden'} onkeydown={onKeyDown}>
	<div id={titleId} class="oxidian-sheet-filter-title">Filter column {columnName(col)}</div>
	<div class="oxidian-sheet-filter-sort">
		<button type="button" onclick={() => sort(false)}><span aria-hidden="true" {@attach icon('lucide-arrow-down-az')}></span>Sort A → Z</button>
		<button type="button" onclick={() => sort(true)}><span aria-hidden="true" {@attach icon('lucide-arrow-down-za')}></span>Sort Z → A</button>
	</div>

	<div class="oxidian-sheet-filter-section">Filter by condition</div>
	<select class="dropdown" aria-label="Condition" bind:value={op}>
		<option value="none">None</option>
		{#each filterConditions as condition (condition.op)}
			<option value={condition.op}>{condition.label}</option>
		{/each}
	</select>
	{#if needsValue}
		<input type="text" aria-label="Value or text" placeholder="Value or text" spellcheck="false" bind:value={wanted} />
	{/if}

	<div class="oxidian-sheet-filter-section">Filter by values</div>
	<div class="oxidian-sheet-filter-all">
		<button type="button" class="oxidian-sheet-link-button" onclick={() => tickAll(true)}>Select all {listed.length}</button>
		<span aria-hidden="true">·</span>
		<button type="button" class="oxidian-sheet-link-button" onclick={() => tickAll(false)}>Clear</button>
	</div>
	<input type="search" aria-label="Search the values" placeholder="Search" spellcheck="false" bind:value={search} />
	<ul class="oxidian-sheet-filter-values" aria-label="Values">
		{#each listed.slice(0, 500) as value (value.text)}
			<li>
				<label>
					<input type="checkbox" checked={ticked.has(value.text)} onchange={(e) => toggle(value.text, e.currentTarget.checked)} />
					<span class={{ 'is-blank': !value.text }}>{value.text || '(Blanks)'}</span>
					<span class="oxidian-sheet-filter-count">{value.count}</span>
				</label>
			</li>
		{/each}
		{#if listed.length > 500}
			<li class="oxidian-sheet-filter-more">{listed.length - 500} more: search to find them.</li>
		{/if}
		{#if !listed.length}
			<li class="oxidian-sheet-filter-more">No values match.</li>
		{/if}
	</ul>

	<div class="oxidian-sheet-filter-buttons">
		<button type="button" onclick={close}>Cancel</button>
		<button type="button" class="mod-cta" onclick={apply}>OK</button>
	</div>
</div>
