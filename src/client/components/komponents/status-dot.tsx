import type { ComponentPropsWithRef } from 'react'
import { cn } from '@/lib/utils'
import { motionProps, type MotionProps } from '@/lib/komponents-motion'
const colors = {
  neutral: 'bg-k-muted-foreground',
  success: 'bg-k-success',
  warning: 'bg-k-warning',
  error: 'bg-k-danger',
  info: 'bg-k-info',
}
const sizes = { xs: 'size-1.5', sm: 'size-2', md: 'size-2.5', lg: 'size-3' }
export type StatusDotProps = ComponentPropsWithRef<'span'> &
  MotionProps & {
    variant?: keyof typeof colors
    size?: keyof typeof sizes
    ring?: boolean
    pulse?: boolean
  }
export function StatusDot({
  variant = 'neutral',
  size = 'sm',
  pulse,
  ring,
  className,
  children,
  ...props
}: StatusDotProps) {
  const named = props['aria-label'] || props['aria-labelledby']
  return (
    <span
      role={!children && named ? 'img' : undefined}
      aria-hidden={children == null && !named ? true : undefined}
      {...motionProps(props)}
      className={cn('k-ui inline-flex items-center align-middle gap-2', className)}
    >
      <span
        aria-hidden
        className={cn(
          'k-ui k-status-dot rounded-full shrink-0',
          colors[variant],
          sizes[size],
          ring && 'ring-2 ring-k-card',
          pulse && props.motion !== false && 'k-dot-pulse',
        )}
      />
      {children}
    </span>
  )
}
