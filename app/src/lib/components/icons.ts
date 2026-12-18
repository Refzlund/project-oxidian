/*
	The app's icons: 24 × 24 outline paths (drawn with a 2 px round stroke by `Icon.svelte`).
	→ Kept as data so the icon set is one list and `IconName` is derived from it.
*/

export const ICONS = {
	menu: 'M4 6h16M4 12h16M4 18h16',
	search: 'M11 4a7 7 0 1 1 0 14a7 7 0 0 1 0-14zM20 20l-4-4',
	plus: 'M12 5v14M5 12h14',
	minus: 'M5 12h14',
	back: 'M15 5l-7 7l7 7',
	forward: 'M9 5l7 7l-7 7',
	close: 'M6 6l12 12M18 6L6 18',
	check: 'M5 12.5l4.5 4.5L19 7.5',
	pen: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
	eraser: 'M8 20h12M5.5 15.5l9-9a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 19H8.5z M9 12l5 5',
	undo: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-3',
	redo: 'M15 7l5 5l-5 5M20 12H9a5 5 0 0 0 0 10h3',
	lasso: 'M12 4c5 0 8 2.5 8 5.5S16.5 15 12 15S4 12.5 4 9.5S7 4 12 4z M7 14c-1 2 0 4 2 4s2-2 1-3',
	trash: 'M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
	edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
	pin: 'M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z M12 7a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5z',
	calendar: 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 3v4M16 3v4',
	bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
	repeat: 'M17 2l3 3l-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3l3-3M20 13v2a4 4 0 0 1-4 4H4',
	notes: 'M6 3h9l4 4v14H6zM9 10h7M9 14h7M9 18h4',
	clock: 'M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM12 7v5l3 2',
	open: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
	settings: 'M12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.6 14H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 10 3.6V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.6 1.6 0 0 0 20.4 10H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
	warning: 'M12 3l10 18H2zM12 10v5M12 18v.5',
	info: 'M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM12 11v6M12 7.5v.5',
	qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2',
	link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
	heart: 'M12 20s-8-4.6-8-10.2A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.8C20 15.4 12 20 12 20z',
	refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
	split: 'M6 4v6a4 4 0 0 0 4 4h8M14 10l4 4l-4 4M6 20v-4',
	list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.5M4.5 12h.5M4.5 18h.5',
	week: 'M4 5h16v15H4zM4 9h16M9.3 9v11M14.6 9v11',
	month: 'M4 5h16v15H4zM4 9h16M4 13.6h16M4 16.8h16M9.3 9v11M14.6 9v11',
	schedule: 'M4 6h3M10 6h10M4 12h3M10 12h10M4 18h3M10 18h10',
	palette: 'M12 3a9 9 0 0 0 0 18c1.2 0 2-.8 2-2c0-.6-.2-1-.5-1.4c-.3-.3-.5-.8-.5-1.3c0-1.1.9-2 2-2h2.4A4.6 4.6 0 0 0 21 9.8C21 6 17 3 12 3zM7.5 12.5h.1M9.5 8h.1M14.5 8h.1M17 11.5h.1',
	phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
	folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
	more: 'M12 5h.1M12 12h.1M12 19h.1',
	flag: 'M5 21V4M5 4c3-1.5 5 0 7 1s4 1.5 7 0v9c-3 1.5-5 1-7 0s-4-2.5-7-1',
	globe: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z'
} as const

/** The name of one of the app's icons. */
export type IconName = keyof typeof ICONS
