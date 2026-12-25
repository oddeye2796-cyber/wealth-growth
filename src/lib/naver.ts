// 네이버 검색·데이터랩 호출. 키는 Vercel 환경변수 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET.
// 네이버클라우드 NAVER API HUB 키를 먼저 쓰고, 안 되면 예전 개발자센터(openapi.naver.com) 방식으로 시도합니다.

export type NewsItem = { title: string; summary: string; link: string; date: string };
export type Trend = 'up' | 'flat' | 'down' | 'unknown';

function keys(): Key | null {
  const id = process.env.NAVER_CLIENT_ID?.trim();
  const secret = process.env.NAVER_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

// 마지막으로 네이버가 거절한 이유 (키 값은 들어가지 않음)
let lastError = '';
export function naverLastError(): string {
  return lastError;
}

export function naverReady(): boolean {
  return keys() !== null;
}

type Key = { id: string; secret: string };

const HUB = 'https://naverapihub.apigw.ntruss.com';
const LEGACY = 'https://openapi.naver.com';

// 경로: 'news' | 'blog' | 'trend'
const PATHS = {
  news: { hub: '/search/v1/news', legacy: '/v1/search/news.json' },
  blog: { hub: '/search/v1/blog', legacy: '/v1/search/blog.json' },
  web: { hub: '/search/v1/webkr', legacy: '/v1/search/webkr.json' },
  trend: { hub: '/search-trend/v1/search', legacy: '/v1/datalab/search' },
};

// 한 번 통한 방식을 기억해 둡니다.
let preferred: 'hub' | 'legacy' | null = null;

async function naverFetch(
  k: Key,
  kind: keyof typeof PATHS,
  query: string,
  init?: { method: 'POST'; body: string },
): Promise<Response> {
  const order: ('hub' | 'legacy')[] = preferred === 'legacy' ? ['legacy', 'hub'] : ['hub', 'legacy'];
  let first: Response | null = null;
  for (const way of order) {
    const url = (way === 'hub' ? HUB + PATHS[kind].hub : LEGACY + PATHS[kind].legacy) + query;
    const auth: Record<string, string> =
      way === 'hub'
        ? { 'X-NCP-APIGW-API-KEY-ID': k.id, 'X-NCP-APIGW-API-KEY': k.secret }
        : { 'X-Naver-Client-Id': k.id, 'X-Naver-Client-Secret': k.secret };
    let res: Response;
    try {
      res = await fetch(url, {
        method: init?.method ?? 'GET',
        headers: init ? { ...auth, 'Content-Type': 'application/json' } : auth,
        body: init?.body,
        signal: AbortSignal.timeout(10000), // 네이버가 10초 안에 답하지 않으면 넘어갑니다.
      });
    } catch {
      res = new Response(JSON.stringify({ errorMessage: '네이버 응답 시간 초과' }), { status: 504 });
    }
    if (res.ok) {
      preferred = way;
      return res;
    }
    // 인증·권한 문제일 때만 다른 방식을 시도합니다.
    if (res.status !== 401 && res.status !== 403) return res;
    if (!first) first = res;
  }
  // 둘 다 안 되면 첫 번째(API HUB) 거절 사유를 돌려줍니다.
  return first as Response;
}

async function errorText(label: string, res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    errorMessage?: string;
    errorCode?: string;
    error?: { errorCode?: string; message?: string };
  };
  const code = body.errorCode ?? body.error?.errorCode;
  const msg = body.errorMessage ?? body.error?.message ?? '이유 없음';
  return `${label} ${res.status}${code ? ` (${code})` : ''}: ${msg}`;
}

