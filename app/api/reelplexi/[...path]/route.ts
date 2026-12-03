import { NextRequest, NextResponse } from 'next/server';

const REELPLEXI_API_KEY = (process.env.REELPLEXI_API_KEY || process.env.NEXT_PUBLIC_REELPLEXI_API_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
const REELPLEXI_BASE_URL = 'https://api.reelplexi.com';

// This proxy is public (no login), so it must never hand out playable or
// downloadable video URLs: those go through /api/get-video-url, which checks
// the subscription / free-watch unlocks, and /api/download.
const BLOCKED_PATHS = [
  /^v1\/movies\/[^/]+\/stream\/?$/i,
  /^v1\/series\/[^/]+\/seasons\/[^/]+\/episodes\/[^/]+\/stream\/?$/i,
  /^v1\/download\//i,
];

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const resolvedParams = await params;
  const path = resolvedParams.path.join('/');

  if (path.includes('..') || BLOCKED_PATHS.some((re) => re.test(path))) {
    return NextResponse.json({ error: 'Use /api/get-video-url for video access' }, { status: 403 });
  }
  const searchParams = req.nextUrl.searchParams.toString();
  const url = `${REELPLEXI_BASE_URL}/${path}${searchParams ? `?${searchParams}` : ''}`;

  try {
    const res = await fetch(url, {
      headers: {
        'X-API-Key': REELPLEXI_API_KEY,
        'Authorization': `Bearer ${REELPLEXI_API_KEY}`,
        'Content-Type': 'application/json'
      }
    });
    
    // Check if the response is JSON or something else
    const contentType = res.headers.get('Content-Type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      return NextResponse.json(data, { status: res.status });
    } else {
      const data = await res.text();
      return new NextResponse(data, {
        status: res.status,
        headers: {
          'Content-Type': contentType
        }
      });
    }
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
