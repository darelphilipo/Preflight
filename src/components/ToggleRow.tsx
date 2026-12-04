/**
 * T14a-a — a quiet switch whose whole row is the thumb target.
 *
 * The visual track stays compact (44 x 24), but a 24px-tall control alone is a
 * miss in a boarding queue, so the row itself is the button: the title and its
 * one-line explanation are both inside the tap target, and the switch keeps its
 * accessible name and state.
 *
 * T18b-c — shared by the boarding card's Text only row and the ⚙ sheet's
 * Test offline mode row, so both switches meet the same 44px floor and behave
 * the same way.
 */
export default function ToggleRow({
  checked,
  label,
  title,
  description,
  rowTestId,
  testId,
  className,
  onChange,
}: {
  checked: boolean;
  /** The accessible name of the switch itself. */
  label: string;
  title: string;
  description: string;
  rowTestId: string;
  testId?: string;
  className: string;
  onChange: () => void;
}) {
  return (
    <div data-testid={rowTestId}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        onClick={onChange}
        className={`flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:bg-surface-2 ${className}`}
      >
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="mt-0.5 block text-[0.78rem] leading-relaxed text-muted">
            {description}
          </span>
        </span>
        <span
          aria-hidden
          className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${
            checked ? "border-accent/60 bg-accent/80" : "border-line bg-surface-2"
          }`}
        >
          <span
            className={`absolute top-0.5 size-4.5 rounded-full bg-canvas shadow-sm transition-[left] ${
              checked ? "left-[1.45rem]" : "left-0.5"
            }`}
          />
        </span>
      </button>
    </div>
  );
}
