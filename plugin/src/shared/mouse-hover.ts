import { Platform } from 'obsidian'

/**
 * @description Whether this pointer event is a mouse pointing at something, which may open or close what opens on
 *   hover (style menus, the collapsed toolbar, a tool group's menu). Never on a phone or tablet, where a tap opens them.
 *
 * → GOTCHA: on Android `pointerType` alone doesn't tell. When what's under the last tap changes, the web view sends a
 *   `mouse` enter and leave of its own, also after a pen's or a finger's tap (seen in Chrome 133 with a stylus). A
 *   menu shown as a phone's sheet covers its button, so its opening made the "mouse" leave (closing it) and its
 *   closing made it enter (opening it), over and over; and a tap opening the toolbar opened a tool's menu as well.
 * → NOTE: a real mouse or trackpad on a tablet clicks to open these, as it can't be told from the web view's own.
 * @param e - the `pointerenter` or `pointerleave`
 */
export function isMouseHover(e: Pick<PointerEvent, 'pointerType'>): boolean {
	return e.pointerType === 'mouse' && !Platform.isMobile
}
