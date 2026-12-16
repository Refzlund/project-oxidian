import { firstColorTab, type ColorHost, type ColorTab } from './color-tabs'

/**
 * @description A `ColorHost` in memory, for tests: its tab and palette as given, notices collected, and the
 *   system's colour picker left open until `answer` picks in it (a test that never answers has cancelled it).
 * @param start - the tab shown (`firstColorTab` by default) and the palette
 */
export function fakeColorHost(start: { tab?: ColorTab; palette?: string[] } = {}) {
	const state = { tab: start.tab ?? firstColorTab, palette: [...(start.palette ?? [])] }
	const notices: string[] = []
	/** The colour each opening of the system's picker started at. */
	const asked: string[] = []
	let open: ((color: string) => void) | null = null
	const host: ColorHost = {
		tab: () => state.tab,
		setTab: (tab) => void (state.tab = tab),
		palette: () => state.palette,
		setPalette: (palette) => void (state.palette = palette),
		askColor: (from, chosen) => {
			asked.push(from)
			open = chosen
		},
		notify: (message) => void notices.push(message)
	}
	/** Picks a colour in the system's picker last opened (nothing when none is open). */
	const answer = (color: string) => {
		const chosen = open
		open = null
		chosen?.(color)
	}
	return { host, state, notices, asked, answer }
}
