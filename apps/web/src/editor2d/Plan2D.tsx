import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Konva from 'konva'
import { Circle, Group, Image as KImage, Layer, Line, Rect, Stage } from 'react-konva'
import type { KonvaEventObject } from 'konva/lib/Node'
import {
  add,
  boundingWalls,
  dist,
  footprint,
  furnitureIssues,
  getCatalogItem,
  itemSize,
  lerp,
  mul,
  norm,
  openingEndGap,
  removeVertex,
  RUN_INFO,
  sub,
  type Scenario,
  type Vec2,
} from '@romslig/shared'
import { api } from '../api.ts'
import { useCoarsePointer, useIsNarrow } from '../device.ts'
import { activeScenario, useStore } from '../store.ts'
import { isSelected, NO_SELECTION, singleSelected } from '../selection.ts'
import { boxFrom, itemsInBox } from './marquee.ts'
import { CalibrateDialog } from './CalibrateDialog.tsx'
import { DrawBar } from './DrawBar.tsx'
import { Furniture2D } from './Furniture2D.tsx'
import { FurniturePreview2D } from './FurniturePreview2D.tsx'
import { viewToShow } from './frame.ts'
import { Installations2D } from './Installations2D.tsx'
import { FURNITURE_DND_TYPE } from '../dnd.ts'
import { fmtM } from '../theme.ts'
import { OpeningShape } from './OpeningShape.tsx'
import { distanceText, measureDetails } from './measure.ts'
import { Background, Grid, Label, PlateText } from './planShapes.tsx'
import { useHitSizes } from './hit.ts'
import { isAdditive } from './modifiers.ts'
import { zoomAt } from './pinch.ts'
import { usePlanImagePrefs } from './planImagePrefs.ts'
import { HINTS, SNAP_COLORS, TOUCH_HINTS, wallFill, wallQuad } from './planStyle.ts'
import { pickedCornerOf, type PickedCorner } from './cornerPick.ts'
import { RoomCorners } from './RoomCorners.tsx'
import { RoomEdgeLengths, RoomLabel, RoomShape } from './RoomShape.tsx'
import { SuggestionOverlay } from './SuggestionOverlay.tsx'
import { useDrawingTool } from './useDrawingTool.ts'
import { useSheetCover } from './useSheetCover.ts'
import { useTouchGestures } from './useTouchGestures.ts'
import { WallDiff } from './WallDiff.tsx'
import { WallBody, WallHandles } from './WallHandles.tsx'

// Left button drags (and pans on empty space), the middle button pans in every tool. Touch drags
// are not affected: they have no button.
Konva.dragButtons = [0, 1]

const MEASURE_COLOR = '#c026d3'

function useHtmlImage(src: string | null) {
  const [loaded, setLoaded] = useState<{ src: string; img: HTMLImageElement } | null>(null)
  useEffect(() => {
    if (!src) return
    const i = new window.Image()
    i.onload = () => setLoaded({ src, img: i })
    i.src = src
  }, [src])
  // Only return the image that belongs to the current src
  return loaded && loaded.src === src ? loaded.img : null
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setSize({ width: e!.contentRect.width, height: e!.contentRect.height }))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

export type PlanView = { scale: number; x: number; y: number }

interface Plan2DProps {
  /** Variant to show; defaults to the active one. */
  scenarioId?: string
  /** Comparison mode: no editing, only panning and zooming. */
  readOnly?: boolean
  /** Highlights walls that differ from this variant (removed: red dashed, new: green). */
  compareWith?: Scenario | null
  /** Shared pan/zoom, so two plans move together. null = fit to the container. */
  sharedView?: { value: PlanView | null; set(v: PlanView | null): void }
  title?: string
}

