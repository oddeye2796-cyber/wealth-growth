import { timingSafeEqual } from 'crypto';
import { generateJson } from '@/lib/draftModel';
import { pickLook, buildThumbPrompt, type ThumbLook } from '@/lib/thumbnail';
import { gatherEvidence, evidenceBlock, verifyBody, keepIfNumbersSupported, sourceFooter, type Evidence } from '@/lib/evidence';
import { naverReady, naverLastError, searchNews, blogCount, trends, type NewsItem, type Trend } from '@/lib/naver';
import { readBlogTitles, matchPosted, blogIdOf } from '@/lib/posted';

// AI 응답(웹 검색 포함)을 기다리는 최대 시간 (초)
export const maxDuration = 300;

// 글에 들어가면 안 되는 표현. 걸리면 화면에 경고로 보여 줍니다.
const BANNED: [RegExp, string][] = [
  [/\d+\s*만\s*PV/g, '방문자 수 자랑'],
  [/\d+\s*년\s*(이상\s*)?(경력|경험)/g, '경력 주장'],
  [/(제가|저는|필자는).{0,20}(운영|투자|벌었|수익)/g, '1인칭 실적·경험담'],
  [/월\s*[\d,]+\s*만\s*원.{0,10}(수익|벌|만들)/g, '월 수익 약속'],
  [/연\s*[\d.]+\s*%\s*(수익|복리|달성)/g, '수익률 약속'],
  [/(무조건|100%|1%만\s*아는|모르면\s*손해)/g, '과장 표현'],
  [/(결론적으로|다양한\s*측면에서|요약하자면)/g, '상투적 표현'],
  [/전문가/g, '전문가 자칭 여부 확인'],
];

const COMMON_RULES = `- 절대 과장하거나 지어낸 경력("월간 100만 PV", "전문가", 수익 약속 등)을 쓰지 않는다
- 개별 종목·수익률 추천, 재테크 일반 주제 금지
- 회사 내부 자료·고객사 사례 언급 금지`;