function clean(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** 최신 뉴스 (최신순) */
export async function searchNews(query: string, display = 10): Promise<NewsItem[]> {
  const k = keys();
  if (!k) return [];
  try {
    const res = await naverFetch(k, 'news', `?query=${encodeURIComponent(query)}&display=${display}&sort=date`);
    if (!res.ok) {
      lastError = await errorText('뉴스 검색', res);
      return [];
    }
    const data = (await res.json()) as {
      items?: { title?: string; description?: string; originallink?: string; link?: string; pubDate?: string }[];
    };
    return (data.items ?? []).map((i) => ({
      title: clean(i.title ?? ''),
      summary: clean(i.description ?? ''),
      link: i.originallink || i.link || '',
      date: i.pubDate ? new Date(i.pubDate).toISOString().slice(0, 10) : '',
    }));
  } catch (e) {
    lastError = `뉴스 검색 연결 실패: ${e instanceof Error ? e.message : '알 수 없음'}`;
    return [];
  }
}

export type WebItem = { title: string; summary: string; link: string };

/** 웹문서 검색 (정부·공공기관 누리집을 찾는 데 씀) */
export async function searchWeb(query: string, display = 10): Promise<WebItem[]> {
  const k = keys();
  if (!k) return [];
  try {
    const res = await naverFetch(k, 'web', `?query=${encodeURIComponent(query)}&display=${display}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: { title?: string; description?: string; link?: string }[] };
    return (data.items ?? []).map((i) => ({
      title: clean(i.title ?? ''),
      summary: clean(i.description ?? ''),
      link: i.link ?? '',
    }));
  } catch {
    return [];
  }
}

/** 뉴스 검색 (정확도순 또는 최신순) */
export async function searchNewsSorted(query: string, display: number, sort: 'sim' | 'date'): Promise<NewsItem[]> {
  const k = keys();
  if (!k) return [];
  try {
    const res = await naverFetch(k, 'news', `?query=${encodeURIComponent(query)}&display=${display}&sort=${sort}`);
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: { title?: string; description?: string; originallink?: string; link?: string; pubDate?: string }[];
    };
    return (data.items ?? []).map((i) => ({
      title: clean(i.title ?? ''),
      summary: clean(i.description ?? ''),
      link: i.originallink || i.link || '',
      date: i.pubDate ? new Date(i.pubDate).toISOString().slice(0, 10) : '',
    }));
  } catch {
    return [];
  }
}

/** 이 키워드로 쓴 네이버 블로그 글 수. 못 가져오면 null */
export async function blogCount(query: string): Promise<number | null> {
  const k = keys();
  if (!k) return null;
  try {
    const res = await naverFetch(k, 'blog', `?query=${encodeURIComponent(query)}&display=1`);
    if (!res.ok) return null;
    const data = (await res.json()) as { total?: number };
    return typeof data.total === 'number' ? data.total : null;
  } catch {
    return null;
  }
}

/**
 * 데이터랩 검색어 트렌드로 최근 8주 흐름을 봅니다.
 * 최근 2주 평균이 앞선 6주 평균보다 20% 넘게 높으면 상승, 20% 넘게 낮으면 하락.
 */
export async function trends(words: string[]): Promise<Record<string, Trend>> {
  const out: Record<string, Trend> = {};
  for (const w of words) out[w] = 'unknown';
  const k = keys();
  if (!k || words.length === 0) return out;

  const end = new Date(Date.now() + 9 * 3600 * 1000);
  end.setUTCDate(end.getUTCDate() - 1);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 7 * 8);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  // 한 번에 최대 5개 그룹
  for (let i = 0; i < words.length; i += 5) {
    const group = words.slice(i, i + 5);
    try {
      const res = await naverFetch(k, 'trend', '', {
        method: 'POST',
        body: JSON.stringify({
          startDate: fmt(start),
          endDate: fmt(end),
          timeUnit: 'week',
          keywordGroups: group.map((w) => ({ groupName: w, keywords: [w] })),
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { results?: { title?: string; data?: { ratio?: number }[] }[] };
      for (const r of data.results ?? []) {
        const name = r.title ?? '';
        const ratios = (r.data ?? []).map((d) => d.ratio ?? 0);
        if (!name || ratios.length < 4) continue;
        const recent = ratios.slice(-2);
        const before = ratios.slice(0, -2);
        const avg = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
        const b = avg(before);
        const r2 = avg(recent);
        if (b === 0 && r2 === 0) continue;
        out[name] = b === 0 || r2 > b * 1.2 ? 'up' : r2 < b * 0.8 ? 'down' : 'flat';
      }
    } catch {
      // 데이터랩을 못 쓰면 추세는 '확인 못 함'으로 둡니다.
    }
  }
  return out;
}
