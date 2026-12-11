/*
	The drawing format shared by the Obsidian plugin, the server and the companion app: the element
	model, the `oxidian-drawing` block, its shape-by-shape merge, the pen stroke's outline, and the
	calendar's handwriting notes. Pure: no Obsidian, no DOM. See Docs/Drawings (feature).md and
	Docs/Calendar (design).md → Handwriting on the calendar.

	→ The plugin imports the granular subpaths (`@oxidian/drawing/format`, …); this entry point is for
	  the server, which takes the whole format at once.
*/
export * from './model';
export * from './chart';
export * from './mind';
export * from './curve-fit';
export * from './ink';
export * from './format';
export * from './merge';
export * from './ink-day';
