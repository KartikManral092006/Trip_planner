import { Link } from 'react-router';
import { textLink } from '../lib/ui.ts';

/*
 * The credits each data service asks for (PLAN.md rule 13; DECISIONS P1 to P3):
 * - OpenStreetMap (ODbL): "© OpenStreetMap contributors" linking to the copyright page.
 * - Open-Meteo (CC BY 4.0): "Weather data by Open-Meteo.com". It will also sit next to the
 *   weather wherever the plan shows it.
 * - openrouteservice: its results are CC BY-SA 4.0, but the exact wording its terms ask
 *   for has not been read yet (P2, open item for the human). Until then, a plain credit.
 */
export function SiteFooter() {
  return (
    <footer className="border-t border-mist">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-5 py-6 text-sm text-muted">
        <p>Places, travel times and weather come from open data services:</p>
        <ul className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-x-6">
          <li>
            Map data{' '}
            <a className={textLink} href="https://www.openstreetmap.org/copyright">
              © OpenStreetMap contributors
            </a>
          </li>
          <li>
            Travel times by{' '}
            <a className={textLink} href="https://openrouteservice.org/">
              openrouteservice
            </a>
          </li>
          <li>
            <a className={textLink} href="https://open-meteo.com/">
              Weather data by Open-Meteo.com
            </a>
          </li>
        </ul>
        <p>
          <Link to="/about" className={textLink}>
            About Tripwise
          </Link>
          : how plans are made, what is shared and the limits.
        </p>
      </div>
    </footer>
  );
}
