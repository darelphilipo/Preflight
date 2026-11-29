import { Clock3, ImageOff, ShieldCheck } from "lucide-react";

const FEATURES = [
  {
    icon: Clock3,
    title: "Flight-length editions",
    copy: "One, three or six-plus hours of reading, sized at roughly 11,000 words per hour.",
  },
  {
    icon: ImageOff,
    title: "Image-lite packing",
    copy: "Drop to text-first packing when the airport Wi-Fi is crawling.",
  },
  {
    icon: ShieldCheck,
    title: "45 MB flight-safe cap",
    copy: "A hard ceiling keeps the edition comfortably inside mobile browser storage.",
  },
];

const STATS = [
  { value: "45 MB", label: "storage cap" },
  { value: "6 h", label: "max reading" },
  { value: "0", label: "accounts" },
];

export default function PreflightSetup() {
  return (
    <section aria-labelledby="preflight-heading" className="space-y-6">
      <div>
        <p className="eyebrow">Step 01 · Pre-flight</p>
        <h1
          id="preflight-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Pack a quiet corner of the internet.
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
          Pick your topics and a flight length. Preflight compresses full articles and their images
          into this device, then keeps working with the radios off.
        </p>
      </div>

      <div className="rounded-card border border-line bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-lg font-semibold">Packing engine</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Topic pills, duration presets and the live storage meter land in the next build step.
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-1 text-[0.62rem] font-semibold uppercase tracking-[0.14em] text-accent">
            In build
          </span>
        </div>

        <ul className="mt-5 space-y-4">
          {FEATURES.map(({ icon: Icon, title, copy }) => (
            <li key={title} className="flex gap-3">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                <Icon className="size-4" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="mt-0.5 text-[0.82rem] leading-relaxed text-muted">{copy}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-center">
        {STATS.map(({ value, label }) => (
          <div key={label} className="rounded-2xl border border-line bg-surface px-2 py-3">
            <dt className="sr-only">{label}</dt>
            <dd>
              <span className="block font-serif text-xl font-semibold">{value}</span>
              <span className="mt-0.5 block text-[0.65rem] uppercase tracking-[0.12em] text-muted">
                {label}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
