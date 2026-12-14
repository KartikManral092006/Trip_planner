import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ALEX, apiError, fakeApi, signedOut } from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

const location = () => screen.getByTestId('location').textContent;

async function fillIn(
  user: ReturnType<typeof renderApp>['user'],
  values: { name: string; email: string; password: string },
) {
  await user.type(await screen.findByLabelText('Your name'), values.name);
  await user.type(screen.getByLabelText('Email'), values.email);
  await user.type(screen.getByLabelText('Password'), values.password);
}

const ALEX_FORM = {
  name: ' Alex Rivera ',
  email: 'alex@example.com',
  password: 'blue kites over the ghats',
};

describe('RegisterPage', () => {
  it('explains the name and the password rule next to the fields', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/register');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Create your account' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Create your account | Tripwise');
    expect(screen.getByLabelText('Your name')).toHaveAccessibleDescription(
      'Your group sees this name.',
    );
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      "At least 15 characters. A short sentence you'll remember works well.",
    );
  });

  it('checks every field before sending and focuses the first problem', async () => {
    const api = fakeApi({ 'GET /api/auth/me': signedOut });
    const { user } = renderApp('/register');
    await user.type(await screen.findByLabelText('Email'), 'alex@example.com');
    await user.type(screen.getByLabelText('Password'), 'too short');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const name = screen.getByLabelText('Your name');
    expect(name).toHaveAccessibleDescription(
      'Your group sees this name. Error: Enter the name your group will see.',
    );
    expect(name).toHaveFocus();
    expect(screen.getByLabelText('Email')).toBeValid();
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      "At least 15 characters. A short sentence you'll remember works well. " +
        'Error: Use at least 15 characters (you have 9).',
    );
    expect(api.sent('POST /api/auth/register')).toHaveLength(0);
  });

  it('creates the account and signs the person in', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/register': { status: 201, body: { user: ALEX } },
    });
    const { user } = renderApp('/register?next=%2Finvite%2Fxyz');
    await fillIn(user, ALEX_FORM);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(location()).toBe('/invite/xyz'));
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(api.sent('POST /api/auth/register')[0]?.body).toEqual({
      displayName: 'Alex Rivera',
      email: 'alex@example.com',
      password: 'blue kites over the ghats',
    });
  });

  it('puts "email taken" on the email field', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/register': apiError(
        409,
        'EMAIL_TAKEN',
        'An account with this email already exists.',
      ),
    });
    const { user } = renderApp('/register');
    await fillIn(user, ALEX_FORM);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const email = screen.getByLabelText('Email');
    await waitFor(() =>
      expect(email).toHaveAccessibleDescription(
        'Error: An account with this email already exists.',
      ),
    );
    expect(email).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it("shows the API's own password check on the password field", async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/register': apiError(400, 'VALIDATION_ERROR', 'Invalid input.', [
        { path: 'password', message: 'Password must not be your email address or name.' },
      ]),
    });
    const { user } = renderApp('/register');
    await fillIn(user, { ...ALEX_FORM, password: 'alex@example.com' });
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const password = screen.getByLabelText('Password');
    await waitFor(() => expect(password).toBeInvalid());
    expect(password).toHaveAccessibleDescription(
      "At least 15 characters. A short sentence you'll remember works well. " +
        'Error: Password must not be your email address or name.',
    );
    expect(password).toHaveFocus();
  });

  it('shows a refusal for too many attempts above the form', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/register': apiError(
        429,
        'RATE_LIMITED',
        'Too many requests. Please try again later.',
      ),
    });
    const { user } = renderApp('/register');
    await fillIn(user, ALEX_FORM);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Please try again later.',
    );
  });
});
