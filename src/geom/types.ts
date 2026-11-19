/**
 * Core document model.
 *
 * The document is a graph of shared nodes and the edges between them. Welding two
 * points does not store a "constraint" — it merges them into a single node, so the
 * geometry is always exactly connected and closed contours can be detected by
 * walking the graph. That is the property CNC export depends on.
 *
 * All coordinates are millimetres, y-up (CAD convention).
 */

export interface Vec {
  x: number
  y: number
}

export type NodeId = string
export type EdgeId = string

/** A shared point. Endpoints, corners, joints and loose marker points are all nodes. */
export interface GNode {
  id: NodeId
  x: number
  y: number
}

/**
 * Straight segment, or a circular arc described DXF-style by a bulge:
 * bulge = tan(sweep / 4), positive sweep = counter-clockwise from a to b.
 * Straight edges have bulge 0. This keeps arcs exact (no curve fitting) and maps
 * 1:1 onto DXF ARC / SVG "A" path commands.
 */
export interface GEdge {
  id: EdgeId
  a: NodeId
  b: NodeId
  /** 0 for a straight line */
  bulge: number
  /**
   * Engraved even when the stroke closes on itself.
   *
   * Lettering produces closed strokes — the O, the Q, the bowl of a B — and the
   * rule that a closed contour is a part profile would put them on the outline
   * layer and cut straight through them. Set when a letter is placed, so the
   * layer, the compensation and the preview all treat it as engraving.
   */
  engrave?: true
}

/**
 * The working board: a dashed guide rectangle you design inside. It is not cut
 * geometry, so it never appears in an export, but it is a snap target and its
 * centre lines are the mirror axes, which is what makes "build one side, mirror
 * to the other" land exactly.
 */
export interface Frame {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A background reference picture to trace over. `width`/`height` are millimetres
 * on the board, so you can scale a photo to its real size and draw against it.
 */
export interface Underlay {
  dataUrl: string
  /** Bottom-left corner in document coordinates. */
  x: number
  y: number
  width: number
  height: number
  /** 0..1 */
  opacity: number
  visible: boolean
}

export type Compensation = 'off' | 'auto' | 'outside' | 'inside'

/**
 * How a square inside corner is cleared, since a round bit cannot cut one.
 *
 * 'dogbone' plunges a circle of the bit's diameter at the corner; 'tbone' shifts
 * that circle along one edge so a mating part can slide in from that side.
 */
export type ReliefMode = 'off' | 'dogbone' | 'tbone'

/** Cutter compensation: how wide the bit is, and which side of the line it runs. */
export interface KerfSettings {
  /** Cutter diameter in millimetres. */
  diameter: number
  mode: Compensation
  /** Corner relief. Absent means off, which is how older files read. */
  relief?: ReliefMode
}

/** Cut depth per operation, in millimetres. */
export interface CutLayers {
  outside: number
  inside: number
  engrave: number
}

/**
 * Holding tabs left on the outline, so a freed part does not move on the last
 * pass. `count` gaps per outline contour, each `width` millimetres wide.
 *
 * `points` are tabs placed by clicking the outline: they are added to the evenly
 * spaced ones rather than replacing them, and are stored where the hand put them.
 */
export interface TabSettings {
  count: number
  width: number
  points?: Vec[]
}

/**
 * Off by default, 8 mm wide when asked for. A drawing from before tabs existed
 * must not suddenly export with gaps in its outline.
 */
export const DEFAULT_TABS: TabSettings = { count: 0, width: 8 }

/**
 * Which cutter each operation uses, by bit id from the preview's library.
 *
 * A real job is rarely one bit: engraving wants a V, the profile wants an
 * endmill. Absent means "whatever the preview last used", which is how a file
 * written before this existed still opens with a sensible cutter.
 */
export interface CutBits {
  outside?: string
  inside?: string
  engrave?: string
}

/** 6 mm stock, 6 mm holes, 1 mm engraving — a starting point you edit. */
export const DEFAULT_CUT_LAYERS: CutLayers = { outside: 6, inside: 6, engrave: 1 }

/**
 * How thick the board is, in millimetres — 19 mm is a common 3/4" dress board.
 * Zero means "not set": depths are then taken at their word and the 3D view has
 * no side face to show.
 */
export const DEFAULT_THICKNESS = 19

export interface Doc {
  version: 1
  units: 'mm'
  name: string
  nodes: Record<NodeId, GNode>
  edges: Record<EdgeId, GEdge>
  frame: Frame | null
  image: Underlay | null
  /** Kept with the drawing: the cut path depends on which bit you are using. */
  kerf: KerfSettings | null
  /** Depths written into the DXF's cut layers, one per operation. */
  layers: CutLayers
  /** The cutter per operation; missing entries fall back to the preview's own. */
  cutBits?: CutBits
  /** Stock thickness in millimetres. 0 means the drawing does not know it. */
  thickness: number
  /** Gaps left in the outline to hold the part while it is cut free. */
  tabs: TabSettings
  /** Clearance left along the board edge when filling it with copies, in mm. */
  nestMargin: number
  /** Monotonic counter so ids are unique and stable without crypto calls. */
  nextId: number
}

export interface Selection {
  nodes: Set<NodeId>
  edges: Set<EdgeId>
}

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export const emptySelection = (): Selection => ({ nodes: new Set(), edges: new Set() })

export const isLine = (e: GEdge): boolean => Math.abs(e.bulge) < 1e-9
