<script lang="ts">
	import type { Thread } from '@oxidian/comments/fold'
	import { Menu, setIcon } from 'obsidian'
	import type { PaneComments } from '../pane.svelte'
	import Message from './Message.svelte'
	import ReplyBox from './ReplyBox.svelte'

	/**
	 * An open thread: the header (`<` `>` step through the file's open threads, `···` Delete thread for its starter,
	 * ✓ resolves, × closes), its messages, and the reply box. With no thread it's a new thread's card: nothing is
	 * written until its first message is sent.
	 */
	interface Props {
		pane: PaneComments
		/** The open thread; null for a draft. */
		thread: Thread | null
	}

	let { pane, thread }: Props = $props()

	const ctx = $derived(pane.ctx)
	const file = $derived(pane.file)
	const canStep = $derived(!!thread && pane.stepOrder.length > (thread.resolved ? 0 : 1))
	const starter = $derived(!!thread && !!file?.isStarter(thread.id))
	const newest = $derived(thread?.messages.at(-1)?.at)
	/** Draws one of the theme's icons into a button. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
	// Named by a hidden span, not `aria-label`: Obsidian shows an aria-label as a tooltip over the whole card.
	const labelId = $props.id()

	// New messages arriving while the card is open are seen.
	$effect(() => {
		if (newest) pane.markSeen()
	})

	function openMenu(event: MouseEvent) {
		const menu = new Menu()
		menu.addItem((item) =>
			item
				.setTitle('Delete thread')
				.setIcon('trash-2')
				.setWarning(true)
				.setDisabled(!!pane.cannotWrite)
				.onClick(async () => {
					const yes = await ctx.ports.confirm({ title: 'Delete thread?', message: 'Every message in this thread is deleted, for everyone.', confirm: 'Delete thread' })
					if (yes) await pane.deleteThread()
				})
		)
		menu.showAtMouseEvent(event)
	}
</script>

<div
	class={['oxidian-comments-card', 'oxidian-comments-thread', { 'is-resolved': thread?.resolved }]}
	role="dialog"
	aria-labelledby={labelId}
	tabindex="-1"
	onkeydown={(event) => {
		event.stopPropagation()
		if (event.key === 'Escape') {
			event.preventDefault()
			pane.close()
		}
	}}
	onpointerdown={(event) => event.stopPropagation()}
>
	<span id={labelId} class="oxidian-comments-sr-only">{thread ? 'Comment thread' : 'New comment'}</span>
	<div class="oxidian-comments-header">
		{#if thread}
			<button class="clickable-icon oxidian-comments-icon oxidian-comments-step" aria-label="Previous thread" disabled={!canStep} onclick={() => void pane.step(-1)} {@attach icon('chevron-left')}></button>
			<button class="clickable-icon oxidian-comments-icon oxidian-comments-step" aria-label="Next thread" disabled={!canStep} onclick={() => void pane.step(1)} {@attach icon('chevron-right')}></button>
			<span class="oxidian-comments-header-gap"></span>
			{#if starter}
				<button class="clickable-icon oxidian-comments-icon" aria-label="Thread options" onclick={openMenu} {@attach icon('more-horizontal')}></button>
			{/if}
			{#if thread.resolved}
				<button class="oxidian-comments-text-button" disabled={!!pane.cannotWrite} onclick={() => void pane.reopen()}>Reopen</button>
			{:else}
				<button class="clickable-icon oxidian-comments-icon" aria-label="Resolve" disabled={!!pane.cannotWrite} onclick={() => void pane.resolve()} {@attach icon('check')}></button>
			{/if}
		{:else}
			<span class="oxidian-comments-header-title">New comment</span>
			<span class="oxidian-comments-header-gap"></span>
		{/if}
		<button class="clickable-icon oxidian-comments-icon" aria-label="Close" onclick={pane.close} {@attach icon('x')}></button>
	</div>

	{#if thread}
		<div class="oxidian-comments-messages">
			{#each thread.messages as message (message.id)}
				<Message
					{message}
					{ctx}
					path={pane.host.path}
					own={!!file?.isOwn(message.id)}
					cannotWrite={pane.cannotWrite}
					onedit={(text) => pane.editMessage(message.id, text)}
					ondelete={() => void pane.deleteMessage(message.id)}
				/>
			{/each}
		</div>
	{/if}

	{#if pane.problem && pane.problem !== pane.cannotWrite}<p class="oxidian-comments-problem" role="alert">{pane.problem}</p>{/if}
	<ReplyBox {ctx} path={pane.host.path} placeholder={thread ? 'Reply' : 'Add a comment'} focus={!thread || pane.focusReply} disabled={pane.cannotWrite} onsend={pane.send} oncancel={pane.close} />
</div>
