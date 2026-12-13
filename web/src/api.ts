export interface User { id: number; name: string; role: string; roleName: string; permissions: string[] }

let token: string | null = sessionStorage.getItem('caisse.token');
let onExpired: () => void = () => {};
let approvalHandler: (perm: string) => Promise<{ approverId: number; pin: string } | null> = async () => null;

export const setToken = (t: string | null) => { token = t; t ? sessionStorage.setItem('caisse.token', t) : sessionStorage.removeItem('caisse.token'); };
export const onSessionExpired = (f: () => void) => { onExpired = f; };
export const setApprovalHandler = (f: typeof approvalHandler) => { approvalHandler = f; };

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

async function raw(method: string, url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

/** JSON API call. If the server asks for a manager's approval, shows the approval dialog and retries once. */
export async function api<T = any>(method: string, url: string, body?: any): Promise<T> {
  let r = await raw(method, url, body);
  if (r.status === 403) {
    const err = await r.clone().json().catch(() => ({}));
    const m = /^APPROBATION_REQUISE:(.+)$/.exec(err.error ?? '');
    if (m) {
      const approval = await approvalHandler(m[1]);
      if (!approval) throw new ApiError(403, 'Action annulée');
      r = await raw(method, url, { ...(body ?? {}), approval });
    }
  }
  const isJson = r.headers.get('content-type')?.includes('json');
  const data = isJson ? await r.json() : await r.text();
  if (r.status === 401 && token && !url.endsWith('/login')) { setToken(null); onExpired(); }
  if (!r.ok) throw new ApiError(r.status, (data as any)?.error ?? 'Erreur');
  return data as T;
}

export const get = <T = any>(u: string) => api<T>('GET', u);
export const post = <T = any>(u: string, b: any = {}) => api<T>('POST', u, b);
export const put = <T = any>(u: string, b: any) => api<T>('PUT', u, b);
export const patch = <T = any>(u: string, b: any) => api<T>('PATCH', u, b);

// ---------- money (millimes) ----------
export const fmt = (m: number) => {
  const v = Math.abs(m);
  return `${m < 0 ? '-' : ''}${Math.floor(v / 1000).toLocaleString('fr-FR')},${String(v % 1000).padStart(3, '0')}`;
};
/** "12,5" or "12.500" → 12500 millimes */
export const parseDT = (s: string) => {
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : NaN;
};

// ---------- printing ----------
declare global {
  interface Window { caisseDesktop?: { print(html: string, printer?: string): Promise<void>; printers(): Promise<string[]> } }
}

let printerSettings: Record<string, string> = {};
export const setPrinterSettings = (s: Record<string, string>) => { printerSettings = s; };
export const getSetting = (k: string) => printerSettings[k];

/** Prints an 80 mm ticket. Silent on the desktop app; browser print dialog otherwise. */
export async function printTicket(html: string, target: 'ticket' | 'bar' | 'cuisine' = 'ticket') {
  const printer = printerSettings[`imprimante.${target}`] || printerSettings['imprimante.ticket'] || undefined;
  if (window.caisseDesktop) return window.caisseDesktop.print(html, printer);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  frame.srcdoc = html;
  await new Promise((r) => (frame.onload = r));
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 1000);
}
