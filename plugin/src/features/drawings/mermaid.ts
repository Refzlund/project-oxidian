/*
	──────────────────────────────
	      Mermaid to shapes
	──────────────────────────────
	Turns pasted Mermaid code into the canvas's own shapes, frames, text and attached arrows, so the diagram
	stays editable instead of becoming a picture. Each kind of diagram has its own converter (`mermaid-*.ts`);
	this file picks one by the code's header line.

	→ KEY: `mermaidToElements` throws `MermaidError` (its message written for the person) for code it can't
	  turn into anything: not Mermaid, a kind of diagram not supported, nothing to draw. Any other error
	  is a bug.
	→ NOTE: what the canvas can't show is swapped for the nearest thing it can, and `warnings` says so.
	→ NOTE: boxes-and-links diagrams (flowchart, class, state, ER, requirement, C4, architecture, Sankey)
	  share the layered layout of `mermaid-graph.ts`; mind maps become the canvas's own mind maps; pie
	  and XY charts its own chart elements; the rest lay their shapes out themselves.
	→ GOTCHA: `isMermaidCode` decides whether unfenced pasted text is code, so its headers are strict
	  (a whole line, as Mermaid writes it); `mermaidToElements` is lenient (the first word), since a
	  fenced block is code whatever its header line says after that word.
	→ Pure: no DOM. Text is measured through a function the editor passes in.
*/

