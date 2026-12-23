import type { ComponentPropsWithRef as Props } from 'react'

import { motionProps, type MotionProps } from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'
export type SelectProps = MotionProps & Props<'select'>
export function Select({ className, ...props }: SelectProps) {
  return (
    <select
      {...motionProps(props)}
      className={cn(
        'k-ui k-select k-picker box-border bg-k-card rounded-md border border-solid border-k-field-border px-3 text-base text-k-foreground font-sans aria-invalid:border-k-destructive focus-visible:outline-2 focus-visible:outline-k-ring focus-visible:outline-offset-2 disabled:opacity-50 disabled:cursor-not-allowed h-11 min-w-40 cursor-pointer',
        className,
      )}
    />
  )
}
