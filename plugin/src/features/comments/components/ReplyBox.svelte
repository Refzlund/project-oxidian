<script lang="ts">
	import type { Person } from '@oxidian/protocol'
	import { setIcon } from 'obsidian'
	import { untrack } from 'svelte'
	import type { CommentsContext } from '../context.svelte'
	import { mentionQuery, toStored, toTyped, type PickedMention } from '../mention-text'
	import EmojiPicker from './EmojiPicker.svelte'
	import MentionList from './MentionList.svelte'
	import { holdsWork } from '../../../shared/held-work'

	/**
	 * The box a message is typed in: Enter sends, Shift+Enter makes a new line, `@` lists people to mention, and
	 * the smiley opens the emoji picker. Also used to edit a message. Keys typed here never reach the view under it.
	 */
	interface Props {
		ctx: CommentsContext
		/** A stored text to start from (editing a message). */
		initial?: string
		/** The file the message goes into: the `@` list greys people who can't see it. */
		path?: string
		placeholder?: string
		focus?: boolean
		/** Why nothing can be sent now; the box is disabled and says so. */
		disabled?: string | null
		sendLabel?: string
		/** Sends the stored text (mentions written out); resolves whether it was written, to empty the box. */
		onsend: (text: string) => Promise<boolean>
		/** Escape in an empty box, or Cancel while editing. */
		oncancel?: () => void
	}

	let { ctx, initial = '', path, placeholder = 'Reply', focus = false, disabled = null, sendLabel = 'Send', onsend, oncancel }: Props = $props()

	// The box starts from `initial` once; it is the user's text from then on.
	const start = untrack(() => toTyped(initial))
	let text = $state(start.text)
	let picked: PickedMention[] = start.picked
	let caret = $state(start.text.length)
	let sending = $state(false)
	let emojiOpen = $state(false)
	let active = $state(0)
	let dismissedAt = $state<number | null>(null)
	let field: HTMLTextAreaElement | undefined = $state()

	const query = $derived(dismissedAt === caret ? null : mentionQuery(text.slice(0, caret)))
	const people = $derived(query === null ? [] : ctx.mentionable(query))

	$effect(() => {
		if (focus) field?.focus()
	})

	$effect(() => holdsWork('a comment being written', () => text !== start.text && (initial !== '' || text.trim() !== '')))

	/** Replaces the text between `from` and the caret with `insert`, leaving the caret after it. */
	function insertAt(from: number, insert: string) {
		text = text.slice(0, from) + insert + text.slice(caret)
		const at = from + insert.length
		caret = at
		requestAnimationFrame(() => {
			field?.focus()
			field?.setSelectionRange(at, at)
		})
	}

	function pick(person: Person) {
		if (query === null) return
		if (!picked.some((p) => p.id === person.personId)) picked = [...picked, { name: person.name, id: person.personId }]
		insertAt(caret - query.length - 1, `@${person.name} `)
		active = 0
	}

	async function send() {
		const stored = toStored(text, picked).trim()
		if (!stored || sending || disabled) return
		sending = true
		try {
			if (await onsend(stored)) {
				text = ''
				picked = []
				caret = 0
			}
		} finally {
			sending = false
		}
	}

	function onkeydown(event: KeyboardEvent) {
		// The view under the card (a drawing's tools, a sheet's keys) must not act on what's typed here.
		event.stopPropagation()
		if (event.isComposing) return
		// A held Enter picks nobody and sends nothing: it may still be the one on "Mention someone" or on a menu's "Edit". New lines go on.
		if (event.key === 'Enter' && event.repeat && (people.length || !event.shiftKey)) {
			event.preventDefault()
			return
		}
		if (people.length) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault()
				active = (active + (event.key === 'ArrowDown' ? 1 : people.length - 1)) % people.length
				return
			}
			if (event.key === 'Enter' || event.key === 'Tab') {
				event.preventDefault()
				pick(people[Math.min(active, people.length - 1)])
				return
			}
			if (event.key === 'Escape') {
				event.preventDefault()
				dismissedAt = caret
				return
			}
		}
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault()
			void send()
		} else if (event.key === 'Escape' && (!text.trim() || initial)) {
			event.preventDefault()
			oncancel?.()
		}
	}

	/** Draws one of the theme's icons into a button. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

	const followCaret = () => (caret = field?.selectionStart ?? text.length)
</script>

<div class={['oxidian-comments-reply', { 'is-disabled': !!disabled }]}>
	{#if disabled}<p class="oxidian-comments-problem">{disabled}</p>{/if}
	<textarea
		bind:this={field}
		bind:value={text}
		class="oxidian-comments-reply-text"
		rows="1"
		{placeholder}
		aria-label={placeholder}
		disabled={!!disabled}
		{onkeydown}
		onkeyup={(event) => {
			event.stopPropagation()
			followCaret()
		}}
		oninput={() => {
			followCaret()
			active = 0
		}}
		onclick={followCaret}
	></textarea>
	{#if people.length || (query !== null && query.length > 0)}
		<MentionList {ctx} {people} {path} active={Math.min(active, Math.max(0, people.length - 1))} onpick={pick} />
	{/if}
	<div class="oxidian-comments-reply-actions">
		<!-- (Two theme icons of one size: a text ☺ and @ never matched, each its own font's height.) -->
		<button class="clickable-icon oxidian-comments-icon oxidian-comments-tool" aria-label="Emoji" disabled={!!disabled} onclick={() => (emojiOpen = !emojiOpen)} {@attach icon('smile')}></button>
		<button
			class="clickable-icon oxidian-comments-icon oxidian-comments-tool"
			aria-label="Mention someone"
			disabled={!!disabled}
			onclick={() => {
				const before = text.slice(0, caret)
				insertAt(caret, before && !/\s$/.test(before) ? ' @' : '@')
				dismissedAt = null
			}}
			{@attach icon('at-sign')}
		></button>
		{#if oncancel && initial}
			<button class="oxidian-comments-text-button" onclick={() => oncancel?.()}>Cancel</button>
		{/if}
		<button class="mod-cta oxidian-comments-send" aria-label={sendLabel} disabled={!!disabled || sending || !text.trim()} onclick={() => void send()}>{sendLabel}</button>
	</div>
	{#if emojiOpen}
		<EmojiPicker
			onpick={(emoji) => {
				emojiOpen = false
				insertAt(caret, emoji)
			}}
			onclose={() => {
				emojiOpen = false
				field?.focus()
			}}
		/>
	{/if}
</div>
