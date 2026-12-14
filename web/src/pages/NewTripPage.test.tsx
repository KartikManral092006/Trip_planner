import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  aTrip,
  apiError,
  deferred,
  emptyPlanTab,
  fakeApi,
  signedIn,
  type Route,
} from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

const location = () => screen.getByTestId('location').textContent;

type User = ReturnType<typeof renderApp>['user'];

async function fillIn(
  user: User,
  values: { title?: string; destination?: string; startDate?: string; endDate?: string },
) {
  const title = await screen.findByLabelText('Trip name');
  if (values.title) await user.type(title, values.title);
  if (values.destination) await user.type(screen.getByLabelText('Destination'), values.destination);
  if (values.startDate) await user.type(screen.getByLabelText('First day'), values.startDate);
  if (values.endDate) await user.type(screen.getByLabelText('Last day'), values.endDate);
}

const GOA = {
  title: ' Goa after exams ',
  destination: ' Goa ',
  startDate: '2027-05-20',
  endDate: '2027-05-24',
};
const created = aTrip({ id: 'new-trip', title: 'Goa after exams', startDate: '2027-05-20' });

const SPRINGFIELDS = [
  {
    ref: 'nominatim:R1',
    name: 'Springfield',
    displayName: 'Springfield, Sangamon County, Illinois, United States',
    kind: 'boundary:administrative',
    placeType: 'city',
  },
  {
    ref: 'nominatim:R2',
    name: 'Springfield',
    displayName: 'Springfield, Greene County, Missouri, United States',
    kind: 'boundary:administrative',
    placeType: 'city',
  },
];
const ambiguous: Route = apiError(
  409,
  'DESTINATION_AMBIGUOUS',
  'Several places match this destination. Send the chosen one as destinationRef.',
  { candidates: SPRINGFIELDS },
);

