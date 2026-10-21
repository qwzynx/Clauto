/** A project's two-letter mark and its color, the same everywhere (sidebar, player, cards). */
const HUES = ['#a78bfa', '#34d399', '#fbbf24', '#60a5fa', '#f472b6', '#2dd4bf', '#fb923c', '#38bdf8', '#a3e635', '#f87171'];

export function monogram(name: string): { letters: string; color: string } {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s\-_.]+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase();
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { letters, color: HUES[h % HUES.length] };
}
