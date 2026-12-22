/*
	The start screen's menu button (☰) carries one dot, fed by several reasons (an update to install, a vault not
	installed on the phone); each reason clears when the menu is opened, while its row stays in the menu.
*/

/** One reason for the dot. */
export interface DotReason {
	/** It shows now. */
	show: boolean
	/** Its words for the button's accessible name ("update available"). */
	label: string
}

/** @description Whether the dot shows: any reason does. */
export function menuDot(reasons: readonly DotReason[]): boolean {
	return reasons.some((r) => r.show)
}

/** @description The menu button's accessible name: "Menu", with every reason that shows ("Menu, update available"). */
export function menuLabel(reasons: readonly DotReason[]): string {
	const shown = reasons.filter((r) => r.show).map((r) => r.label)
	return ['Menu', ...shown].join(', ')
}
