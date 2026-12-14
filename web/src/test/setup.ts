import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { takeUnexpectedRequests } from './fakeApi.ts';
import { FakeEventSource } from './fakeEventSource.ts';

// How long findBy and waitFor keep looking: 1 s by default, which a busy machine (or CI)
// can pass while the page is still on its way (D73). A test that passes is not slowed.
configure({ asyncUtilTimeout: 3_000 });

// Trip pages open a live event stream; jsdom has no EventSource, and tests use no server.
beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

// Vitest runs without globals here, so Testing Library cannot unmount by itself.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(takeUnexpectedRequests(), 'requests no test route answered').toEqual([]);
});
