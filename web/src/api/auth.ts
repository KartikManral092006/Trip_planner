import { ApiError, apiFetch } from './client.ts';

/** The signed-in user as the API returns it (PublicUser in authService.ts). */
export interface User {
  id: string;
  email: string;
  displayName: string;
}

/** The signed-in user, or null when nobody is signed in (the API answers 401). */
export async function fetchCurrentUser(): Promise<User | null> {
  try {
    return (await apiFetch<{ user: User }>('/auth/me')).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function login(input: { email: string; password: string }): Promise<User> {
  return (await apiFetch<{ user: User }>('/auth/login', { method: 'POST', body: input })).user;
}

export async function register(input: {
  email: string;
  password: string;
  displayName: string;
}): Promise<User> {
  return (await apiFetch<{ user: User }>('/auth/register', { method: 'POST', body: input })).user;
}

export async function logout(): Promise<void> {
  try {
    await apiFetch<undefined>('/auth/logout', { method: 'POST' });
  } catch (error) {
    // 401: the session had already ended, so the person is signed out either way.
    if (error instanceof ApiError && error.status === 401) return;
    throw error;
  }
}

/** Deletes the account for good; the password is asked again (DELETE /auth/me, D72). */
export async function deleteAccount(password: string): Promise<void> {
  await apiFetch<undefined>('/auth/me', { method: 'DELETE', body: { password } });
}
