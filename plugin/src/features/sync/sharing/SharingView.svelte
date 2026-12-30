<script lang="ts">
	import { Menu, setIcon } from 'obsidian'
	import { onMount } from 'svelte'
	import { AGENT_MADE, unclearText, UNSHOWN } from '../held'
	import type { SharingModel } from './model.svelte'
	import { isClosed, isMarkedOpen, staysAsItWas, toggleOf, unreadableBy, type FileNode, type FolderNode, type TreeNode } from './tree'
	import { ABOUT_COPIES, ABOUT_PRIVATE, accessLines, asItWasHelp, asItWasText, countdown, DEVICE_FILTERS, filterText, folderLabel, lockedText, lockText, markedOpenText, MARKING_LABEL, reasonText, SHARING_FILTERS, statusLabel, unreadableHelp, unreadableText } from './wording'
	import { choiceText, demandText, menuChoices, modeIcon, modeLabel, MODE_CHOICES } from './device-choice'
	import { holdsWork } from '../../../shared/held-work'

	interface Props {
		model: SharingModel
	}

	let { model }: Props = $props()

	/** Every row is this tall, so only the rows on screen are drawn. */
	const ROW = 30
	const OVERSCAN = 8

	let listEl = $state<HTMLElement | null>(null)
	let scrollTop = $state(0)
	$effect(() => holdsWork('sharing being changed', () => model.busy))
	let height = $state(400)

	const first = $derived(Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN))
	const last = $derived(Math.min(model.rows.length, Math.ceil((scrollTop + height) / ROW) + OVERSCAN))
	const shown = $derived(model.rows.slice(first, last).map((row, i) => ({ row, index: first + i })))

	const filtering = $derived(filterText(model.filter))

	/** The filter's menu: each option checked or not; checking one keeps the others. */
	function filterMenu(event: MouseEvent) {
		const menu = new Menu()
		menu.addItem((item) => item.setTitle('Show everything').setIcon('list').setChecked(!filtering).onClick(() => model.clearFilter()))
		menu.addSeparator()
		for (const option of SHARING_FILTERS)
			menu.addItem((item) =>
				item
					.setTitle(option.label)
					.setChecked(model.filter.sharing.includes(option.kind))
					.onClick(() => model.toggleFilter('sharing', option.kind))
			)
		menu.addSeparator()
		for (const option of DEVICE_FILTERS)
			menu.addItem((item) =>
				item
					.setTitle(option.label)
					.setChecked(model.filter.device.includes(option.mode))
					.onClick(() => model.toggleFilter('device', option.mode))
			)
		menu.showAtMouseEvent(event)
	}

	/** Where a menu opens for a row's control: at the click, or under the control when chosen from the keyboard. */
	function showMenu(menu: Menu, at: MouseEvent | HTMLElement) {
		if (at instanceof MouseEvent) return menu.showAtMouseEvent(at)
		const box = at.getBoundingClientRect()
		menu.showAtPosition({ x: box.left, y: box.bottom })
	}

	/** A row's Shared / Private menu (the reader's own files and folders). */
	function sharingMenu(node: TreeNode, at: MouseEvent | HTMLElement) {
		const toggle = toggleOf(node)
		if (toggle.state === 'none') return
		const menu = new Menu()
		const open = isMarkedOpen(node)
		if (toggle.locked) {
			const why = open && !toggle.unreadable ? markedOpenText(node, toggle.folder) : lockText(toggle)
			menu.addItem((item) => item.setTitle(why).setIcon('lock').setDisabled(true))
		}
		const stays = staysAsItWas(node)
		if (stays) menu.addItem((item) => item.setTitle(asItWasText(node, stays)).setIcon('lock').setDisabled(true))
		// (Nobody gets it by being chosen as Shared, but Private keeps it closed also once its properties are right.)
		const isStuck = !!stays && isClosed(node) && toggle.state === 'off'
		menu.addItem((item) =>
			item
				.setTitle('Shared')
				.setIcon('users')
				.setChecked(toggle.state === 'off' && !isStuck)
				.setDisabled(toggle.locked || isStuck)
				.onClick(() => void model.setPrivate(node, false))
		)
		menu.addItem((item) =>
			item
				.setTitle('Private')
				.setIcon('lock')
				.setChecked(toggle.state === 'on' && !open)
				.setDisabled(toggle.locked)
				.onClick(() => void model.setPrivate(node, true))
		)
		showMenu(menu, at)
	}

	/** A row's "this device" menu: the three choices, and Download now where files on demand aren't here yet. */
	function deviceMenu(node: TreeNode, at: MouseEvent | HTMLElement) {
		const here = model.deviceChoice(node.path)
		const menu = new Menu()
		for (const choice of MODE_CHOICES)
			menu.addItem((item) =>
				item
					.setTitle(choice.title)
					.setIcon(choice.icon)
					.setChecked(here.mode === choice.mode)
					.onClick(() => {
						if (here.mode !== choice.mode) void model.chooseDevice(node, choice.mode)
					})
			)
		const waiting = model.placeholders(node.path)
		if (waiting) {
			menu.addSeparator()
			menu.addItem((item) =>
				item
					.setTitle(waiting === 1 && node.kind === 'file' ? 'Download now' : `Download now (${waiting} files)`)
					.setIcon('cloud-download')
					.onClick(() => void model.download(node))
			)
		}
		showMenu(menu, at)
	}

	onMount(() => {
		const tick = window.setInterval(() => (model.now = Date.now()), 1000)
		let last = Date.now()
		// The server opens files up on its own (the 30-second waits), so the view looks again: often while
		// something is counting down, now and then otherwise.
		const poll = window.setInterval(() => {
			const due = model.changing ? 3000 : 20_000
			if (Date.now() - last < due || model.busy) return
			last = Date.now()
			void model.load()
		}, 1000)
		return () => {
			window.clearInterval(tick)
			window.clearInterval(poll)
		}
	})

	/** Keeps the selected row on screen after the keyboard moved it. */
	function scrollToSelected() {
		if (!listEl) return
		const at = model.rows.findIndex((r) => r.node.path === model.selected)
		if (at < 0) return
		if (at * ROW < listEl.scrollTop) listEl.scrollTop = at * ROW
		else if ((at + 1) * ROW > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = (at + 1) * ROW - listEl.clientHeight
	}

	function onKey(event: KeyboardEvent) {
		const node = model.selectedNode
		switch (event.key) {
			case 'ArrowDown':
				model.move(1)
				break
			case 'ArrowUp':
				model.move(-1)
				break
			case 'ArrowRight':
				if (node?.kind === 'folder') model.setOpen(node.path, true)
				break
			case 'ArrowLeft':
				if (node?.kind === 'folder' && model.expanded.has(node.path)) model.setOpen(node.path, false)
				else if (node && node.path.includes('/')) model.selected = node.path.slice(0, node.path.lastIndexOf('/'))
				break
			case 'Enter':
				if (node?.kind === 'folder') model.setOpen(node.path, !model.expanded.has(node.path))
				else if (node) model.open(node.path)
				break
			case ' ': {
				// The row's Shared / Private menu, under its label.
				const pillEl = node && listEl?.querySelector<HTMLElement>(`[data-pill="${CSS.escape(node.path)}"]`)
				if (node && pillEl) sharingMenu(node, pillEl)
				break
			}
			default:
				return
		}
		event.preventDefault()
		queueMicrotask(scrollToSelected)
	}

	function icon(el: HTMLElement, name: string) {
		setIcon(el, name)
		return { update: (next: string) => setIcon(el, next) }
	}

	const nodeIcon = (node: TreeNode) => (node.kind === 'folder' ? (model.expanded.has(node.path) || model.filter.query ? 'folder-open' : 'folder') : 'file')
	const initial = (id: string) => (model.names.get(id) ?? '?').slice(0, 1).toUpperCase()

	function pill(node: TreeNode): { text: string; tone: string } {
		if (model.marking === node.path) return { text: MARKING_LABEL, tone: 'becoming' }
		if (node.kind === 'folder') {
			const { label } = folderLabel(node, model.names)
			return { text: label, tone: (node.marked || node.markedAbove) && !isMarkedOpen(node) ? 'private' : node.summary }
		}
		const text = node.status === 'becoming' && node.opensAt !== null ? `Shared ${countdown(node.opensAt, model.now)}` : statusLabel(node, model.names)
		return { text, tone: node.status }
	}

	function select(node: TreeNode) {
		model.selected = node.path
		listEl?.focus()
	}
</script>

<div class="oxidian-sharing">
	<div class="oxidian-sharing-filters">
		<input
			class="oxidian-sharing-search"
			type="search"
			placeholder="Search files and folders"
			aria-label="Search files and folders"
			bind:value={model.filter.query}
		/>
		<button
			class={['oxidian-sharing-filter', 'clickable-icon', { 'is-active': !!filtering }]}
			aria-label={filtering ? `Showing only: ${filtering}` : 'Filter the list'}
			aria-haspopup="menu"
			onclick={filterMenu}
			use:icon={'list-filter'}
		></button>
		{#if filtering}
			<span class="oxidian-sharing-filtering">{filtering}</span>
			<button class="oxidian-sharing-clear clickable-icon" aria-label="Show everything" onclick={() => model.clearFilter()} use:icon={'x'}></button>
		{/if}
	</div>

	{#if model.error}
		<p class="oxidian-sharing-error">{model.error}</p>
	{:else if !model.loaded}
		<p class="oxidian-sharing-empty">Loading…</p>
	{/if}

	<div class="oxidian-sharing-body">
		<div
			class="oxidian-sharing-list"
			role="tree"
			aria-label="Files and folders"
			tabindex="0"
			bind:this={listEl}
			bind:clientHeight={height}
			onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}
			onkeydown={onKey}
		>
			{#if model.loaded && !model.rows.length && !model.error}
				<p class="oxidian-sharing-empty">Nothing matches.</p>
			{/if}
			<div class="oxidian-sharing-sizer" style:height="{model.rows.length * ROW}px">
				{#each shown as { row, index } (row.node.path)}
					{@const node = row.node}
					{@const toggle = toggleOf(node)}
					{@const p = pill(node)}
					{@const changeable = toggle.state !== 'none'}
					{@const here = model.deviceChoice(node.path)}
					<div
						class={['oxidian-sharing-row', { 'is-selected': model.selected === node.path, 'is-not-here': here.mode === 'skip' }]}
						role="treeitem"
						aria-selected={model.selected === node.path}
						aria-busy={model.marking === node.path}
						aria-expanded={node.kind === 'folder' ? model.expanded.has(node.path) : undefined}
						aria-level={row.depth + 1}
						tabindex="-1"
						style:top="{index * ROW}px"
						style:padding-left="{8 + row.depth * 16}px"
						onclick={() => select(node)}
						ondblclick={() => (node.kind === 'folder' ? model.setOpen(node.path, !model.expanded.has(node.path)) : model.open(node.path))}
						onkeydown={() => {}}
					>
						{#if node.kind === 'folder'}
							<button
								class="oxidian-sharing-chevron clickable-icon"
								aria-label={model.expanded.has(node.path) ? 'Close folder' : 'Open folder'}
								onclick={(e) => {
									e.stopPropagation()
									model.setOpen(node.path, !model.expanded.has(node.path))
								}}
								use:icon={model.expanded.has(node.path) || model.filter.query ? 'chevron-down' : 'chevron-right'}
							></button>
						{:else}
							<span class="oxidian-sharing-chevron"></span>
						{/if}
						<span class="oxidian-sharing-icon" use:icon={nodeIcon(node)}></span>
						<span class="oxidian-sharing-name" aria-label={node.path}>{node.name}</span>
						{#if node.kind === 'file' && !node.mine}
							<span class="oxidian-sharing-avatar" aria-label={model.names.get(node.owner) ?? 'someone'}>{initial(node.owner)}</span>
						{/if}
						{#if changeable}
							<button
								class={['oxidian-sharing-pill', 'is-menu', `is-${p.tone}`, { 'is-locked': toggle.state === 'on' && toggle.locked }]}
								data-pill={node.path}
								aria-label={toggle.state === 'on' && toggle.locked && !isMarkedOpen(node) ? (toggle.unreadable ? unreadableText(toggle.unreadable) : lockedText(toggle.folder)) : 'Shared or Private: click to choose'}
								aria-haspopup="menu"
								tabindex="-1"
								disabled={model.busy}
								onclick={(e) => {
									e.stopPropagation()
									select(node)
									sharingMenu(node, e)
								}}
								>{p.text}<span class="oxidian-sharing-caret" use:icon={'chevron-down'}></span></button
							>
						{:else}
							<span class={['oxidian-sharing-pill', `is-${p.tone}`]}>{p.text}</span>
						{/if}
						<button
							class={['oxidian-sharing-device', 'clickable-icon', { 'is-not-here': here.mode === 'skip' }]}
							aria-label={`${modeLabel(here.mode)}: click to choose`}
							aria-haspopup="menu"
							tabindex="-1"
							disabled={model.busy}
							onclick={(e) => {
								e.stopPropagation()
								select(node)
								deviceMenu(node, e)
							}}
							use:icon={modeIcon(here.mode)}
						></button>
					</div>
				{/each}
			</div>
		</div>

		<aside class="oxidian-sharing-details" aria-live="polite">
			{#if model.selectedNode && model.selectedNode.path}
				{@const node = model.selectedNode}
				<h3>{node.name}</h3>
				<p class="oxidian-sharing-path">{node.path}</p>
				{#if node.kind === 'folder'}
					{@render folderDetails(node)}
				{:else if node.mine}
					{@render ownDetails(node)}
				{:else}
					{@render theirDetails(node)}
				{/if}
				{@render deviceDetails(node)}
			{:else}
				<p class="oxidian-sharing-hint">
					Pick a file or folder to see who can see it and why. Make your own files and folders Private or Shared from the label on
					each row; a Private folder makes every file of yours in it private, also files you add later. The icon next to it chooses what
					this device keeps.
				</p>
				<p class="oxidian-sharing-hint">{ABOUT_PRIVATE}</p>
				<p class="oxidian-sharing-hint">{ABOUT_COPIES}</p>
			{/if}
		</aside>
	</div>
</div>

{#snippet deviceDetails(node: TreeNode)}
	{@const here = model.deviceChoice(node.path)}
	<h4>This device</h4>
	<p>{choiceText(node.path, here)}</p>
	{#if here.mode === 'demand'}
		<p class="oxidian-sharing-note">{demandText(model.demandDays())}</p>
	{/if}
	<div class="oxidian-sharing-actions">
		{#each menuChoices(here) as choice (choice.mode)}
			<button disabled={model.busy} onclick={() => void model.chooseDevice(node, choice.mode)}>{choice.title}</button>
		{/each}
	</div>
{/snippet}

{#snippet folderDetails(node: FolderNode)}
	{@const { label, counts } = folderLabel(node, model.names)}
	{@const open = isMarkedOpen(node)}
	<p><strong>{(node.marked || node.markedAbove) && !open ? 'Private' : label}</strong>{counts ? ` · ${counts}` : ''}</p>
	{#if open}
		<p>{markedOpenText(node, node.markedAbove)}</p>
	{:else if node.markedAbove}
		<p>{lockedText(node.markedAbove)}. Share that folder to change this one.</p>
	{:else if node.marked}
		<p>Every file of yours in it is private, including files you add or move here later.</p>
	{/if}
	{#if node.counts.others.size}
		<p class="oxidian-sharing-note">
			Making a folder Private or Shared only changes your own files. Other people's files here keep the sharing their owners chose.
		</p>
	{/if}
	{#if node.marked && node.summary === 'empty'}
		<p class="oxidian-sharing-note">None of your files are in it now. The mark stays, so the next file there is private too.</p>
	{/if}
{/snippet}

{#snippet ownDetails(node: FileNode)}
	{@const toggle = toggleOf(node)}
	{@const open = isMarkedOpen(node)}
	{@const reasons = open ? node.reasons.filter((r) => r.kind === 'rule') : node.reasons}
	{@const locked = toggle.state === 'on' && toggle.locked ? toggle : null}
	{@const unreadable = unreadableBy(node)}
	{@const stays = staysAsItWas(node)}
	<p><strong>{locked?.unreadable && node.status === 'private' ? unreadableText(locked.unreadable) : statusLabel(node, model.names)}</strong>{node.status === 'becoming' && node.opensAt !== null ? ` ${countdown(node.opensAt, model.now)}` : ''}</p>
	{#if open}
		<p>{markedOpenText(node, locked && !locked.unreadable ? locked.folder : null)}</p>
	{:else if locked && !locked.unreadable}
		<p>{lockedText(locked.folder)}. Move it out of that folder to share it.</p>
	{/if}
	{#if unreadable}<p>{unreadableHelp(unreadable)}</p>{/if}
	{#if stays}<p>{asItWasText(node, stays)} {asItWasHelp(stays)}</p>{/if}
	{@const lines = accessLines(node, model.names, model.now, model.skew)}
	{#if lines.length}
		<h4>Who can see it</h4>
		<ul>
			{#each lines as line (line)}<li>{line}</li>{/each}
		</ul>
	{:else}
		<p>Nobody else is in this vault yet.</p>
	{/if}
	{#if reasons.length}
		<h4>Why</h4>
		<ul>
			{#each reasons as reason, i (i)}<li>{reasonText(reason, model.ruleNames)}</li>{/each}
		</ul>
		{#if reasons.some((r) => r.kind === 'rule')}
			<p class="oxidian-sharing-note">Rules are edited in Settings → Oxidian → Sync → Sharing rules.</p>
		{/if}
	{/if}
	{#if node.status === 'new'}
		<p class="oxidian-sharing-note">New: waiting for the device it was made on to send its edits, then 30 seconds, before anyone else gets it.</p>
	{/if}
	{#if node.status === 'held' && node.entry.mine?.agentMade}
		<p class="oxidian-sharing-note">{AGENT_MADE}</p>
	{:else if node.status === 'held' && node.entry.mine?.unshown}
		<p class="oxidian-sharing-note">{UNSHOWN}</p>
	{:else if node.status === 'held' && node.entry.mine?.unclear}
		<p class="oxidian-sharing-note">{unclearText(1)}</p>
	{:else if node.status === 'held'}
		<p class="oxidian-sharing-note">A change you didn't make (someone else's edit, an AI's, or the server reading notes again after an update) would have opened this up, so it was kept as strict as before.</p>
	{/if}
	<div class="oxidian-sharing-actions">
		<button onclick={() => model.open(node.path)}>Open</button>
		{#if node.status === 'held' || node.status === 'new'}
			<button class="mod-cta" disabled={model.busy} onclick={() => void model.release(node)}>Share as it is now</button>
		{/if}
	</div>
{/snippet}

{#snippet theirDetails(node: FileNode)}
	<p><strong>{statusLabel(node, model.names)}</strong></p>
	<p>{model.names.get(node.owner) ?? 'Someone'}'s file. You {node.level === 'edit' ? 'can edit it' : 'can read it'}; its owner decides who sees it.</p>
	<div class="oxidian-sharing-actions">
		<button onclick={() => model.open(node.path)}>Open</button>
	</div>
{/snippet}

<style>
	.oxidian-sharing {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		min-height: 0;
	}
	.oxidian-sharing-filters {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-2);
		align-items: center;
	}
	.oxidian-sharing-search {
		flex: 1 1 14em;
	}
	.oxidian-sharing-filter.is-active {
		color: var(--interactive-accent);
	}
	.oxidian-sharing-filtering {
		font-size: var(--font-ui-small);
		color: var(--text-muted);
	}
	.oxidian-sharing-clear :global(svg) {
		width: 14px;
		height: 14px;
	}
	.oxidian-sharing-body {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(12em, 2fr);
		gap: var(--size-4-3);
		height: min(60vh, 34em);
	}
	.oxidian-sharing-list {
		position: relative;
		overflow-y: auto;
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-m);
		outline: none;
	}
	.oxidian-sharing-list:focus-visible {
		box-shadow: 0 0 0 2px var(--background-modifier-border-focus);
	}
	.oxidian-sharing-sizer {
		position: relative;
	}
	.oxidian-sharing-row {
		position: absolute;
		left: 0;
		right: 0;
		height: 30px;
		display: flex;
		align-items: center;
		gap: var(--size-2-3);
		padding-right: var(--size-4-2);
		cursor: default;
		border-radius: var(--radius-s);
	}
	.oxidian-sharing-row:hover {
		background: var(--background-modifier-hover);
	}
	.oxidian-sharing-row.is-selected {
		background: var(--background-modifier-active-hover);
	}
	.oxidian-sharing-chevron {
		width: 18px;
		height: 18px;
		padding: 0;
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
	.oxidian-sharing-icon {
		display: inline-flex;
		color: var(--text-muted);
		flex: none;
	}
	.oxidian-sharing-icon :global(svg),
	.oxidian-sharing-chevron :global(svg) {
		width: 14px;
		height: 14px;
	}
	.oxidian-sharing-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxidian-sharing-avatar {
		flex: none;
		width: 18px;
		height: 18px;
		border-radius: 50%;
		background: var(--background-modifier-border);
		font-size: 10px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
	.oxidian-sharing-pill {
		flex: none;
		font-size: var(--font-ui-smaller);
		padding: 0 var(--size-4-2);
		border-radius: var(--radius-l);
		background: var(--background-modifier-hover);
		color: var(--text-muted);
		white-space: nowrap;
	}
	.oxidian-sharing-pill.is-private {
		background: rgba(var(--color-purple-rgb), 0.15);
		color: var(--color-purple);
	}
	.oxidian-sharing-pill.is-mixed,
	.oxidian-sharing-pill.is-limited,
	.oxidian-sharing-pill.is-held,
	.oxidian-sharing-pill.is-new,
	.oxidian-sharing-pill.is-becoming {
		background: rgba(var(--color-orange-rgb), 0.15);
		color: var(--color-orange);
	}
	.oxidian-sharing-pill.is-theirs {
		background: rgba(var(--color-blue-rgb), 0.12);
		color: var(--color-blue);
	}
	.oxidian-sharing-pill.is-menu {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		height: auto;
		box-shadow: none;
		cursor: pointer;
		line-height: inherit;
	}
	.oxidian-sharing-pill.is-menu:hover {
		filter: brightness(1.15);
		outline: 1px solid var(--background-modifier-border-hover);
	}
	.oxidian-sharing-pill.is-locked {
		cursor: default;
	}
	.oxidian-sharing-caret {
		display: inline-flex;
		opacity: 0.7;
	}
	.oxidian-sharing-caret :global(svg) {
		width: 10px;
		height: 10px;
	}
	.oxidian-sharing-device {
		flex: none;
		width: 22px;
		height: 22px;
		padding: 0;
		color: var(--text-faint);
	}
	.oxidian-sharing-device.is-not-here {
		color: var(--text-muted);
	}
	.oxidian-sharing-device :global(svg) {
		width: 14px;
		height: 14px;
	}
	.oxidian-sharing-row.is-not-here .oxidian-sharing-name {
		color: var(--text-faint);
	}
	.oxidian-sharing-details {
		overflow-y: auto;
		font-size: var(--font-ui-small);
	}
	.oxidian-sharing-details h3 {
		margin: 0;
		word-break: break-word;
	}
	.oxidian-sharing-details h4 {
		margin: var(--size-4-3) 0 var(--size-2-1);
	}
	.oxidian-sharing-path,
	.oxidian-sharing-note,
	.oxidian-sharing-hint,
	.oxidian-sharing-empty {
		color: var(--text-muted);
	}
	.oxidian-sharing-error {
		color: var(--text-error);
	}
	.oxidian-sharing-empty {
		padding: var(--size-4-3);
	}
	.oxidian-sharing-actions {
		display: flex;
		gap: var(--size-4-2);
		margin-top: var(--size-4-3);
	}
	@container (max-width: 640px) {
		.oxidian-sharing-body {
			grid-template-columns: 1fr;
		}
	}
	@media (max-width: 640px) {
		.oxidian-sharing-body {
			grid-template-columns: 1fr;
			grid-template-rows: minmax(0, 3fr) minmax(0, 2fr);
		}
	}
</style>
