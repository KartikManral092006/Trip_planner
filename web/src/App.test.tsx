import { notifyManager } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { apiError, deferred, fakeApi, noTrips, signedIn, signedOut } from './test/fakeApi.ts';
import { renderApp } from './test/renderApp.tsx';

const location = () => screen.getByTestId('location').textContent;

describe('signed-in pages', () => {
  it('send someone signed out to sign in, and remember where they were going', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(location()).toBe('/login?next=%2F');
  });

  it('say they are checking the sign-in while they wait', async () => {
    const answer = deferred();
    fakeApi({ 'GET /api/auth/me': answer.route, 'GET /api/trips': noTrips });
    renderApp('/');
    expect(await screen.findByText('Checking your sign-in…')).toBeInTheDocument();
    answer.release(signedIn);
    expect(await screen.findByRole('heading', { level: 1, name: 'My trips' })).toBeInTheDocument();
  });

  it('offer to try again when the sign-in check fails', async () => {
    let calls = 0;
    fakeApi({
      'GET /api/auth/me': () =>
        ++calls === 1
          ? apiError(503, 'SERVICE_UNAVAILABLE', 'The database is not answering.')
          : signedIn,
      'GET /api/trips': noTrips,
    });
    const { user } = renderApp('/');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't check your sign-in");
    expect(alert).toHaveTextContent('The database is not answering.');

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'My trips' })).toBeInTheDocument();
  });
});

describe('the page frame', () => {
  it('has a skip link to the main content and credits the data providers', async () => {
    fakeApi({ 'GET /api/auth/me': signedIn, 'GET /api/trips': noTrips });
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: 'My trips' });
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute(
      'href',
      '#main',
    );
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(screen.getByRole('contentinfo')).toHaveTextContent('© OpenStreetMap contributors');
  });

  it('signs out with the CSRF header, then shows the sign-in page', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/auth/logout': { status: 204 },
      'GET /api/trips': noTrips,
    });
    const { user, queryClient } = renderApp('/');
    queryClient.setQueryData(['trips'], ['a trip of the person signing out']);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(location()).toBe('/login');
    expect(screen.queryByText('Alex Rivera')).not.toBeInTheDocument();
    expect(queryClient.getQueryData(['trips'])).toBeUndefined();
    expect(api.sent('POST /api/auth/logout')[0]?.headers['x-tripwise-csrf']).toBe('1');
  });

  describe('when the cache announces the sign-out at once', () => {
    // TanStack Query tells components about a change in a setTimeout(0), so in the test
    // above the new page usually renders first. Here it tells them at once: the worst
    // order. With React Router's transitions on, the members-only page would see nobody
    // signed in before the page change and send the person to /login?next=/ (see
    // lib/router.ts).
    afterEach(() => notifyManager.setScheduler((callback) => setTimeout(callback, 0)));

    it('still lands on the plain sign-in page', async () => {
      notifyManager.setScheduler((callback) => callback());
      fakeApi({
        'GET /api/auth/me': signedIn,
        'POST /api/auth/logout': { status: 204 },
        'GET /api/trips': noTrips,
      });
      const { user } = renderApp('/');
      await user.click(await screen.findByRole('button', { name: 'Sign out' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
      expect(location()).toBe('/login');
    });
  });

  it('says so when signing out fails, and keeps the person signed in', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/auth/logout': () => {
        throw new TypeError('Failed to fetch');
      },
      'GET /api/trips': noTrips,
    });
    const { user } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign out failed. Try again.');
    expect(location()).toBe('/');
    expect(screen.getByText('Alex Rivera')).toBeInTheDocument();
  });

  it('shows "Page not found" for an unknown address', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/no/such/page');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Page not found | Tripwise'));
  });
});
