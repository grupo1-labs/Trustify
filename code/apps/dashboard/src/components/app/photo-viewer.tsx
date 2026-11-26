import { Dialog } from '@base-ui/react/dialog'
import { ChevronLeft, ChevronRight, CircleCheck, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export type ViewerPhoto = { url: string; alt: string; title: string; detail: string; verified: boolean }

/**
 * One photo of a handover at full size, over the handover drawer. Arrows (buttons or keys) move between the photos
 * of the same handover; Escape or the close button returns to the drawer. The photo was already downloaded for the
 * drawer, so opening it adds no access-log entry.
 */
export function PhotoViewer({ photos, index, onIndex }: { photos: ViewerPhoto[]; index: number | null; onIndex: (index: number | null) => void }) {
  const photo = index === null ? undefined : photos[index]
  const many = photos.length > 1
  const step = (delta: number) => index !== null && onIndex((index + delta + photos.length) % photos.length)

  return (
    <Dialog.Root open={photo !== undefined} onOpenChange={(open) => !open && onIndex(null)}>
      <Dialog.Portal>
        {/* The viewer opens inside the handover drawer: a nested dialog renders its backdrop only when forced. */}
        <Dialog.Backdrop
          forceRender
          data-testid="photo-viewer-backdrop"
          style={{ backgroundColor: 'rgb(0 0 0 / 0.88)' }}
          className="fixed inset-0 z-[60] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <Dialog.Popup
          data-testid="photo-viewer"
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 p-4 outline-none sm:p-8"
          onKeyDown={(event) => {
            if (!many) return
            if (event.key === 'ArrowRight') step(1)
            if (event.key === 'ArrowLeft') step(-1)
          }}
        >
          {photo && (
            <>
              <Dialog.Title className="sr-only">{photo.title}</Dialog.Title>
              <Dialog.Close
                render={<Button variant="ghost" size="icon" className="absolute top-3 right-3 text-white hover:bg-white/10 hover:text-white" aria-label="Close the photo" />}
              >
                <XIcon className="size-5" />
              </Dialog.Close>
              <div className="flex min-h-0 w-full flex-1 items-center justify-center gap-2">
                {many && (
                  <Button variant="ghost" size="icon" className="shrink-0 text-white hover:bg-white/10 hover:text-white" aria-label="Previous photo" onClick={() => step(-1)}>
                    <ChevronLeft className="size-6" />
                  </Button>
                )}
                <img src={photo.url} alt={photo.alt} className="max-h-full min-h-0 max-w-full rounded-lg object-contain shadow-2xl" data-testid="photo-viewer-image" />
                {many && (
                  <Button variant="ghost" size="icon" className="shrink-0 text-white hover:bg-white/10 hover:text-white" aria-label="Next photo" onClick={() => step(1)}>
                    <ChevronRight className="size-6" />
                  </Button>
                )}
              </div>
              <Dialog.Description className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-sm text-white/85">
                <span className="font-medium text-white">{photo.title}</span>
                <span>{photo.detail}</span>
                {photo.verified && (
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <CircleCheck className="size-4" /> hash matches
                  </span>
                )}
                {many && (
                  <span className="text-white/60">
                    {index! + 1} of {photos.length}
                  </span>
                )}
              </Dialog.Description>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
