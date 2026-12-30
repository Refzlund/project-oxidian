import { Modal, Notice, Platform, type App } from 'obsidian'
import source from 'virtual:math-worker'
import type OxidianPlugin from '../../main'
import { browserPlatform } from './engines/browser-platform'
import { MathHost, type HostLimits } from './engines/host'
import { installFunction, mathjsEvaluate } from './job-function'
import { installMathJobs, MathJobs } from './jobs'
import { measureMathEngine, measurementText } from './measure'
import { registerCurrencyRates } from './units/currency-service'
import { holdsWhileOpen } from '../../shared/held-work'

/*
	──────────────────────────────
	          Maths engine
	──────────────────────────────
	Owns the maths engine host (`engines/host.ts`): mathjs and nerdamer run in a worker started on the
	first job, never on the main thread unless workers are refused (see the host). Formula functions
	reach it through the job cache installed here (`jobs.ts`, `job-function.ts`); no shipped function
	does yet, so development builds add `MATHJS.EVALUATE` to try the path.

	→ NOTE: the time limits are the design's first guesses (wave-b-design.md §5), to be tuned with
	  the figures from "Measure maths engine" on the phones.
*/

/** Desktop gives a job 10 s, a phone 20 s; an engine idle for 2 minutes is terminated. */
function limits(): HostLimits {
	return { timeLimitMs: Platform.isMobile ? 20_000 : 10_000, idleMs: 2 * 60 * 1000 }
}

/**
 * @description Sets up the maths engine, installs its job cache (`mathJobs()`) and currency rates
 * (`units/currency-service.ts`). Side effects: all stop when the plugin unloads; adds the command "Try again maths that gave up"; development builds gain the
 * command "Measure maths engine" and the formula function `MATHJS.EVALUATE`.
 * @returns the host every maths job goes through
 */
export function registerMath(plugin: OxidianPlugin): MathHost {
	const platform = browserPlatform()
	const host = new MathHost(source, platform, limits())
	const jobs = new MathJobs(host, platform, { timeLimitMs: limits().timeLimitMs })
	const uninstall = installMathJobs(jobs)
	// The cache first, so the host's "stopped" rejections settle nothing.
	plugin.register(() => {
		uninstall()
		jobs.dispose()
		host.dispose()
	})
	registerCurrencyRates(plugin)
	// Try again for every answer that gave up, for whoever can't reach (or click) the buttons.
	plugin.addCommand({
		id: 'retry-maths-that-gave-up',
		name: 'Try again maths that gave up',
		icon: 'lucide-rotate-ccw',
		callback: () => {
			const count = jobs.retryAll()
			new Notice(count ? `Trying ${count === 1 ? 'one calculation' : `${count} calculations`} again, with twice the time.` : 'No calculation has given up.')
		}
	})

	if (process.env.NODE_ENV === 'development') {
		plugin.register(installFunction(mathjsEvaluate))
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
	holdsWhileOpen(modal, 'a report on maths')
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
