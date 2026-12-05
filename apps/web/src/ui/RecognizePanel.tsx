import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getCatalogItem,
  newId,
  type RecognizeResult,
  type RecognizedItem,
  catalogIssueUrl,
  proposalToCustomFurniture,
  type Room,
} from '@romslig/shared'
import { recognizeFurniture } from '@romslig/ai'
import { prepareImage } from '../api.ts'
import { withAi } from '../ai/client.ts'
import { useIsNarrow } from '../device.ts'
import { DirectionPicker } from './DirectionPicker.tsx'
import { activeScenario, useStore } from '../store.ts'
import { showPhotoFlowPlan } from '../photoFlow.ts'
import { clearSession, readSession, writeSession, type PreparedPhoto } from './recognizeSession.ts'
import { placementOrder, planPlacement, previewId, type PlacePick } from './recognizePlacement.ts'

const CONFIDENCE = { high: 'sikker', medium: 'ganske sikker', low: 'usikker' } as const
const SIDES = {
  top: 'mot veggen øverst',
  right: 'mot veggen til høyre',
  bottom: 'mot veggen nederst',
  left: 'mot veggen til venstre',
  free: 'frittstående',
} as const
const cm = (m: number) => Math.round(m * 100)

/** At most this many photos per recognition (the API takes 1–4). */
const MAX_PHOTOS = 4

/**
 * Asks the device to keep the screen on while Claude looks at the photos (30–60 s). Resolves to
 * null where the API is missing or refuses (no permission, battery saver), which costs nothing.
 */
async function keepScreenOn(): Promise<WakeLockSentinel | null> {
  try {
    return 'wakeLock' in navigator ? await navigator.wakeLock.request('screen') : null
  } catch {
    return null
  }
}

