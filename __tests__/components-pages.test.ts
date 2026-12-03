/**
 * Component & Page Integrity Tests
 *
 * Ensures critical pages and components exist, have correct structure,
 * and follow the established patterns.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const resolve = (...p: string[]) => path.resolve(__dirname, '..', ...p);
const fileExists = (p: string) => fs.existsSync(resolve(p));
const readFile = (p: string) => fs.readFileSync(resolve(p), 'utf-8');

// ─── Critical Pages Exist ───────────────────────────────────────────────────

describe('Critical Pages', () => {
  const pages = [
    'app/page.tsx',
    'app/movies/[id]/page.tsx',
    'app/series/[id]/page.tsx',
    'app/payment/page.tsx',
    'app/signin/page.tsx',
    'app/signup/page.tsx',
    'app/profile/page.tsx',
    'app/download/page.tsx',
    'app/watchlist/page.tsx',
  ];

  it.each(pages)('%s exists', (page) => {
    expect(fileExists(page)).toBe(true);
  });
});

// ─── Critical Components Exist ──────────────────────────────────────────────

describe('Critical Components', () => {
  const components = [
    'components/NetflixCard.tsx',
    'components/StreamitHoverCard.tsx',
    'components/VideoPlayer.tsx',
    'components/AuthProvider.tsx',
    'app/components/Header.tsx',
    'components/Footer.tsx',
  ];

  it.each(components)('%s exists', (comp) => {
    expect(fileExists(comp)).toBe(true);
  });
});

// ─── NetflixCard Premium Badge ──────────────────────────────────────────────

describe('NetflixCard Component', () => {
  it('imports Crown icon for premium badge', () => {
    const content = readFile('components/NetflixCard.tsx');
    expect(content).toContain('Crown');
  });

  it('checks premium field on content', () => {
    const content = readFile('components/NetflixCard.tsx');
    expect(content).toContain('isPremium');
    expect(content).toContain('premium');
  });

  it('does NOT have shadow glow on hover', () => {
    const content = readFile('components/NetflixCard.tsx');
    expect(content).not.toContain('shadow-[0_0_15px');
  });
});

// ─── Header Navbar ──────────────────────────────────────────────────────────

describe('Header Component', () => {
  it('does NOT have VJs link in navbar', () => {
    const content = readFile('app/components/Header.tsx');
    expect(content).not.toContain('filter=vj');
  });

  it('does NOT have Genres link in navbar', () => {
    const content = readFile('app/components/Header.tsx');
    expect(content).not.toContain('filter=genre');
  });

  it('does NOT have PERSONALISE button', () => {
    const content = readFile('app/components/Header.tsx');
    expect(content).not.toContain('PERSONALISE');
  });

});

// ─── Payment Page ───────────────────────────────────────────────────────────

describe('Payment Page', () => {
  it('has frontend polling loop', () => {
    const content = readFile('app/payment/page.tsx');
    expect(content).toContain('MAX_POLLS');
    expect(content).toContain('POLL_INTERVAL');
  });

  it('handles completed payments', () => {
    const content = readFile('app/payment/page.tsx');
    expect(content).toContain('isCompleted');
  });

  it('handles failed payments', () => {
    const content = readFile('app/payment/page.tsx');
    expect(content).toContain('isFailed');
  });

  it('calls complete endpoint after success', () => {
    const content = readFile('app/payment/page.tsx');
    expect(content).toContain('/api/makypay/complete');
  });
});

// ─── View Tracking Integration ──────────────────────────────────────────────

describe('View Tracking Integration', () => {
  it('movie detail page tracks views', () => {
    const content = readFile('app/movies/[id]/MovieDetailsClient.tsx');
    expect(content).toContain('/api/track-view');
    expect(content).toContain('contentType: "movie"');
  });

  it('series detail page tracks views', () => {
    const content = readFile('app/series/[id]/SeriesDetailsPage.tsx');
    expect(content).toContain('/api/track-view');
    expect(content).toContain('contentType: "series"');
  });
});

// ─── Auth Configuration ─────────────────────────────────────────────────────

describe('Supabase Auth Config', () => {
  it('uses PKCE flow to prevent token leaks in URL', () => {
    const content = readFile('lib/supabase.ts');
    expect(content).toContain("flowType: 'pkce'");
  });

  it('has detectSessionInUrl enabled', () => {
    const content = readFile('lib/supabase.ts');
    expect(content).toContain('detectSessionInUrl: true');
  });

  it('has autoRefreshToken enabled', () => {
    const content = readFile('lib/supabase.ts');
    expect(content).toContain('autoRefreshToken: true');
  });
});
