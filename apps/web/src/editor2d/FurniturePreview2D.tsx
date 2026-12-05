import { Group, Line, Rect, Text } from 'react-konva'
import { itemSize } from '@romslig/shared'
import { previewType, useStore } from '../store.ts'
import { Label } from './planShapes.tsx'

const STROKE = '#ea580c'

/**
 * Furniture that is not in the plan yet: where photo recognition would place what it found, drawn
 * as dashed orange footprints (the colour of the other suggestions, see SuggestionOverlay). The piece
 * being looked at is drawn stronger and named, the rest fainter. Nothing here can be clicked.
 */
export function FurniturePreview2D({ scale }: { scale: number }) {
  const preview = useStore((s) => s.furniturePreview)
  if (!preview) return null
  // The piece in focus last, so it lies over its neighbours
  const items = [...preview.items].sort((a, b) => Number(a.id === preview.focusId) - Number(b.id === preview.focusId))
  return (
    <Group listening={false}>
      {items.map((item) => {
        const cat = previewType(preview, item.catalogId)
        const { w, d } = itemSize(item, cat)
        const focused = item.id === preview.focusId
        const faint = preview.focusId !== null && !focused
        const label = item.label ?? cat.name
        return (
          <Group key={item.id} opacity={faint ? 0.5 : 1}>
            <Group x={item.x} y={item.y} rotation={item.rotation}>
              <Rect
                x={-w / 2}
                y={-d / 2}
                width={w}
                height={d}
                fill="#fb923c"
                opacity={focused ? 0.5 : 0.22}
                cornerRadius={Math.min(w, d) * 0.06}
              />
              <Rect
                x={-w / 2}
                y={-d / 2}
                width={w}
                height={d}
                stroke={STROKE}
                strokeWidth={focused ? 2.5 : 1.5}
                dash={[6, 4]}
                strokeScaleEnabled={false}
                cornerRadius={Math.min(w, d) * 0.06}
              />
              {/* Front edge, as on placed furniture */}
              {cat.shape !== 'rug' && (
                <Line
                  points={[-w / 2, d / 2, w / 2, d / 2]}
                  stroke={STROKE}
                  strokeWidth={focused ? 4 : 3}
                  strokeScaleEnabled={false}
                />
              )}
            </Group>
            {focused ? (
              <Label at={{ x: item.x, y: item.y }} text={label} scale={scale} color="#c2410c" />
            ) : (
              w * scale > 40 &&
              d * scale > 14 && (
                <Text
                  x={item.x - w / 2}
                  y={item.y - 6 / scale}
                  width={w}
                  align="center"
                  text={label}
                  fontSize={10 / scale}
                  fill="#9a3412"
                  ellipsis
                  wrap="none"
                />
              )
            )}
          </Group>
        )
      })}
    </Group>
  )
}
