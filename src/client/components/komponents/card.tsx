import type { ComponentPropsWithRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { motionProps, type LayoutProps, layoutClasses, type MotionProps } from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'

const styles = cva('k-ui box-border rounded-lg bg-k-card font-sans text-k-foreground', {
  variants: {
    variant: {
      corners: 'k-corners',
      outline: 'border border-solid border-k-border',
      elevated: 'shadow-md',
      muted: 'bg-k-muted',
    },
    padding: { none: 'p-0', sm: 'p-4', md: 'p-6', lg: 'p-8' },
  },
  defaultVariants: { variant: 'outline', padding: 'md' },
})

export type CardProps = LayoutProps &
  MotionProps &
  ComponentPropsWithRef<'div'> &
  VariantProps<typeof styles>

export function Card({
  variant,
  padding,
  className,
  direction,
  align,
  justify,
  gap,
  textAlign,
  ...props
}: CardProps) {
  return (
    <div
      {...motionProps(props)}
      className={cn(
        styles({ variant, padding }),
        layoutClasses({ direction, align, justify, gap, textAlign }),
        className,
      )}
    />
  )
}