export function Plan2D({ scenarioId, readOnly = false, compareWith = null, sharedView, title }: Plan2DProps = {}) {
  const [containerRef, size] = useSize<HTMLDivElement>()
  const stageRef = useRef<Konva.Stage>(null)
  const project = useStore((s) => s.project)!
  const scenario = project.scenarios.find((sc) => sc.id === scenarioId) ?? activeScenario(project)
  const storeTool = useStore((s) => s.tool)
  const storeSelection = useStore((s) => s.selection)
  const storeSuggestion = useStore((s) => s.suggestion)
  const runKind = useStore((s) => s.runKind)
  const showInstallations = useStore((s) => s.showInstallations)
  const tool = readOnly ? 'select' : storeTool
  const selection = readOnly ? NO_SELECTION : storeSelection
  const single = singleSelected(selection)
  const suggestion = readOnly ? null : storeSuggestion
  const interactive = !readOnly && tool === 'select'
  const { pick, setInstallationSettings } = useStore.getState()

  const img = useHtmlImage(
    project.planImage ? `${api.planUrl(project.id)}?v=${project.createdAt}-${project.planImage.file}` : null,
  )
  const ppm = project.calibration.pxPerMeter
  const imgW = project.planImage ? project.planImage.width / ppm : 15
  const imgH = project.planImage ? project.planImage.height / ppm : 10

  /** null = fit the drawing to the container */
  const [ownView, setOwnView] = useState<PlanView | null>(null)
  const manualView = sharedView ? sharedView.value : ownView
  const setManualView = sharedView ? sharedView.set : setOwnView
  // Shared by every Plan2D of this project (both compare panes) and remembered in localStorage
  const [planPrefs, setPlanPrefs] = usePlanImagePrefs(project.id)
  const [showDims, setShowDims] = useState(true)
  const issues = useMemo(() => furnitureIssues(scenario), [scenario])
  // Furniture footprints that room labels try not to cover (rugs may be covered)
  const labelObstacles = useMemo(
    () =>
      scenario.furniture.flatMap((f) => {
        const cat = getCatalogItem(f.catalogId)
        return cat.shape === 'rug' ? [] : [footprint(f, itemSize(f, cat))]
      }),
    [scenario.furniture],
  )
  const lastButtonRef = useRef(0)
  const hit = useHitSizes()
  const coarse = useCoarsePointer()
  // The DrawBar stays above the phone's bottom sheet; with the sheet (nearly) all the way up there
  // is no plan left to draw on, and the bar steps aside
  const narrow = useIsNarrow()
  const sheetCover = useSheetCover(containerRef, narrow)
  const roomForBar = size.height - sheetCover > 140

  const fitView = useMemo(() => {
    if (size.width < 50) return null
    const scale = Math.min(size.width / imgW, size.height / imgH) * 0.92
    return { scale, x: (size.width - imgW * scale) / 2, y: (size.height - imgH * scale) / 2 }
  }, [size, imgW, imgH])
  const view = manualView ?? fitView

  // While furniture is previewed one piece at a time, the plan shows its room, clear of the phone's
  // sheet; the view from before comes back afterwards. Followed as the sheet moves and the view is
  // resized, but not when the user pans or zooms: the plan is theirs to move in between.
  const framedRoomId = useStore((s) => (!readOnly && s.furniturePreview?.frame ? s.furniturePreview.roomId : null))
  const framedRoom = framedRoomId ? scenario.rooms.find((r) => r.id === framedRoomId) : undefined
  const framedPolygon = framedRoom?.polygon
  const viewRef = useRef({ manualView, setManualView })
  useEffect(() => {
    viewRef.current = { manualView, setManualView }
  }, [manualView, setManualView])
  const beforeFrameRef = useRef<{ view: PlanView | null } | null>(null)
  const freeHeight = size.height - sheetCover
  useEffect(() => {
    const { manualView: current, setManualView: setView } = viewRef.current
    if (!framedPolygon) {
      if (beforeFrameRef.current) setView(beforeFrameRef.current.view)
      beforeFrameRef.current = null
      return
    }
    // Too little of the plan shows (the sheet is on its way down from full height): wait
    const framed = size.width < 50 || freeHeight < 100 ? null : viewToShow(framedPolygon, size.width, freeHeight)
    if (!framed) return
    beforeFrameRef.current ??= { view: current }
    setView(framed)
  }, [framedPolygon, size.width, freeHeight])

  const scale = view?.scale ?? 40
  const px = (n: number) => n / scale // screen pixels → meters
  const walls = scenario.walls

  const {
    cursor,
    setCursor,
    anchor,
    roomPts,
    calPts,
    measurement,
    typedLength,
    setTypedLength,
    commitTypedLength,
    wallEnd,
    shiftRef,
    calibrating,
    finishCalibration,
    clearMeasurement,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerClick,
    endChain,
  } = useDrawingTool({
    stageRef,
    tool,
    readOnly,
    walls,
    scale,
    ppm,
    setManualView,
  })
  // The measured line: to the pointer until the second point is clicked
  const measureEnd = tool === 'measure' && measurement ? (measurement.b ?? cursor?.p ?? null) : null
  const measured = measurement && measureEnd && dist(measurement.a, measureEnd) > 1e-6 ? measureEnd : null

  const onWheel = (e: KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault()
    const stage = stageRef.current
    if (!stage || !view) return
    const factor = e.evt.deltaY > 0 ? 1 / 1.12 : 1.12
    setManualView(zoomAt(view, stage.getPointerPosition()!, view.scale * factor))
  }
  const { multiTouchRef, lastPointerTypeRef } = useTouchGestures(containerRef, stageRef, setManualView)

  const selectedWall = single?.kind === 'wall' ? walls.find((w) => w.id === single.id) : undefined
  /**
   * The selected room when its corners can be dragged: it is drawn across an open area, not
   * bounded by walls (those follow their walls). It keeps its handles while a corner is dragged,
   * even if the outline comes to run along walls on the way.
   */
  const [draggingCorner, setDraggingCorner] = useState(false)
  const selectedRoom = single?.kind === 'room' ? scenario.rooms.find((r) => r.id === single.id) : undefined
  const freeRoom = useMemo(
    () =>
      selectedRoom && selectedRoom.polygon.length >= 3 && !boundingWalls(selectedRoom.polygon, walls)
        ? selectedRoom
        : undefined,
    [selectedRoom, walls],
  )
  const cornerRoom = draggingCorner ? selectedRoom : freeRoom
  // The corner a finger last touched, for «Fjern hjørne»; forgotten when another room (or none) gets
  // the handles, so it does not come back when the same room is selected again later
  const [pickedCorner, setPickedCorner] = useState<PickedCorner | null>(null)
  const [cornerRoomId, setCornerRoomId] = useState(cornerRoom?.id)
  if (cornerRoomId !== cornerRoom?.id) {
    setCornerRoomId(cornerRoom?.id)
    setPickedCorner(null)
  }
  const cornerIndex = interactive ? pickedCornerOf(pickedCorner, cornerRoom) : null
  const removeCorner = () => {
    if (!cornerRoom || cornerIndex === null) return
    const next = removeVertex(cornerRoom.polygon, cornerIndex)
    setPickedCorner(null)
    if (next) useStore.getState().setRoomPolygon(cornerRoom.id, next)
  }
  /** How far the selected wall has been moved while its body is dragged. */
  const [wallMoved, setWallMoved] = useState<number | null>(null)
  /** The opening being dragged, with the wall it lands on (highlighted) and its gap to the nearer end. */
  const [draggedOpeningId, setDraggedOpeningId] = useState<string | null>(null)
  const draggedOpening = draggedOpeningId ? scenario.openings.find((o) => o.id === draggedOpeningId) : undefined
  const draggedOpeningWall = draggedOpening && walls.find((w) => w.id === draggedOpening.wallId)
  const draggedOpeningGap =
    draggedOpening && draggedOpeningWall ? openingEndGap(draggedOpening, draggedOpeningWall) : null
  const crosshair = tool !== 'select'

  /**
   * The selection rectangle: Shift + drag from empty space (the background or a room) with Velg, or
   * with «Velg flere» on, one finger dragged there. A plain drag still pans. It catches what lies
   * wholly inside (itemsInBox) and adds it to the selection. Followed on the window, so it ends even
   * when released off the plan, and in the capture phase, ahead of useTouchGestures, which keeps a
   * pinch's events from everything else: a second finger calls the rectangle off.
   */
  const [marquee, setMarquee] = useState<{ a: Vec2; b: Vec2 } | null>(null)
  const marqueeRef = useRef(false)
  const startMarquee = (e: KonvaEventObject<PointerEvent>) => {
    const stage = stageRef.current
    const a = stage?.getRelativePointerPosition()
    if (!stage || !a) return
    marqueeRef.current = true
    const { pointerId } = e.evt
    const startScreen = { x: e.evt.clientX, y: e.evt.clientY }
    // A fingertip wobbles more than a mouse before it counts as a drag (see useTouchGestures)
    const slop = e.evt.pointerType === 'touch' ? 10 : 4
    let b = a
    const stop = () => {
      window.removeEventListener('pointerdown', other, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      marqueeRef.current = false
      setMarquee(null)
    }
    const other = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) stop()
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      stage.setPointersPositions(ev)
      b = stage.getRelativePointerPosition() ?? b
      setMarquee({ a, b })
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      stop()
      // A Shift+click without a drag is just a click (toggles a room, or does nothing on the background)
      if (ev.type === 'pointercancel' || Math.hypot(ev.clientX - startScreen.x, ev.clientY - startScreen.y) < slop)
        return
      const { project: p, showInstallations: installations } = useStore.getState()
      if (!p) return
      useStore.getState().setSelection(itemsInBox(activeScenario(p), boxFrom(a, b), { installations }), true)
    }
    window.addEventListener('pointerdown', other, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
  }

  return (
    <div
      ref={containerRef}
      className="plan2d"
      style={{ cursor: crosshair ? 'crosshair' : 'default' }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(FURNITURE_DND_TYPE)) e.preventDefault()
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(FURNITURE_DND_TYPE)
        const stage = stageRef.current
        if (!id || !stage || readOnly) return
        e.preventDefault()
        stage.setPointersPositions(e.nativeEvent)
        const p = stage.getRelativePointerPosition()
        if (p) useStore.getState().addFurniture(id, p, { snap: !e.shiftKey })
        useStore.getState().setTool('select')
      }}
    >
      {view && (
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          x={view.x}
          y={view.y}
          scaleX={view.scale}
          scaleY={view.scale}
          draggable
          // Pointer events throughout: Konva fires mousedown/click only for a mouse, and
          // touchstart/tap only for a finger, but pointerdown/pointerclick for both
          onPointerDown={(e) => {
            lastButtonRef.current = e.evt.button
            const empty = e.target === stageRef.current || ['bg', 'room'].includes(e.target.name())
            if (interactive && e.evt.button === 0 && isAdditive(e.evt) && empty) startMarquee(e)
            onPointerDown(e)
          }}
          onDragStart={(e) => {
            // A second finger turned the gesture into a pinch (see useTouchGestures)
            if (multiTouchRef.current) {
              e.target.stopDrag()
              return
            }
            if (e.target !== stageRef.current || lastButtonRef.current !== 0) return
            if (tool !== 'select' || marqueeRef.current) e.target.stopDrag()
          }}
          onDragEnd={(e) => {
            if (e.target === stageRef.current) setManualView({ scale: view.scale, x: e.target.x(), y: e.target.y() })
          }}
          onWheel={onWheel}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onMouseLeave={() => setCursor(null)}
          onPointerClick={onPointerClick}
          onContextMenu={(e) => {
            e.evt.preventDefault()
            // A long press opens the context menu on Android: a finger held still to aim must not
            // end the wall. Right-click is a mouse thing.
            if (lastPointerTypeRef.current === 'touch') return
            endChain()
          }}
        >
          <Layer>
            <Background fill="#f8fafc" />
            <Grid />
            {img && planPrefs.visible && (
              <KImage name="bg" image={img} width={imgW} height={imgH} opacity={planPrefs.opacity} />
            )}
          </Layer>
          <Layer>
            {scenario.rooms.map((r) => (
              <RoomShape key={r.id} room={r} selected={isSelected(selection, r.id)} interactive={interactive} />
            ))}
            {walls.map((w) => (
              <Line
                key={w.id}
                points={wallQuad(w, walls)}
                closed
                fill={wallFill(w, isSelected(selection, w.id))}
                opacity={0.9}
                hitStrokeWidth={hit.wall}
                strokeScaleEnabled={false}
                onPointerClick={(e) => {
                  if (!interactive) return
                  e.cancelBubble = true
                  pick({ kind: 'wall', id: w.id }, isAdditive(e.evt))
                }}
              />
            ))}
            {selectedWall && interactive && <WallBody wall={selectedWall} scenario={scenario} onMove={setWallMoved} />}
            {compareWith && <WallDiff current={scenario} other={compareWith} />}
            {draggedOpeningWall && (
              <Line
                points={wallQuad(draggedOpeningWall, walls)}
                closed
                stroke="#2563eb"
                strokeWidth={3}
                strokeScaleEnabled={false}
                listening={false}
              />
            )}
            {scenario.openings.map((o) => {
              const w = walls.find((x) => x.id === o.wallId)
              return w ? (
                <OpeningShape
                  key={o.id}
                  o={o}
                  wall={w}
                  scale={scale}
                  selected={isSelected(selection, o.id)}
                  movable={single?.id === o.id}
                  interactive={interactive}
                  onSelect={(additive) => pick({ kind: 'opening', id: o.id }, additive)}
                  onDragging={(dragging) => setDraggedOpeningId(dragging ? o.id : null)}
                />
              ) : null
            })}
            {scenario.furniture.map((f) => (
              <Furniture2D
                key={f.id}
                item={f}
                issues={issues.get(f.id)}
                selected={isSelected(selection, f.id)}
                alone={single?.id === f.id}
                interactive={interactive}
                scale={scale}
                shiftRef={shiftRef}
              />
            ))}
            {showInstallations && (
              <Installations2D scenario={scenario} scale={scale} interactive={interactive} selection={selection} />
            )}
            {/* Labels above furniture and openings, but click-through to what lies under them */}
            <Group listening={false}>
              {scenario.rooms.map((r) => (
                <RoomLabel key={`label-${r.id}`} room={r} scale={scale} obstacles={labelObstacles} />
              ))}
              {showDims && scenario.rooms.map((r) => <RoomEdgeLengths key={`dim-${r.id}`} room={r} scale={scale} />)}
            </Group>
            {selectedWall && (
              <WallHandles
                wall={selectedWall}
                scenario={scenario}
                scale={scale}
                shiftRef={shiftRef}
                moved={wallMoved}
              />
            )}
            {cornerRoom && interactive && (
              <RoomCorners
                room={cornerRoom}
                walls={walls}
                scale={scale}
                shiftRef={shiftRef}
                onDragging={setDraggingCorner}
                picked={cornerIndex}
                onPick={(index) => setPickedCorner({ roomId: cornerRoom.id, index })}
              />
            )}
            {suggestion && <SuggestionOverlay scale={scale} />}
            {!readOnly && <FurniturePreview2D scale={scale} />}
            {draggedOpeningWall && draggedOpeningGap && (
              <Label
                at={lerp(draggedOpeningWall[draggedOpeningGap.end], draggedOpeningGap.edge, 0.5)}
                text={fmtM(draggedOpeningGap.gap)}
                scale={scale}
                color="#2563eb"
              />
            )}

            {/* Tool previews */}
            {tool === 'wall' && anchor && wallEnd && (
              <>
                <Line
                  points={[anchor.x, anchor.y, wallEnd.x, wallEnd.y]}
                  stroke="#2563eb"
                  strokeWidth={2}
                  dash={[6, 4]}
                  strokeScaleEnabled={false}
                />
                <Label
                  at={add(anchor, mul(sub(wallEnd, anchor), 0.5))}
                  text={typedLength !== null ? `${typedLength} m ⏎` : fmtM(dist(anchor, wallEnd))}
                  scale={scale}
                  color={typedLength !== null ? '#2563eb' : undefined}
                />
              </>
            )}
            {(tool === 'room' || tool === 'ceiling' || tool === 'run') && roomPts.length > 0 && (
              <Line
                points={[...roomPts, ...(cursor ? [cursor.p] : [])].flatMap((p) => [p.x, p.y])}
                stroke={tool === 'run' ? RUN_INFO[runKind].color : '#7c3aed'}
                strokeWidth={2}
                strokeScaleEnabled={false}
              />
            )}
            {tool === 'calibrate' && calPts.length > 0 && (
              <Line
                points={[...calPts, ...(cursor ? [cursor.p] : [])].flatMap((p) => [p.x, p.y])}
                stroke="#dc2626"
                strokeWidth={2}
                strokeScaleEnabled={false}
              />
            )}
            {measurement && measured && (
              <Group listening={false}>
                <Line
                  points={[measurement.a.x, measurement.a.y, measured.x, measured.y]}
                  stroke={MEASURE_COLOR}
                  strokeWidth={2}
                  dash={[6, 4]}
                  strokeScaleEnabled={false}
                />
                {/* End ticks across the line */}
                {(['a', 'b'] as const).map((end) => {
                  const p = end === 'a' ? measurement.a : measured
                  const d = norm(sub(measured, measurement.a))
                  const t = mul({ x: -d.y, y: d.x }, px(7))
                  return (
                    <Line
                      key={end}
                      points={[p.x - t.x, p.y - t.y, p.x + t.x, p.y + t.y]}
                      stroke={MEASURE_COLOR}
                      strokeWidth={2}
                      strokeScaleEnabled={false}
                    />
                  )
                })}
                <Label
                  at={add(measurement.a, mul(sub(measured, measurement.a), 0.5))}
                  text={fmtM(dist(measurement.a, measured))}
                  scale={scale}
                  color={MEASURE_COLOR}
                />
                {measurement.b && measureDetails(measurement.a, measured) && (
                  <PlateText
                    at={add(measurement.a, mul(sub(measured, measurement.a), 0.5))}
                    text={measureDetails(measurement.a, measured)}
                    scale={scale}
                    fontSize={11}
                    color="#475569"
                    dy={10}
                  />
                )}
              </Group>
            )}
            {marquee && (
              <Rect
                {...(({ x0, y0, x1, y1 }) => ({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }))(
                  boxFrom(marquee.a, marquee.b),
                )}
                fill="rgba(37, 99, 235, 0.08)"
                stroke="#2563eb"
                strokeWidth={1}
                dash={[4, 3]}
                strokeScaleEnabled={false}
                listening={false}
              />
            )}
            {crosshair && cursor && (
              <Circle x={cursor.p.x} y={cursor.p.y} radius={px(5)} fill={SNAP_COLORS[cursor.kind]} listening={false} />
            )}
          </Layer>
        </Stage>
      )}
      <div className="plan2d-overlay">
        {project.planImage && (
          <button
            className={planPrefs.visible ? 'active' : ''}
            aria-pressed={planPrefs.visible}
            onClick={() => setPlanPrefs({ visible: !planPrefs.visible })}
            title="Vis den opplastede plantegningen under det tegnede. Skru av for å se bare vegger, rom og møbler."
          >
            Plantegning
          </button>
        )}
        {project.planImage && planPrefs.visible && (
          <label title="Gjennomsiktighet på plantegningen">
            Tegning
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={planPrefs.opacity}
              onChange={(e) => setPlanPrefs({ opacity: +e.target.value })}
            />
          </label>
        )}
        <button
          className={showDims ? 'active' : ''}
          onClick={() => setShowDims(!showDims)}
          title="Vis innvendige vegglengder i hvert rom (det du måler med tommestokk inne i rommet)"
        >
          Mål
        </button>
        <button
          className={showInstallations ? 'active' : ''}
          onClick={() => setInstallationSettings({ showInstallations: !showInstallations })}
          title="Vis stikkontakter, rør, kanaler og nedforet tak"
        >
          Installasjoner
        </button>
        <button onClick={() => setManualView(null)} title="Tilpass visning">
          ⤢
        </button>
        {title && <span className="plan-title">{title}</span>}
        {measurement && measured && (
          <span className="measure-readout" role="status">
            {distanceText(measurement.a, measured)}
            {measurement.b && measureDetails(measurement.a, measured) && (
              <span className="muted"> ({measureDetails(measurement.a, measured)})</span>
            )}
          </span>
        )}
        {!readOnly && <span className="hint">{(coarse ? TOUCH_HINTS : HINTS)[tool]}</span>}
      </div>
      {!readOnly && roomForBar && (
        <DrawBar
          tool={tool}
          coarse={coarse}
          drawing={anchor !== null || roomPts.length > 0 || calPts.length > 0}
          wallStarted={anchor !== null}
          length={typedLength}
          onLength={setTypedLength}
          onSetLength={commitTypedLength}
          measuring={measurement !== null}
          onClearMeasurement={clearMeasurement}
          onFinish={endChain}
          onCancel={() => useStore.getState().escape()}
          bottom={sheetCover}
          corner={
            cornerRoom && cornerIndex !== null
              ? { removable: removeVertex(cornerRoom.polygon, cornerIndex) !== null, onRemove: removeCorner }
              : null
          }
        />
      )}
      {/* In the body, not in the plan: on a tablet the views area is a size container, which is the
          containing block of anything fixed inside it, so the backdrop would cover only the views */}
      {calibrating && createPortal(<CalibrateDialog onDone={finishCalibration} />, document.body)}
    </div>
  )
}
