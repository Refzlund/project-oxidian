import type OxidianPlugin from '../../../main'
import type { VariablesService } from '../../variables/service'
import type { Annotation, PageNumber } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'
import type { AnnotationPainter } from './pdfjs-pages'

/**
 * Draws Oxidian's annotations in *PDF to images* and the tools' previews, by modules loaded on first use.
 * @param variables - the Variables feature's service: what their texts' values are worked out by
 */
export function annotationPainter(plugin: OxidianPlugin, variables: VariablesService): AnnotationPainter {
	/** What the texts say, values that aren't ready waited for on the pages of `waitFor` (`pictureTexts`). */
	const texts = async (doc: PdfDocument, path: string, annotations: readonly Annotation[], waitFor: readonly PageNumber[]) => {
		const { pictureTexts } = await import('../text-values/pictures')
		return pictureTexts(plugin, variables, doc, path, annotations, waitFor)
	}
	return {
		paint: async (context, page) => {
			const { paintAnnotations } = await import('./annotation-painter')
			// (A preview is drawn with the values there are: nobody keeps it.)
			await paintAnnotations(plugin.app, context, page, (annotations) => texts(page.doc, page.path, annotations, []))
		},
		keptTexts: texts
	}
}
