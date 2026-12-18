/*
	The calendar engine shared by the Obsidian plugin, the server and the companion app.
	See Docs/Calendar (design).md. The Kotlin port in `app/src-tauri/gen/android/.../calendar`
	mirrors dates, repeat, exceptions, reminders, event, expand and plan. `views/` is how a Bases calendar
	view reads its notes and options, shared by the plugin and the app (examples.json → `views`).
*/
export * from './dates';
export * from './repeat';
export * from './exceptions';
export * from './reminders';
export * from './event';
export * from './expand';
export * from './plan';
export * from './names';
export * from './calendars';
export * from './quick-add';
export * from './property-names';
export { moveOccurrence, deleteOccurrence, splitOff, ownTimes, applyPatch, newEventProperties, rangeEnd, writeWhen } from './edits';
export type { PropertyPatch, NewEventNote, EditResult, EditScope, NewTimes } from './edits';
export * from './deadline';
export * from './deadline-choices';
export * from './views/pattern';
export * from './views/style-rules';
export * from './views/reminder-rules';
export * from './views/includes';
export * from './views/view-options';
export * from './views/view-types';
export * from './views/filter-warning';
export * from './views/view-entries';
export * from './views/view-subscription';
export * from './views/entry-label';
export * from './views/view-sort';
export * from './views/view-properties';
