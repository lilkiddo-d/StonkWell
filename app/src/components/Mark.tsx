import { useId } from "react";

/// The Stonkwell mark: a gold halo over a well, with the Elysian star rising from its surface.
export function Mark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden focusable="false">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f7e3ae" />
          <stop offset="0.55" stopColor="#e6c47a" />
          <stop offset="1" stopColor="#c9a24e" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="27" fill="none" stroke={`url(#g${id})`} strokeWidth="3.5" />
      <path d="M32 9 Q34.2 23.8 47 26 Q34.2 28.2 32 42 Q29.8 28.2 17 26 Q29.8 23.8 32 9Z" fill={`url(#g${id})`} />
      <ellipse cx="32" cy="46" rx="13.5" ry="3.6" fill="none" stroke={`url(#g${id})`} strokeWidth="2.8" />
    </svg>
  );
}
