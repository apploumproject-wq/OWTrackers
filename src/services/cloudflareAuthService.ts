/**
 * Same-origin client for the Cloudflare Worker authentication API.
 *
 * Session tokens remain in the Worker-managed HttpOnly cookie. This module
 * never reads, writes, or mirrors authentication credentials in web storage.
 * It is used only by the separate admin migration panel for now. It is not
 * the application-wide login until business-data persistence and server-side
 * authorization are ready for the full cutover.
 */

export type CloudflareAuthUser = {
  id: string;
  username?: string;
  matricule?: string;
  fullName: string;
  email?: string;
  role: 'admin' | 'manager' | 'supervisor' | 'employee';
  isPrimaryAdmin: boolean;
  jobTitle?: string;
  hireDate?: string;
  site?: string;
  teamId?: string;
  supervisorId?: string;
  plannedStart?: string;
  plannedEnd?: string;
  restDays?: string[];
  dailyTargetDossiers?: number;
  status?: 'present' | 'in_treatment' | 'paused' | 'in_outing' | 'absent';
  dossiersToday?: number;
  presenceSecondsToday?: number;
  productiveSecondsToday?: number;
  pauseSecondsToday?: number;
};

type ApiErrorBody = { error?: unknown };

export class CloudflareAuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'CloudflareAuthError';
    this.status = status;
    this.code = code;
  }
}

const API_ROOT = '/api';

async function requestJson<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload && typeof payload === 'object'
      ? payload as ApiErrorBody
      : {};
    const code = typeof body.error === 'string' ? body.error : 'request_failed';
    const message = code === 'authentication_required'
      ? 'Session expirée. Veuillez vous reconnecter.'
      : code === 'setup_not_authorized'
        ? 'Code d’initialisation invalide ou non autorisé.'
        : code === 'identifier_already_used'
          ? 'Cet identifiant est déjà utilisé.'
          : code === 'primary_admin_already_exists'
            ? 'Le compte administrateur principal existe déjà.'
            : code;
    throw new CloudflareAuthError(message, response.status, code);
  }

  return payload as T;
}

export const cloudflareAuthService = {
  async getStatus(): Promise<{ initialized: boolean }> {
    return requestJson('/auth/status', { method: 'GET' });
  },

  async login(identifier: string, password: string): Promise<CloudflareAuthUser> {
    const result = await requestJson<{ user: CloudflareAuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: identifier.trim(), password }),
    });
    if (!result.user?.id) throw new Error('Réponse de connexion invalide.');
    return result.user;
  },

  async getCurrentUser(): Promise<CloudflareAuthUser | null> {
    try {
      const result = await requestJson<{ user: CloudflareAuthUser | null }>('/auth/me', {
        method: 'GET',
      });
      return result.user ?? null;
    } catch (error) {
      if (error instanceof CloudflareAuthError && error.status === 401) return null;
      throw error;
    }
  },

  async logout(): Promise<void> {
    await requestJson<{ ok: boolean }>('/auth/logout', { method: 'POST' });
  },

  /**
   * The setup secret is supplied transiently by the one-time setup screen.
   * Never persist it or put it in a Vite environment variable.
   */
  async initializePrimaryAdmin(input: {
    username: string;
    fullName: string;
    email?: string;
    password: string;
    setupSecret: string;
  }): Promise<CloudflareAuthUser> {
    if (!input.setupSecret.trim()) {
      throw new Error('Le code d’initialisation est obligatoire.');
    }
    const result = await requestJson<{ user: CloudflareAuthUser }>('/auth/setup', {
      method: 'POST',
      headers: { 'x-owtrackers-setup-key': input.setupSecret },
      body: JSON.stringify({
        username: input.username.trim(),
        fullName: input.fullName.trim(),
        email: input.email?.trim() ?? '',
        password: input.password,
      }),
    });
    if (!result.user?.id) throw new Error('Réponse d’initialisation invalide.');
    return result.user;
  },
};
