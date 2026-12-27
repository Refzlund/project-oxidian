/** Whether it is Enter's own repeat, which it sends while it is held. */
export const isHeldEnter = (e: MouseEvent | KeyboardEvent): boolean => 'key' in e && e.key === 'Enter' && e.repeat

/**
 * @description Keeps a held Enter from pressing a button again and again (`keydown`). Where a press puts the focus on another button, a
 *   question's "go ahead" say, the key's own repeat would press that one too: nobody chose it. A new press counts as always.
 */
export function ignoreHeldEnter(e: KeyboardEvent): void {
	if (isHeldEnter(e)) e.preventDefault()
}
