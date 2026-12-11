import { ItemView, Platform, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian'
import { displayAddress, embedUrl, mapsLink, type Place } from './geo'

export const mapViewType = 'oxidian-map'

export interface MapViewState extends Record<string, unknown> {
	address: string
	lat?: number
	lng?: number
}

const placeOf = (state: MapViewState): Place => ({
	address: state.address,
	coordinates: typeof state.lat === 'number' && typeof state.lng === 'number' ? { lat: state.lat, lng: state.lng } : undefined
})

type WebviewElement = HTMLElement & {
	src: string
	partition: string
	allowpopups: boolean
	reload?(): void
	loadURL?(url: string): Promise<void>
}

const googleMapsHome = 'https://www.google.com/maps'

/** Goes to `url`, even when the pane was moved elsewhere since (the `src` attribute alone wouldn't). */
function navigate(webview: WebviewElement, url: string) {
	if (!webview.loadURL) {
		webview.setAttribute('src', url)
		return
	}
	try {
		// (It rejects when a newer navigation replaces this one; nothing to do then.)
		void webview.loadURL(url).catch(() => {})
		// An address still waiting for the start-up is older than this one.
		delete webview.dataset.pendingUrl
	} catch {
		// Still starting up (loadURL throws, and a new `src` would be ignored): go there once it's ready,
		// to the newest address asked for by then.
		const waiting = webview.dataset.pendingUrl !== undefined
		webview.dataset.pendingUrl = url
		if (waiting) return
		webview.addEventListener(
			'dom-ready',
			() => {
				const pending = webview.dataset.pendingUrl
				delete webview.dataset.pendingUrl
				if (pending) void webview.loadURL?.(pending).catch(() => {})
			},
			{ once: true }
		)
	}
}

/**
 * Google Maps in a pane. On desktop it is the full Google Maps site, in a webview like Obsidian's own
 * Web viewer (same browser session, so a Google sign-in is shared); on a phone, where there are no
 * webviews, Google's embeddable map, with a button for the Maps app.
 */
export class MapView extends ItemView {
	#state: MapViewState = { address: '' }
	#frame: HTMLElement | null = null

	constructor(leaf: WorkspaceLeaf) {
		super(leaf)
		this.navigation = false
	}

	getViewType() {
		return mapViewType
	}

	getDisplayText() {
		return this.#state.address ? `Map: ${displayAddress(this.#state.address)}` : 'Google Maps'
	}

	getIcon() {
		return 'lucide-map'
	}

	async onOpen() {
		this.contentEl.addClass('oxidian-map-view')
		this.addAction('lucide-external-link', 'Open in the browser', () => {
			window.open(this.#state.address ? mapsLink(placeOf(this.#state)) : googleMapsHome)
		})
		this.addAction('lucide-rotate-cw', 'Reload', () => this.#load(true))
		// Nothing is loaded yet: Obsidian passes the address (setState) right after opening the view, and a
		// webview keeps the first address it was given while it starts up.
	}

	async onClose() {
		this.#frame?.remove()
		this.#frame = null
	}

	getState(): Record<string, unknown> {
		return { ...this.#state }
	}

	async setState(state: unknown, result: ViewStateResult) {
		const next = state as Partial<MapViewState> | null
		if (next && typeof next.address === 'string') {
			this.#state = {
				address: next.address,
				lat: typeof next.lat === 'number' ? next.lat : undefined,
				lng: typeof next.lng === 'number' ? next.lng : undefined
			}
		}
		// Also without an address: the first state is where the pane starts (Google Maps itself).
		this.#load()
		// Obsidian reads the tab's title from getDisplayText.
		;(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.()
		await super.setState(state, result)
	}

	#load(force = false) {
		const { contentEl } = this
		const place = placeOf(this.#state)
		if (Platform.isDesktopApp) {
			// Without an address: Google Maps itself, to search there.
			const url = place.address ? mapsLink(place) : googleMapsHome
			const existing = this.#frame as WebviewElement | null
			if (existing && existing.tagName === 'WEBVIEW') {
				if (force && existing.reload) {
					try {
						existing.reload()
					} catch {
						// Still starting up: it is loading anyway.
					}
				} else navigate(existing, url)
				return
			}
			contentEl.empty()
			const partition = (this.app as unknown as { getWebviewPartition?: () => string }).getWebviewPartition?.()
			this.#frame = createWebview(contentEl, url, partition)
		} else if (!place.address) {
			this.#frame = null
			contentEl.empty()
			const empty = contentEl.createDiv({ cls: 'oxidian-map-view-empty' })
			setIcon(empty.createDiv(), 'lucide-map')
			empty.createDiv({ text: 'Click an address to show it here.' })
			const button = empty.createEl('button', { cls: 'mod-cta', text: 'Open Google Maps' })
			button.addEventListener('click', () => window.open(googleMapsHome))
		} else {
			contentEl.empty()
			const wrapper = contentEl.createDiv({ cls: 'oxidian-map-view-mobile' })
			const iframe = wrapper.createEl('iframe', {
				cls: 'oxidian-map-view-frame',
				attr: { src: embedUrl(place, 15), loading: 'lazy', referrerpolicy: 'no-referrer-when-downgrade', allowfullscreen: '' }
			})
			this.#frame = iframe
			const button = wrapper.createEl('button', { cls: 'mod-cta', text: 'Open in Google Maps' })
			button.addEventListener('click', () => window.open(mapsLink(place)))
		}
	}
}

function createWebview(parent: HTMLElement, url: string, partition: string | undefined): HTMLElement {
	const doc = parent.ownerDocument
	const webview = doc.createElement('webview') as WebviewElement
	webview.addClass('oxidian-map-view-frame')
	webview.allowpopups = true
	// Like Obsidian's Web viewer and canvas web pages: the vault's own browser session.
	if (partition) {
		try {
			const electron = (window as unknown as { require?: (m: string) => { ipcRenderer?: { send(...a: unknown[]): void } } }).require?.(
				'electron'
			)
			electron?.ipcRenderer?.send('create-browser-session', partition, null)
		} catch {
			// The default session works too, just without the Web viewer's sign-ins.
		}
		webview.partition = partition
	}
	webview.setAttribute('src', url)
	parent.append(webview)
	return webview
}