import type { Point } from './geometry'
import { MermaidError, sourceLines, type DiagramConverter, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { architectureToElements } from './mermaid-architecture'
import { blockToElements } from './mermaid-block'
import { c4ToElements } from './mermaid-c4'
import { pieToElements, xychartToElements } from './mermaid-chart'
import { classToElements } from './mermaid-class'
import { erToElements } from './mermaid-er'
import { flowchartToElements } from './mermaid-flowchart'
import { ganttToElements } from './mermaid-gantt'
import { gitGraphToElements } from './mermaid-git'
import { ishikawaToElements } from './mermaid-ishikawa'
import { journeyToElements } from './mermaid-journey'
import { kanbanToElements } from './mermaid-kanban'
import { mindmapToElements } from './mermaid-mindmap'
import { packetToElements } from './mermaid-packet'
import { quadrantToElements } from './mermaid-quadrant'
import { requirementToElements } from './mermaid-requirement'
import { sankeyToElements } from './mermaid-sankey'
import { sequenceToElements } from './mermaid-sequence'
import { stateToElements } from './mermaid-state'
import { timelineToElements } from './mermaid-timeline'

export { MermaidError } from './mermaid-common'
export type { MeasureLabel, MermaidResult } from './mermaid-common'
export type { FlowDirection } from './mermaid-graph'

/** A kind of Mermaid diagram: how its code starts, and what turns it into shapes. */
interface DiagramKind {
	/**
	 * Its whole header line (the code's first line), written strictly enough that a sentence of prose
	 * doesn't pass for it.
	 */
	header: RegExp
	/** Turns its code into elements. */
	convert: DiagramConverter
	/** Whether the line after the header must be indented further (diagrams whose body is an indented tree). */
	indentedBody?: boolean
}

/** The kinds of diagram, by header. The first whose header matches the code's first line is the one. */
const kinds: DiagramKind[] = [
	{ header: /^(?:graph|flowchart|flowchart-elk)(?:\s+(?:TB|TD|BT|RL|LR|[<>^v]))?\s*(?:;.*)?$/, convert: flowchartToElements },
	{ header: /^sequenceDiagram$/, convert: sequenceToElements },
	{ header: /^classDiagram(?:-v2)?$/, convert: classToElements },
	{ header: /^stateDiagram(?:-v2)?$/, convert: stateToElements },
	{ header: /^erDiagram$/, convert: erToElements },
	{ header: /^mindmap$/, convert: mindmapToElements },
	{ header: /^(?:ishikawa(?:-beta)?|fishbone)$/, convert: ishikawaToElements, indentedBody: true },
	{ header: /^gantt$/, convert: ganttToElements },
	{ header: /^pie(?:\s+showData)?(?:\s+title\s+\S.*)?$/, convert: pieToElements },
	{ header: /^journey$/, convert: journeyToElements },
	{ header: /^timeline(?:\s+(?:LR|TD))?$/, convert: timelineToElements },
	{ header: /^gitGraph(?:\s+(?:LR|TB|BT))?\s*:?$/, convert: gitGraphToElements },
	{ header: /^requirementDiagram$/, convert: requirementToElements },
	{ header: /^C4(?:Context|Container|Component|Dynamic|Deployment)$/, convert: c4ToElements },
	{ header: /^quadrantChart$/, convert: quadrantToElements },
	{ header: /^xychart(?:-beta)?(?:\s+(?:vertical|horizontal))?$/, convert: xychartToElements },
	{ header: /^kanban$/, convert: kanbanToElements },
	{ header: /^block(?:-beta)?$/, convert: blockToElements },
	{ header: /^architecture(?:-beta)?$/, convert: architectureToElements },
	{ header: /^packet(?:-beta)?$/, convert: packetToElements },
	{ header: /^sankey(?:-beta)?$/, convert: sankeyToElements }
]

/** Mermaid's diagrams the canvas can't draw yet, by the first word of their code, for saying so. */
const unsupported = /^(?:zenuml|treemap(?:-beta)?|radar-beta|venn-beta|wardley-beta|cynefin-beta|usecase-beta|railroad(?:-\w+)?-beta|treeView-beta|eventmodeling|info|swimlane-beta)$/

/**
 * The kind of diagram whose header the code starts with (after comment lines and front matter), or null.
 * @param lenient - Match the header by its first word alone, as Mermaid does (`ishikawa-beta Blurry photo`
 *   puts the effect on the header line), rather than the whole line.
 */
function kindOf(header: string, lenient: boolean): DiagramKind | null {
	const strict = kinds.find((kind) => kind.header.test(header))
	if (strict || !lenient) return strict ?? null
	const word = /^[\w-]+/.exec(header)?.[0] ?? ''
	return kinds.find((kind) => kind.header.test(word)) ?? null
}

/**
 * Whether text is Mermaid code the canvas can turn into shapes, judged by its first line (after optional
 * `%%` comment lines and a `---` front-matter block): a supported diagram's header, written as Mermaid
 * writes it, with more lines after it. Strict, so prose like "graph paper is handy" or "timeline for the
 * project" isn't taken for code; the editor still falls back to text if `mermaidToElements` refuses it.
 * @param text - Unfenced text (a fence around it is allowed too).
 */
export function isMermaidCode(text: string): boolean {
	const lines = sourceLines(text)
	if (lines.length < 2) return false
	const kind = kindOf(lines[0].text, false)
	if (!kind) return false
	return !kind.indentedBody || lines[1].indent > lines[0].indent
}

/**
 * The canvas elements for pasted Mermaid code: shapes, frames, text and attached arrows laid out as
 * Mermaid would draw that kind of diagram.
 *
 * @param source - The Mermaid code, as pasted (a ```mermaid fence around it is fine).
 * @param at - Where the diagram's top-left corner goes, in drawing coordinates.
 * @param measure - Measures a label's text, so each shape is sized to fit its label.
 * @param random - The source of the new elements' ids (`Math.random` unless a test passes its own).
 * @returns The elements (frames first, so they draw behind, then shapes, then arrows) and what couldn't be
 *   carried over.
 * @throws MermaidError with a message for the person when the code isn't Mermaid, is a kind of diagram
 *   the canvas can't draw, or has nothing to draw.
 * @example mermaidToElements('flowchart LR\n  A[Start] --> B{Done?}', { x: 0, y: 0 }, measure)
 */
export function mermaidToElements(source: string, at: Point, measure: MeasureLabel, random: () => number = Math.random): MermaidResult {
	const lines = sourceLines(source)
	if (!lines.length) throw new MermaidError('There is no Mermaid code to turn into shapes.')
	const header = lines[0].text
	const kind = kindOf(header, true)
	if (kind) return kind.convert(source, at, measure, random)
	const word = /^[\w-]+/.exec(header)?.[0] ?? ''
	if (unsupported.test(word)) throw new MermaidError(`This kind of Mermaid diagram (${word}) can’t become shapes yet.`)
	throw new MermaidError('This doesn’t look like Mermaid code: it should start with the diagram’s kind, such as “flowchart TD” or “sequenceDiagram”.')
}
