/**
 * Passes changes on at most once per animation frame, each key's latest value only: a slider dragged
 * fires `input` far more often than the screen redraws, and each change re-samples and re-marks every
 * curve, so the ones in between would only be thrown away.
 * @param run - called with each key's latest value, once per frame at most
 * @param schedule - when to pass them on (the window's `requestAnimationFrame`; a stand-in in tests)
 * @returns a function taking a change; changes to different keys in one frame are all passed on, in order
 * @example const slide = perFrame((name: string, value: number) => block.setSlider(name, value))
 */
export function perFrame<K, V>(run: (key: K, value: V) => void, schedule: (flush: () => void) => unknown = (flush) => requestAnimationFrame(flush)): (key: K, value: V) => void {
	const pending = new Map<K, V>()
	return (key, value) => {
		const first = pending.size === 0
		pending.set(key, value)
		if (!first) return
		schedule(() => {
			const changes = [...pending]
			pending.clear()
			for (const [k, v] of changes) run(k, v)
		})
	}
}
