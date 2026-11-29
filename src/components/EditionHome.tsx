const TOPIC_PREVIEW = ["Tech", "Science", "Design", "World", "Longreads"];

export default function EditionHome() {
  return (
    <section aria-labelledby="edition-heading" className="space-y-6">
      <div>
        <p className="eyebrow">Step 02 · Edition</p>
        <h1
          id="edition-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Your magazine lands here.
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
          Once a flight pack is on the device, the newest cover story opens full-bleed with topic
          chapters underneath.
        </p>
      </div>

      <div className="cover-skeleton relative aspect-4/5 max-h-[24rem] overflow-hidden rounded-card border border-line p-6 sm:aspect-3/2 sm:max-h-[26rem]">
        <div className="flex h-full flex-col justify-end">
          <span className="w-fit rounded-full border border-ink/15 bg-surface/70 px-2.5 py-1 text-[0.62rem] font-semibold uppercase tracking-[0.14em] backdrop-blur">
            Cover story
          </span>
          <p className="mt-3 max-w-[15ch] font-serif text-3xl leading-[1.04] font-semibold text-balance">
            No edition packed yet
          </p>
          <p className="mt-2 text-[0.82rem] leading-relaxed text-muted">
            Pack from the Pre-Flight tab and this hero fills with the highest-value story in your
            edition.
          </p>
        </div>
      </div>

      <div>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-serif text-lg font-semibold">Topic chapters</h2>
          <span className="eyebrow">{TOPIC_PREVIEW.length} topics</span>
        </div>
        <div className="-mx-5 mt-3 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {TOPIC_PREVIEW.map((topic) => (
            <span
              key={topic}
              className="shrink-0 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[0.78rem] font-medium text-muted"
            >
              {topic}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
