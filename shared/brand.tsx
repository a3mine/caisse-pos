// Marque Cashy : logo « Ticket » et mention de copyright, partagés par la caisse et le site des statistiques.
export const BRAND = 'Cashy';
export const COPYRIGHT = `© ${new Date().getFullYear() < 2026 ? 2026 : new Date().getFullYear()} ${BRAND}. Tous droits réservés.`;

/** `bare` : le ticket seul, sans le carré, pour les fonds déjà aux couleurs de la marque. */
export function Logo({ size = 40, title = BRAND, bare }: { size?: number; title?: string; bare?: boolean }) {
  return (
    <svg width={bare ? size * 212 / 301 : size} height={size} viewBox={bare ? '150 96 212 301' : '0 0 512 512'} role="img" aria-label={title} style={{ flex: 'none', display: 'block' }}>
      {!bare && <rect width="512" height="512" rx="112" fill="#0f766e" />}
      <path d="M150 96h212v301l-26.5-23-26.5 23-26.5-23-26.5 23-26.5-23-26.5 23-26.5-23-26.5 23z" fill="#fff" />
      <path d="M300 186a62 62 0 1 0 0 84" fill="none" stroke="#0f766e" strokeWidth="35" strokeLinecap="round" />
      <path d="M191 325h130" stroke="#99f6e4" strokeWidth="20" strokeLinecap="round" />
    </svg>
  );
}
