import { useId, type ComponentPropsWithRef as Props } from 'react'
import { motionProps, type MotionProps } from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'

export type ProgressProps = MotionProps &
  Omit<Props<'div'>, 'children'> & {
    value: number
    max?: number
    showValue?: boolean
    /** Center uses the gauge axis. Left and right flank a line. */
    valuePosition?: 'bubble' | 'center' | 'top' | 'bottom' | 'left' | 'right'
    formatValue?: (value: number, max: number) => string
    shape?: 'line' | 'gauge'
    /** Outer radius in CSS pixels, including the stroke. */
    radius?: number
    /** Circular sweep in degrees. Full turns stay full. The gap is centered at the bottom. */
    angle?: number
    direction?: 'clockwise' | 'counterclockwise'
    effect?: 'none' | 'flow' | 'shimmer' | 'fluid'
    cycleDuration?: number
    /** Stroke or bar thickness in CSS pixels. */
    thickness?: number
  }

export function Progress({
  value,
  max = 100,
  shape = 'line',
  radius = 64,
  angle = 360,
  direction = 'clockwise',
  thickness = 8,
  effect = 'none',
  cycleDuration = 1600,
  showValue = false,
  valuePosition = 'bubble',
  formatValue,
  className,
  style,
  ...props
}: ProgressProps) {
  const id = useId().replace(/:/g, '')
  const total = Number.isFinite(max) && max > 0 ? max : 100
  const current = Number.isFinite(value) ? Math.max(0, Math.min(total, value)) : 0
  const pct = (100 * current) / total
  const label = formatValue?.(current, total) ?? Math.round(pct) + '%'
  const circular = shape === 'gauge'
  const outer = Number.isFinite(radius) ? Math.max(1, radius) : 64
  const pixels = Number.isFinite(thickness) ? Math.max(1, thickness) : 8
  // Keep thickness independent of the radius in the normalized 100-unit viewBox.
  const weight = Math.min(49, (pixels * 50) / outer)
  const remainder = Number.isFinite(angle) ? angle % 360 : 0
  const sweep = angle === 0 ? 0 : remainder < 0 ? remainder + 360 : remainder || 360
  const r = 50 - weight / 2
  const a = (sweep * Math.PI) / 360
  const clockwise = direction === 'clockwise'
  const x = r * Math.sin(a) * (clockwise ? 1 : -1)
  const y = 50 - r * Math.cos(a)
  const flag = clockwise ? 1 : 0
  const path =
    sweep === 0
      ? 'M50 0'
      : sweep === 360
        ? `M50 ${weight / 2} a${r} ${r} 0 1 ${flag} 0 ${2 * r} a${r} ${r} 0 1 ${flag} 0 ${-2 * r}`
        : `M${50 - x} ${y} A${r} ${r} 0 ${sweep > 180 ? 1 : 0} ${flag} ${50 + x} ${y}`
  // Flat ends prevent the two round caps from covering a very narrow opening.
  const cap = sweep > 180 && sweep < 360 && Math.abs(x) * 2 < weight ? 'butt' : 'round'
  const height = y + weight / 2
  const position = !showValue
    ? null
    : (circular ? ['left', 'right'] : ['center']).includes(valuePosition)
      ? 'bubble'
      : valuePosition
  const fixed = position && position !== 'bubble'
  const center = position === 'center'
  // The axis stays at y=50 even when a short arc ends above the center.
  const frameHeight = center ? Math.max(height, 50) : height
  const size = circular ? { width: outer * 2, maxWidth: '100%' } : {}
  const activeEffect = props.motion === false ? 'none' : effect
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={current}
      aria-valuetext={label}
      {...motionProps({
        ...props,
        style: { ...size, ...style, ...{ '--k-cycle': Math.max(100, cycleDuration) + 'ms' } },
      })}
      className={cn(
        'k-ui relative text-k-primary',
        !circular && 'w-full',
        fixed && 'flex gap-2 items-center',
        position === 'top' && 'flex-col',
        position === 'bottom' && 'flex-col-reverse',
        position === 'right' && 'flex-row-reverse',
        className,
      )}
    >
      {fixed && !center && (
        <span aria-hidden className="k-ui shrink-0 text-sm font-medium tabular-nums">
          {label}
        </span>
      )}
      {position === 'bubble' && (
        <span
          aria-hidden
          className="k-ui k-slider-value absolute whitespace-nowrap rounded-md bg-k-primary text-k-primary-foreground text-sm font-medium px-2 py-1 shadow-md"
          style={{ left: circular ? '50%' : 'clamp(22px,' + pct + '%,calc(100% - 22px))' }}
        >
          {label}
        </span>
      )}
      {circular ? (
        <div
          className="k-ui relative w-full"
          style={{
            aspectRatio: '100 / ' + frameHeight,
            marginBottom: center
              ? 'max(0px, calc(0.75rem - ' + (frameHeight - 50) + '%))'
              : undefined,
          }}
        >
          {center && (
            <span
              aria-hidden
              className="k-ui absolute left-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-sm font-semibold tabular-nums"
              style={{ top: (50 / frameHeight) * 100 + '%' }}
            >
              {label}
            </span>
          )}
          <svg
            aria-hidden
            className="k-ui block w-full"
            data-angle={sweep}
            data-direction={direction}
            viewBox={'0 0 100 ' + height}
            fill="none"
            strokeWidth={weight}
            strokeLinecap={cap}
          >
            <path
              d={path}
              opacity={sweep ? 1 : 0}
              stroke="currentColor"
              className="k-ui text-k-secondary"
            />
            <defs>
              <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
                <path
                  d={path}
                  pathLength={100}
                  stroke="white"
                  data-k-arc=""
                  strokeDasharray={pct + ' 100'}
                  opacity={pct && sweep ? 1 : 0}
                />
              </mask>
            </defs>
            <g mask={'url(#' + id + ')'}>
              <rect width="100" height="100" fill="currentColor" />
              {activeEffect === 'fluid' ? (
                <g data-k-tide="">
                  {[0, 20, 40, 60, 80, 100].map((y) => (
                    <path
                      key={y}
                      transform={'translate(0 ' + y + ')'}
                      d="M-50 0 Q-37.5 -10 -25 0 T0 0 T25 0 T50 0 T75 0 T100 0 v9 Q87.5 19 75 9 T50 9 T25 9 T0 9 T-25 9 T-50 9 Z"
                      fill="white"
                      opacity=".32"
                    />
                  ))}
                </g>
              ) : (
                activeEffect !== 'none' && (
                  <path
                    d={path}
                    data-k-orbit={activeEffect}
                    pathLength={100}
                    stroke="white"
                    strokeLinecap="butt"
                    strokeDasharray={activeEffect === 'shimmer' ? '12 88' : '2 4'}
                  />
                )
              )}
            </g>
          </svg>
        </div>
      ) : (
        <div
          style={{ height: pixels }}
          className="k-ui relative rounded-full w-full min-w-0 bg-k-secondary overflow-hidden"
        >
          <div
            data-k-fill=""
            data-k-bar={activeEffect}
            style={{ width: pct + '%' }}
            className="k-ui relative overflow-hidden rounded-full h-full bg-k-primary"
          >
            {activeEffect === 'fluid' && (
              <svg
                aria-hidden
                width="200%"
                height="100%"
                viewBox="0 0 200 20"
                preserveAspectRatio="none"
                fill="white"
              >
                <path d="M0 10 Q12.5 -3 25 10 T50 10 T75 10 T100 10 T125 10 T150 10 T175 10 T200 10 V20 H0Z" />
              </svg>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
