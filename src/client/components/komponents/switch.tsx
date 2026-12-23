'use client';
import type { ComponentPropsWithRef as Props } from 'react'
import { Switch as UI } from 'radix-ui'

import { motionProps, type MotionProps } from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'
export type SwitchProps = MotionProps & Props<typeof UI.Root>
export function Switch({ className, ...props }: SwitchProps) {
  return (
    <UI.Root
      {...motionProps(props)}
      className={cn(
        'k-ui inline-flex align-middle items-center w-11 h-6 p-0.5 border-0 rounded-full bg-k-muted-foreground cursor-pointer data-[state=checked]:bg-k-primary focus-visible:outline-2 focus-visible:outline-k-ring focus-visible:outline-offset-2 disabled:opacity-50 disabled:cursor-not-allowed',
        className,
      )}
    >
      <UI.Thumb
        data-k-thumb=""
        className="k-ui block size-5 rounded-full bg-k-card shadow-sm data-[state=checked]:translate-x-5"
      />
    </UI.Root>
  )
}
