const COLORS = [
  { bg: '#c6e8d4', fg: '#1c3a2a' },
  { bg: '#d4deff', fg: '#2a3a8a' },
  { bg: '#ffe8cc', fg: '#8a4a10' },
  { bg: '#ffd4d4', fg: '#8a2a2a' },
  { bg: '#d4f0ff', fg: '#1a4a6a' },
];

export default function Avatar({ name, size = 24, src }: { name: string; size?: number; src?: string | null }) {
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        className="rounded-full object-cover shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }

  const idx = name.charCodeAt(0) % COLORS.length;
  const { bg, fg } = COLORS[idx];
  const initial = name.charAt(0).toUpperCase();

  return (
    <div className="rounded-full flex items-center justify-center font-bold shrink-0"
      style={{ width: size, height: size, background: bg, color: fg, fontSize: size * 0.4 }}>
      {initial}
    </div>
  );
}
