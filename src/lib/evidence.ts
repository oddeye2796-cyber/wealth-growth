// 초안에 쓸 근거 자료를 모으고, 초안의 숫자·날짜·금액이 근거에 실제로 있는지 확인합니다.
import { naverReady, searchNewsSorted, searchWeb } from '@/lib/naver';

export type Evidence = {
  n: number; // 본문에 [n]으로 붙는 번호
  kind: '형이 붙인 자료' | '공공기관 웹문서' | '웹문서' | '뉴스';
  title: string;
  link: string; // 형이 붙인 자료는 ''
  date: string;
  text: string;
  full?: boolean; // 페이지 본문까지 가져왔으면 true
};

const OFFICIAL = /\.(go\.kr|or\.kr|re\.kr)(\/|$)|^https?:\/\/(www\.)?(gov\.kr|bizinfo\.go\.kr|k-startup\.go\.kr)/i;

/** 검색 결과 페이지의 본문 글자를 가져옵니다. 6초 안에 못 받거나 글이 거의 없으면 빈 문자열. */
async function fetchPageText(link: string, keyword: string): Promise<string> {
  if (!/^https?:\/\//i.test(link)) return '';
  try {
    const res = await fetch(link, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; draft-tool)', Accept: 'text/html,text/plain' },
      redirect: 'follow',
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return '';
    const type = res.headers.get('content-type') || '';
    if (!/text\/html|text\/plain|xhtml/i.test(type)) return '';
    const buf = new Uint8Array(await res.arrayBuffer()).slice(0, 1_500_000);
    let charset = (type.match(/charset=([\w-]+)/i)?.[1] || '').toLowerCase();
    if (!charset) {
      const head = new TextDecoder('latin1').decode(buf.slice(0, 4000));
      charset = (head.match(/charset=["']?([\w-]+)/i)?.[1] || 'utf-8').toLowerCase();
    }
    let html: string;
    try {
      html = new TextDecoder(charset).decode(buf);
    } catch {
      html = new TextDecoder('utf-8').decode(buf);
    }
    const text = html
      .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .trim();
    if (text.length < 200) return '';
    // 키워드가 처음 나오는 곳 근처부터 3,000자를 씁니다.
    const word = keyword.split(/\s+/).find((w) => w.length >= 2 && text.includes(w));
    const at = word ? Math.max(0, text.indexOf(word) - 500) : 0;
    return text.slice(at, at + 3000);
  } catch {
    return '';
  }
}

// 지원사업·제도 글에서 독자가 궁금해하는 항목. 항목마다 따로 찾고, 근거가 있는지 확인합니다.
type Aspect = { name: string; query: string; found: RegExp };
const PROGRAM_ASPECTS: Aspect[] = [
  { name: '지원 대상·자격', query: '지원 대상 자격', found: /지원\s*대상|신청\s*자격|대상자|자격\s*요건|소득\s*기준/ },
  { name: '지원 금액·한도', query: '지원 금액', found: /\d[\d,.]*\s*(만\s*원|원)|지원\s*금액|한도/ },
  { name: '신청 기간·마감', query: '신청 기간', found: /신청\s*기간|접수\s*기간|마감|\d{1,2}\s*월\s*\d{1,2}\s*일\s*(부터|까지)|\d{1,2}\.\d{1,2}\.?\s*\(?[월화수목금토일]?\)?\s*~/ },
  { name: '신청 방법', query: '신청 방법', found: /신청\s*방법|온라인\s*신청|방문\s*신청|주민센터|행정복지센터|누리집|홈페이지|앱에서|접수\s*방법/ },
  { name: '제출 서류', query: '제출 서류', found: /제출\s*서류|구비\s*서류|증빙\s*서류|신청서|증명서/ },
  { name: '사용처·사용 방법', query: '사용처', found: /사용처|사용\s*가능|사용\s*방법|가맹점|구매\s*가능|품목/ },
  { name: '문의처', query: '문의', found: /문의|콜센터|상담\s*센터|☎|\d{2,4}-\d{3,4}-\d{4}/ },
  { name: '달라진 점', query: '달라진 점', found: /달라진|변경|확대|개편|새로|올해부터/ },
];
const GENERAL_ASPECTS: Aspect[] = [
  { name: '방법·절차', query: '방법', found: /방법|순서|절차|설정/ },
  { name: '비용·가격', query: '가격', found: /\d[\d,.]*\s*(만\s*원|원)|가격|요금|무료/ },
  { name: '주의할 점', query: '주의사항', found: /주의|유의|조심|안\s*되는/ },
  { name: '차이·비교', query: '차이', found: /차이|비교|장단점|다른\s*점/ },
  { name: '자주 묻는 질문', query: '자주 묻는 질문', found: /자주\s*묻는|FAQ|Q\.|질문/ },
];
const PROGRAM_WORD = /지원|바우처|사업|공고|신청|급여|수당|장려금|보조금|대출|환급|감면|혜택|크레딧|쿠폰|제도/;

/** "농식품 바우처 지원 신청" → "농식품 바우처" 처럼 뒤에 붙은 일반 단어를 떼어 냅니다. */
function coreOf(keyword: string): string {
  const tail = /\s*(신청\s*방법|신청|방법|하는\s*법|지원사업|지원|공고|안내|자격|조건|대상|총정리|정리)$/;
  let k = keyword.trim();
  for (let i = 0; i < 4; i++) {
    const next = k.replace(tail, '').trim();
    if (next === k || next.length < 2) break;
    k = next;
  }
  return k;
}

/** 검색 결과 제목·요약에서 정식 사업명을 찾습니다. 예: "농식품 바우처 지원사업" */
function officialNameOf(core: string, texts: string[]): string {
  const last = core.split(/\s+/).pop() || core;
  const esc = last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`([가-힣A-Za-z0-9·]{1,10}\\s?){0,3}${esc}\\s?[가-힣·]{0,8}\\s?(지원사업|사업|제도)`, 'g');
  const count = new Map<string, number>();
  for (const t of texts) {
    for (const m of t.matchAll(re)) {
      const name = m[0].replace(/\s+/g, ' ').replace(/^(\d{2,4}\s*년도?|올해|내년)\s*/, '').trim();
      if (name.length < core.length || name.length > 30) continue;
      if (!core.split(/\s+/).every((w) => name.includes(w))) continue;
      count.set(name, (count.get(name) ?? 0) + 1);
    }
  }
  const best = [...count.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0];
  return best && best[0] !== core ? best[0] : '';
}

export function yearsOf(text: string): number[] {
  const ys = new Set<number>();
  for (const m of text.matchAll(/(?:^|[^\d])(20\d{2})\s*년/g)) ys.add(Number(m[1]));
  for (const m of text.matchAll(/['’](\d{2})\s*년/g)) ys.add(2000 + Number(m[1]));
  return [...ys];
}

export type Gathered = { evidence: Evidence[]; gaps: string[]; officialName: string; searches: number };

/**
 * 근거 자료를 여러 갈래로 모읍니다.
 * 1) 키워드·공고·뉴스 검색 → 2) 정식 사업명 찾기 → 3) 항목별(대상·금액·기간 등) 검색
 * → 4) 공공기관·뉴스 페이지 본문 가져오기 → 5) 근거가 빈 항목만 한 번 더 찾기
 */
export async function gatherEvidence(keyword: string, title: string, reference: string): Promise<Gathered> {
  const out: Evidence[] = [];
  let n = 1;
  let searches = 0;
  if (reference) {
    out.push({ n: n++, kind: '형이 붙인 자료', title: '형이 붙여 넣은 참고 자료', link: '', date: '', text: reference });
  }
  const isProgram = PROGRAM_WORD.test(keyword + ' ' + title);
  const aspects = isProgram ? PROGRAM_ASPECTS : GENERAL_ASPECTS;
  if (!naverReady()) {
    return { evidence: out, gaps: [], officialName: '', searches };
  }

  const thisYear = Number(new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 4));
  const core = coreOf(keyword);

  // 1) 기본 검색
  searches += 4;
  const [webA, webB, newsSim, newsDate] = await Promise.all([
    searchWeb(keyword, 10),
    searchWeb(isProgram ? `${core} 공고` : `${core} 공식`, 10),
    searchNewsSorted(keyword, 10, 'sim'),
    searchNewsSorted(title && title !== keyword ? title : isProgram ? `${core} 신청` : core, 10, 'date'),
  ]);

  // 2) 정식 사업명
  const officialName = isProgram
    ? officialNameOf(core, [...webA, ...webB, ...newsSim, ...newsDate].map((x) => `${x.title} ${x.summary}`))
    : '';
  const base = officialName || core;

  // 3) 항목별 검색 (웹문서) + 정식 사업명 검색
  const aspectQueries = aspects.map((a) => `${base} ${a.query}`);
  searches += aspectQueries.length + (officialName ? 2 : 0);
  const [aspectWeb, nameWeb, nameNews] = await Promise.all([
    Promise.all(aspectQueries.map((q) => searchWeb(q, 5))),
    officialName ? searchWeb(`${thisYear} ${officialName}`, 10) : Promise.resolve([]),
    officialName ? searchNewsSorted(officialName, 10, 'date') : Promise.resolve([]),
  ]);

  const seen = new Set<string>();
  const webAll = [...nameWeb, ...webA, ...webB, ...aspectWeb.flat()].filter(
    (w) => w.link && !seen.has(w.link) && seen.add(w.link),
  );
  // 1년 넘게 지난 뉴스는 뺍니다 (작년 공고가 올해 내용처럼 쓰이지 않게).
  const cutoff = `${thisYear - 1}-${new Date().toISOString().slice(5, 10)}`;
  const newsAll = [...nameNews, ...newsDate, ...newsSim].filter(
    (x) => x.link && !seen.has(x.link) && seen.add(x.link) && (!x.date || x.date >= cutoff),
  );

  const official = webAll.filter((w) => OFFICIAL.test(w.link));
  const other = webAll.filter((w) => !OFFICIAL.test(w.link));
  for (const w of [...official.slice(0, 10), ...other.slice(0, 4)]) {
    out.push({
      n: n++,
      kind: OFFICIAL.test(w.link) ? '공공기관 웹문서' : '웹문서',
      title: w.title,
      link: w.link,
      date: '',
      text: `${w.title}. ${w.summary}`,
    });
  }
  for (const item of newsAll.slice(0, 12)) {
    out.push({ n: n++, kind: '뉴스', title: item.title, link: item.link, date: item.date, text: `${item.title}. ${item.summary}` });
  }

  // 4) 페이지 본문: 공공기관 문서 최대 6개, 뉴스 최대 5개
  const targets = [
    ...out.filter((e) => e.kind === '공공기관 웹문서').slice(0, 6),
    ...out.filter((e) => e.kind === '뉴스').slice(0, 5),
    ...out.filter((e) => e.kind === '웹문서').slice(0, 1),
  ];
  const bodies = await Promise.all(targets.map((e) => fetchPageText(e.link, core)));
  targets.forEach((e, i) => {
    if (bodies[i]) {
      e.text = `${e.text}\n${bodies[i]}`;
      e.full = true;
    }
  });

  // 5) 근거가 빈 항목만 한 번 더 찾기 (뉴스 + 웹문서, 본문까지)
  const allText = () => out.map((e) => e.text).join('\n');
  const missing = aspects.filter((a) => !a.found.test(allText()));
  if (missing.length) {
    searches += missing.length * 2;
    const extra = await Promise.all(
      missing.map(async (a) => {
        const [w, nw] = await Promise.all([
          searchWeb(`${base} ${a.name.split('·')[0]}`, 5),
          searchNewsSorted(`${base} ${a.query}`, 5, 'sim'),
        ]);
        const picks = [
          ...w.map((x) => ({ ...x, kind: OFFICIAL.test(x.link) ? ('공공기관 웹문서' as const) : ('웹문서' as const), date: '' })),
          ...nw.filter((x) => !x.date || x.date >= cutoff).map((x) => ({ ...x, kind: '뉴스' as const })),
        ].filter((x) => x.link && !seen.has(x.link) && seen.add(x.link));
        return picks.slice(0, 2);
      }),
    );
    const add = extra.flat().slice(0, 8);
    const addBodies = await Promise.all(add.map((x) => fetchPageText(x.link, core)));
    add.forEach((x, i) => {
      out.push({
        n: n++,
        kind: x.kind,
        title: x.title,
        link: x.link,
        date: x.date,
        text: `${x.title}. ${x.summary}${addBodies[i] ? `\n${addBodies[i]}` : ''}`,
        full: !!addBodies[i],
      });
    });
  }
  const gaps = aspects.filter((a) => !a.found.test(allText())).map((a) => a.name);

  return { evidence: out.slice(0, 40), gaps, officialName, searches };
}

export function evidenceBlock(ev: Evidence[]): string {
  return ev
    .map((e) => {
      const ys = yearsOf(e.text).sort();
      return `[${e.n}] (${e.kind}${e.date ? `, ${e.date}` : ''}${ys.length ? `, 언급 연도 ${ys.join('·')}` : ''}) ${e.title}\n${e.text.slice(0, e.kind === '형이 붙인 자료' ? 20000 : e.full ? 3600 : 600)}`;
    })
    .join('\n\n');
}

const norm = (t: string) => t.replace(/[,\s]/g, '');

// 숫자가 들어간 표현: 2026년, 30%, 5개, 6시 등 (금액·날짜는 따로 봅니다)
const NUM_TOKEN = /\d[\d,.]*\s*(?:%|퍼센트|명|개|곳|건|년|개월|월|일|시간|시|분|세|회|배|kg|㎡|평)?/g;
// 월·일이 함께 쓰인 날짜: 12월 31일
const DATE_PAIR = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
// 점·빗금으로 쓴 날짜: 2026. 1. 2. / 2026-01-02 / 2026/1/2
const DOT_DATE = /(20\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\.?/g;
// 금액: 4만 원, 40,000원, 1억 400만 원, 5.7만원
const MONEY = /\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|만|천)(?:\s*\d[\d,]*(?:\.\d+)?\s*(?:천만|백만|만|천))*(?:\s*\d[\d,]*)?\s*원?|\d[\d,]*\s*원/g;
const UNIT: Record<string, number> = { 억: 1e8, 천만: 1e7, 백만: 1e6, 만: 1e4, 천: 1e3 };
// 근거 번호: [3], [1, 12], [8,16], [2-4]
const CITE = /\[(\d{1,2}(?:\s*[,~\-]\s*\d{1,2})*)\]/g;
// 글쓴이 경험담처럼 읽히는 표현 (AI가 겪은 일처럼 쓰면 안 됨)
const EXPERIENCE = /(내\s*경험|제\s*경험|제가\s*(직접|해\s*보|써\s*보|신청해\s*보|받아\s*보)|저도\s|저는\s|직접\s*(해\s*보니|써\s*보니|신청해\s*보니|받아\s*보니)|해\s*보니까|써\s*보니까)/;
const PLACEHOLDER = /\[\s*(확인\s*필요|내\s*경험)[^\]]*\]/;
// 근거 번호 없이 남겨도 되는 안내·권유 문장
const ADVICE = /(해\s*보세요|확인해\s*보세요|확인하세요|참고하세요|챙기세요|놓치지\s*마세요|알아볼게요|살펴볼게요|정리해\s*볼게요|정리했어요|알려\s*드릴게요|도움이\s*되길|바라요)[.!]?$/;
const INTRO = /(다음과\s*같(습니다|아요)|아래와\s*같(습니다|아요)|정리하면|정리해\s*보면)[.:!]?$/;
const STOP = new Set(['있어요', '있습니다', '합니다', '해요', '경우', '이번', '그리고', '통해', '대한', '위해', '함께', '또는', '이상', '이하', '미만', '초과', '가능', '여부', '내용', '항목', '구분', '현재', '관련', '대상']);

function parseCites(seg: string): number[] {
  const out: number[] = [];
  for (const part of seg.split(',')) {
    const r = part.trim().match(/^(\d{1,2})\s*[~\-]\s*(\d{1,2})$/);
    if (r) {
      for (let k = Number(r[1]); k <= Number(r[2]) && k - Number(r[1]) < 20; k++) out.push(k);
    } else if (/^\d{1,2}$/.test(part.trim())) out.push(Number(part.trim()));
  }
  return out;
}

function dateVariants(m: number, d: number): string[] {
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return [`${m}월${d}일`, `${m}.${d}`, `${mm}.${dd}`, `${m}/${d}`, `${mm}/${dd}`, `${mm}-${dd}`, `${m}-${d}`];
}

function tokenVariants(raw: string): string[] {
  const t = norm(raw);
  const out = [t];
  const y = t.match(/^20(\d{2})년$/);
  if (y) out.push(`'${y[1]}년`, `’${y[1]}년`, `${y[1]}년`);
  if (t.endsWith('퍼센트')) out.push(t.replace('퍼센트', '%'));
  if (t.endsWith('%')) out.push(t.replace('%', '퍼센트'));
  return out;
}

/** "1억 400만 원" → 104000000, "40,000원" → 40000, "5.7만원" → 57000 */
export function wonValue(s: string): number {
  const t = s.replace(/[\s,]/g, '').replace(/원$/, '');
  let total = 0;
  let any = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(억|천만|백만|만|천)?/g)) {
    any = true;
    total += Number(m[1]) * (m[2] ? UNIT[m[2]] : 1);
  }
  return any ? Math.round(total) : NaN;
}

function moneyValues(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(MONEY)) {
    const v = wonValue(m[0]);
    if (Number.isFinite(v)) out.add(v);
  }
  return out;
}

/** 한국어 낱말의 앞부분(조사·어미를 대충 뗀 것)을 모읍니다. 자료와 같은 내용인지 볼 때 씁니다. */
function stems(text: string): string[] {
  const out = new Set<string>();
  for (const w of text.replace(CITE, ' ').match(/[가-힣A-Za-z]{2,}/g) ?? []) {
    if (STOP.has(w)) continue;
    const s = /^[가-힣]+$/.test(w) && w.length >= 3 ? w.slice(0, Math.max(2, w.length - 2)) : w;
    if (!STOP.has(s)) out.add(s);
  }
  return [...out];
}

/** 사업·공고 연도만 모읍니다: "2025년 ○○ 지원사업", "2025년도 예산", "'25년 공고" */
function programYearsOf(text: string): number[] {
  const ys = new Set<number>();
  const re = /(?:(20\d{2})|['’](\d{2}))\s*년도?\s*([^.\n]{0,14})/g;
  for (const m of text.matchAll(re)) {
    if (/사업|공고|모집|예산|시행|바우처|지원|신청|접수/.test(m[3]) && !/매출|소득|기준|대비|말\b|말\s/.test(m[3])) {
      ys.add(m[1] ? Number(m[1]) : 2000 + Number(m[2]));
    }
  }
  return [...ys];
}

function kstYear(): number {
  return Number(new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 4));
}

export type Verified = {
  body: string;
  removed: string[]; // 근거가 없어서 뺀 문장·항목·표 행
  usedSources: number[];
  supported: number; // 근거가 확인돼 남은 사실 문장·항목·행 수
  tableRows: number; // 남은 표 데이터 행 수
  recited: number; // 근거 번호를 바로잡거나 새로 붙인 수
};

type CheckResult = { ok: boolean; reason: string; cites: number[]; recite?: number[] };

/**
 * 본문을 근거와 대조합니다.
 * - 단 번호의 자료에서 숫자·금액·날짜가 확인되면 남깁니다.
 * - 번호가 틀렸거나 없으면, 숫자와 내용 낱말이 함께 들어 있는 다른 자료를 찾아 번호를 바로잡습니다.
 * - 그래도 확인되지 않는 문장·목록 항목·표 행은 통째로 뺍니다. [확인 필요]·[내 경험]은 남기지 않습니다.
 */
export function verifyBody(body: string, ev: Evidence[]): Verified {
  const byN = new Map(ev.map((e) => [e.n, norm(e.text)]));
  const rawByN = new Map(ev.map((e) => [e.n, e.text]));
  const moneyByN = new Map(ev.map((e) => [e.n, moneyValues(e.text)]));
  const stemsByN = new Map(ev.map((e) => [e.n, e.text]));
  // 사업 연도(예: "2025년 농식품 바우처", "2025년도 공고")가 올해(한국 시간)보다 앞선 것만 나오는 자료는
  // "예전 자료"로 봅니다. "2025년 매출 기준"처럼 기준 연도로 쓴 연도는 세지 않습니다.
  const thisYear = kstYear();
  const oldByN = new Map(
    ev.map((e) => {
      const ys = programYearsOf(e.text);
      return [e.n, ys.length > 0 && Math.max(...ys) < thisYear];
    }),
  );
  const isOld = (k: number) => oldByN.get(k) ?? false;
  const removed: string[] = [];
  let supported = 0;
  let tableRows = 0;
  let recited = 0;

  /** 문장의 숫자·금액·날짜가 모두 자료 ks 안에 있는지 봅니다. 맞으면 '', 아니면 이유. */
  const factsMissing = (bare: string, ks: number[]): string => {
    const text = ks.map((k) => byN.get(k) ?? '').join(' ');
    const money = new Set<number>();
    ks.forEach((k) => moneyByN.get(k)?.forEach((v) => money.add(v)));
    let rest = bare;
    for (const m of rest.matchAll(DOT_DATE)) {
      const vars = dateVariants(Number(m[2]), Number(m[3]));
      if (!text.includes(m[1]) || !vars.some((v) => text.includes(v))) return `근거 자료에 없는 날짜 "${m[0].trim()}"`;
    }
    rest = rest.replace(DOT_DATE, ' ');
    for (const m of rest.matchAll(DATE_PAIR)) {
      if (!dateVariants(Number(m[1]), Number(m[2])).some((v) => text.includes(v))) return `근거 자료에 없는 날짜 "${m[0]}"`;
    }
    rest = rest.replace(DATE_PAIR, ' ');
    for (const m of rest.matchAll(MONEY)) {
      const v = wonValue(m[0]);
      if (Number.isFinite(v) && !money.has(v) && !text.includes(norm(m[0]))) return `근거 자료에 없는 금액 "${m[0].trim()}"`;
    }
    rest = rest.replace(MONEY, ' ');
    for (const m of rest.matchAll(NUM_TOKEN)) {
      const raw = m[0].trim();
      if (/^\d$/.test(raw)) continue; // 한 자리 숫자 단독은 넘어감
      if (!tokenVariants(raw).some((v) => text.includes(v))) return `근거 자료에 없는 숫자 "${raw}"`;
    }
    return '';
  };

  /** 숫자와 내용 낱말이 함께 확인되는 자료를 찾습니다 (숫자만 우연히 같은 자료는 쓰지 않음). */
  const findSource = (bare: string, hasNumber: boolean, skip: number[]): number | null => {
    const st = stems(bare);
    // 숫자가 있으면 숫자 + 내용 낱말 최소 1~2개, 숫자가 없으면 낱말 60% 이상이 같은 자료에 있어야 합니다.
    if (st.length < (hasNumber ? 1 : 2)) return null;
    const need = hasNumber ? Math.min(2, st.length) : Math.max(2, Math.ceil(st.length * 0.6));
    let best: { k: number; hit: number } | null = null;
    for (const e of ev) {
      if (skip.includes(e.n)) continue;
      if (hasNumber && isOld(e.n) && yearsOf(bare).length === 0) continue;
      const raw = stemsByN.get(e.n) ?? '';
      const hit = st.filter((s) => raw.includes(s)).length;
      if (hit < need) continue;
      if (hasNumber && factsMissing(bare, [e.n])) continue;
      if (!best || hit > best.hit) best = { k: e.n, hit };
    }
    return best ? best.k : null;
  };

  const check = (text: string): CheckResult => {
    const t = text.trim();
    if (PLACEHOLDER.test(t)) return { ok: false, reason: '자리 표시만 있는 문장', cites: [] };
    if (EXPERIENCE.test(t)) return { ok: false, reason: '경험담처럼 읽히는 문장', cites: [] };

    const cites: number[] = [];
    for (const m of t.matchAll(CITE)) for (const k of parseCites(m[1])) if (byN.has(k) && !cites.includes(k)) cites.push(k);
    // 오후 6시 → 18시처럼 시각 표기를 맞춰 봅니다.
    const bare = t
      .replace(CITE, '')
      .replace(/오후\s*(\d{1,2})\s*시/g, (_m, h) => `${Number(h) < 12 ? Number(h) + 12 : Number(h)}시`)
      .replace(/오전\s*(\d{1,2})\s*시/g, '$1시')
      .trim();
    const hasNumber = /\d/.test(bare);

    if (cites.length) {
      const fresh = cites.filter((k) => !(hasNumber && isOld(k) && yearsOf(bare).length === 0));
      let why = fresh.length ? factsMissing(bare, fresh) : `${thisYear}년 전 자료만 근거로 함`;
      // 숫자가 없는 문장은 내용 낱말이 단 자료에 절반 이상 있어야 합니다.
      if (!why && !hasNumber) {
        const st = stems(bare);
        const raw = fresh.map((k) => stemsByN.get(k) ?? '').join(' ');
        if (st.length && st.filter((x) => raw.includes(x)).length < Math.max(1, Math.ceil(st.length * 0.5))) {
          why = '단 근거 자료에 없는 내용';
        }
      }
      if (!why) return { ok: true, reason: '', cites: fresh, recite: fresh.length !== cites.length ? fresh : undefined };
      // 번호를 잘못 단 경우: 내용이 확인되는 다른 자료로 바로잡습니다.
      const k = findSource(bare, hasNumber, []);
      if (k !== null) return { ok: true, reason: '', cites: [k], recite: [k] };
      return { ok: false, reason: why, cites };
    }
    if (!hasNumber && ADVICE.test(bare)) return { ok: true, reason: '안내 문장', cites: [] };
    // 번호가 빠진 경우: 자료에서 찾아 번호를 붙입니다.
    const k = findSource(bare, hasNumber, []);
    if (k !== null) return { ok: true, reason: '', cites: [k], recite: [k] };
    return { ok: false, reason: '근거 번호가 없고 자료에서도 못 찾음', cites: [] };
  };

  const drop = (text: string, reason: string) => {
    const t = text.trim().replace(CITE, '').trim();
    if (t) removed.push(`${t.length > 80 ? t.slice(0, 80) + '…' : t} (${reason})`);
  };
  /** 근거 번호를 바꿔 답니다. 문장은 끝 문장부호 앞에, 표 행은 마지막 칸 끝에. */
  const withCite = (text: string, ks: number[], kind: 'row' | 'line'): string => {
    const tag = `[${ks.join(', ')}]`;
    const t = text.replace(CITE, '').replace(/\s+\|/g, ' |');
    if (kind === 'row') return t.replace(/\s*\|\s*$/, `${tag} |`);
    const m = t.match(/^([\s\S]*?)([.!?。]?)\s*$/);
    return m ? `${m[1].trimEnd()}${tag}${m[2]}` : `${t}${tag}`;
  };
  const accept = (r: CheckResult) => {
    if (r.cites.length) supported++;
    if (r.recite) recited++;
  };

  /** 문단을 문장으로 나눕니다. "2026. 1. 2."처럼 숫자 사이의 마침표에서는 자르지 않습니다. */
  const sentences = (t: string): string[] => {
    const out: string[] = [];
    let cur = '';
    for (let i = 0; i < t.length; i++) {
      cur += t[i];
      if (!/[.!?。]/.test(t[i])) continue;
      let j = i + 1;
      let cites = '';
      while (j < t.length) {
        const m = t.slice(j).match(/^\s*\[\d[\d,\s~\-]*\]/);
        if (!m) break;
        cites += m[0];
        j += m[0].length;
      }
      if (j < t.length && !/\s/.test(t[j])) continue;
      const nextChar = t.slice(j).trimStart()[0] ?? '';
      if (t[i] === '.' && /\d/.test(t[i - 1] ?? '') && /\d/.test(nextChar)) continue;
      cur += cites;
      i = j - 1;
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };

  const src = body
    .split('\n')
    .filter((l) => !/^\s*(출처|확인일)\s*[:：]?/.test(l.trim()) || l.trim().startsWith('출처가'));
  const out: string[] = [];

  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    const t = line.trim();
    if (!t) {
      out.push('');
      continue;
    }
    if (t.startsWith('■')) {
      out.push(t.replace(new RegExp(PLACEHOLDER.source, 'g'), '').replace(CITE, '').trim());
      continue;
    }
    if (t.startsWith('|')) {
      // 표: 첫 줄(머리글)과 구분선은 두고, 나머지 행은 근거가 확인되는 것만 남깁니다.
      const rows: string[] = [];
      while (i < src.length && src[i].trim().startsWith('|')) rows.push(src[i++].trim());
      i--;
      const isSep = (r: string) => /^\|?\s*:?-{2,}/.test(r.trim().replace(/^\|/, ''));
      const head = rows[0];
      const data = rows.slice(1).filter((r) => !isSep(r));
      const kept: string[] = [];
      for (const r of data) {
        const res = check(r.replace(/\|/g, ' '));
        if (res.ok && res.cites.length) {
          accept(res);
          kept.push(res.recite ? withCite(r, res.recite, 'row') : r);
        } else drop(r.replace(/\|/g, ' ').replace(/\s+/g, ' '), res.ok ? '근거 번호 없음' : res.reason);
      }
      if (kept.length) {
        const cols = head.split('|').filter((c) => c.trim() !== '').length;
        out.push(head, '|' + ' --- |'.repeat(Math.max(cols, 1)), ...kept);
        tableRows += kept.length;
      }
      continue;
    }
    if (/^[-•]\s/.test(t)) {
      const res = check(t);
      if (res.ok && res.cites.length) {
        accept(res);
        out.push(res.recite ? withCite(line, res.recite, 'line') : line);
      } else drop(t, res.ok ? '근거 번호 없음' : res.reason);
      continue;
    }
    // 문단: 문장마다 확인
    const keptParts: string[] = [];
    for (const p of sentences(t)) {
      const res = check(p);
      if (res.ok) {
        accept(res);
        keptParts.push(res.recite ? withCite(p, res.recite, 'line') : p);
      } else drop(p, res.reason);
    }
    if (keptParts.length) out.push(keptParts.join(' '));
  }

  // 정리: 내용이 없는 소제목과 뒤에 목록·표가 없는 "다음과 같습니다" 문장을 뺍니다.
  const lines = out;
  const next = (from: number) => {
    for (let j = from; j < lines.length; j++) if (lines[j].trim()) return lines[j].trim();
    return '';
  };
  const noIntro: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t && INTRO.test(t.replace(CITE, '').trim())) {
      const n = next(i + 1);
      if (!n || !(n.startsWith('-') || n.startsWith('•') || n.startsWith('|'))) {
        drop(t, '뒤에 이어질 목록·표가 근거 없어 빠짐');
        continue;
      }
    }
    noIntro.push(lines[i]);
  }
  const cleaned: string[] = [];
  for (let i = 0; i < noIntro.length; i++) {
    const t = noIntro[i].trim();
    if (t.startsWith('■')) {
      let n = '';
      for (let j = i + 1; j < noIntro.length; j++) if (noIntro[j].trim()) { n = noIntro[j].trim(); break; }
      if (!n || n.startsWith('■')) continue;
    }
    cleaned.push(noIntro[i]);
  }
  // 근거 번호 중 없는 번호는 지우고, 있는 번호만 남깁니다. 예: [1, 99] → [1]
  const finalBody = cleaned
    .join('\n')
    .replace(CITE, (_m, seg: string) => {
      const ok = [...new Set(parseCites(seg).filter((k) => byN.has(k)))];
      return ok.length ? `[${ok.join(', ')}]` : '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 최종 본문에 실제로 남은 근거 번호만 출처로 씁니다.
  const finalUsed = new Set<number>();
  for (const m of finalBody.matchAll(CITE)) for (const k of parseCites(m[1])) if (byN.has(k)) finalUsed.add(k);

  return {
    body: finalBody,
    removed: removed.slice(0, 60),
    usedSources: [...finalUsed].sort((a, b) => a - b),
    supported,
    tableRows,
    recited,
  };
}

/** 제목·해시태그: 숫자가 들어 있으면 근거 자료 어딘가에 그 숫자가 있어야 남깁니다. */
export function keepIfNumbersSupported(items: string[], ev: Evidence[]): { kept: string[]; removed: string[] } {
  const all = norm(ev.map((e) => e.text).join(' '));
  const money = new Set<number>();
  ev.forEach((e) => moneyValues(e.text).forEach((v) => money.add(v)));
  const kept: string[] = [];
  const removed: string[] = [];
  for (const it of items) {
    let ok = !EXPERIENCE.test(it) && !PLACEHOLDER.test(it);
    let rest = it;
    for (const m of rest.matchAll(DATE_PAIR)) {
      if (!dateVariants(Number(m[1]), Number(m[2])).some((v) => all.includes(v))) ok = false;
    }
    rest = rest.replace(DATE_PAIR, ' ');
    for (const m of rest.matchAll(MONEY)) {
      const v = wonValue(m[0]);
      if (Number.isFinite(v) && !money.has(v)) ok = false;
    }
    rest = rest.replace(MONEY, ' ');
    for (const m of rest.matchAll(NUM_TOKEN)) {
      const raw = m[0].trim();
      if (/^\d$/.test(raw)) continue;
      if (!tokenVariants(raw).some((v) => all.includes(v))) ok = false;
    }
    (ok ? kept : removed).push(it);
  }
  return { kept, removed };
}

export function sourceFooter(ev: Evidence[], used: number[], today: string): string {
  const list = ev.filter((e) => used.includes(e.n));
  if (list.length === 0) return '';
  return [
    '출처',
    ...list.map((e) => `[${e.n}] ${e.title}${e.link ? ` - ${e.link}` : ' (공고문 원문)'}`),
    `확인일: ${today}`,
  ].join('\n');
}
