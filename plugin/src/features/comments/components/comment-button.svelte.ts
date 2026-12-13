import { mount, unmount } from 'svelte'
import CommentButton from './CommentButton.svelte'

/*
	──────────────────────────────
	   The "Add comment" button, wired
	──────────────────────────────
	Mounting `CommentButton.svelte` from plain code: a note's format bar is built without Svelte. (Opening
	the panel, its right-click, is `open-panel.ts`: modules tests import can't import a component.)
*/

/** What `CommentButton.svelte` takes. */
export interface CommentButtonProps {
	/** `round`: beside a note's formatting button; `bar`: in a tool bar. */
	look: 'round' | 'bar'
	/** Nothing can be commented now: dimmed, a click does nothing. */
	dimmed?: boolean
	/** The Comment tool is picked. */
	active?: boolean
	/** What a click does, for its name and tooltip. */
	does?: string
	/** A click: adds a comment. */
	onadd: () => void
	/** A right-click or long-press: opens the comments panel. */
	onpanel: () => void
}

/** A mounted button, changed in place or taken away. */
export interface MountedCommentButton {
	/** Changes what it shows (`dimmed`, `active`). */
	update(change: Partial<CommentButtonProps>): void
	destroy(): void
}

/**
 * @description Mounts the button from plain code (not a Svelte component), into `target` before `anchor`.
 * @param props - its first props; `update` changes them afterwards
 */
export function mountCommentButton(target: Element, props: CommentButtonProps, anchor?: Element): MountedCommentButton {
	const shown = $state({ ...props })
	const component = mount(CommentButton, { target, anchor, props: shown })
	return {
		update: (change) => void Object.assign(shown, change),
		destroy: () => void unmount(component)
	}
}
