import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest globals are off, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup()
})

// jsdom has matchMedia since 31.1 and answers from its 1024 px window, which is the tablet layout.
// Without it the app keeps the desktop layout (see device.ts); a test that wants another one uses
// stubMatchMedia.
Reflect.deleteProperty(globalThis, 'matchMedia')

// jsdom has pointer capture since 31.1 too, but it throws for a pointer it does not know, and those of
// fireEvent are made up. Without it the components skip the capture.
if (typeof Element !== 'undefined')
  for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'])
    Reflect.deleteProperty(Element.prototype, name)
