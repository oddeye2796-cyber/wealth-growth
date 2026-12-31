// 형이 네이버 블로그에 이미 올린 글과 추천 키워드가 겹치는지 보는 도구.
// 화면(브라우저)과 서버 양쪽에서 씁니다. 네트워크 호출은 readBlogTitles만 합니다.

/** 블로그 주소나 아이디에서 네이버 블로그 아이디를 꺼냅니다. 못 꺼내면 ''. */
export function blogIdOf(input: string): string {
  let s = input.trim();
  if (!s) return '';
  const m = s.match(/blog\.naver\.com\/(?:PostList\.naver\?blogId=)?([A-Za-z0-9_-]+)/i);
  if (m) s = m[1];
  else if (/^https?:|\//.test(s)) return '';
  s = s.toLowerCase();
  return /^[a-z0-9_-]{2,40}$/.test(s) ? s : '';
}

// 주제를 가르는 데 쓰이지 않는 말. 이걸 지우고 남은 핵심어끼리 비교합니다.
const GENERIC = [
  '총정리', '완벽정리', '정리', '알아보기', '알아봐요', '알아보자', '꿀팁', '가이드', '안내', '정보',
  '신청방법', '신청기간', '신청자격', '신청대상', '신청조건', '신청하는법', '신청', '접수', '방법', '하는법', '받는법', '받는방법',
  '자격조건', '자격', '조건', '대상자', '대상', '기간', '일정', '마감', '언제', '얼마', '금액', '한도',
  '사용처', '사용방법', '사용', '혜택', '지원금', '지원사업', '지원', '사업', '제도', '공고', '시행', '개편',
  '변경사항', '달라진점', '달라지는', '바뀐점', '바뀌는', '최신', '올해', '내년', '확인', '총', '및', '와', '과',
  '후기', '이란', '이란?', '뜻', '무엇', '어디서', '어떻게', '까지', '부터', '방법은',
];
const GENERIC_RE = new RegExp(GENERIC.sort((a, b) => b.length - a.length).map(esc).join('|'), 'g');

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 비교용으로 다듬은 글자열: 연도·숫자 단위·흔한 말·기호·띄어쓰기를 뺍니다. */
export function topicCore(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ') // 괄호 속 부연 설명
    .replace(/(19|20)\d{2}\s*년?도?/g, ' ')
    .replace(/[0-9,.]+\s*(만\s*원|만원|원|%|개월|월|일|명|세|살)/g, ' ')
    .replace(/[^가-힣a-z0-9\s]/g, ' ')
    .replace(/\s+/g, '')
    .replace(GENERIC_RE, '');
}

function bigrams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

/**
 * 키워드의 핵심어가 글 제목에 얼마나 들어 있는지 (0~1).
 * 예: "농식품 바우처 사용처" → 핵심어 "농식품바우처" → "2026 농식품바우처 신청 방법 총정리"에 다 들어 있으면 1.
 */
export function coverage(keyword: string, title: string): number {
  const k = bigrams(topicCore(keyword));
  if (k.length < 2) return 0; // 핵심어가 너무 짧으면 판단하지 않습니다.
  const t = new Set(bigrams(topicCore(title)));
  return k.filter((b) => t.has(b)).length / k.length;
}

export const SAME_TOPIC = 0.75;

/** 키워드와 같은 사업·주제로 보이는 이미 쓴 글 제목. 없으면 null. */
export function matchPosted(keyword: string, titles: string[]): { title: string; score: number } | null {
  let best: { title: string; score: number } | null = null;
  for (const title of titles) {
    const s = coverage(keyword, title);
    if (s >= SAME_TOPIC && (!best || s > best.score)) best = { title, score: s };
  }
  return best;
}

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

/** RSS 글자에서 글 제목만 꺼냅니다. */
export function titlesFromRss(xml: string): string[] {
  const out: string[] = [];
  for (const item of xml.match(/<item[\s>][\s\S]*?<\/item>/g) ?? []) {
    const m = item.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    const t = m ? decode(m[1]) : '';
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** 네이버 블로그 공개 RSS에서 글 제목을 읽습니다. RSS는 최근 글만 줄 수 있어요. */
export async function readBlogTitles(blogId: string): Promise<{ titles: string[]; error: string }> {
  const id = blogIdOf(blogId);
  if (!id) return { titles: [], error: '블로그 주소를 읽지 못했어요. blog.naver.com/아이디 형태로 넣어 주세요.' };
  try {
    const res = await fetch(`https://rss.blog.naver.com/${id}.xml`, {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
      cache: 'no-store',
    });
    if (!res.ok) return { titles: [], error: `네이버가 글 목록을 주지 않았어요 (응답 코드 ${res.status}).` };
    const xml = (await res.text()).slice(0, 3_000_000);
    if (!/<rss|<channel/i.test(xml)) return { titles: [], error: '글 목록 형식이 아니에요. 블로그 주소를 확인해 주세요.' };
    const titles = titlesFromRss(xml);
    if (titles.length === 0) {
      return {
        titles: [],
        error: '글 목록이 비어 있어요. 아직 글이 없거나, 블로그 관리의 RSS 공개 설정이 꺼져 있을 수 있어요.',
      };
    }
    return { titles, error: '' };
  } catch (e) {
    const timeout = e instanceof Error && /timeout|abort/i.test(e.name + e.message);
    return { titles: [], error: timeout ? '네이버가 10초 안에 글 목록을 주지 않았어요.' : '글 목록을 읽다가 연결이 끊겼어요.' };
  }
}
