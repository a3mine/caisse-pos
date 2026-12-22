// Marque Cashy : logo et mention de copyright, partagés par la caisse et le site des statistiques.
export const BRAND = 'Cashy';
export const COPYRIGHT = `© ${new Date().getFullYear() < 2026 ? 2026 : new Date().getFullYear()} ${BRAND}. Tous droits réservés.`;

export function Logo({ size = 40, title = BRAND }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label={title} style={{ flex: 'none', display: 'block' }}>
      <rect width="512" height="512" rx="112" fill="#c8702a" />
      <path d="M346 176a120 120 0 1 0 0 160" fill="none" stroke="#fffdf8" strokeWidth="64" strokeLinecap="round" />
      <circle cx="352" cy="256" r="30" fill="#3b2a1e" />
    </svg>
  );
}
