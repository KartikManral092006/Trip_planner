import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { takeUnexpectedRequests } from './fakeApi.ts';
import { FakeEventSource } from './fakeEventSource.ts';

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
