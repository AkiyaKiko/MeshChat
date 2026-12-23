import type { ComponentPropsWithRef } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { motionProps, type MotionProps } from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'

const styles = cva(
  'k-ui box-border m-0 block w-full min-w-0 rounded-md border border-solid border-k-field-border bg-k-card font-sans text-k-foreground shadow-sm placeholder:text-k-muted-foreground focus-visible:border-k-ring focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-k-ring disabled:cursor-not-allowed disabled:bg-k-muted disabled:opacity-60 aria-invalid:border-k-destructive aria-invalid:focus-visible:outline-k-destructive',
  {
    variants: {
      variant: {
        outline: '',
        soft: 'border-transparent bg-k-muted shadow-none',
        underline: 'border-0 border-b rounded-none bg-transparent shadow-none',
      },
      size: {
        sm: 'h-9 px-3 text-sm',
        md: 'h-11 px-3 text-base',
        lg: 'h-13 px-4 text-lg',
      },
    },
    defaultVariants: { size: 'md', variant: 'outline' },
  },
)

export type InputProps = MotionProps &
  Omit<ComponentPropsWithRef<'input'>, 'size'> &
  VariantProps<typeof styles>

export function Input({ size, variant, className, type = 'text', ...props }: InputProps) {
  return (
    <input
      {...motionProps(props)}
      type={type}
      className={cn(styles({ size, variant }), className)}
    />
  )
}
