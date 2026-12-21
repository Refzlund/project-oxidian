import type { PageViewport, PdfPage } from './pdfjs-types'

/**
 * PDF.js's viewport of a page at `scale` pixels to a point, as pages are laid out here. PDF.js also multiplies by the
 * page's `/UserUnit` (large drawings, whose unit is more than 1/72 inch), which the pages' places, annotations and
 * regions leave out (`core/coords.ts`): asked for directly, such a page came out that many times too large.
 *
 * → NOTE: PDF.js's text and form layers don't need it: they're laid out by the page's own box (`rawDims`), which has
 *   no unit in it.
 */
export const pointViewport = (page: PdfPage, options: { scale: number; rotation?: number }): PageViewport => page.getViewport({ ...options, scale: options.scale / (page.userUnit || 1) })
