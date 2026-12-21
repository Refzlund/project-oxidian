/** Whether an element takes typed text: a field, or anything editable. */
export function isField(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null
	if (!el || typeof el.matches !== 'function') return false
	// (`isContentEditable` also covers `plaintext-only` and text inside an editable element, which the
	// attribute selector alone misses; the selector stays for a DOM that doesn't work it out.)
	return el.isContentEditable === true || el.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

/**
 * Whether a key or clipboard event's target is a field inside the editor (the properties and values panels,
 * a host's form field or comment card over its background): it has the keys, Ctrl/Cmd shortcuts and the
 * clipboard to itself, so typing there never picks tools or deletes shapes.
 *
 * @param target - the event's target (the focused element, for keys)
 * @param root - the editor: fields elsewhere (the note around an in-place editor) aren't its business
 */
export function inField(target: EventTarget | null, root: Element | undefined): boolean {
	return !!target && !!root?.contains(target as Node) && isField(target)
}
