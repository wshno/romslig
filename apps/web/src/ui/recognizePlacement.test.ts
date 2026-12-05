import {
  emptyScenario,
  getCatalogItem,
  type CustomFurniture,
  type RecognizedItem,
  type Room,
  type Scenario,
  type Wall,
} from '@romslig/shared'
import { describe, expect, it } from 'vitest'
import { placementOrder, planPlacement, previewId, type PlacePick } from './recognizePlacement.ts'

const room: Room = {
  id: 'r1',
  name: 'Stue',
  type: 'stue',
  polygon: [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 4 },
    { x: 0, y: 4 },
  ],
  statedArea: null,
}
const scenario = (): Scenario => ({ ...emptyScenario(), rooms: [room] })

const item = (over: Partial<RecognizedItem>): RecognizedItem => ({
  catalogId: 'sofa-3',
  name: 'Grå sofa',
  size: { w: 2.1, d: 0.9, h: 0.85 },
  side: 'top',
  positionHint: '',
  confidence: 'high',
  photo: 1,
  match: 'good',
  proposal: null,
  ...over,
})
const plant = item({ catalogId: 'plante', name: 'Plante', size: { w: 0.4, d: 0.4, h: 1.2 }, side: 'left' })
const chair = item({ catalogId: 'lenestol', name: 'Lenestol', size: { w: 1, d: 1, h: 1 }, side: 'free' })
const picks = (...items: RecognizedItem[]): PlacePick[] => items.map((it, index) => ({ index, item: it, custom: null }))

describe('placementOrder', () => {
  it('puts the items with the largest footprint first, and keeps the order of equals', () => {
    expect(placementOrder([plant, item({}), chair, plant])).toEqual([1, 2, 0, 3])
    expect(placementOrder([])).toEqual([])
  })
})

describe('planPlacement', () => {
  it('places each item in the room under a placeholder id, with its own size only when it differs', () => {
    const base = scenario()
    const plan = planPlacement(base, room, picks(plant, item({}), chair), [])

    expect(plan.map((p) => p.index)).toEqual([1, 2, 0])
    expect(plan.map((p) => p.furniture.id)).toEqual([previewId(1), previewId(2), previewId(0)])
    expect(plan.every((p) => p.fits && p.furniture.roomId === room.id)).toBe(true)
    const [sofa, arm] = plan
    expect(sofa!.furniture.size).toBeNull()
    expect(sofa!.size).toEqual({ w: 2.1, d: 0.9, h: 0.85 })
    expect(sofa!.furniture.label).toBe('Grå sofa')
    expect(arm!.furniture.size).toEqual({ w: 1, d: 1, h: 1 })
    // Nothing was added
    expect(base.furniture).toHaveLength(0)
  })

  it('gives an item the same spot whatever comes after it in the order', () => {
    const all = planPlacement(scenario(), room, picks(plant, item({}), chair), [])
    const fewer = planPlacement(scenario(), room, [picks(plant, item({}), chair)[1]!], [])

    expect(fewer[0]!.furniture).toEqual(all[0]!.furniture)
  })

  it('lays an item that fits nowhere in the middle of the room, and says so', () => {
    const wall = (id: string, ax: number, ay: number, bx: number, by: number): Wall => ({
      id,
      a: { x: ax, y: ay },
      b: { x: bx, y: by },
      thickness: 0.1,
      height: 2.4,
      loadBearing: 'unknown',
      exterior: false,
    })
    const walled: Scenario = {
      ...scenario(),
      walls: [wall('t', 0, 0, 5, 0), wall('r', 5, 0, 5, 4), wall('b', 5, 4, 0, 4), wall('l', 0, 4, 0, 0)],
    }
    // Wider than the room is long: it sticks into a wall wherever it stands
    const [wide] = planPlacement(walled, room, picks(item({ size: { w: 9, d: 0.6, h: 0.85 } })), [])

    expect(wide!.fits).toBe(false)
    expect(wide!.furniture).toMatchObject({ x: 2.5, y: 2, rotation: 0 })
  })

  it('places an item as the project’s own type without leaving that type registered', () => {
    const own: CustomFurniture = {
      id: 'custom_corner',
      name: 'Hjørnesofa',
      category: 'stue',
      w: 2.6,
      d: 1.6,
      h: 0.8,
      clearance: { front: 0.5, back: 0, sides: 0.1 },
      shape: 'sofa',
      color: '#7d8fa6',
      nameEn: 'Corner sofa',
      description: '',
    }
    const corner = item({ name: 'L-sofa', match: 'none', size: { w: 2.6, d: 1.6, h: 0.8 } })

    const [placed] = planPlacement(scenario(), room, [{ index: 0, item: corner, custom: own }], [])

    expect(placed!.furniture.catalogId).toBe('custom_corner')
    expect(placed!.furniture.size).toBeNull()
    expect(placed!.size).toEqual({ w: 2.6, d: 1.6, h: 0.8 })
    // Not the project's yet: an unknown id is a generic box
    expect(getCatalogItem('custom_corner').name).toBe('custom_corner')
  })
})
