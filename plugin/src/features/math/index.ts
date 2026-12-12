import { Modal, Platform, type App } from 'obsidian'
import source from 'virtual:math-worker'
import type OxidianPlugin from '../../main'
import { browserPlatform } from './engines/browser-platform'
import { MathHost, type HostLimits } from './engines/host'
import { measureMathEngine, measurementText } from './measure'
import { registerCurrencyRates } from './units/currency-service'

/*
	──────────────────────────────
	          Maths engine
	──────────────────────────────
	Owns the maths engine host (`engines/host.ts`): mathjs and nerdamer run in a worker started on the
	first job, never on the main thread unless workers are refused (see the host). Nothing calls it
	yet; the Math epic's later tasks do, through the host this returns.

	→ NOTE: the time limits are the design's first guesses (wave-b-design.md §5), to be tuned with
	  the figures from "Measure maths engine" on the phones.
*/

/** Desktop gives a job 10 s, a phone 20 s; an engine idle for 2 minutes is terminated. */
function limits(): HostLimits {
	return { timeLimitMs: Platform.isMobile ? 20_000 : 10_000, idleMs: 2 * 60 * 1000 }
}

/**
 * @description Sets up the maths engine and currency rates (`units/currency-service.ts`). Side effects: the
 * engine stops when the plugin unloads; development builds gain the command "Measure maths engine".
 * @returns the host every maths job goes through
 */
export function registerMath(plugin: OxidianPlugin): MathHost {
	const host = new MathHost(source, browserPlatform(), limits())
	plugin.register(() => host.dispose())
	registerCurrencyRates(plugin)

	if (process.env.NODE_ENV === 'development') {
		plugin.addCommand({
			id: 'measure-maths-engine',
			name: 'Measure maths engine',
			icon: 'lucide-timer',
			callback: () => void showMeasurement(plugin.app)
		})
	}
	return host
}

/** Measures a fresh engine (so start-up counts), shows the figures in a modal, and logs them for the console. */
async function showMeasurement(app: App) {
	const modal = new Modal(app)
	modal.titleEl.setText('Maths engine')
	const report = modal.contentEl.createEl('pre', { text: 'Measuring…' })
	report.style.userSelect = 'text'
	modal.open()

	const host = new MathHost(source, browserPlatform(), limits())
	try {
		const measurement = await measureMathEngine(host, source, () => performance.now())
		report.setText(measurementText(measurement))
		console.log('Oxidian: maths engine measurement', measurement)
	} finally {
		host.dispose()
	}
}
