<script lang="ts">
	import type { MessageLine } from '@oxidian/comments/lines'
	import { Menu } from 'obsidian'
	import type { CommentsContext } from '../context.svelte'
	import { exactTime, relativeTime } from '../when'
	import Avatar from './Avatar.svelte'
	import ReplyBox from './ReplyBox.svelte'

	/**
	 * One message in a thread card: avatar, name, relative time (exact on hover) and the text rendered as Markdown.
	 * Your own have Edit and Delete in their `···`.
	 */
	interface Props {
		message: MessageLine
		ctx: CommentsContext
		/** The file the thread is in, for links in the text. */
		path: string
		own: boolean
		/** Why nothing can be written now (editing is then not offered). */
		cannotWrite: string | null
		onedit: (text: string) => Promise<boolean>
		ondelete: () => void
	}

	let { message, ctx, path, own, cannotWrite, onedit, ondelete }: Props = $props()

	const author = $derived(ctx.look(message.by, message.name))
	let editing = $state(false)

	function openMenu(event: MouseEvent) {
		const menu = new Menu()
		menu.addItem((item) => item.setTitle('Edit').setIcon('pencil').setDisabled(!!cannotWrite).onClick(() => (editing = true)))
		menu.addItem((item) => item.setTitle('Delete').setIcon('trash-2').setWarning(true).setDisabled(!!cannotWrite).onClick(ondelete))
		menu.showAtMouseEvent(event)
	}
</script>

<div class="oxidian-comments-message">
	<div class="oxidian-comments-card-head">
		<Avatar {author} />
		<span class="oxidian-comments-name">{author.name}</span>
		<time class="oxidian-comments-time" datetime={message.at} title={exactTime(message.at)}>{relativeTime(message.at, Date.now())}</time>
		{#if message.edited}<span class="oxidian-comments-edited" title={exactTime(message.edited)}>(edited)</span>{/if}
		{#if own && !editing}
			<button class="clickable-icon oxidian-comments-icon oxidian-comments-more" aria-label="Message options" onclick={openMenu}>···</button>
		{/if}
	</div>
	{#if editing}
		<ReplyBox
			{ctx}
			{path}
			initial={message.text}
			placeholder="Edit message"
			focus
			sendLabel="Save"
			disabled={cannotWrite}
			onsend={async (text) => {
				const done = await onedit(text)
				if (done) editing = false
				return done
			}}
			oncancel={() => (editing = false)}
		/>
	{:else}
		<div class="oxidian-comments-message-text markdown-rendered" {@attach (el) => ctx.ports.render(el, message.text, path)}></div>
	{/if}
</div>