function todayKst(): string {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function passwordOk(input: unknown): boolean {
  const expected = process.env.DRAFT_PASSWORD;
  if (!expected || typeof input !== 'string') return false;
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseJsonLoose(text: string): Record<string, unknown> | null {
  let t = text.trim().replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  t = t.slice(start, end + 1);
  try {
    const obj = JSON.parse(t);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

const strList = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, max) : [];

// ───────── 모드 A: 키워드 추천 ─────────

function postedBlock(posted: string[]): string {
  if (!posted.length) return '';
  return `- 아래는 형이 블로그에 이미 올린 글 제목이다. 같은 사업·제도·주제는 표현이 달라도 제외한다. 같은 분야라도 다른 사업·제도는 추천해도 된다:
${posted.slice(0, 120).map((t) => `  - ${t}`).join('\n')}`;
}

function buildKeywordPrompt(topic: string, exclude: string[], posted: string[] = []): string {
  return `# 역할
너는 네이버 블로그(일상/생활, IT/컴퓨터 분야)의 공개 정부 지원사업 공고·생활 제도 해설 글을 기획하는 편집 보조자다.
${COMMON_RULES}

# 할 일 (모드 A: 키워드 추천)
오늘 날짜: ${todayKst()}
${topic ? `형이 원하는 주제 방향: ${topic}\n` : ''}오늘 날짜 기준으로 월 검색량이 수백~수천 수준일 만한 세부 키워드 8가지를 추천한다.
- 비율: 일상/생활(생활 제도·일반 정부 지원사업 공개 공고) 5개, IT/컴퓨터(스마트공장·AI 바우처·업무 자동화 등) 3개
- 제외: 재테크 일반, 개별 종목/수익률 추천, 과장형 이슈 키워드
- 아래 이미 다룬 키워드와 같거나 비슷한 주제는 제외:
${exclude.length ? exclude.map((k) => `  - ${k}`).join('\n') : '  - (없음)'}
${postedBlock(posted)}
- 웹 검색을 쓸 수 있으면 지금 실제로 공고 중이거나 곧 공고될 사업·제도를 우선한다. 날짜·금액을 지어내지 않는다.

각 키워드마다:
1. 제목 후보 5개 (키워드를 제목 앞에, 30자 안팎, "무조건"/"1%만 아는"/"모르면 손해"/수익 금액 약속 금지)
2. 사실 확인에 쓸 공식 기관·공고문 확인처 (기관명과 어디서 보는지)

# 출력
설명 없이 아래 JSON 하나로만 답한다.
{"keywords": [{"keyword": "...", "category": "일상/생활" 또는 "IT/컴퓨터", "titles": ["...", 5개], "checkSources": ["..."]}]}`;
}

type KeywordIdea = {
  keyword: string;
  category: string;
  titles: string[];
  checkSources: string[];
  newsRefs?: number[];
  blogCount?: number | null;
  trend?: Trend;
  news?: { title: string; link: string; date: string }[];
};

const LIFE_QUERIES = ['정부 지원사업 신청 접수', '지원금 신청 방법', '제도 개편 시행'];
const IT_QUERIES = ['스마트공장 지원사업 공고', 'AI 바우처 공고', '중소기업 업무 자동화 지원'];

function buildNaverKeywordPrompt(news: NewsItem[], topic: string, exclude: string[], posted: string[] = [], want = { life: 7, it: 4 }): string {
  const list = news.map((n, i) => `[${i}] ${n.date} ${n.title} — ${n.summary}`).join('\n');
  return `# 역할
너는 네이버 블로그(일상/생활, IT/컴퓨터 분야)의 공개 정부 지원사업 공고·생활 제도 해설 글을 기획하는 편집 보조자다.
${COMMON_RULES}

# 자료: 네이버 뉴스 최신 기사 (번호 매김)
${list}

# 할 일
오늘 날짜: ${todayKst()}
${topic ? `형이 원하는 주제 방향: ${topic}\n` : ''}위 기사에 실제로 나온 사업·제도만 바탕으로, 사람들이 네이버에서 검색할 만한 세부 키워드 후보 ${want.life + want.it}개를 뽑는다.
- 일상/생활(생활 제도·일반 정부 지원사업 공개 공고) ${want.life}개, IT/컴퓨터(스마트공장·AI 바우처·업무 자동화 등) ${want.it}개
- 키워드는 2~4단어 검색어 형태 (예: "청년 월세 지원 신청 방법")
- 제외: 재테크 일반, 개별 종목/수익률, 과장형 이슈, 기사에 근거가 없는 주제
- 아래 이미 다룬 키워드와 같거나 비슷한 주제는 제외:
${exclude.length ? exclude.map((k) => `  - ${k}`).join('\n') : '  - (없음)'}
${postedBlock(posted)}
- 날짜·금액을 지어내지 않는다

각 후보마다:
1. titles: 제목 후보 5개 (키워드를 앞에, 30자 안팎, "무조건"/"1%만 아는"/"모르면 손해"/수익 금액 약속 금지)
2. checkSources: 사실 확인에 쓸 공식 기관·공고문 확인처
3. newsRefs: 근거 기사 번호 (위 [숫자])

# 출력
설명 없이 아래 JSON 하나로만 답한다.
{"keywords": [{"keyword": "...", "category": "일상/생활" 또는 "IT/컴퓨터", "titles": [...], "checkSources": [...], "newsRefs": [0, 3]}]}`;
}

const TREND_WEIGHT: Record<Trend, number> = { up: 1.5, flat: 1, unknown: 0.9, down: 0.6 };

// 경쟁(블로그 글 수)이 적고 검색 추세가 오를수록 점수가 높습니다.
function score(i: KeywordIdea): number {
  const count = typeof i.blogCount === 'number' ? i.blogCount : 100000;
  return TREND_WEIGHT[i.trend ?? 'unknown'] / Math.log10(count + 10);
}

type Excluded = { keyword: string; title: string; by: 'code' | 'gemini' };

// Gemini에게 후보마다 "이미 쓴 글과 같은 사업·제도인지"를 묻습니다. 실패하면 null (글자 비교만 씁니다).
async function judgeSamePosts(keywords: string[], posted: string[]): Promise<Map<number, string> | null> {
  if (!keywords.length || !posted.length) return new Map();
  const prompt = `# 할 일
아래 "후보 키워드"마다, "이미 올린 글" 중 같은 사업·제도·주제를 다룬 글이 있는지 판단한다.
- 같다: 같은 사업·제도를 다룸 (표현·순서·연도·"신청 방법"/"사용처" 같은 세부 각도가 달라도 같은 사업이면 같다)
- 다르다: 같은 분야라도 다른 사업·제도 (예: "청년 월세 지원"과 "청년 전세대출 이자 지원"은 다르다)
- 애매하면 다르다로 본다

# 이미 올린 글
${posted.slice(0, 150).map((t, i) => `(${i}) ${t}`).join('\n')}

# 후보 키워드
${keywords.map((k, i) => `[${i}] ${k}`).join('\n')}

# 출력
설명 없이 JSON 하나로만 답한다. 같은 글이 있는 후보만 넣는다.
{"same": [{"candidate": 0, "post": 3}]}`;
  const r = await generateJson(prompt, { search: false, deadline: Date.now() + 40000 });
  if ('error' in r) return null;
  const obj = parseJsonLoose(r.text);
  if (!obj || !Array.isArray(obj.same)) return null;
  const out = new Map<number, string>();
  for (const x of obj.same as Record<string, unknown>[]) {
    const c = Number(x?.candidate);
    const p = Number(x?.post);
    if (Number.isInteger(c) && c >= 0 && c < keywords.length && Number.isInteger(p) && p >= 0 && p < posted.length) {
      out.set(c, posted[p]);
    }
  }
  return out;
}

/** 이미 쓴 글과 겹치는 후보를 뺍니다. 글자 비교로 먼저 빼고, 남은 것은 Gemini에게 한 번 더 묻습니다. */
async function dropPosted(cands: KeywordIdea[], posted: string[]): Promise<{ kept: KeywordIdea[]; excluded: Excluded[]; judged: boolean }> {
  if (!posted.length) return { kept: cands, excluded: [], judged: false };
  const excluded: Excluded[] = [];
  const rest: KeywordIdea[] = [];
  for (const c of cands) {
    const m = matchPosted(c.keyword, posted);
    if (m) excluded.push({ keyword: c.keyword, title: m.title, by: 'code' });
    else rest.push(c);
  }
  const same = await judgeSamePosts(rest.map((c) => c.keyword), posted);
  const kept = rest.filter((c, i) => {
    const t = same?.get(i);
    if (t) excluded.push({ keyword: c.keyword, title: t, by: 'gemini' });
    return !t;
  });
  return { kept, excluded, judged: same !== null };
}

const isIt = (c: KeywordIdea) => c.category.includes('IT');
const WANT = { life: 5, it: 3 };

async function recommendWithNaver(topic: string, exclude: string[], posted: string[]) {
  const queries = [...(topic ? [topic] : []), ...LIFE_QUERIES, ...IT_QUERIES];
  const batches = await Promise.all(queries.map((q) => searchNews(q, 8)));
  const seen = new Set<string>();
  const news: NewsItem[] = [];
  for (const n of batches.flat()) {
    if (!n.title || seen.has(n.title)) continue;
    seen.add(n.title);
    news.push(n);
  }
  if (news.length === 0) return null;
  const newsList = news.slice(0, 50);

  // 이미 쓴 글이 있으면 빠질 몫까지 생각해 후보를 넉넉히 받습니다.
  const first = posted.length ? { life: 10, it: 6 } : { life: 7, it: 4 };
  const result = await generateJson(buildNaverKeywordPrompt(newsList, topic, exclude, posted, first), { search: false });
  if ('error' in result) return { error: result.error, status: result.status };
  const candidates = parseKeywords(result.text, 20);
  if (candidates.length === 0) return { error: '추천을 읽지 못했어요. 한 번 더 눌러 주세요.', status: 502 };

  let { kept, excluded, judged } = await dropPosted(candidates, posted);

  // 빠져서 모자라면 한 번 더 받아 채웁니다.
  const lifeShort = WANT.life - kept.filter((c) => !isIt(c)).length;
  const itShort = WANT.it - kept.filter(isIt).length;
  let refilled = false;
  if (lifeShort > 0 || itShort > 0) {
    const more = await generateJson(
      buildNaverKeywordPrompt(
        newsList,
        topic,
        [...exclude, ...candidates.map((c) => c.keyword)],
        posted,
        { life: Math.max(lifeShort, 0) + 3, it: Math.max(itShort, 0) + 2 },
      ),
      { search: false },
    );
    if (!('error' in more)) {
      const known = new Set(candidates.map((c) => c.keyword));
      const extra = parseKeywords(more.text, 20).filter((c) => !known.has(c.keyword));
      const r2 = await dropPosted(extra, posted);
      kept = [...kept, ...r2.kept];
      excluded = [...excluded, ...r2.excluded];
      judged = judged && (r2.judged || extra.length === 0);
      refilled = true;
    }
  }

  const counts = await Promise.all(kept.map((c) => blogCount(c.keyword)));
  const trendMap = await trends(kept.map((c) => c.keyword));
  kept.forEach((c, idx) => {
    c.blogCount = counts[idx];
    c.trend = trendMap[c.keyword] ?? 'unknown';
    c.news = (c.newsRefs ?? [])
      .filter((n) => Number.isInteger(n) && n >= 0 && n < newsList.length)
      .slice(0, 3)
      .map((n) => ({ title: newsList[n].title, link: newsList[n].link, date: newsList[n].date }));
  });

  const life = kept.filter((c) => !isIt(c)).sort((a, b) => score(b) - score(a)).slice(0, WANT.life);
  const it = kept.filter(isIt).sort((a, b) => score(b) - score(a)).slice(0, WANT.it);
  return { keywords: [...life, ...it], excluded, judged, refilled };
}

function parseKeywords(text: string, max = 3): KeywordIdea[] {
  const obj = parseJsonLoose(text);
  if (!obj || !Array.isArray(obj.keywords)) return [];
  return (obj.keywords as Record<string, unknown>[])
    .map((k) => ({
      keyword: typeof k?.keyword === 'string' ? k.keyword.trim() : '',
      category: typeof k?.category === 'string' ? k.category.trim() : '',
      titles: strList(k?.titles, 5),
      checkSources: strList(k?.checkSources, 5),
      newsRefs: Array.isArray(k?.newsRefs) ? (k.newsRefs as unknown[]).map(Number) : [],
    }))
    .filter((k) => k.keyword)
    .slice(0, max);
}

// ───────── 모드 B: 초안 ─────────

function buildDraftPrompt(keyword: string, title: string, ev: Evidence[], officialName: string, look: ThumbLook): string {
  const sources = ev.length
    ? `# 근거 자료 (이 목록 밖의 사실은 쓰지 않는다)\n${evidenceBlock(ev)}`
    : '# 근거 자료\n없음. 사실(대상·조건·기간·금액·기관명 등)은 하나도 쓰지 않는다.';

  return `# 역할
너는 네이버 블로그(일상/생활, IT/컴퓨터 분야)의 공개 정부 지원사업 공고·생활 제도 해설 글을 작성하는 편집 보조자다.
${COMMON_RULES}

# 가장 중요한 규칙: 지어내지 않는다
- 사실은 아래 "근거 자료"에 적힌 것만 쓴다. 네가 원래 알던 지식으로 제도 이름·대상·조건·기간·금액·비율·기관명·공고 번호를 채우지 않는다.
- 사실이 들어간 문장·목록 항목은 끝에 근거 번호를 붙인다. 예: "신청은 1월 2일부터예요[3]." 근거가 둘이면 [3][5]처럼 따로 붙인다.
- 표는 각 행의 마지막 칸 끝에 근거 번호를 붙인다. 예: | 지원 금액 | 25만원[1] |
- 날짜는 근거 자료에 적힌 대로 월과 일을 함께 쓴다. 자료에 월이 없으면 그 날짜는 쓰지 않는다.
- 근거 자료에 없거나 자료끼리 다른 내용은 아예 쓰지 않는다. 짐작해서 채우지 않고, [확인 필요] 같은 빈칸 표시도 쓰지 않는다.
- 따옴표 인용은 근거 자료에 글자 그대로 있을 때만 쓴다.
- 근거 번호는 그 숫자·날짜·내용이 실제로 적힌 자료의 번호를 단다. 금액·날짜는 자료에 적힌 표기 그대로 옮기는 게 가장 안전하다.
- 분량을 채우려고 지어내지는 않지만, 자료에 있는 내용은 최대한 많이 살려서 충실하게 쓴다.
- 자료에 있는 내용은 빠뜨리지 않고 쓴다: 대상·자격, 금액·한도, 기간·마감, 신청 방법, 제출 서류, 사용처, 문의처, 달라진 점 중 근거 자료에 있는 것은 모두 다룬다. 여러 자료에 흩어진 내용을 모아서 쓴다.
- 자료마다 "언급 연도"가 다르면 가장 최근 연도 자료를 기준으로 쓴다. 예전 연도 자료의 금액·기간을 올해 내용처럼 쓰지 않는다. 예전 내용과 비교할 때는 연도를 밝힌다.
- 근거 번호가 없는 문장은 안내·권유("공고문에서 꼭 확인해 보세요")만 쓴다.

# 입력
핵심 키워드: ${keyword}${officialName ? `\n검색 결과에서 찾은 정식 이름(자료로 확인될 때만 그대로 쓴다): ${officialName}` : ''}
${title ? `선택된 제목: ${title}` : '선택된 제목: 없음 (제목 후보 5개를 만들고 첫 번째 제목으로 본문을 쓴다)'}
오늘 날짜: ${todayKst()}

${sources}

# 할 일 (모드 B)
되묻지 말고 아래를 한 번에 만든다.

1. titles: ${title ? '선택된 제목을 첫 번째로 두고, 대안 4개를 더해 5개' : '제목 후보 5개'}
- 핵심 키워드를 제목 앞부분에, 30자 안팎, 근거 자료로 실제 답할 수 있는 내용만 약속

2. body: 복붙용 본문 초안 (네이버 모바일 최적화, 자료가 충분하면 2,000자 안팎)
- #, * 같은 마크다운 기호는 쓰지 않는다. 단, 표는 마크다운 표(| |)로 쓴다
- 구성 (자료에 있는 것만, 순서대로):
  ① 첫 문단: 검색한 사람의 질문에 바로 답하는 2~3문장
  ② ■ 한눈에 보는 핵심 정리: 반드시 표로. 행은 대상·자격 / 지원 금액·한도 / 신청 기간 / 신청 방법 / 문의처 중 자료에 있는 것 (행마다 근거 번호)
  ③ ■ 신청 절차: 순서대로 "- 1단계: …" 형식
  ④ ■ 제출 서류
  ⑤ ■ 사용처·사용 못 하는 곳 (지원금·바우처일 때)
  ⑥ ■ 자주 묻는 질문: "- Q. …" 다음 줄에 "- A. …" 형식으로 2~4개, 답은 자료로만
  ⑦ 마무리 1~2문장 (공고문 원문 확인 권유)
- 자료에 없는 항목은 소제목째 빼고, 지원사업이 아닌 주제는 같은 방식으로 그 주제에 맞게 소제목을 고른다
- 어조: 친근하고 읽기 쉬운 구어체(~해요, ~거든요, ~해보세요)
- 첫 문단에서 검색한 사람의 질문에 근거 자료로 답한다
- 소제목은 "■ " 기호, 항목 나열은 "- 항목: 내용" 형식
- 한 문장은 짧게, 2~3문장마다 빈 줄
- 글쓴이나 네가 직접 겪은 일처럼 쓰지 않는다 ("제가 신청해 보니", "저도" 등 금지). 경험담 자리 표시도 넣지 않는다
- "결론적으로", "다양한 측면에서" 같은 상투적 표현 금지
- 출처 줄은 쓰지 않는다 (근거 번호로 사이트가 자동으로 붙인다)

3. hashtags: 해시태그 10개 (# 붙여서)

4. thumbnailScene: 썸네일에 그릴 장면을 영어로 20~40단어 (장면만 쓴다)
- 이 글만의 핵심 소재가 보이는 구체적인 사물·상황 2~3개를 쓴다. 키워드를 그대로 옮기지 말고, 본문에 나온 대상·사용처·신청 방법 등을 보여 주는 물건이나 장면으로 바꾼다 (예: 장바구니에 담긴 채소와 우유, 주민센터 창구, 스마트폰 신청 화면을 든 손)
- 이번 글의 구도: ${look.composition}. 강조색: ${look.palette}
- 화풍·배경색·화면 비율·글자 금지 같은 규격은 쓰지 않는다 (사이트가 형이 정한 규격을 붙인다)
- 실제 기관 로고·캐릭터·인물 얼굴은 넣지 않는다

5. review: 자동 검수 결과
- mismatches: 근거 자료끼리 내용이 다르거나, 자료가 부족해 본문에서 뺀 내용 (없으면 빈 배열)
- exaggerations: 과장이나 약속으로 읽힐 문장 (없으면 빈 배열)

# 출력
설명 없이 아래 JSON 하나로만 답한다.
{"titles": [...], "body": "...", "hashtags": [...], "thumbnailScene": "...", "review": {"mismatches": [...], "exaggerations": [...]}}`;
}

type Draft = {
  titles: string[];
  body: string;
  hashtags: string[];
  thumbnailPrompt: string;
  review: { mismatches: string[]; exaggerations: string[] };
};

function parseDraft(text: string): Draft | null {
  const obj = parseJsonLoose(text);
  if (!obj) return null;
  const body = typeof obj.body === 'string' ? obj.body.trim() : '';
  if (!body) return null;
  const review = (obj.review ?? {}) as Record<string, unknown>;
  return {
    titles: strList(obj.titles, 5),
    body,
    hashtags: strList(obj.hashtags, 10).map((h) => (h.startsWith('#') ? h : `#${h}`)),
    thumbnailPrompt:
      typeof obj.thumbnailScene === 'string'
        ? obj.thumbnailScene.trim()
        : typeof obj.thumbnailPrompt === 'string'
          ? obj.thumbnailPrompt.trim()
          : '',
    review: { mismatches: strList(review.mismatches, 20), exaggerations: strList(review.exaggerations, 20) },
  };
}

function findBanned(text: string): string[] {
  const hits: string[] = [];
  for (const [re, label] of BANNED) {
    for (const m of text.matchAll(re)) hits.push(`${label}: "${m[0]}"`);
  }
  return hits;
}

// ───────── 요청 처리 ─────────

export async function POST(request: Request) {
  // 처리 중 오류가 나도 화면에 이유가 보이게, 전체를 감싸서 JSON으로 돌려줍니다.
  const ctx = { stage: '요청 읽기' };
  try {
    return await handle(request, ctx);
  } catch (e) {
    const why = e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200);
    return Response.json({ error: `사이트 처리 중 오류가 났어요 (단계: ${ctx.stage}). 이유: ${why}` }, { status: 500 });
  }
}

async function handle(request: Request, ctx: { stage: string }): Promise<Response> {
  const startedAt = Date.now();
  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: '요청 형식이 잘못됐어요.' }, { status: 400 });
  }

  if (!process.env.DRAFT_PASSWORD) {
    return Response.json(
      { error: '사이트 비밀번호가 아직 설정되지 않았어요. Vercel 환경변수 DRAFT_PASSWORD를 넣고 다시 배포(Redeploy)해 주세요.' },
      { status: 500 },
    );
  }
  if (!passwordOk(input.password)) {
    return Response.json({ error: '비밀번호가 맞지 않아요.' }, { status: 401 });
  }
  if (input.checkOnly) {
    return Response.json({ ok: true });
  }

  if (input.mode === 'posts') {
    ctx.stage = '블로그 글 목록 읽기';
    const id = blogIdOf(typeof input.blogId === 'string' ? input.blogId : '');
    const r = id ? await readBlogTitles(id) : { titles: [], error: '블로그 주소가 없어요.' };
    return Response.json({ blogId: id, titles: r.titles, error: r.error });
  }

  if (input.mode === 'keywords') {
    ctx.stage = '키워드 추천';
    const topic = typeof input.topic === 'string' ? input.topic.trim().slice(0, 100) : '';
    const exclude = strList(input.exclude, 80).map((k) => k.slice(0, 60));

    // 이미 올린 글: 블로그 RSS에서 읽은 것 + 화면에 저장해 둔 것(예전에 읽은 것, 형이 붙여 넣은 것)
    ctx.stage = '블로그 글 목록 읽기';
    const blogId = blogIdOf(typeof input.blogId === 'string' ? input.blogId : '');
    const blog = blogId ? await readBlogTitles(blogId) : { titles: [] as string[], error: '' };
    const saved = strList(input.postedTitles, 500).map((t) => t.slice(0, 120));
    const posted = Array.from(new Set([...blog.titles, ...saved]));
    const blogInfo = { blogId, read: blog.titles, error: blog.error, total: posted.length };

    ctx.stage = '키워드 추천';
    if (naverReady()) {
      const r = await recommendWithNaver(topic, exclude, posted);
      if (r && 'error' in r) {
        return Response.json({ error: r.error, blog: blogInfo }, { status: r.status });
      }
      if (r && r.keywords.length > 0) {
        return Response.json({
          keywords: r.keywords,
          basis: 'naver',
          searched: true,
          sources: [],
          blog: blogInfo,
          excluded: r.excluded,
          judged: r.judged,
        });
      }
      // 뉴스를 못 가져왔거나 다 빠졌으면 아래 Gemini 방식으로 넘어갑니다.
    }

    const result = await generateJson(buildKeywordPrompt(topic, exclude, posted), { search: true });
    if ('error' in result) {
      return Response.json({ error: result.error, blog: blogInfo }, { status: result.status });
    }
    const parsed = parseKeywords(result.text, 8);
    const dropped = await dropPosted(parsed, posted);
    const keywords = dropped.kept;
    if (keywords.length === 0) {
      return Response.json(
        {
          error: parsed.length ? '추천이 모두 이미 쓴 글과 겹쳐서 빠졌어요. 한 번 더 눌러 주세요.' : '추천을 읽지 못했어요. 한 번 더 눌러 주세요.',
          blog: blogInfo,
          excluded: dropped.excluded,
        },
        { status: 502 },
      );
    }
    return Response.json({
      keywords,
      basis: naverReady() ? 'gemini-fallback' : 'gemini-no-naver-key',
      naverError: naverReady() ? naverLastError() : '',
      searched: result.searched,
      sources: result.sources,
      blog: blogInfo,
      excluded: dropped.excluded,
      judged: dropped.judged,
    });
  }

  const keyword = typeof input.keyword === 'string' ? input.keyword.trim().slice(0, 100) : '';
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 100) : '';
  const reference = typeof input.reference === 'string' ? input.reference.trim().slice(0, 20000) : '';
  if (!keyword) {
    return Response.json({ error: '키워드를 입력해 주세요.' }, { status: 400 });
  }

  // 근거 자료: 형이 붙인 자료 + 네이버 웹문서(공공기관 우선)·뉴스. 이 밖의 사실은 쓰지 않게 합니다.
  ctx.stage = '근거 자료 모으기';
  const gathered = await gatherEvidence(keyword, title, reference);
  const evidence = gathered.evidence;
  ctx.stage = 'Gemini로 초안 쓰기';
  // 시작부터 170초가 지나면 모델 호출을 멈추고 이유를 돌려줍니다 (서버 한도 300초 안).
  // 썸네일 화풍·구도는 화면이 보내는 순번으로 돌려 써서 글마다 달라지게 합니다.
  const look = pickLook(typeof input.variant === 'number' ? input.variant : NaN);
  const prompt = buildDraftPrompt(keyword, title, evidence, gathered.officialName, look);
  const result = await generateJson(prompt, { search: false, deadline: startedAt + 170000 });
  if ('error' in result) {
    return Response.json({ error: `초안 쓰기 단계에서 멈췄어요. ${result.error}` }, { status: result.status });
  }
  ctx.stage = '초안 읽기·근거 대조';
  let draft = parseDraft(result.text);
  if (!draft) {
    return Response.json({ error: '초안을 읽지 못했어요. 한 번 더 눌러 주세요.' }, { status: 502 });
  }

  // 본문을 근거 자료와 대조해, 확인 안 되는 문장·항목·표 행은 통째로 뺍니다.
  let checked = verifyBody(draft.body, evidence);
  let rewritten = false;

  // 대조 뒤 너무 짧거나 핵심 표가 없으면, 빠진 이유를 알려 주고 같은 자료로 한 번 더 쓰게 합니다.
  // (Gemini 호출은 최대 2번, 남은 시간이 70초 넘을 때만)
  if ((checked.supported < 10 || checked.tableRows === 0) && startedAt + 170000 - Date.now() > 70000) {
    ctx.stage = '빠진 내용 보완해 다시 쓰기';
    const feedback = [
      '# 첫 초안 검사 결과 (이걸 보고 본문을 다시 쓴다)',
      `- 근거 자료로 확인된 문장·행: ${checked.supported}개, 핵심 정리 표의 남은 행: ${checked.tableRows}개`,
      checked.removed.length ? `- 아래는 근거 자료에서 확인되지 않아 빠진 문장이다. 번호를 잘못 달았으면 내용이 실제로 적힌 자료 번호로 고치고, 자료에 없는 내용이면 쓰지 않는다:\n${checked.removed.slice(0, 25).map((r) => `  · ${r}`).join('\n')}` : '',
      gathered.gaps.length ? `- 자료에서 못 찾은 항목(쓰지 않는다): ${gathered.gaps.join(', ')}` : '',
      '- 근거 자료를 다시 꼼꼼히 읽고, 자료에 있는 대상·금액·기간·방법·서류·사용처·문의처를 빠짐없이 쓴다. 핵심 정리 표는 반드시 넣는다.',
    ]
      .filter(Boolean)
      .join('\n');
    const second = await generateJson(`${prompt}\n\n${feedback}`, { search: false, deadline: startedAt + 170000 });
    const draft2 = 'error' in second ? null : parseDraft(second.text);
    if (draft2) {
      const checked2 = verifyBody(draft2.body, evidence);
      const score = (c: typeof checked) => c.supported + c.tableRows * 2;
      if (score(checked2) > score(checked)) {
        draft = draft2;
        checked = checked2;
        rewritten = true;
      }
    }
    ctx.stage = '초안 읽기·근거 대조';
  }
  const titles = keepIfNumbersSupported(draft.titles, evidence);
  const tags = keepIfNumbersSupported(draft.hashtags, evidence);

  // 근거로 확인된 내용이 너무 적으면 초안을 내지 않고 부족한 자료를 알려 줍니다.
  if (checked.supported < 3) {
    return Response.json(
      {
        error: `근거 자료로 확인되는 내용이 ${checked.supported}개뿐이라 초안을 만들지 않았어요. 가져온 자료 ${evidence.length}개로는 대상·기간·금액 같은 핵심이 확인되지 않아요. 공고문 원문(정부·기관 누리집 공고 본문)을 참고 자료 칸에 붙여 넣고 다시 만들어 주세요.`,
        removed: checked.removed,
        gaps: gathered.gaps,
      },
      { status: 422 },
    );
  }

  const footer = sourceFooter(evidence, checked.usedSources, todayKst());
  const body = footer ? `${checked.body}\n\n${footer}` : checked.body;

  return Response.json({
    ...draft,
    // 장면이 비었거나 규격 문구만 베껴 왔으면 그대로 내보내지 않습니다.
    thumbnailPrompt: buildThumbPrompt(draft.thumbnailPrompt, look) ?? '',
    thumbnailNote: buildThumbPrompt(draft.thumbnailPrompt, look)
      ? ''
      : 'Gemini가 이 글의 장면을 쓰지 않아서 썸네일 프롬프트를 만들지 못했어요. 초안을 한 번 더 만들어 주세요.',
    titles: titles.kept,
    hashtags: tags.kept,
    body,
    review: {
      ...draft.review,
      removed: [
        ...checked.removed,
        ...titles.removed.map((t) => `제목 "${t}" (근거 자료에 없는 숫자)`),
        ...tags.removed.map((t) => `해시태그 ${t} (근거 자료에 없는 숫자)`),
      ],
      gaps: gathered.gaps,
      rewritten,
    },
    sources: evidence.map((e) => ({ n: e.n, kind: e.kind, title: e.title, url: e.link, date: e.date, used: checked.usedSources.includes(e.n) })),
    evidenceCount: evidence.length,
    warnings: findBanned(titles.kept.join('\n') + '\n' + checked.body),
  });
}
