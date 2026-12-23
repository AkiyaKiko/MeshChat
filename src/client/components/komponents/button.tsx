'use client';
import {
  isValidElement,
  cloneElement,
  type SyntheticEvent,
  type ReactNode,
  type ComponentPropsWithRef,
  type ComponentType,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import {
  motionProps,
  buttonEffects,
  type ButtonEffects,
  type MotionProps,
} from '@/lib/komponents-motion'
import { cn } from '@/lib/utils'

const styles = cva(
  'k-ui box-border m-0 inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md border border-solid border-transparent font-sans font-medium leading-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-k-ring not-disabled:not-aria-disabled:active:opacity-85 disabled:cursor-not-allowed disabled:opacity-50',
  {
    variants: {
      variant: {
        corners:
          'k-corners bg-transparent text-k-accent-foreground not-disabled:not-aria-disabled:hover:bg-k-accent',
        soft: 'bg-k-accent text-k-accent-foreground not-disabled:not-aria-disabled:hover:bg-k-secondary-hover',
        primary:
          'bg-k-primary text-k-primary-foreground shadow-sm not-disabled:not-aria-disabled:hover:bg-k-primary-hover',
        secondary:
          'bg-k-secondary text-k-secondary-foreground not-disabled:not-aria-disabled:hover:bg-k-secondary-hover',
        outline:
          'border-k-field-border bg-k-card text-k-foreground shadow-sm not-disabled:not-aria-disabled:hover:bg-k-muted',
        ghost: 'bg-transparent text-k-foreground not-disabled:not-aria-disabled:hover:bg-k-secondary',
        destructive:
          'bg-k-destructive text-k-destructive-foreground shadow-sm not-disabled:not-aria-disabled:hover:bg-k-destructive-hover',
        link: 'bg-transparent text-k-accent-foreground underline-offset-4 not-disabled:not-aria-disabled:hover:underline',
      },
      size: {
        sm: 'h-9 px-3 py-0 text-sm',
        md: 'h-11 px-5 py-0 text-base',
        lg: 'h-13 px-6 py-0 text-lg',
        icon: 'size-11 p-0 text-base',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
)

export type ButtonProps = ButtonEffects &
  MotionProps &
  ComponentPropsWithRef<'button'> &
  VariantProps<typeof styles> & {
    /** Locks the button while preserving its accessible name. */
    loading?: boolean
    /** A single element that forwards props to its interactive root. Put link-specific props and its ref on the child. */
    asChild?: boolean
  }

export function Button({
  asChild,
  variant,
  size,
  className,
  disabled,
  loading = false,
  type = 'button',
  children,
  hoverEffect,
  clickEffect,
  onClick,
  ...props
}: ButtonProps) {
  const locked = disabled || loading
  const effects = buttonEffects({
    hoverEffect,
    clickEffect,
    onClick,
    motion: props.motion,
    motionDuration: props.motionDuration,
  })
  const root = motionProps(props)
  const classes = cn(styles({ variant, size }), clickEffect === 'ripple' && 'relative', className)
  const decorate = (content: ReactNode) => (
    <>
      {loading && (
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          className={cn(
            'k-ui inline-block',
            props.motion !== false && 'motion-safe:animate-spin',
          )}
          aria-hidden="true"
        >
          <path
            d="M8 2a6 6 0 1 1-6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      )}
      {loading && size === 'icon' ? null : content}
      {clickEffect === 'ripple' && props.motion !== false && <span aria-hidden data-k-wave="" />}
    </>
  )
  if (!asChild)
    return (
      <button
        {...root}
        {...effects}
        type={type}
        disabled={locked}
        aria-busy={loading || props['aria-busy']}
        className={classes}
      >
        {decorate(children)}
      </button>
    )
  if (!isValidElement<ComponentPropsWithRef<'button'>>(children))
    throw Error('Button asChild expects one element')
  const child = children.props
  const block = (event: SyntheticEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }
  // Capture prevents client routers from handling disabled links before the bubble phase.
  return cloneElement(
    children,
    {
      ...root,
      ...effects,
      ...child,
      ...(children.type === 'button' && { type: child.type ?? type }),
      style: { ...root.style, ...child.style },
      className: cn(
        classes,
        'no-underline',
        locked && 'cursor-not-allowed opacity-50',
        child.className,
      ),
      'aria-busy': loading || child['aria-busy'] || props['aria-busy'],
      onClick: (event) => {
        child.onClick?.(event)
        if (!event.defaultPrevented) effects.onClick?.(event)
      },
      ...(locked
        ? {
            'aria-disabled': true,
            tabIndex: -1,
            onClickCapture: block,
            onClick: block,
            onAuxClickCapture: block,
            onKeyDownCapture: (event) => {
              if (event.key === 'Enter' || event.key === ' ') block(event)
            },
            ...(children.type === 'a' ? { href: undefined, role: 'link' } : {}),
            ...(children.type === 'button' ? { disabled: true } : {}),
          }
        : {}),
    },
    decorate(child.children),
  )
}

type PrimitiveProps = ComponentPropsWithRef<'button'> & { asChild?: boolean }
export type ButtonPartProps =
  (ButtonProps & { asChild?: false }) | (PrimitiveProps & MotionProps & { asChild: true })

/** Keep the primitive's keyboard, focus and dismissal behavior on the same DOM button. */
// eslint-disable-next-line react-refresh/only-export-components -- Shared by Komponents registry items.
export function buttonPart(
  Primitive: ComponentType<PrimitiveProps>,
  variant: ButtonProps['variant'] = 'outline',
) {
  return function ButtonPart(props: ButtonPartProps) {
    const { asChild, ...button } = props
    if (asChild) return <Primitive asChild {...motionProps(button)} />
    return (
      <Primitive asChild {...(props.loading || props.disabled ? { disabled: true } : {})}>
        <Button variant={variant} {...button} />
      </Primitive>
    )
  }
}
