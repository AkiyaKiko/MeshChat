import type { ComponentPropsWithoutRef } from 'react'

export function IconAction({ label, className, children, ...props }: ComponentPropsWithoutRef<'button'> & { label: string }) {
  return <span className="icon-action">
    <button type="button" aria-label={label} className={className} {...props}>{children}</button>
    <span className="icon-tooltip" role="tooltip">{label}</span>
  </span>
}
