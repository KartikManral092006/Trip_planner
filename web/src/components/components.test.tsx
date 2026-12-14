import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { SLOW_REQUEST_MS } from '../lib/ui.ts';
import { SiteFooter } from './SiteFooter.tsx';
import { SlowNotice } from './SlowNotice.tsx';
import { TextField } from './TextField.tsx';

const SLOW_TEXT = /Still working\. If Tripwise was asleep/;

describe('SlowNotice', () => {
  it('speaks up only once a request has been pending for 5 seconds', () => {
    vi.useFakeTimers();
    const { rerender } = render(<SlowNotice pending />);
    act(() => {
      vi.advanceTimersByTime(SLOW_REQUEST_MS - 1);
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('status')).toHaveTextContent(SLOW_TEXT);

    rerender(<SlowNotice pending={false} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('starts counting again for the next request', () => {
    vi.useFakeTimers();
    const { rerender } = render(<SlowNotice pending />);
    act(() => {
      vi.advanceTimersByTime(SLOW_REQUEST_MS - 1000);
    });
    rerender(<SlowNotice pending={false} />);
    rerender(<SlowNotice pending />);
    act(() => {
      vi.advanceTimersByTime(SLOW_REQUEST_MS - 1);
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});

describe('TextField', () => {
  it('ties the label, hint and error to the input', () => {
    render(<TextField label="Password" hint="At least 15 characters." error="Too short." />);
    const input = screen.getByLabelText('Password');
    expect(input).toHaveAccessibleDescription('At least 15 characters. Error: Too short.');
    expect(input).toBeInvalid();
  });

  it('is not marked invalid without an error', () => {
    render(<TextField label="Email" />);
    expect(screen.getByLabelText('Email')).toBeValid();
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-describedby');
  });
});

describe('SiteFooter', () => {
  it('credits every data provider with a link (PLAN.md section 3; DECISIONS P1–P3)', () => {
    render(
      <MemoryRouter>
        <SiteFooter />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/copyright',
    );
    expect(screen.getByRole('link', { name: 'openrouteservice' })).toHaveAttribute(
      'href',
      'https://openrouteservice.org/',
    );
    expect(screen.getByRole('link', { name: 'Weather data by Open-Meteo.com' })).toHaveAttribute(
      'href',
      'https://open-meteo.com/',
    );
    expect(screen.getByRole('link', { name: 'About Tripwise' })).toHaveAttribute('href', '/about');
  });
});
