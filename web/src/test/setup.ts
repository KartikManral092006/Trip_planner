import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import { takeUnexpectedRequests } from './fakeApi.ts';

// Vitest runs without globals here, so Testing Library cannot unmount by itself.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(takeUnexpectedRequests(), 'requests no test route answered').toEqual([]);
});
