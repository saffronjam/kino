import { useLayoutEffect, useRef, useState } from 'react'
import { artwork, tileSource } from './catalog'

type Props = {
  imageKey?: string | null
  size?: 'tile' | 'original' | 480 | 768 | 1024
  lazy?: boolean
}

export function ArtworkImage({ imageKey, ...props }: Props) {
  return imageKey ? <Cover imageKey={imageKey} {...props} /> : null
}

// Measure the actual tile, including the crop and device scale, before a
// browser can start downloading the full artwork.
function Cover({ imageKey, size = 'original', lazy }: Props & { imageKey: string }) {
  const ref = useRef<HTMLImageElement>(null)
  const [tile, setTile] = useState<string>()
  const src = size === 'tile' ? tile : artwork(imageKey, size)
  useLayoutEffect(() => {
    if (size !== 'tile') return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setTile(tileSource(imageKey, width, height, window.devicePixelRatio))
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [imageKey, size])

  // Leave native lazy loading and the browser's private cache in charge.
  // Retry transport and decode failures without remounting a whole grid.
  useLayoutEffect(() => {
    if (!src) return
    const image = ref.current!
    let timer: ReturnType<typeof setTimeout>
    let attempts = 0
    const retry = () => {
      clearTimeout(timer)
      image.src = src
    }
    function online() {
      attempts = 0
      retry()
    }
    image.onload = () => {
      image.style.visibility = ''
      window.removeEventListener('online', online)
    }
    image.onerror = () => {
      image.style.visibility = 'hidden'
      window.addEventListener('online', online)
      if (attempts < 3) timer = setTimeout(retry, 400 * 3 ** attempts++ + Math.random() * 200)
    }
    return () => {
      clearTimeout(timer)
      window.removeEventListener('online', online)
      image.onload = null
      image.onerror = null
    }
  }, [src])
  return <img alt="" ref={ref} src={src} loading={lazy ? 'lazy' : 'eager'} decoding="async" />
}
