import { displays } from 'nsh/desktop'
import { linux } from './linux'

// Wayland may place the first fullscreen window on a different monitor.
// Reveal the actual content only after a human has seen that window.
export const screenNumber = (id: string) => displays().findIndex(x => x.id === id) + 1
export const layoutKey = () => linux ? JSON.stringify(displays().map(x =>
  [x.id, x.name, x.primary, x.scaleFactor, x.bounds])) : ''
export type OutputGuard = { layout?: string; confirm?: boolean }
export function guard(display: string, prior?: OutputGuard & { display: string } | null): OutputGuard {
  if (!linux) return {}
  const layout = layoutKey()
  return { layout, confirm: prior?.display !== display || prior.layout !== layout || prior.confirm }
}
