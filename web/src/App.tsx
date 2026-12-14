import { Route, Routes } from 'react-router';
import { PublicOnly, RequireAuth } from './auth/RequireAuth.tsx';
import { Layout } from './components/Layout.tsx';
import { AboutPage } from './pages/AboutPage.tsx';
import { AccountPage } from './pages/AccountPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { JoinPage } from './pages/JoinPage.tsx';
import { NewTripPage } from './pages/NewTripPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { TripPage } from './pages/TripPage.tsx';
import { AssistantTab } from './pages/trip/AssistantTab.tsx';
import { GroupTab } from './pages/trip/GroupTab.tsx';
import { PlanTab } from './pages/trip/PlanTab.tsx';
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
          <Route path="account" element={<AccountPage />} />
          <Route path="trips/new" element={<NewTripPage />} />
          <Route path="trips/:tripId" element={<TripPage />}>
            <Route index element={<PlanTab />} />
            <Route path="group" element={<GroupTab />} />
            <Route path="assistant" element={<AssistantTab />} />
          </Route>
        </Route>
        {/* Open to everyone: the page itself asks a signed-out visitor to sign in. */}
        <Route path="join/:token" element={<JoinPage />} />
        <Route path="about" element={<AboutPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
