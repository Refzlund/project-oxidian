/*
	──────────────────────────────
	   The two tag families
	──────────────────────────────
	Inline tags Oxidian writes into a note's text: formatting marks (`<o-3>…</o-3>`, styled by the note's
	formatting section, see `marks.ts`) and comment anchors (`<oc-k3a9x2m1>…</oc-k3a9x2m1>`, the thread id in
	the tag's name, see `Docs/Comments (design).md` → The tag). The one place that knows both; everything that
	reads tags asks here.

	→ KEY: anchors share the marks' machinery (pairing, mending, nesting, hiding) but never their styles: no
	  number, no rule, never matched or merged with a style or with each other.
	→ GOTCHA: `'<oc-…'` holds no `'o-'`, so a quick `includes('o-')` misses a line holding only anchors. Use
	  `hasMarkTag`.
*/

/** A tag's name in either family, as a regex source with one group: `o-3`, `oc-k3a9x2m1`. */
export const tagPattern = '(o-\\d{1,6}|oc-[a-z0-9]{8})'

/** A thread id as anchors carry it: 8 of `[a-z0-9]`, as `newId` in `@oxidian/comments/lines` makes them. */
const threadId = /^[a-z0-9]{8}$/

/** Any opening or closing tag of either family (`<o-3>`, `</oc-k3a9x2m1>`); global, so reset `lastIndex` or use `replace`. */
export const anyMarkTag = new RegExp(`</?${tagPattern}>`, 'g')

/** A cheap first check: whether `text` might hold a tag of either family. */
export const hasMarkTag = (text: string) => text.includes('o-') || text.includes('oc-')

/** Whether a tag name (`oc-k3a9x2m1`, without `<` `>`) is a comment anchor's. */
export const isAnchorTag = (name: string) => name.startsWith('oc-') && threadId.test(name.slice(3))

/** The thread id an anchor's tag name carries (`oc-k3a9x2m1` → `k3a9x2m1`), or null for any other name. */
export const threadOf = (name: string): string | null => (isAnchorTag(name) ? name.slice(3) : null)

/** Whether `id` can be written as an anchor (a thread id of the right shape). */
export const isThreadId = (id: string) => threadId.test(id)

/** An anchor's opening tag for thread `id`. */
export const anchorOpen = (id: string) => `<oc-${id}>`

/** An anchor's closing tag for thread `id`. */
export const anchorClose = (id: string) => `</oc-${id}>`
