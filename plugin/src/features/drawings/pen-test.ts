import { ItemView, Notice, Platform } from 'obsidian'

export const penTestViewType = 'oxidian-pen-test'

interface Sample {
	type: string
	pressure: number
	tiltX: number
	tiltY: number
	twist: number
	buttons: number
	width: number
	height: number
	coalesced: number
}

/**
 * A pane for checking what a pen reports inside Obsidian on this device (the "How pens behave in
 * Obsidian" spike): draws the raw points and lists pressure, tilt, buttons and how many points arrive.
 * "Copy report" puts a summary on the clipboard.
 */
export class PenTestView extends ItemView {
	#samples: Sample[] = []
	#counts = new Map<string, number>()
	#log!: HTMLElement
	#canvas!: HTMLCanvasElement

	getViewType() {
		return penTestViewType
	}
	getDisplayText() {
		return 'Pen test'
	}
	getIcon() {
		return 'lucide-pen-tool'
	}

	async onOpen() {
		const root = this.contentEl
		root.empty()
		root.addClass('oxidian-pen-test')
		root.createEl('p', { text: 'Draw here with a pen, a finger and a mouse, rest your hand on the screen, and try the eraser end and side buttons. Then press Copy report and paste it into the spike note.' })
		const bar = root.createDiv({ cls: 'oxidian-pen-test-bar' })
		bar.createEl('button', { text: 'Copy report', cls: 'mod-cta' }).addEventListener('click', () => void this.#copy())
		bar.createEl('button', { text: 'Clear' }).addEventListener('click', () => this.#clear())
		this.#canvas = root.createEl('canvas', { cls: 'oxidian-pen-test-canvas' })
		this.#log = root.createEl('pre', { cls: 'oxidian-pen-test-log' })
		const canvas = this.#canvas
		canvas.style.touchAction = 'none'
		const resize = () => {
			canvas.width = canvas.clientWidth * devicePixelRatio
			canvas.height = canvas.clientHeight * devicePixelRatio
		}
		this.registerDomEvent(window, 'resize', resize)
		window.setTimeout(resize, 0)
		const ctx = canvas.getContext('2d')!
		const down = new Set<number>()
		const handle = (e: PointerEvent) => {
			e.preventDefault()
			if (e.type === 'pointerdown') {
				down.add(e.pointerId)
				canvas.setPointerCapture(e.pointerId)
			}
			if (e.type === 'pointerup' || e.type === 'pointercancel') down.delete(e.pointerId)
			this.#counts.set(`${e.pointerType} ${e.type}`, (this.#counts.get(`${e.pointerType} ${e.type}`) ?? 0) + 1)
			if (e.type === 'pointermove' && !down.has(e.pointerId)) return
			const events = e.type === 'pointermove' && typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e]
			const r = canvas.getBoundingClientRect()
			for (const ev of events.length ? events : [e]) {
				const x = (ev.clientX - r.left) * devicePixelRatio
				const y = (ev.clientY - r.top) * devicePixelRatio
				ctx.fillStyle = ev.pointerType === 'pen' ? (ev.buttons & 32 ? 'red' : 'royalblue') : ev.pointerType === 'touch' ? 'orange' : 'gray'
				const size = 1 + (ev.pressure || 0.5) * 6 * devicePixelRatio
				ctx.beginPath()
				ctx.arc(x, y, size, 0, Math.PI * 2)
				ctx.fill()
			}
			const sample: Sample = {
				type: e.pointerType,
				pressure: e.pressure,
				tiltX: e.tiltX,
				tiltY: e.tiltY,
				twist: e.twist,
				buttons: e.buttons,
				width: e.width,
				height: e.height,
				coalesced: events.length
			}
			this.#samples.push(sample)
			if (this.#samples.length > 5000) this.#samples.shift()
			this.#log.setText(
				`${e.type} ${e.pointerType} id ${e.pointerId}\npressure ${e.pressure.toFixed(3)}  tilt ${e.tiltX}/${e.tiltY}  twist ${e.twist}\nbuttons ${e.buttons}  contact ${e.width.toFixed(1)}×${e.height.toFixed(1)}  points this event ${events.length}`
			)
		}
		for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) this.registerDomEvent(canvas, type, handle)
	}

	#clear() {
		this.#samples = []
		this.#counts.clear()
		const ctx = this.#canvas.getContext('2d')!
		ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height)
		this.#log.setText('')
	}

	report(): string {
		const lines = [`Device: ${Platform.isMobile ? 'mobile' : 'desktop'} ${navigator.userAgent}`, `Date: ${new Date().toISOString()}`]
		for (const type of ['pen', 'touch', 'mouse']) {
			const s = this.#samples.filter((x) => x.type === type)
			if (!s.length) continue
			const pressures = s.map((x) => x.pressure)
			const distinct = new Set(pressures.map((p) => p.toFixed(2))).size
			const tilts = s.some((x) => x.tiltX !== 0 || x.tiltY !== 0)
			const buttons = [...new Set(s.map((x) => x.buttons))].join(', ')
			const coalesced = s.reduce((n, x) => n + x.coalesced, 0) / s.length
			lines.push(
				`${type}: ${s.length} events, pressure ${Math.min(...pressures).toFixed(3)}–${Math.max(...pressures).toFixed(3)} (${distinct} distinct), tilt ${tilts ? 'reported' : 'always 0'}, buttons seen: ${buttons}, points per move ${coalesced.toFixed(1)}`
			)
		}
		for (const [key, n] of this.#counts) lines.push(`  ${key}: ${n}`)
		return lines.join('\n')
	}

	async #copy() {
		await navigator.clipboard.writeText(this.report())
		new Notice('Pen report copied')
	}
}
