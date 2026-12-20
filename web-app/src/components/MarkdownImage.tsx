import { useContext, useState, type ComponentProps } from 'react'
import { useTranslation } from '@/i18n/react-i18next-compat'
import {
  RemoteImagesContext,
  useRemoteImagesAllowed,
} from '@/lib/extensions/remoteImages'

export function MarkdownImage({ src, alt, title, className, onClick }: ComponentProps<'img'>) {
  const trusted = useContext(RemoteImagesContext)
  const auto = useRemoteImagesAllowed()
  const [approved, setApproved] = useState<string>()
  const { t } = useTranslation()
  if (!src || typeof src !== 'string') return <>{alt}</>
  const inline = src.startsWith('data:image/')
  if (!trusted && !inline) return <>{alt}</>

  // Only local protocols bypass consent. Never forward a separate srcSet.
  const local = inline || /^(blob:|asset:|file:|https?:\/\/asset\.localhost\/)/i.test(src)
  if (!local && !auto && approved !== src) {
    return (
      <button
        type="button"
        className="text-sm text-muted-foreground underline"
        title={src}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setApproved(src)
        }}
      >
        {t('settings:interface.loadImage')}{alt ? ` (${alt})` : ''}
      </button>
    )
  }
  return <img src={src} alt={alt ?? ''} title={title} className={className} onClick={onClick} />
}
