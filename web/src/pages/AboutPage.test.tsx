import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeApi, noTrips, signedIn, signedOut } from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

const section = (name: string) =>
  within(screen.getByRole('heading', { level: 2, name }).closest('section')!);

describe('AboutPage', () => {
  it('is open to someone signed out', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/about');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'About Tripwise' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('About | Tripwise');
    expect(screen.getByTestId('location')).toHaveTextContent('/about');
  });

  it('is linked from the footer of every page', async () => {
    fakeApi({ 'GET /api/auth/me': signedIn, 'GET /api/trips': noTrips });
    const { user } = renderApp('/');
    await screen.findByRole('heading', { name: 'My trips' });
    await user.click(screen.getByRole('link', { name: 'About Tripwise' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'About Tripwise' }),
    ).toBeInTheDocument();
  });

  it('says plans can be wrong, and that nothing is measured yet', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/about');
    expect(
      await screen.findByText(
        /Plans are suggestions built on open data, which can be wrong or out of date\. Before you travel, check/,
      ),
    ).toBeInTheDocument();
    // PLAN.md section 13: measured results or "not yet measured", never a guess.
    expect(section('Results').getByText('Not yet measured.')).toBeInTheDocument();
  });

  it('lists how a plan is made, in order', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/about');
    await screen.findByRole('heading', { level: 1, name: 'About Tripwise' });
    const steps = within(section('How a plan is made').getByRole('list'));
    expect(steps.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Start a trip',
      'Everyone sets their limits',
      'The assistant drafts a plan',
      'Code checks every draft',
      'The group decides',
      'Plans are checked again',
    ]);
  });

  it('credits each data service and says who receives what', async () => {
    fakeApi({ 'GET /api/auth/me': signedOut });
    renderApp('/about');
    await screen.findByRole('heading', { level: 1, name: 'About Tripwise' });
    const data = section('Where the data comes from');
    expect(data.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/copyright',
    );
    expect(data.getByRole('link', { name: 'openrouteservice' })).toHaveAttribute(
      'href',
      'https://openrouteservice.org/',
    );
    expect(data.getByRole('link', { name: 'Weather data by Open-Meteo.com' })).toHaveAttribute(
      'href',
      'https://open-meteo.com/',
    );

    const shared = section('What is shared, and with whom');
    expect(
      shared.getByText(/does not receive members’ names or email addresses, trip titles/),
    ).toBeInTheDocument();
    expect(shared.getByText(/You can delete your account on the Account page/)).toBeInTheDocument();
    // Votes are counted, never attributed (D77), and Groq sees only the counts.
    expect(
      shared.getByText(/Votes show how many members chose each option, never who/),
    ).toBeInTheDocument();
    expect(
      shared.getByText(/latest votes with their counts but never who voted/),
    ).toBeInTheDocument();
    expect(shared.getByRole('link', { name: 'Groq’s data page' })).toHaveAttribute(
      'href',
      'https://console.groq.com/docs/your-data',
    );
  });
});
