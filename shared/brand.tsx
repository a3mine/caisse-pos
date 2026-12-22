// Marque Cashy : logo et mention de copyright, partagés par la caisse et le site des statistiques.
export const BRAND = 'Cashy';
export const COPYRIGHT = `© ${new Date().getFullYear() < 2026 ? 2026 : new Date().getFullYear()} ${BRAND}. Tous droits réservés.`;

export function Logo({ size = 40, title = BRAND }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label={title} style={{ flex: 'none', display: 'block' }}>
      <rect width="512" height="512" rx="112" fill="#111827" />
      <path d="M360 170a130 130 0 1 0 0 172" fill="none" stroke="#22c55e" strokeWidth="58" strokeLinecap="round" />
      <path d="M214 258l34 34 70-74" fill="none" stroke="#fff" strokeWidth="34" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
