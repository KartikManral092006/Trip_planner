import { Route, Routes } from 'react-router';
import { PublicOnly, RequireAuth } from './auth/RequireAuth.tsx';
import { Layout } from './components/Layout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { NewTripPage } from './pages/NewTripPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { TripPage } from './pages/TripPage.tsx';
import { TripsPage } from './pages/TripsPage.tsx';

/**
 * Every page of the app. The router itself (BrowserRouter in main.tsx, MemoryRouter in
 * tests) is chosen by the caller, so tests render exactly these routes.
 */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route element={<PublicOnly />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="register" element={<RegisterPage />} />
        </Route>
        <Route element={<RequireAuth />}>
          <Route index element={<TripsPage />} />
          <Route path="trips/new" element={<NewTripPage />} />
          <Route path="trips/:tripId" element={<TripPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
