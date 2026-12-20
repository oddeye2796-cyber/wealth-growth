// 네이버 오픈API (검색·데이터랩) 호출. 키는 Vercel 환경변수 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET.

export type NewsItem = { title: string; summary: string; link: string; date: string };
export type Trend = 'up' | 'flat' | 'down' | 'unknown';

function keys(): { id: string; secret: string } | null {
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

function headers(k: { id: string; secret: string }) {
  return { 'X-Naver-Client-Id': k.id, 'X-Naver-Client-Secret': k.secret };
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
  const url = `https://openapi.naver.com/v1/search/news.json?query=${encodeURIComponent(query)}&display=${display}&sort=date`;
  try {
    const res = await fetch(url, { headers: headers(k) });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { errorMessage?: string; errorCode?: string };
      lastError = `뉴스 검색 ${res.status}${body.errorCode ? ` (${body.errorCode})` : ''}: ${body.errorMessage ?? '이유 없음'}`;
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

/** 이 키워드로 쓴 네이버 블로그 글 수. 못 가져오면 null */
export async function blogCount(query: string): Promise<number | null> {
  const k = keys();
  if (!k) return null;
  const url = `https://openapi.naver.com/v1/search/blog.json?query=${encodeURIComponent(query)}&display=1`;
  try {
    const res = await fetch(url, { headers: headers(k) });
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
      const res = await fetch('https://openapi.naver.com/v1/datalab/search', {
        method: 'POST',
        headers: { ...headers(k), 'Content-Type': 'application/json' },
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
