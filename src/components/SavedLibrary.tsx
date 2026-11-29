import { Bookmark, Download, Highlighter } from "lucide-react";

const SAVED_TOOLS = [
  {
    icon: Highlighter,
    title: "Highlights & notes",
    copy: "Select any passage to keep it, with an optional note attached.",
  },
  {
    icon: Download,
    title: "Markdown export",
    copy: "After landing, export every saved passage as a single Markdown file.",
  },
];

export default function SavedLibrary() {
  return (
    <section aria-labelledby="saved-heading" className="space-y-6">
      <div>
        <p className="eyebrow">Step 03 · Saved</p>
        <h1
          id="saved-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Keep what stays with you.
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
          Bookmarks and highlights live on this device only — no account, no sync, no signal
          required.
        </p>
      </div>

      <div className="rounded-card border border-dashed border-line bg-surface/60 px-6 py-10 text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
          <Bookmark className="size-5" aria-hidden />
        </span>
        <p className="mt-4 font-serif text-lg font-semibold">Nothing saved yet</p>
        <p className="mx-auto mt-1 max-w-[34ch] text-[0.85rem] leading-relaxed text-muted">
          While reading, tap the bookmark to pin a story here, or highlight a passage to keep the
          line that mattered.
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {SAVED_TOOLS.map(({ icon: Icon, title, copy }) => (
          <div key={title} className="rounded-2xl border border-line bg-surface p-4">
            <span className="grid size-8 place-items-center rounded-xl bg-surface-2 text-accent">
              <Icon className="size-4" aria-hidden />
            </span>
            <p className="mt-3 text-sm font-semibold">{title}</p>
            <p className="mt-0.5 text-[0.8rem] leading-relaxed text-muted">{copy}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
