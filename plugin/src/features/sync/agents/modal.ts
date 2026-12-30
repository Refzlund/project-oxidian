import { Modal, type App } from 'obsidian'
import { mount, unmount } from 'svelte'
import AgentsWindow from './AgentsWindow.svelte'
import LanesWindow from './LanesWindow.svelte'
import type { Screen } from './model.svelte'
import type { AgentPorts } from './ports'
import { holdsWhileOpen } from '../../../shared/held-work'

/** A window showing one Svelte component, unmounted as it closes. */
abstract class ComponentModal extends Modal {
	#component: ReturnType<typeof mount> | null = null

	constructor(
		app: App,
		private readonly closed: () => void
	) {
		super(app)
	}

	/** The window's dealings, where opening a file closes the window: it would be in front of the file. */
	protected closing(ports: AgentPorts): AgentPorts {
		return {
			...ports,
			open: (path) => {
				const opened = ports.open(path)
				if (opened) this.close()
				return opened
			}
		}
	}

	/** Mounts the window's content. */
	protected abstract content(target: HTMLElement): ReturnType<typeof mount>

	onOpen() {
		holdsWhileOpen(this, 'an AI access, or a lane, being looked at')
		this.modalEl.addClass('oxidian-agents-modal')
		this.#component = this.content(this.contentEl)
	}

	onClose() {
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.contentEl.empty()
		this.closed()
	}
}

/** The AI access window, opened at a screen (`Screen`). The key it may show goes with it as it closes. */
export class AgentsModal extends ComponentModal {
	/** @param closed - the lists elsewhere are fetched again: what was looked at is no longer new */
	constructor(
		app: App,
		private readonly ports: AgentPorts,
		private readonly at: Screen,
		private readonly lanes: () => void,
		closed: () => void
	) {
		super(app, closed)
	}

	protected content(target: HTMLElement) {
		this.setTitle('AI access')
		return mount(AgentsWindow, { target, props: { ports: this.closing(this.ports), at: this.at, onlanes: this.lanes } })
	}
}

/** The lanes window, opened at a lane if one is named. */
export class LanesModal extends ComponentModal {
	constructor(
		app: App,
		private readonly ports: AgentPorts,
		private readonly laneId: string | undefined,
		closed: () => void
	) {
		super(app, closed)
	}

	protected content(target: HTMLElement) {
		this.setTitle('Lanes')
		return mount(LanesWindow, { target, props: { ports: this.closing(this.ports), at: { laneId: this.laneId } } })
	}
}
