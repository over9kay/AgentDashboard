// The map's zoom limits, and what it shows at each zoom. Pure, so the values are tested on their own.
export const MIN_ZOOM = 0.03
export const MAX_ZOOM = 2.25
// Below this zoom, cards show only their title and status, drawn larger so they stay legible.
export const DETAIL_ZOOM = 0.5
// Below this zoom, a title no longer fits its card. Tasks show only their status color.
export const FAR_ZOOM = 0.15
export type Detail = 'full' | 'low' | 'far'

const usable = (zoom: number) => Number.isFinite(zoom) && zoom > 0

export function detailFor(zoom: number): Detail {
 if (!usable(zoom) || zoom >= DETAIL_ZOOM) return 'full'
 return zoom >= FAR_ZOOM ? 'low' : 'far'
}

// The plain map of lazy mode. Its cards hold less, so their titles stay readable a little longer. Below that they only
// show the color and the icon of their state.
export const PLAIN_FAR_ZOOM = 0.28
export function plainDetailFor(zoom: number): Detail {
 if (!usable(zoom) || zoom >= DETAIL_ZOOM) return 'full'
 return zoom >= PLAIN_FAR_ZOOM ? 'low' : 'far'
}

// The coordinator's globe is the map's landmark. It shrinks slower than the cards around it, up to
// three times its own size, so it is easy to find on a large project seen from far away.
export function hubScale(zoom: number): number {
 return usable(zoom) ? Math.min(3, Math.max(1, Math.sqrt(DETAIL_ZOOM / zoom))) : 1
}

// How much larger lines, status marks and titles are drawn than at full detail. It moves in steps,
// because every change restyles all cards. In low detail the largest value still fits a card. Far
// away it follows the zoom, so lines and titles keep nearly the same size on the screen.
const STEP = 1.1
export function mapDetail(zoom: number): number {
 const detail = detailFor(zoom)
 if (detail === 'full') return 1
 const wanted = 0.62 / zoom
 if (detail === 'low') return Math.min(2.3, Math.max(1.2, Math.round(wanted * 10) / 10))
 return Number((STEP ** Math.round(Math.log(wanted) / Math.log(STEP))).toFixed(2))
}
