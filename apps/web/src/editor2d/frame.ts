import type { Vec2 } from '@romslig/shared'

/**
 * The pan and zoom that shows the points `pts` (world, metres) centred in the top-left `width` ×
 * `height` px of the plan, with a little air around them: `fill` is the share of that area they may
 * take. Used to show a room clear of the phone's bottom sheet, which lies over the plan's lower part.
 */
export function viewToShow(
  pts: readonly Vec2[],
  width: number,
  height: number,
  fill = 0.8,
): { scale: number; x: number; y: number } | null {
  if (!pts.length || width <= 0 || height <= 0) return null
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  // A degenerate outline still gets a sensible zoom
  const scale = Math.min(width / Math.max(x1 - x0, 0.5), height / Math.max(y1 - y0, 0.5)) * fill
  return { scale, x: (width - (x0 + x1) * scale) / 2, y: (height - (y0 + y1) * scale) / 2 }
}
