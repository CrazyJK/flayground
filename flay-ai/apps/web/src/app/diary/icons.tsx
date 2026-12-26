import { type ReactNode } from "react";

/* ---------- 라인 아이콘(stroke 1.6, currentColor) ---------- */
function Ico({
  size = 16,
  sw = 1.6,
  children,
}: {
  size?: number;
  sw?: number;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

const SunIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M5 5l1.4 1.4M17.6 17.6L19 19M2 12h2M20 12h2M5 19l1.4-1.4M17.6 6.4L19 5" />
  </Ico>
);
const CloudIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 19a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 19h11Z" />
  </Ico>
);
const RainIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 16a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 16" />
    <path d="M8 19l-1 2M12 19l-1 2M16 19l-1 2" />
  </Ico>
);
const SnowIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M17.5 16a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.5A4 4 0 0 0 6.5 16" />
    <path d="M8 19h.01M12 21h.01M16 19h.01" />
  </Ico>
);

export const BookmarkIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  </Ico>
);
export const ImageIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="1.8" />
    <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
  </Ico>
);
export const SendIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <polyline points="9 10 4 15 9 20" />
    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
  </Ico>
);
export const ClockIco = ({ size }: { size?: number }) => (
  <Ico size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Ico>
);

// 날씨 → 라인 아이콘(이모지 대체). 미지의 값은 원문 텍스트로 폴백.
const WEATHER_MAP: Record<string, ({ size }: { size?: number }) => ReactNode> = {
  sunny: SunIco,
  cloudy: CloudIco,
  rainy: RainIco,
  snowy: SnowIco,
};
export function WeatherIcon({ weather, size = 15 }: { weather?: string | null; size?: number }) {
  if (!weather) return null;
  const C = WEATHER_MAP[weather];
  return C ? <C size={size} /> : <span className="font-sans text-xs">{weather}</span>;
}