describe('NewTripPage', () => {
  it('creates the trip and opens it, sending the names trimmed', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': { status: 201, body: { trip: created } },
      ...emptyPlanTab('new-trip'),
    });
    const { user } = renderApp('/trips/new');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Plan a new trip' }),
    ).toBeInTheDocument();
    await fillIn(user, GOA);
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Goa after exams' }),
    ).toBeInTheDocument();
    expect(location()).toBe('/trips/new-trip');
    expect(api.sent('POST /api/trips')[0]?.body).toEqual({
      title: 'Goa after exams',
      destination: 'Goa',
      startDate: '2027-05-20',
      endDate: '2027-05-24',
    });
    // The new trip was cached by the create answer: the page did not fetch it again.
    expect(api.sent('GET /api/trips/new-trip')).toHaveLength(0);
  });

  it('leaves the form out of the history, so Back from the new trip goes to My trips', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': { status: 201, body: { trip: created } },
      ...emptyPlanTab('new-trip'),
      'GET /api/trips': { status: 200, body: { trips: [created] } },
    });
    const { user } = renderApp('/trips/new', ['/']);
    await fillIn(user, GOA);
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    await waitFor(() => expect(location()).toBe('/trips/new-trip'));

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'My trips' })).toBeInTheDocument();
    expect(location()).toBe('/');
  });

  it('never looks the destination up while typing (Nominatim policy)', async () => {
    const api = fakeApi({ 'GET /api/auth/me': signedIn });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { destination: 'Rishikesh' });
    expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/auth/me']);
  });

  it('checks the form first and moves focus to the first problem', async () => {
    const api = fakeApi({ 'GET /api/auth/me': signedIn });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { destination: 'Goa', startDate: '2027-05-24', endDate: '2027-05-20' });
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    expect(screen.getByLabelText('Trip name')).toHaveFocus();
    expect(screen.getByLabelText('Trip name')).toHaveAccessibleDescription(
      'Your group sees this name, such as Goa after exams. Error: Give the trip a name.',
    );
    expect(screen.getByLabelText('Last day')).toHaveAccessibleDescription(
      'Up to 30 days in all. Error: The last day must be on or after the first day.',
    );
    expect(api.sent('POST /api/trips')).toHaveLength(0);
  });

  it('lets the person choose when the destination matches several places', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      ...emptyPlanTab('new-trip'),
      'POST /api/trips': (request) =>
        (request.body as { destinationRef?: string }).destinationRef === undefined
          ? ambiguous
          : { status: 201, body: { trip: created } },
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { ...GOA, destination: 'Springfield' });
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    const group = await screen.findByRole('group', {
      name: 'Several places match “Springfield”. Which one do you mean?',
    });
    expect(group).toHaveFocus();
    const options = screen.getAllByRole('radio');
    expect(options.map((option) => option.closest('label')?.textContent)).toEqual([
      'Springfield (city)Springfield, Sangamon County, Illinois, United States',
      'Springfield (city)Springfield, Greene County, Missouri, United States',
    ]);

    // Sending again without choosing asks for a choice.
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    expect(group).toHaveAccessibleDescription('Error: Choose one of these places.');
    expect(options[0]).toHaveFocus();
    expect(api.sent('POST /api/trips')).toHaveLength(1);

    await user.click(screen.getByRole('radio', { name: /Missouri/ }));
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    await waitFor(() => expect(location()).toBe('/trips/new-trip'));
    expect(api.sent('POST /api/trips')[1]?.body).toMatchObject({
      destination: 'Springfield',
      destinationRef: 'nominatim:R2',
    });
  });

  it("names each place's kind in plain words, never the map's own tags (D74)", async () => {
    // The recorded Jaipur answer (server/tests/fixtures/nominatim/geocode.json), with the
    // last one as it would come without addresstype.
    const jaipurs = [
      {
        ref: 'nominatim:N315734346',
        name: 'Jaipur',
        displayName:
          'Jaipur, Jaipur Municipal Corporation, Jaipur Tehsil, Jaipur, Rajasthan, 302001, India',
        kind: 'place:city',
        placeType: 'city',
      },
      {
        ref: 'nominatim:R1950062',
        name: 'Jaipur',
        displayName: 'Jaipur, Rajasthan, India',
        kind: 'boundary:administrative',
        placeType: 'state_district',
      },
      {
        ref: 'nominatim:R10370455',
        name: 'Jaipur',
        displayName: 'Jaipur, Purulia, West Bengal, India',
        kind: 'boundary:administrative',
        placeType: null,
      },
    ];
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': apiError(409, 'DESTINATION_AMBIGUOUS', 'Several places match.', {
        candidates: jaipurs,
      }),
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { ...GOA, destination: 'Jaipur' });
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    const group = await screen.findByRole('group');
    expect(
      screen.getAllByRole('radio').map((option) => option.closest('label')?.textContent),
    ).toEqual([
      'Jaipur (city)Jaipur, Jaipur Municipal Corporation, Jaipur Tehsil, Jaipur, Rajasthan, 302001, India',
      'Jaipur (district)Jaipur, Rajasthan, India',
      'JaipurJaipur, Purulia, West Bengal, India',
    ]);
    expect(group).not.toHaveTextContent(/place:|boundary|administrative|state_district/);
  });

  it('drops the list of places when the destination is changed', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      ...emptyPlanTab('new-trip'),
      'POST /api/trips': (request) =>
        (request.body as { destination: string }).destination === 'Springfield'
          ? ambiguous
          : { status: 201, body: { trip: created } },
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { ...GOA, destination: 'Springfield' });
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    await screen.findByRole('group');

    await user.clear(screen.getByLabelText('Destination'));
    await user.type(screen.getByLabelText('Destination'), 'Goa');
    expect(screen.queryByRole('group')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    await waitFor(() => expect(location()).toBe('/trips/new-trip'));
    expect(api.sent('POST /api/trips')[1]?.body).not.toHaveProperty('destinationRef');
  });

  it('says so on the field when no place matches', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': apiError(
        422,
        'DESTINATION_NOT_FOUND',
        'No place matches this destination.',
      ),
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, { ...GOA, destination: 'Atlantis' });
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    const field = screen.getByLabelText('Destination');
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(
      'A city, town or region. Tripwise looks it up when you create the trip. ' +
        'Error: No place matches “Atlantis”. Check the spelling, or try the nearest town or city.',
    );
  });

  it("puts the API's own field problems on the field", async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': apiError(400, 'VALIDATION_ERROR', 'The request is not valid.', [
        { path: 'endDate', message: 'A trip can be at most 30 days long.' },
      ]),
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, GOA);
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    await waitFor(() => expect(screen.getByLabelText('Last day')).toHaveFocus());
    expect(screen.getByLabelText('Last day')).toHaveAccessibleDescription(
      'Up to 30 days in all. Error: A trip can be at most 30 days long.',
    );
  });

  it('shows any other failure above the form', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': apiError(
        503,
        'PROVIDER_UNAVAILABLE',
        'A data service is not responding. Please try again later.',
        { provider: 'nominatim', kind: 'timeout' },
      ),
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, GOA);
    await user.click(screen.getByRole('button', { name: 'Create trip' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A data service is not responding. Please try again later.',
    );
  });

  it('shows that it is working and cannot be sent twice', async () => {
    const answer = deferred();
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      'POST /api/trips': answer.route,
      ...emptyPlanTab('new-trip'),
    });
    const { user } = renderApp('/trips/new');
    await fillIn(user, GOA);
    await user.click(screen.getByRole('button', { name: 'Create trip' }));

    expect(await screen.findByRole('button', { name: 'Creating trip…' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(api.sent('POST /api/trips')).toHaveLength(1);
    answer.release({ status: 201, body: { trip: created } });
    await waitFor(() => expect(location()).toBe('/trips/new-trip'));
  });
});
