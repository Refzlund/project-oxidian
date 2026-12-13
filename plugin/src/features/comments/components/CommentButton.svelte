<script lang="ts">
	import { setIcon } from 'obsidian'

	/**
	 * The "Add comment" button every place comments live shows by its tools: a drawing's tool bar, a sheet's
	 * toolbar, beside a note's round formatting button. A click adds a comment (a drawing's or a sheet's Comment
	 * tool, a note's selection); a right-click, or a long-press on a phone, opens the comments panel. The place
	 * leaves it out while comments are turned off.
	 *
	 * → GOTCHA: dimmed, not `disabled`: a disabled button gets no right-click, and the panel is still wanted
	 *   when nothing can be commented (a note with no text selected).
	 * → A press keeps the focus where it was (a note's selection, a sheet's grid), as the format bar's do.
	 */
	interface Props {
		/** `round`: the notes' round corner button (`.oxidian-format-toggle`'s look). `bar`: an icon in a tool bar. */
		look: 'round' | 'bar'
		/** Nothing can be commented now (a note with no text selected): dimmed, and a click does nothing. */
		dimmed?: boolean
		/** The Comment tool is picked (drawings, sheets): shown pressed. */
		active?: boolean
		/** What a click does, for its name and tooltip (the place's own words, with its key). */
		does?: string
		/** A click: adds a comment. */
		onadd: () => void
		/** A right-click or a long-press: opens the comments panel. */
		onpanel: () => void
	}

	let { look, dimmed = false, active = false, does = 'Add comment', onadd, onpanel }: Props = $props()

	/** How long a finger is held before it's a long-press (as the format bar's buttons). */
	const longPressMs = 500

	let timer: ReturnType<typeof setTimeout> | undefined
	/** The press was a long-press: the click that ends it adds nothing. */
	let longPressed = false

	const cancel = () => clearTimeout(timer)
	// (Taken away mid-press: no panel opens after the button has gone.)
	$effect(() => cancel)

	function onPointerDown(event: PointerEvent) {
		event.preventDefault()
		longPressed = false
		if (event.pointerType !== 'touch') return
		timer = setTimeout(() => {
			longPressed = true
			onpanel()
		}, longPressMs)
	}

	function onContextMenu(event: MouseEvent) {
		event.preventDefault()
		event.stopPropagation()
		cancel()
		// (A long-press on Android sends this before the timer: the panel once, not twice.)
		if (!longPressed) onpanel()
		longPressed = (event as PointerEvent).pointerType === 'touch' || longPressed
	}

	function onClick(event: MouseEvent) {
		event.preventDefault()
		if (longPressed || dimmed) return
		onadd()
	}

	const label = $derived(`${does}${dimmed ? ': select some text first' : ''} (right-click: comments panel)`)
</script>

<button
	type="button"
	class={['oxidian-comment-button', 'clickable-icon', `is-${look}`, { 'is-active': active, 'is-disabled': dimmed }]}
	aria-label={label}
	aria-pressed={look === 'bar' ? active : undefined}
	aria-disabled={dimmed ? 'true' : undefined}
	data-tooltip-position="top"
	onpointerdown={onPointerDown}
	onmousedown={(event) => event.preventDefault()}
	onpointerup={cancel}
	onpointerleave={cancel}
	onpointercancel={cancel}
	onclick={onClick}
	oncontextmenu={onContextMenu}
	{@attach (el) => setIcon(el, 'message-square-plus')}
></button>