/** `onClose` says how the panel ended: closed by the user, or with the furniture placed. */
export function RecognizePanel({ room, onClose }: { room: Room; onClose(how: 'cancel' | 'placed'): void }) {
  const project = useStore((s) => s.project)!
  /** Downscaled photos with the plan wall each faces, restored if the tab was reloaded. */
  const [photos, setPhotos] = useState<PreparedPhoto[]>(() => {
    const saved = readSession(project.id)
    return saved?.roomId === room.id ? saved.photos.slice(0, MAX_PHOTOS) : []
  })
  /** Photos picked but still being downscaled. */
  const [preparing, setPreparing] = useState(0)
  const scenario = activeScenario(project)
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<RecognizeResult | null>(null)
  const [chosen, setChosen] = useState<Set<number>>(() => new Set())
  /** Items to add as the project's own furniture type instead of the nearest catalog item. */
  const [asCustom, setAsCustom] = useState<Set<number>>(() => new Set())
  /** Going through the items one at a time: how far along the placement order; null in the list. */
  const [review, setReview] = useState<number | null>(null)
  /** The list row under the pointer, whose piece stands out in the plan. */
  const [hovered, setHovered] = useState<number | null>(null)
  const reviewRef = useRef<HTMLDivElement>(null)
  const narrow = useIsNarrow()
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const newestRef = useRef<HTMLLIElement>(null)
  const shownRef = useRef(photos.length)

  // Keep the room and photos for this tab, so a reload while the camera is open brings them back
  useEffect(() => {
    writeSession({ projectId: project.id, roomId: room.id, photos })
  }, [project.id, room.id, photos])

  // Bring the newest photo and its direction picker into view after each one is added
  useEffect(() => {
    if (photos.length > shownRef.current) newestRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    shownRef.current = photos.length
  }, [photos.length])

  /** The own furniture type each item with a proposal becomes if added as one (made once: stable ids). */
  const customTypes = useMemo(
    () =>
      (result?.items ?? []).map((it) =>
        it.proposal ? { ...proposalToCustomFurniture(it.proposal), ...it.size } : null,
      ),
    [result],
  )
  /** The items in the order they are placed, which is also the order they are gone through. */
  const order = useMemo(() => placementOrder(result?.items ?? []), [result])
  const current = review === null ? null : (order[review] ?? null)

  /** The chosen items, and `also` (the one being looked at) whether chosen or not. */
  const picks = useMemo(
    () =>
      (also: number | null): PlacePick[] =>
        (result?.items ?? []).flatMap((item, index) =>
          chosen.has(index) || index === also
            ? [{ index, item, custom: asCustom.has(index) ? (customTypes[index] ?? null) : null }]
            : [],
        ),
    [result, chosen, asCustom, customTypes],
  )
  /** Where the chosen items (and the one being looked at) go: what the plan shows before they are added. */
  const planned = useMemo(
    () => (result ? planPlacement(scenario, room, picks(current), project.customFurniture) : []),
    [result, scenario, room, picks, current, project.customFurniture],
  )

  const focus = current ?? hovered
  const reviewing = review !== null
  useEffect(() => {
    useStore.getState().setFurniturePreview(
      result
        ? {
            roomId: room.id,
            items: planned.map((p) => ({ ...p.furniture, size: p.size })),
            types: picks(current).flatMap((p) => (p.custom ? [p.custom] : [])),
            focusId: focus === null ? null : previewId(focus),
            frame: reviewing,
          }
        : null,
    )
  }, [result, planned, picks, current, focus, reviewing, room.id])
  // The preview goes with the panel, however it leaves the screen
  useEffect(() => () => useStore.getState().setFurniturePreview(null), [])

  // In the phone's half-open sheet, keep the item being looked at in view
  useEffect(() => {
    if (review !== null) reviewRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [review])

  const startReview = () => {
    const store = useStore.getState()
    // The pieces show in the plan and in 3D, not in the comparison. On a phone the plan is moved clear
    // of the half-open sheet, which the 3D view is not
    if (store.view === 'compare' || (narrow && store.view === '3d')) store.setView('2d')
    setHovered(null)
    setReview(0)
    showPhotoFlowPlan(true)
  }
  const endReview = () => {
    setReview(null)
    showPhotoFlowPlan(false)
  }
  /** Takes the item being looked at, or leaves it out, and goes on to the next (after the last: the list). */
  const decide = (take: boolean) => {
    if (review === null || current === null) return
    const next = new Set(chosen)
    if (take) next.add(current)
    else next.delete(current)
    setChosen(next)
    if (review + 1 < order.length) setReview(review + 1)
    else endReview()
  }

  const full = photos.length + preparing >= MAX_PHOTOS

  /** Adds picked photos to the list (never replaces it), downscaled one at a time to spare memory. */
  const addPhotos = async (input: HTMLInputElement) => {
    const picked = Array.from(input.files ?? [])
    // Without this, picking the same file again fires no change event
    input.value = ''
    const take = picked.slice(0, Math.max(0, MAX_PHOTOS - photos.length - preparing))
    if (!take.length) return
    setError(picked.length > take.length ? `Bare ${MAX_PHOTOS} bilder kan brukes. De siste ble ikke lagt til.` : null)
    setPreparing((n) => n + take.length)
    for (const file of take) {
      try {
        const image = await prepareImage(file)
        setPhotos((list) =>
          list.length >= MAX_PHOTOS ? list : [...list, { id: newId('ph_'), ...image, facing: null }],
        )
      } catch {
        setError('Klarte ikke å lese bildet. Prøv et annet (JPEG eller PNG).')
      } finally {
        setPreparing((n) => n - 1)
      }
    }
  }

  const close = (how: 'cancel' | 'placed') => {
    clearSession()
    onClose(how)
  }

  const run = async () => {
    setBusy(true)
    setError(null)
    const wakeLock = await keepScreenOn()
    try {
      const images = photos.map((p) => ({ mediaType: p.mediaType, data: p.data, facing: p.facing }))
      const r = await withAi((client) => recognizeFurniture(client, { project, roomId: room.id, hint, images }))
      if (!r) return // no key yet: the key dialog is open
      setResult(r)
      setChosen(new Set(r.items.map((_, i) => i).filter((i) => r.items[i]!.confidence !== 'low')))
      setAsCustom(new Set(r.items.map((_, i) => i).filter((i) => r.items[i]!.proposal)))
      setReview(null)
      setHovered(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      wakeLock?.release().catch(() => {})
    }
  }

  const accept = () => {
    if (!result) return
    const store = useStore.getState()
    const taken = picks(null)
    // The same placement as the preview showed. Furniture the catalog has nothing similar for
    // becomes the project's own type, with the size seen in the photos.
    const plan = planPlacement(activeScenario(store.project!), room, taken, store.project!.customFurniture)
    const custom = taken.flatMap((p) => (p.custom ? [p.custom] : []))
    if (custom.length) store.addCustomFurniture(custom)
    const placed = plan.map((p) => ({ ...p.furniture, id: newId('f_') }))
    store.addFurnitureItems(placed)
    // Show the new furniture in the plan, selected, so it can be moved into place straight away
    if (store.view === '3d' || store.view === 'compare') store.setView('2d')
    placed.forEach((f, i) => {
      if (i === 0) store.select({ kind: 'furniture', id: f.id })
      else store.pick({ kind: 'furniture', id: f.id }, true)
    })
    // Last, so whatever follows the selection (the phone's sheet) hears that the panel is done after it
    close('placed')
  }

  /** Whether the item is added as the project's own type (it has a proposal) or as the nearest catalog item. */
  const toggleCustom = (i: number, on: boolean) => {
    const next = new Set(asCustom)
    if (on) next.add(i)
    else next.delete(i)
    setAsCustom(next)
  }
  const reviewed = result && current !== null ? result.items[current] : undefined
  const reviewedPlan = planned.find((p) => p.index === current)
  const reviewedPhoto = reviewed ? photos[reviewed.photo - 1] : undefined

  return (
    <section className="recognize">
      <div className="row spread">
        <h4>Gjenkjenn møbler fra bilder</h4>
        <button className="link" onClick={() => close('cancel')}>
          Lukk
        </button>
      </div>
      {!result && (
        <>
          <p className="muted">
            Bruk 1–4 bilder av «{room.name}». Ta dem gjerne fra hjørnene, så hele rommet er med. Møblene legges inn i
            varianten «{activeScenario(project).name}».
          </p>
          {photos.length > 0 && (
            <>
              <p className="muted">
                For hvert bilde: velg veggen du så mot da du tok det. Da vet Claude hvilken vegg som er hvor.
              </p>
              <ul className="photo-list">
                {photos.map((p, i) => {
                  const last = i === photos.length - 1
                  return (
                    <li key={p.id} ref={last ? newestRef : undefined} className={last ? 'newest' : undefined}>
                      <div className="photo-thumb">
                        <img src={`data:${p.mediaType};base64,${p.data}`} alt={`Bilde ${i + 1}`} />
                        <button
                          type="button"
                          className="link danger"
                          aria-label={`Fjern bilde ${i + 1}`}
                          disabled={busy}
                          onClick={() => setPhotos(photos.filter((x) => x.id !== p.id))}
                        >
                          Fjern
                        </button>
                      </div>
                      <DirectionPicker
                        scenario={scenario}
                        room={room}
                        value={p.facing}
                        onChange={(side) => setPhotos(photos.map((x) => (x.id === p.id ? { ...x, facing: side } : x)))}
                      />
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {preparing > 0 && <p className="muted">Gjør klar bildet…</p>}
          {photos.length >= MAX_PHOTOS && <p className="muted">Fire bilder er nok. Fjern ett for å bytte det ut.</p>}
          <label className="field">
            <span>Tips til Claude</span>
            <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="f.eks. sengen er 180 cm bred" />
          </label>
          <div className="recognize-actions">
            <div className="row">
              {/* The camera button shows on touch devices only; a desktop gets the file picker alone */}
              <button
                type="button"
                className="coarse-only"
                disabled={full || busy}
                onClick={() => cameraRef.current?.click()}
              >
                📷 Ta bilde
              </button>
              <button type="button" disabled={full || busy} onClick={() => galleryRef.current?.click()}>
                Velg <span className="coarse-only">fra</span> bilder
              </button>
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                data-testid="photo-camera"
                onChange={(e) => void addPhotos(e.currentTarget)}
              />
              <input
                ref={galleryRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                data-testid="photo-files"
                onChange={(e) => void addPhotos(e.currentTarget)}
              />
            </div>
            <button className="primary" disabled={!photos.length || preparing > 0 || busy} onClick={() => void run()}>
              {busy ? 'Claude ser på bildene…' : '✨ Gjenkjenn møbler'}
            </button>
          </div>
          {busy && (
            <p className="muted" role="status">
              Dette tar gjerne et halvt til ett minutt. La siden stå åpen så lenge.
            </p>
          )}
        </>
      )}
      {error && <p className="error">{error}</p>}
      {result && reviewed && review !== null && current !== null && (
        <div className="review" ref={reviewRef}>
          <p className="muted" role="status">
            Møbel {review + 1} av {order.length}. Det sterkeste oransje feltet viser hvor det legges.
          </p>
          <div className="review-card">
            {reviewedPhoto && (
              <img
                src={`data:${reviewedPhoto.mediaType};base64,${reviewedPhoto.data}`}
                alt={`Bilde ${reviewed.photo}`}
              />
            )}
            <div>
              <b>{reviewed.name}</b>{' '}
              <span className={`confidence ${reviewed.confidence}`}>{CONFIDENCE[reviewed.confidence]}</span>
              <br />
              <span className="muted">
                {getCatalogItem(reviewed.catalogId).name} · {cm(reviewed.size.w)}×{cm(reviewed.size.d)}×
                {cm(reviewed.size.h)} cm
              </span>
              <br />
              <span className="muted">
                {SIDES[reviewed.side]} · {reviewed.positionHint} · bilde {reviewed.photo}
              </span>
            </div>
          </div>
          {reviewedPlan && !reviewedPlan.fits && (
            <p className="note">Fant ingen ledig plass til det. Det legges midt i rommet, og må flyttes etterpå.</p>
          )}
          {reviewed.proposal && (
            <ProposalRow
              item={reviewed}
              useCustom={asCustom.has(current)}
              onToggle={(on) => toggleCustom(current, on)}
            />
          )}
          <div className="recognize-actions">
            <div className="row">
              <button className="primary" onClick={() => decide(true)}>
                Ta med
              </button>
              <button onClick={() => decide(false)}>Hopp over</button>
            </div>
            <div className="row">
              <button disabled={review === 0} onClick={() => setReview(review - 1)}>
                ← Forrige
              </button>
              <button onClick={endReview}>Til listen</button>
            </div>
          </div>
        </div>
      )}
      {result && !reviewing && (
        <>
          {result.items.length === 0 ? (
            <p className="muted">Fant ingen møbler.</p>
          ) : (
            <ul className="recognized">
              {result.items.map((it, i) => (
                <li
                  key={`${it.catalogId}:${it.name}:${it.photo}:${cm(it.size.w)}`}
                  className={hovered === i ? 'previewed' : undefined}
                  onPointerEnter={() => setHovered(i)}
                  onPointerLeave={() => setHovered((h) => (h === i ? null : h))}
                >
                  <label>
                    <input
                      type="checkbox"
                      checked={chosen.has(i)}
                      onChange={(e) => {
                        const next = new Set(chosen)
                        if (e.target.checked) next.add(i)
                        else next.delete(i)
                        setChosen(next)
                      }}
                    />
                    <span>
                      <b>{it.name}</b>
                      <br />
                      <span className="muted">
                        {getCatalogItem(it.catalogId).name} · {cm(it.size.w)}×{cm(it.size.d)}×{cm(it.size.h)} cm ·{' '}
                        {SIDES[it.side]} · bilde {it.photo}
                      </span>
                      <br />
                      <span className="muted">{it.positionHint}</span>{' '}
                      <span className={`confidence ${it.confidence}`}>{CONFIDENCE[it.confidence]}</span>
                    </span>
                  </label>
                  {it.proposal && (
                    <ProposalRow item={it} useCustom={asCustom.has(i)} onToggle={(on) => toggleCustom(i, on)} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {result.notes && <p className="muted">{result.notes}</p>}
          <div className="row recognize-actions">
            <button className="primary" disabled={!chosen.size} onClick={accept}>
              Legg inn {chosen.size} møbler
            </button>
            {result.items.length > 0 && <button onClick={startReview}>Gå gjennom ett og ett</button>}
            <button onClick={() => setResult(null)}>Prøv igjen</button>
          </div>
          <p className="muted">
            De valgte møblene vises med oransje i plantegningen og i 3D, mot riktig vegg der det er plass. Juster dem
            etterpå ved å dra. Usikker på noen av dem? Gå gjennom dem ett og ett og se hvor hvert av dem havner.
          </p>
        </>
      )}
    </section>
  )
}

/** For furniture the catalog has no good match for: use it as your own type, or propose it. */
function ProposalRow({
  item,
  useCustom,
  onToggle,
}: {
  item: RecognizedItem
  useCustom: boolean
  onToggle(on: boolean): void
}) {
  const p = item.proposal!
  const issue = catalogIssueUrl(
    { ...proposalToCustomFurniture(p), ...item.size },
    { nameEn: p.nameEn, needsNewShape: p.needsNewShape },
  )
  return (
    <div className="proposal">
      <span className={`match ${item.match}`}>
        {item.match === 'none' ? 'Ikke i katalogen' : `Ligner på «${getCatalogItem(item.catalogId).name}»`}
      </span>
      <label>
        <input type="checkbox" checked={useCustom} onChange={(e) => onToggle(e.target.checked)} />
        <span>Legg inn som eget møbel «{p.name}»</span>
      </label>
      <a
        href={issue}
        target="_blank"
        rel="noopener noreferrer"
        title="Åpner et ferdig utfylt GitHub-issue (uten bilder)"
      >
        Foreslå for katalogen ↗
      </a>
    </div>
  )
}
