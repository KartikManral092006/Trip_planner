import { Link } from 'react-router';
import { textLink } from '../lib/ui.ts';

export function NotFoundPage() {
  return (
    <div className="flex max-w-prose flex-col gap-3">
      <title>Page not found | Tripwise</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Page not found</h1>
      <p>The address may be wrong, or the page has moved.</p>
      <p>
        <Link to="/" className={textLink}>
          Go to My trips
        </Link>
      </p>
    </div>
  );
}
