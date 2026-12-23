import { Children, cloneElement, isValidElement, type ReactNode } from 'react'
import type { CSSProperties, MouseEventHandler } from 'react'

export const motionPresets = [
  'fade',
  'zoom',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'overshoot',
  'bounce',
] as const
export type MotionPreset = (typeof motionPresets)[number]
export interface MotionProps {
  /** true uses fade. Leave unset to keep full control of animation and transition. */
  motion?: boolean | MotionPreset
  exitMotion?: MotionPreset
  motionDuration?: number
  /** Keep mounted while playing the exit animation. */
  motionVisible?: boolean
}

export function durationMs(value = 260) {
  return Number.isFinite(value) ? Math.max(0, value) : 260
}

function effect(name: MotionPreset) {
  switch (name) {
    case 'slide-up':
      return 'translateY(16px)'
    case 'slide-down':
      return 'translateY(-16px)'
    case 'slide-left':
      return 'translateX(20px)'
    case 'slide-right':
      return 'translateX(-20px)'
    case 'zoom':
      return 'scale(.9)'
    case 'overshoot':
      return 'scale(.78)'
    default:
      return 'none'
  }
}

// Distribute over Radix single/multiple discriminated unions.
export function motionProps<T extends MotionProps & { style?: CSSProperties }>(
  props: T,
  presence?: boolean,
): T extends unknown ? Omit<T, keyof MotionProps> : never
export function motionProps<T extends MotionProps & { style?: CSSProperties }>(
  props: T,
  presence = false,
) {
  const { motion, exitMotion, motionDuration, motionVisible, ...rest } = props
  const visibility = motionVisible === false ? { 'data-k-hidden': '', inert: true } : {}
  if (!motion) return { ...rest, ...visibility }
  const enter = motion === true ? 'fade' : motion
  const exit = exitMotion ?? enter
  const style: CSSProperties = {
    ...props.style,
    ...{
      '--k-duration': durationMs(motionDuration) + 'ms',
      '--k-in-transform': effect(enter),
      '--k-out-transform': effect(exit),
      '--k-in-name': enter === 'bounce' ? 'k-bounce-in' : 'k-enter',
      '--k-out-name': exit === 'bounce' ? 'k-bounce-out' : 'k-exit',
      '--k-in-easing': enter === 'overshoot' ? 'cubic-bezier(.22,1.7,.5,1)' : 'ease-out',
      '--k-out-easing': exit === 'overshoot' ? 'cubic-bezier(.5,0,.78,-.7)' : 'ease-in',
    },
  }
  return {
    ...rest,
    ...visibility,
    style,
    'data-k-motion': enter,
    'data-k-presence': presence ? '' : undefined,
  }
}

export interface StaggerProps {
  /** true delays each successive item by 70 ms. A number specifies milliseconds. */
  stagger?: boolean | number
}

export function staggerMs(stagger: StaggerProps['stagger']) {
  return stagger === true ? 70 : stagger ? durationMs(stagger) : 0
}

export function listProps<
  T extends MotionProps & StaggerProps & { children?: ReactNode; style?: CSSProperties },
>(
  props: T,
  presence?: boolean,
): T extends unknown ? Omit<T, keyof MotionProps | keyof StaggerProps> : never
export function listProps<
  T extends MotionProps & StaggerProps & { children?: ReactNode; style?: CSSProperties },
>(props: T, presence = false) {
  const { children, stagger, ...rest } = props
  const root = motionProps(rest, presence)
  if (!props.motion || !stagger) return { ...root, children }
  const interval = staggerMs(stagger)
  let count = 0
  const items = Children.map(children, (child) => {
    if (!isValidElement<{ style?: CSSProperties; 'data-k-step'?: string }>(child)) return child
    const delay = count++ * interval
    return cloneElement(child, {
      'data-k-step': '',
      style: { ...child.props.style, ...{ '--k-step-delay': delay + 'ms' } },
    })
  })
  const total = durationMs(props.motionDuration) + Math.max(0, count - 1) * interval
  return {
    ...root,
    children: items,
    'data-k-list': '',
    style: { ...root.style, '--k-list-duration': total + 'ms' },
  }
}

export type DialogPosition =
  | 'center'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
export function dialogPosition(position: DialogPosition) {
  return [
    position.includes('left')
      ? 'left-4'
      : position.includes('right')
        ? 'right-4'
        : 'left-1/2 -translate-x-1/2',
    position.includes('top')
      ? 'top-4'
      : position.includes('bottom')
        ? 'bottom-4'
        : 'top-1/2 -translate-y-1/2',
  ].join(' ')
}

export interface LayoutProps {
  direction?: 'vertical' | 'horizontal'
  align?: 'start' | 'center' | 'end' | 'stretch'
  justify?: 'start' | 'center' | 'end' | 'between' | 'around' | 'evenly'
  gap?: 'none' | 'sm' | 'md' | 'lg'
  textAlign?: 'left' | 'center' | 'right'
}
export const alignment = {
  start: 'justify-start',
  center: 'justify-center',
  end: 'justify-end',
  between: 'justify-between',
  around: 'justify-around',
  evenly: 'justify-evenly',
}
export function layoutClasses({ direction, align, justify, gap, textAlign }: LayoutProps) {
  return [
    (direction || align || justify || gap) && 'flex',
    (direction || align || justify || gap) &&
      (direction === 'horizontal' ? 'flex-row' : 'flex-col'),
    align &&
      { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch' }[
        align
      ],
    justify && alignment[justify],
    gap && { none: 'gap-0', sm: 'gap-2', md: 'gap-4', lg: 'gap-6' }[gap],
    textAlign && { left: 'text-left', center: 'text-center', right: 'text-right' }[textAlign],
  ]
}

export interface ButtonEffects {
  hoverEffect?: 'none' | 'lift' | 'grow' | 'glow' | 'shine'
  clickEffect?: 'none' | 'press' | 'bounce' | 'ripple'
}

export function buttonEffects({
  hoverEffect,
  clickEffect,
  motion,
  motionDuration,
  onClick,
}: ButtonEffects & MotionProps & { onClick?: MouseEventHandler<HTMLButtonElement> }) {
  if (motion === false) return { onClick }
  const play: MouseEventHandler<HTMLButtonElement> = (event) => {
    const button = event.currentTarget
    onClick?.(event)
    if (
      event.defaultPrevented ||
      button.disabled ||
      !button.animate ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return
    const duration = durationMs(motionDuration ?? (clickEffect === 'press' ? 180 : 400))
    if (clickEffect === 'ripple') {
      const wave = button.querySelector<HTMLElement>('[data-k-wave]')
      if (!wave) return
      const rect = button.getBoundingClientRect()
      const x = event.detail ? ((event.clientX - rect.left) / rect.width) * 100 : 50
      const y = event.detail ? ((event.clientY - rect.top) / rect.height) * 100 : 50
      const at = ' at ' + x + '% ' + y + '%)'
      wave.animate(
        [
          { clipPath: 'circle(0%' + at, opacity: 0.28 },
          { clipPath: 'circle(150%' + at, opacity: 0 },
        ],
        { duration, easing: 'ease-out' },
      )
    } else {
      button.animate(
        { scale: clickEffect === 'bounce' ? ['1', '.9', '1.07', '.98', '1'] : ['1', '.94', '1'] },
        { duration, easing: 'ease-out' },
      )
    }
  }
  return {
    'data-k-hover': hoverEffect && hoverEffect !== 'none' ? hoverEffect : undefined,
    onClick: clickEffect && clickEffect !== 'none' ? play : onClick,
  }
}
