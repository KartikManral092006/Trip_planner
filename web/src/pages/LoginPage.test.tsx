import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NETWORK_MESSAGE } from '../api/client.ts';
import {
  ALEX,
  apiError,
  deferred,
  fakeApi,
  noTrips,
  signedIn,
  signedOut,
  tripNotFound,
} from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

const location = () => screen.getByTestId('location').textContent;

async function fillIn(user: ReturnType<typeof renderApp>['user'], email: string, password: string) {
  await user.type(await screen.findByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
}

describe('LoginPage', () => {
  it('shows the sign-in form to someone signed out', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/login');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(document.title).toBe('Sign in | Tripwise');
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/register',
    );
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('checks the form before sending it and moves focus to the first problem', async () => {
    const api = fakeApi({ 'GET /api/auth/me': signedOut });
    const { user } = renderApp('/login');
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));

    const email = screen.getByLabelText('Email');
    expect(email).toHaveAccessibleDescription('Error: Enter your email address.');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      'Error: Enter your password.',
    );
    expect(email).toHaveFocus();
    expect(api.sent('POST /api/auth/login')).toHaveLength(0);
  });

  it('signs in, then shows My trips with the name in the header', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': { status: 200, body: { user: ALEX } },
      'GET /api/trips': noTrips,
    });
    const { user, queryClient } = renderApp('/login');
    queryClient.setQueryData(['trips'], ['a trip left from an earlier session']);
    await fillIn(user, '  alex@example.com ', 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'My trips' })).toBeInTheDocument();
    expect(location()).toBe('/');
    expect(screen.getByText('Alex Rivera')).toBeInTheDocument();
    // The list now holds the API's answer for Alex, not what was cached before.
    expect(queryClient.getQueryData(['trips'])).toEqual([]);
    expect(api.sent('POST /api/auth/login')[0]?.body).toEqual({
      email: 'alex@example.com',
      password: 'blue kites over the ghats',
    });
  });

  it('goes back to the page the person came from', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': signedIn,
      'GET /api/trips/abc': tripNotFound,
    });
    const { user } = renderApp('/login?next=%2Ftrips%2Fabc%3Ftab%3Dplan');
    await fillIn(user, 'alex@example.com', 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(location()).toBe('/trips/abc?tab=plan'));
  });

  it('never follows ?next= to another site', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': signedIn,
      'GET /api/trips': noTrips,
    });
    const { user } = renderApp('/login?next=%2F%2Fevil.example%2F');
    await fillIn(user, 'alex@example.com', 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(location()).toBe('/'));
  });

  it('keeps ?next= on the link to create an account', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/login?next=%2Ftrips%2Fabc');
    expect(await screen.findByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/register?next=%2Ftrips%2Fabc',
    );
  });

  it('shows a wrong password as a problem with the form, and stays on the page', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': apiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'),
    });
    const { user } = renderApp('/login');
    await fillIn(user, 'alex@example.com', 'not the password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.');
    expect(location()).toBe('/login');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('says when Tripwise cannot be reached', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const { user } = renderApp('/login');
    await fillIn(user, 'alex@example.com', 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(NETWORK_MESSAGE);
  });

  it('shows that it is working and cannot be sent twice', async () => {
    const answer = deferred();
    const api = fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': answer.route,
      'GET /api/trips': noTrips,
    });
    const { user } = renderApp('/login');
    await fillIn(user, 'alex@example.com', 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const button = await screen.findByRole('button', { name: 'Signing in…' });
    expect(button).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(api.sent('POST /api/auth/login')).toHaveLength(1);

    answer.release({ status: 200, body: { user: ALEX } });
    expect(await screen.findByRole('heading', { level: 1, name: 'My trips' })).toBeInTheDocument();
  });

  it('sends someone already signed in on to where they were going', async () => {
    fakeApi({ 'GET /api/auth/me': signedIn, 'GET /api/trips/abc': tripNotFound });
    renderApp('/login?next=%2Ftrips%2Fabc');
    await waitFor(() => expect(location()).toBe('/trips/abc'));
  });
});
