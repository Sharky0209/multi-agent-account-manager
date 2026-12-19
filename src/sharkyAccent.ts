// The default swatch represents the original paired day/night ocean palette.
// A custom swatch should tint actions and outgoing messages, never alerts,
// quota levels, the water, or the provider's own page.
export function accentInk(hex: string): "#000" | "#fff" {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Pick the higher WCAG contrast of black and white, including mid-tone custom colors.
  return (luminance + 0.05) ** 2 >= 0.0525 ? "#000" : "#fff";
}

export function paintTidalAccent(root: HTMLElement, hex: string, original: string): void {
  const custom = hex.toLowerCase() !== original.toLowerCase();
  root.toggleAttribute("data-tidal-accent", custom);
  if (!custom) return;
  root.style.setProperty("--tidal-ink", accentInk(hex));
  // Set both variants at selection time. Following the system can then change
  // themes without a re-render, even in WebKit versions without color-mix().
  const mix = (base: string, ratio: number) => {
    const channels = [1, 3, 5].map((start) => {
      const a = Number.parseInt(hex.slice(start, start + 2), 16);
      const b = Number.parseInt(base.slice(start, start + 2), 16);
      return Math.round(b + (a - b) * ratio);
    });
    return `rgb(${channels.join(",")})`;
  };
  root.style.setProperty("--tidal-night-text", mix("#ffffff", 0.31));
  root.style.setProperty("--tidal-day-text", mix("#051723", 0.27));
  root.style.setProperty("--tidal-night-bubble", mix("#0b2336", 0.20));
  root.style.setProperty("--tidal-day-bubble", mix("#ffffff", 0.15));
}
