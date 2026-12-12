import { ItemView, type WorkspaceLeaf } from 'obsidian'
import { mount, unmount, type ComponentProps } from 'svelte'
import Panel from './Panel.svelte'

export const commentsViewType = 'oxidian-comments'

/** The comments panel: a sidebar view drawing `Panel.svelte` for the file the registry follows. */
export class CommentsPanelView extends ItemView {
	#panel: ReturnType<typeof mount> | null = null

	/** @param props - what the panel reads: the shared state, the registry and the comments UI */
	constructor(
		leaf: WorkspaceLeaf,
		private readonly props: ComponentProps<typeof Panel>
	) {
		super(leaf)
	}

	getViewType() {
		return commentsViewType
	}

	getDisplayText() {
		return 'Comments'
	}

	getIcon() {
		return 'message-square'
	}

	async onOpen() {
		this.contentEl.empty()
		this.contentEl.addClass('oxidian-comments-panel-view')
		this.#panel = mount(Panel, { target: this.contentEl, props: this.props })
	}

	async onClose() {
		if (this.#panel) void unmount(this.#panel)
		this.#panel = null
	}
}
