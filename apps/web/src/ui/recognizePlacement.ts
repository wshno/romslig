import {
  findFreeSpot,
  getCatalogItem,
  polygonCentroid,
  setCustomCatalog,
  type CustomFurniture,
  type FurnitureItem,
  type RecognizedItem,
  type Room,
  type Scenario,
  type Size,
} from '@romslig/shared'

/** A recognised item to place: its index in the result, and the project's own type it becomes, if any. */
export interface PlacePick {
  index: number
  item: RecognizedItem
  /** Set when it is added as the project's own furniture type instead of the nearest catalog item. */
  custom: CustomFurniture | null
}

/** Where a recognised item goes. */
export interface PlannedItem {
  index: number
  /** The piece as it will be added; its id is a placeholder (see previewId) until then. */
  furniture: FurnitureItem
  /** Its footprint, also when the piece itself has the catalog's size (`furniture.size` null). */
  size: Size
  /** False when no free spot was found: it then lies in the middle of the room. */
  fits: boolean
}

/** The placeholder id of a planned piece, stable for as long as the result is. */
export const previewId = (index: number) => `preview_${index}`

const area = (it: RecognizedItem) => it.size.w * it.size.d

/**
 * The order the items are placed in, as indices into the result: big ones first, since they are the
 * hardest to fit. An item's spot depends only on the items before it here, so going through them in
 * this order, a spot that has been shown does not move when a later item is taken or left out.
 */
export function placementOrder(items: readonly RecognizedItem[]): number[] {
  return items.map((_, i) => i).sort((a, b) => area(items[b]!) - area(items[a]!))
}

/**
 * Places recognised items in the room: each against its wall (or in the open floor), clear of
 * conflicts where possible. Nothing is changed: the result is what the preview shows and what is
 * added afterwards, so the two agree. `own` is the project's own furniture types as they are now.
 */
export function planPlacement(
  base: Scenario,
  room: Room,
  picks: readonly PlacePick[],
  own: readonly CustomFurniture[],
): PlannedItem[] {
  const order = placementOrder(picks.map((p) => p.item))
  const custom = picks.flatMap((p) => (p.custom ? [p.custom] : []))
  // The free-space checks look types up by id, and these are not the project's yet
  if (custom.length) setCustomCatalog([...own, ...custom])
  try {
    let scenario = base
    return order.map((at) => {
      const { index, item: it, custom: type } = picks[at]!
      const cat = type ?? getCatalogItem(it.catalogId)
      const differs = Math.abs(cat.w - it.size.w) + Math.abs(cat.d - it.size.d) + Math.abs(cat.h - it.size.h) > 0.03
      const size = differs ? it.size : null
      const spot = findFreeSpot(scenario, cat.id, room, {
        size,
        preferSide: it.side === 'free' ? undefined : it.side,
        freeStanding: it.side === 'free' ? true : undefined,
      })
      const furniture: FurnitureItem = {
        id: previewId(index),
        catalogId: cat.id,
        ...(spot ?? { ...polygonCentroid(room.polygon), rotation: 0 }),
        roomId: room.id,
        size,
        label: it.name,
      }
      scenario = { ...scenario, furniture: [...scenario.furniture, furniture] }
      return { index, furniture, size: size ?? { w: cat.w, d: cat.d, h: cat.h }, fits: spot !== null }
    })
  } finally {
    if (custom.length) setCustomCatalog(own)
  }
}
