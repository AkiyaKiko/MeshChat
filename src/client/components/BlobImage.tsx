import { useEffect, useRef, type ComponentProps } from 'react'

export function BlobImage({ blob, ...props }: Omit<ComponentProps<'img'>, 'src' | 'ref'> & { blob: Blob }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const image = ref.current
    if (!image) return
    const url = URL.createObjectURL(blob)
    image.src = url
    return () => { image.removeAttribute('src'); URL.revokeObjectURL(url) }
  }, [blob])
  return <img ref={ref} {...props} />
}
