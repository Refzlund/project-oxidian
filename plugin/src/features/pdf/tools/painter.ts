import type OxidianPlugin from '../../../main'
import type { VariablesService } from '../../variables/service'
import type { AnnotationPainter } from './pdfjs-pages'

/**
 * Draws Oxidian's annotations in *PDF to images* and the tools' previews, by modules loaded on first use.
 * @param variables - the Variables feature's service: what their texts' values are worked out by
 */
export function annotationPainter(plugin: OxidianPlugin, variables: VariablesService): AnnotationPainter {
	const texts = async (...[doc, path, annotations, wait]: [...Parameters<AnnotationPainter['keptTexts']>, wait: boolean]) => {
		const { pictureTexts } = await import('../text-values/pictures')
		return pictureTexts(plugin, variables, doc, path, annotations, wait)
	}
	return {
		paint: async (context, page) => {
			const { paintAnnotations } = await import('./annotation-painter')
			// (A preview is drawn with the values there are: nobody keeps it.)
			await paintAnnotations(plugin.app, context, page, (annotations) => texts(page.doc, page.path, annotations, false))
		},
		keptTexts: (doc, path, annotations) => texts(doc, path, annotations, true)
	}
}
