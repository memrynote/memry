import { FileCode, FileImage, FileText, Folder } from 'lucide-react'

const files = [
  { name: 'receipt.html', detail: 'Page title: Receipt copy', Icon: FileCode },
  { name: 'counter-interviews.htm', detail: 'No page title', Icon: FileCode },
  { name: 'pickup-stamp.png', detail: 'Beside receipt.html', Icon: FileImage }
]

export function HtmlImportPickerIllustration() {
  return (
    <figure className="my-6">
      <div
        aria-hidden="true"
        className="overflow-hidden rounded-xl border border-[var(--v2-tile)] bg-[var(--v2-sheet)] text-sm"
      >
        <div className="border-b border-[var(--v2-tile)] px-3 py-2 text-[var(--v2-ink-soft)] sm:px-4">
          Settings › Import › Files › <strong>HTML</strong>
        </div>
        <div className="grid sm:grid-cols-2">
          <div className="p-3 sm:p-4">
            <div className="text-lg font-semibold">Import from HTML</div>
            <div className="my-3 flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-[var(--v2-tile)] px-2 py-1 font-medium">
                Choose file…
              </span>
              <span className="text-[var(--v2-ink-soft)]">2 files selected</span>
            </div>
            <span className="inline-block rounded-md bg-[var(--v2-ink)] px-3 py-1.5 font-semibold text-[var(--v2-paper)]">
              Start import
            </span>
          </div>
          <div className="border-t border-[var(--v2-tile)] bg-[var(--v2-paper-sunk)] p-3 sm:border-s sm:border-t-0 sm:p-4">
            <div className="mb-1 font-semibold">Local files</div>
            {files.map(({ name, detail, Icon }) => (
              <div key={name} className="flex gap-2 py-1">
                <Icon className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <div className="font-medium">{name}</div>
                  <div className="text-xs text-[var(--v2-ink-soft)]">{detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="mt-2 text-sm">
        <strong>Illustration · synthetic data.</strong> The dialog shows two HTML files selected.
        The pickup stamp stays beside the receipt file; it isn’t selected separately.
      </figcaption>
    </figure>
  )
}

export function HtmlImportResultIllustration() {
  return (
    <figure className="my-6">
      <div
        aria-hidden="true"
        className="overflow-hidden rounded-xl border border-[var(--v2-tile)] bg-[var(--v2-sheet)] text-sm"
      >
        <div className="border-b border-[var(--v2-tile)] px-3 py-2 sm:px-4">
          HTML › Receipt copy
        </div>
        <div className="grid sm:grid-cols-[minmax(10rem,1fr)_2fr]">
          <div className="space-y-1 border-b border-[var(--v2-tile)] bg-[var(--v2-paper-sunk)] p-3 sm:border-e sm:border-b-0 sm:p-4">
            <div className="flex items-center gap-2 font-semibold">
              <Folder className="size-4 shrink-0" /> HTML
            </div>
            <div className="flex flex-wrap gap-1 ps-2 sm:flex-col">
              <span className="flex items-center gap-1 rounded-md bg-[var(--v2-sheet)] p-1.5 font-semibold">
                <FileText className="size-4 shrink-0" /> Receipt copy
              </span>
              <span className="flex items-center gap-1 p-1.5">
                <FileText className="size-4 shrink-0" /> counter-interviews
              </span>
            </div>
          </div>
          <div className="min-w-0 space-y-2 p-3 sm:p-4">
            <div className="text-xl font-semibold">Receipt copy</div>
            <div className="font-semibold">Paid · Collect at 10:30</div>
            <div>Pickup order K47M.</div>
            <div className="flex items-center gap-2 rounded-md border border-[var(--v2-tile)] bg-[var(--v2-paper-sunk)] p-2">
              <svg
                viewBox="0 0 48 48"
                className="size-10 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="8" y="4" width="32" height="40" rx="3" />
                <path d="M14 14h20m-20 7h20m-20 7h14m-14 7h10" strokeLinecap="round" />
              </svg>
              <div>
                <div className="font-medium">Pickup stamp · 10:30</div>
                <div className="text-xs text-[var(--v2-ink-soft)]">
                  pickup-stamp.png · copied attachment
                </div>
              </div>
            </div>
            <div className="font-medium underline underline-offset-2">counter-interviews</div>
          </div>
        </div>
      </div>
      <figcaption className="mt-2 text-sm">
        <strong>Illustration · synthetic data.</strong> Receipt copy shows the copied pickup stamp
        and a wiki link to counter-interviews, named from its filename.
      </figcaption>
    </figure>
  )
}
