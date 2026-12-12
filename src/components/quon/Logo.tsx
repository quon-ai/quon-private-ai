type Props = { size?: "sm" | "md" | "lg" | "xl"; className?: string };

const sizes: Record<NonNullable<Props["size"]>, string> = {
  sm: "text-xl",
  md: "text-2xl",
  lg: "text-4xl",
  xl: "text-7xl",
};

/**
 * The O of the wordmark is a placeholder: two brackets around the value they
 * stand in for, the same shape the chat uses for `[PERSON_1]`. The brackets
 * take the accent, the dot takes the surrounding text colour, and the whole
 * glyph is sized in em so it rides along with whatever font size wraps it.
 * 0.727em is Inter's cap height, so the brackets run from baseline to cap.
 */
function BracketO({ className = "h-[0.727em] w-[0.62em]" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 80"
      aria-hidden="true"
      focusable="false"
      className={`inline-block shrink-0 align-baseline ${className}`}
    >
      <path
        d="M25 7H9v66h16"
        fill="none"
        stroke="var(--quon-indigo)"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M39 7h16v66H39"
        fill="none"
        stroke="var(--quon-indigo)"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="40" r="9.5" fill="currentColor" />
    </svg>
  );
}

export function Logo({ size = "md", className = "" }: Props) {
  return (
    <span
      role="img"
      aria-label="QUON"
      className={`inline-block font-extrabold tracking-tight whitespace-nowrap ${sizes[size]} text-quon-text ${className}`}
    >
      <span aria-hidden="true">QU</span>
      <BracketO />
      <span aria-hidden="true">N</span>
    </span>
  );
}

/** Compact square mark for the collapsed sidebar (icon-only width). */
export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="QUON"
      className={`flex h-7 w-7 items-center justify-center rounded-lg bg-quon-indigo/15 text-quon-text ${className}`}
    >
      <BracketO className="h-4 w-[13px]" />
    </span>
  );
}
