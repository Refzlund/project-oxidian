<script lang="ts">
	import type { Thread } from '@oxidian/comments/fold'
	import { mentionedIds } from '@oxidian/comments/mentions'
	import Avatar from './components/Avatar.svelte'
	import type { CommentsContext } from './context.svelte'
	import type { CommentHost } from './host'
	import { toTyped } from './mention-text'
	import type { PaneComments } from './pane.svelte'
	import { defaultFilter, filterThreads, inReadingOrder, stateFilters, type PanelFilter } from './panel-filter'
	import type { CommentsRegistry } from './registry.svelte'
	import { exactTime, isUnread, relativeTime } from './when'

	/**
	 * The comments panel (a right-sidebar view): the active file's threads with a search box and filters, Detached
	 * threads with Delete and Place again. Clicking a thread scrolls to it and opens it.
	 */
	interface Props {
		ctx: CommentsContext
		registry: CommentsRegistry<object>
		/** The pane comments of a host (for its anchors in reading order). */
		paneOf: (host: CommentHost) => PaneComments | undefined
		/** Opens a thread's card in its pane. */
		open: (host: CommentHost, thread: string) => void
	}

	let { ctx, registry, paneOf, open }: Props = $props()

	let filter = $state<PanelFilter>({ ...defaultFilter })
	let problem = $state<string | null>(null)

	const host = $derived(registry.active)
	const file = $derived(host ? ctx.store.fileFor(host.path) : null)
	const pane = $derived(host ? paneOf(host) : undefined)
	const detached = $derived(new Set(file?.detached.map((t) => t.id) ?? []))
	const me = $derived(ctx.me().by)
	const shown = $derived.by(() => {
		if (!file) return []
		const order = pane?.anchors.map((a) => a.thread) ?? []
		return filterThreads(inReadingOrder(file.threads, order), filter, { me, detached, nameOf: (by, name) => ctx.look(by, name).name })
	})
	const stateLabels = { open: 'Open', resolved: 'Resolved', all: 'All' } as const

	async function go(thread: Thread) {
		if (!host) return
		problem = null
		if (detached.has(thread.id)) return
		if (await host.reveal(thread.id)) open(host, thread.id)
		else problem = "That thread's place isn't on screen in this view."
	}

	async function placeAgain(thread: Thread) {
		if (!host?.pick || !file) return
		problem = null
		const draft = await host.pick()
		if (!draft) return
		const outcome = await file.placeAgain(host, thread.id, draft).catch((error: unknown) => {
			// REPORT: the host failed to save the anchor; nothing was written.
			console.error(`Oxidian comments: could not place a thread again in ${host.path}`, error)
			return { ok: false as const, reason: `Couldn't save: ${error instanceof Error ? error.message : String(error)}` }
		})
		if (!outcome.ok) problem = outcome.reason
	}

	async function remove(thread: Thread) {
		if (!host || !file) return
		problem = null
		const yes = await ctx.ports.confirm({ title: 'Delete thread?', message: 'Every message in this thread is deleted, for everyone.', confirm: 'Delete thread' })
		if (!yes) return
		const outcome = await file.deleteThread(host, thread.id).catch((error: unknown) => {
			// REPORT: as above.
			console.error(`Oxidian comments: could not delete a thread in ${host.path}`, error)
			return { ok: false as const, reason: `Couldn't save: ${error instanceof Error ? error.message : String(error)}` }
		})
		if (!outcome.ok) problem = outcome.reason
	}
</script>

<div class="oxidian-comments-panel">
	<input class="oxidian-comments-search" type="search" placeholder="Search comments" aria-label="Search comments" bind:value={filter.search} />
	<div class="oxidian-comments-filters" role="toolbar" aria-label="Filters">
		{#each stateFilters as state (state)}
			<button class={['oxidian-comments-chip', { 'is-active': filter.state === state }]} aria-pressed={filter.state === state} onclick={() => (filter.state = state)}>{stateLabels[state]}</button>
		{/each}
		<button class={['oxidian-comments-chip', { 'is-active': filter.mine }]} aria-pressed={filter.mine} onclick={() => (filter.mine = !filter.mine)}>Mine</button>
		<button class={['oxidian-comments-chip', { 'is-active': filter.mentionsMe }]} aria-pressed={filter.mentionsMe} onclick={() => (filter.mentionsMe = !filter.mentionsMe)}>Mentions me</button>
		<button class={['oxidian-comments-chip', { 'is-active': filter.detached }]} aria-pressed={filter.detached} onclick={() => (filter.detached = !filter.detached)}>
			Detached{detached.size ? ` (${detached.size})` : ''}
		</button>
	</div>

	{#if problem}<p class="oxidian-comments-problem" role="alert">{problem}</p>{/if}

	{#if !ctx.settings.enabled}
		<p class="oxidian-comments-empty">Comments are turned off in Oxidian's settings.</p>
	{:else if !host || !file}
		<p class="oxidian-comments-empty">Open a note, drawing, spreadsheet or PDF to see its comments.</p>
	{:else}
		<div class="oxidian-comments-list">
			{#each shown as thread (thread.id)}
				{@const first = thread.messages[0]}
				{@const author = ctx.look(first?.by ?? thread.by, first?.name ?? thread.name)}
				{@const replies = Math.max(0, thread.messages.length - 1)}
				{@const isDetached = detached.has(thread.id)}
				<div class={['oxidian-comments-row', { 'is-resolved': thread.resolved, 'is-detached': isDetached }]}>
					<button class="oxidian-comments-row-main" disabled={isDetached} onclick={() => void go(thread)}>
						<span class="oxidian-comments-card-head">
							<Avatar {author} />
							<span class="oxidian-comments-name">{author.name}</span>
							<time class="oxidian-comments-time" datetime={thread.at} title={exactTime(thread.at)}>{relativeTime(thread.at, Date.now())}</time>
							{#if isUnread(thread, ctx.seen.get(thread.id), me)}<span class="oxidian-comments-unread" aria-label="Unread"></span>{/if}
						</span>
						<span class="oxidian-comments-preview-text">{first ? toTyped(first.text).text : ''}</span>
						<span class="oxidian-comments-replies">
							{#if replies}{replies} {replies === 1 ? 'reply' : 'replies'}{/if}
							{#if thread.resolved}<span class="oxidian-comments-resolved-tag">Resolved</span>{/if}
							{#if thread.messages.some((m) => mentionedIds(m.text).includes(me))}<span class="oxidian-comments-resolved-tag">Mentions you</span>{/if}
						</span>
					</button>
					{#if isDetached}
						<div class="oxidian-comments-row-actions">
							{#if host.pick}
								<button disabled={!!pane?.cannotWrite} onclick={() => void placeAgain(thread)}>Place again</button>
							{/if}
							{#if file.isStarter(thread.id)}
								<button class="mod-warning" disabled={!!pane?.cannotWrite} onclick={() => void remove(thread)}>Delete</button>
							{/if}
						</div>
					{/if}
				</div>
			{:else}
				<p class="oxidian-comments-empty">{file.threads.length ? 'No threads match.' : 'No comments in this file yet.'}</p>
			{/each}
		</div>
	{/if}
</div>
