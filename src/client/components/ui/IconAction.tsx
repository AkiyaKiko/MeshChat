import type { ComponentPropsWithoutRef } from 'react'
import { IconButton } from '../komponents/icon-button'

export function IconAction({ label, className, children, ...props }: ComponentPropsWithoutRef<'button'> & { label: string }) {
  return <span className="icon-action">
    <IconButton clickEffect="press" aria-label={label} className={className} {...props}>{children}</IconButton>
    <span className="icon-tooltip" role="tooltip">{label}</span>
  </span>
}
