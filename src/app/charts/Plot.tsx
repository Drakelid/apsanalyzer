import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'

export interface Scale {
  readonly x: (value: number) => number
  readonly y: (value: number) => number
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly width: number
}

export interface Tick {
  readonly value: number
  readonly label: string
  readonly isLimit?: boolean
}

interface PlotProps {
  readonly label: string
  readonly height: number
  readonly xRange: readonly [number, number]
  readonly yRange: readonly [number, number]
  readonly xTicks: readonly Tick[]
  readonly yTicks: readonly Tick[]
  readonly target?: readonly [number, number]
  /** Position under the pointer, or null when it has left. */
  readonly onPoint?: (value: number | null) => void
  readonly cursor?: number | null
  readonly children: (scale: Scale) => ReactNode
}

const MARGIN = { left: 36, right: 6, top: 8, bottom: 20 }
const DEFAULT_WIDTH = 340
/** A4 without margins, in CSS pixels. */
const PRINT_WIDTH = 688

/** Width of the element, so that text in the drawing keeps its size on every screen. */
function useWidth(): readonly [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0)
      if (next > 0) setWidth(next)
    })
    observer.observe(element)
    // The page is laid out for paper before the observer can report the new width.
    const fitPaper = (): void => flushSync(() => setWidth(PRINT_WIDTH))
    const fitScreen = (): void => setWidth(Math.round(element.getBoundingClientRect().width) || DEFAULT_WIDTH)
    window.addEventListener('beforeprint', fitPaper)
    window.addEventListener('afterprint', fitScreen)
    return () => {
      observer.disconnect()
      window.removeEventListener('beforeprint', fitPaper)
      window.removeEventListener('afterprint', fitScreen)
    }
  }, [])
  return [ref, width]
}

/** Axes and pointer handling shared by all charts. The chart itself is drawn by `children`. */
export function Plot({
  label, height, xRange, yRange, xTicks, yTicks, target, onPoint, cursor, children,
}: PlotProps) {
  const [ref, width] = useWidth()
  const left = MARGIN.left
  const right = width - MARGIN.right
  const top = MARGIN.top
  const bottom = height - MARGIN.bottom
  const scale: Scale = {
    left, right, top, bottom, width,
    x: (v) => left + ((v - xRange[0]) / (xRange[1] - xRange[0])) * (right - left),
    y: (v) => {
      const share = (v - yRange[0]) / (yRange[1] - yRange[0])
      return bottom - Math.min(1, Math.max(0, share)) * (bottom - top)
    },
  }
  const point = (event: PointerEvent<SVGSVGElement>): void => {
    if (onPoint === undefined) return
    const box = event.currentTarget.getBoundingClientRect()
    const position = ((event.clientX - box.left) / box.width) * width
    const share = Math.min(1, Math.max(0, (position - left) / (right - left)))
    onPoint(xRange[0] + share * (xRange[1] - xRange[0]))
  }
  return (
    <div ref={ref}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        onPointerMove={point}
        onPointerDown={point}
        // A finger leaves as soon as it is lifted, and the value must stay readable after that.
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') onPoint?.(null) }}
      >
        {target && (
          <rect
            className="target"
            x={left}
            width={right - left}
            y={scale.y(target[1])}
            height={scale.y(target[0]) - scale.y(target[1])}
          />
        )}
        {yTicks.map((t) => (
          <g key={t.value}>
            <line
              className={t.isLimit ? 'limit' : 'grid'}
              x1={left} x2={right} y1={scale.y(t.value)} y2={scale.y(t.value)}
            />
            <text x={left - 5} y={scale.y(t.value) + 4} textAnchor="end">{t.label}</text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text
            key={t.value}
            x={scale.x(t.value)}
            y={height - 4}
            textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
          >
            {t.label}
          </text>
        ))}
        {children(scale)}
        {cursor != null && (
          <line className="cursor" x1={scale.x(cursor)} x2={scale.x(cursor)} y1={top} y2={bottom} />
        )}
      </svg>
    </div>
  )
}

export interface Point {
  readonly x: number
  readonly y: number | null
}

/** A line with a break wherever a value is missing. */
export function linePath(points: readonly Point[], scale: Scale): string {
  let isOpen = false
  return points
    .map((p) => {
      if (p.y === null) {
        isOpen = false
        return ''
      }
      const command = isOpen ? 'L' : 'M'
      isOpen = true
      return `${command}${scale.x(p.x).toFixed(1)} ${scale.y(p.y).toFixed(1)}`
    })
    .join('')
}

export interface RangePoint {
  readonly x: number
  readonly low: number | null
  readonly high: number | null
}

/** Closed areas between two curves, one for each stretch without missing values. */
export function areaPath(points: readonly RangePoint[], scale: Scale): string {
  const stretches: { x: number; low: number; high: number }[][] = [[]]
  for (const { x, low, high } of points) {
    if (low === null || high === null) stretches.push([])
    else stretches[stretches.length - 1]!.push({ x, low, high })
  }
  const at = (x: number, y: number): string => `${scale.x(x).toFixed(1)} ${scale.y(y).toFixed(1)}`
  return stretches
    .filter((s) => s.length > 1)
    .map((s) => {
      const upper = s.map((p) => at(p.x, p.high))
      const lower = [...s].reverse().map((p) => at(p.x, p.low))
      return `M${[...upper, ...lower].join('L')}Z`
    })
    .join('')
}

export const DAY_TICKS: readonly Tick[] = [0, 6, 12, 18, 24].map((hour) => ({
  value: hour * 60,
  label: `${String(hour).padStart(2, '0')}:00`,
}))
