import { describe, expect, it } from 'vitest'
import { viewToShow } from './frame.ts'

const room = [
  { x: 2, y: 1 },
  { x: 6, y: 1 },
  { x: 6, y: 4 },
  { x: 2, y: 4 },
]

describe('viewToShow', () => {
  it('centres the points in the given area, as large as they fit with air around', () => {
    const view = viewToShow(room, 400, 600, 0.8)!
    // 4 m across 400 px limits it (3 m down 600 px would allow more)
    expect(view.scale).toBeCloseTo(80)
    // The room's centre (4, 2.5) lands in the middle of the area
    expect(4 * view.scale + view.x).toBeCloseTo(200)
    expect(2.5 * view.scale + view.y).toBeCloseTo(300)
  })

  it('is limited by the height when the area is low, as above a half-open sheet', () => {
    const view = viewToShow(room, 400, 150, 1)!
    expect(view.scale).toBeCloseTo(50)
    expect(2.5 * view.scale + view.y).toBeCloseTo(75)
  })

  it('does not zoom without bound on a single point, and gives up without points or area', () => {
    expect(viewToShow([{ x: 1, y: 1 }], 400, 400, 1)!.scale).toBeCloseTo(800)
    expect(viewToShow([], 400, 400)).toBeNull()
    expect(viewToShow(room, 400, 0)).toBeNull()
  })
})
