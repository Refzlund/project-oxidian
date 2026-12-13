<!--
	The Outline tab: the PDF's own table of contents, nested and collapsible; clicking a heading goes there.
	Which entries are open is kept in the sidebar's state, so it survives switching tabs.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import type { SidebarState } from './sidebar-state.svelte'
	import type { OutlineItem, SidebarSource } from './source'

	let {
		source,
		sidebar,
		went
	}: {
		source: SidebarSource
		sidebar: SidebarState
		/** Called after a jump to a heading. */
		went: () => void
	} = $props()

	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	/** Stands in until the sidebar has asked for the outline (its effect runs after this tab mounts). */
	const reading = new Promise<never>(() => {})

	/** Opens or closes an entry, by its path of indexes. */
	function toggle(path: string): void {
		const next = new Set(sidebar.expanded)
		if (next.has(path)) next.delete(path)
		else next.add(path)
		sidebar.expanded = next
	}

	function go(item: OutlineItem): void {
		if (item.page === null) return
		source.goTo(item.page, item.y)
		went()
	}
</script>

{#snippet branch(items: OutlineItem[], parent: string)}
	<ul class="oxidian-pdf-sidebar-outline">
		{#each items as item, i}
			{@const path = parent ? `${parent}.${i}` : String(i)}
			{@const open = sidebar.expanded.has(path)}
			<li>
				<div class="oxidian-pdf-sidebar-outline-row">
					{#if item.items.length}
						<button
							type="button"
							class={['clickable-icon', 'oxidian-pdf-sidebar-fold', { 'is-open': open }]}
							aria-label={open ? 'Close' : 'Open'}
							aria-expanded={open}
							onclick={() => toggle(path)}
							{@attach icon('lucide-chevron-right')}
						></button>
					{:else}
						<span class="oxidian-pdf-sidebar-fold" aria-hidden="true"></span>
					{/if}
					{#if item.page === null && item.url}
						<a class="oxidian-pdf-sidebar-outline-title external-link" href={item.url} target="_blank" rel="noopener">{item.title}</a>
					{:else}
						<button type="button" class="oxidian-pdf-sidebar-outline-title" disabled={item.page === null} onclick={() => go(item)}>
							<span>{item.title}</span>
							{#if item.page !== null}<span class="oxidian-pdf-sidebar-muted">{source.pageLabel?.(item.page) ?? item.page}</span>{/if}
						</button>
					{/if}
				</div>
				{#if open}{@render branch(item.items, path)}{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<div class="oxidian-pdf-sidebar-scroll">
	{#await sidebar.outline ?? reading}
		<p class="oxidian-pdf-sidebar-empty">Reading the outline…</p>
	{:then items}
		{#if items === null}
			<p class="oxidian-pdf-sidebar-empty">The outline couldn't be read.</p>
		{:else if items.length}
			{@render branch(items, '')}
		{:else}
			<p class="oxidian-pdf-sidebar-empty">This PDF has no outline.</p>
		{/if}
	{/await}
</div>
