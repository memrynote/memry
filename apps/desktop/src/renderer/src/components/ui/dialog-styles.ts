export const dialogStyles = {
  overlay:
    'fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
  content: [
    'fixed start-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 rtl:translate-x-1/2',
    'w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto',
    // A long title or path must not widen the grid track and push actions offscreen.
    'grid grid-cols-[minmax(0,1fr)] gap-4 wrap-anywhere rounded-lg border border-border bg-background p-6 shadow-lg',
    'duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95'
  ],
  header: 'flex flex-col gap-2 text-start',
  footer:
    'flex flex-wrap justify-end gap-2 [&_button]:max-w-full [&_button]:min-h-min [&_button]:whitespace-normal'
}
