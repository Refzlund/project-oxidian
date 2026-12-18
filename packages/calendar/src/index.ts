/*
	The calendar engine shared by the Obsidian plugin, the server and the companion app.
	See Docs/Calendar (design).md. The Kotlin port in `app/src-tauri/gen/android/.../calendar`
	mirrors dates, repeat, exceptions, reminders, event, expand and plan.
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
