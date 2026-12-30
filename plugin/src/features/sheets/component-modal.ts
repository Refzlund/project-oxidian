import { Modal, type App } from 'obsidian'
import { mount, unmount, type Component } from 'svelte'
import { ignoreHeldEnter } from '../../shared/held-enter'
import { holdsWhileOpen } from '../../shared/held-work'

/** The prop every dialog component gets: call it with the answer (null for none), and the dialog closes. */
export interface Finishing<Result> {
	finish(result: Result | null): void
}

/** What a dialog component finishes with: its `finish` argument (null among it). */
type Answer<Props extends Finishing<never>> = Parameters<Props['finish']>[0]

/**
 * Opens an Obsidian modal showing a Svelte component, and resolves with what the component finishes
 * with: null when it finishes with nothing, or the modal is closed (Escape, the cross, a click outside).
 * A held Enter presses none of its buttons.
 *
 * @param props - The component's props but `finish`, which this supplies.
 * @param className - A class for the modal, for its size.
 */
export function askWith<Props extends Finishing<never>>(app: App, title: string, component: Component<Props>, props: Omit<Props, 'finish'>, className?: string): Promise<Answer<Props>> {
	return new Promise((resolve) => {
		let answer: Answer<Props> = null
		const modal = new Modal(app)
		modal.setTitle(title)
		if (className) modal.modalEl.addClass(className)
		const finish = (result: Answer<Props>) => {
			answer = result
			modal.close()
		}
		// (The Enter that opened this may still be held down, and a component may put the focus on a button.)
		modal.contentEl.addEventListener('keydown', ignoreHeldEnter)
		const instance = mount(component, { target: modal.contentEl, props: { ...props, finish } as Props })
		modal.onClose = () => {
			void unmount(instance)
			resolve(answer)
		}
		holdsWhileOpen(modal, 'a dialog being filled in')
		modal.open()
	})
}
