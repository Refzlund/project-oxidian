<script lang="ts">
	import type { Thread } from '@oxidian/comments/fold'
	import type { CommentsContext } from '../context.svelte'
	import { toTyped } from '../mention-text'
	import { exactTime, relativeTime } from '../when'
	import Avatar from './Avatar.svelte'

	/**
	 * A thread in short: its first message (two lines), author, time and reply count. The hover preview of a
	 * pin, and each closed card in a gutter (then clickable).
	 */
	interface Props {
		thread: Thread
		ctx: CommentsContext
		unread?: boolean
		/** Clicking opens the thread; absent for a hover preview, which isn't clickable. */
		onopen?: () => void
		onhover?: (inside: boolean) => void
	}

	let { thread, ctx, unread = false, onopen, onhover }: Props = $props()

	const first = $derived(thread.messages[0])
	const author = $derived(ctx.look(first?.by ?? thread.by, first?.name ?? thread.name))
	const text = $derived(first ? toTyped(first.text).text : '')
	const replies = $derived(Math.max(0, thread.messages.length - 1))
	const at = $derived(first?.at ?? thread.at)
</script>

{#snippet body()}
	<span class="oxidian-comments-card-head">
		<Avatar {author} />
		<span class="oxidian-comments-name">{author.name}</span>
		<time class="oxidian-comments-time" datetime={at} title={exactTime(at)}>{relativeTime(at, Date.now())}</time>
		{#if unread}<span class="oxidian-comments-unread" aria-label="Unread"></span>{/if}
	</span>
	<span class="oxidian-comments-preview-text">{text}</span>
	{#if replies > 0 || thread.resolved}
		<span class="oxidian-comments-replies">
			{#if replies > 0}{replies} {replies === 1 ? 'reply' : 'replies'}{/if}
			{#if thread.resolved}<span class="oxidian-comments-resolved-tag">Resolved</span>{/if}
		</span>
	{/if}
{/snippet}

{#if onopen}
	<button
		class={['oxidian-comments-card', 'oxidian-comments-preview', { 'is-resolved': thread.resolved }]}
		onclick={(event) => {
			event.stopPropagation()
			onopen()
		}}
		onpointerenter={() => onhover?.(true)}
		onpointerleave={() => onhover?.(false)}
	>
		{@render body()}
	</button>
{:else}
	<div class={['oxidian-comments-card', 'oxidian-comments-preview', { 'is-resolved': thread.resolved }]} role="tooltip">
		{@render body()}
	</div>
{/if}
