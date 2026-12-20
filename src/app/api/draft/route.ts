import { timingSafeEqual } from 'crypto';
import { generateDraftJson } from '@/lib/draftModel';

// AI 응답을 기다리는 최대 시간 (초)
export const maxDuration = 60;

// 초안에 들어가면 안 되는 표현. 걸리면 화면에 경고로 보여 줍니다.
const BANNED: [RegExp, string][] = [
  [/\d+\s*만\s*PV/g, '방문자 수 자랑'],
  [/\d+\s*년\s*(이상\s*)?(경력|경험)/g, '경력 주장'],
  [/(제가|저는|필자는).{0,20}(운영|투자|벌었|수익)/g, '1인칭 실적·경험담'],
  [/월\s*[\d,]+\s*만\s*원.{0,10}(수익|벌|만들)/g, '월 수익 약속'],
  [/연\s*[\d.]+\s*%\s*(수익|복리|달성)/g, '수익률 약속'],
  [/(무조건|100%|1%만\s*아는|모르면\s*손해)/g, '과장 표현'],
];

function passwordOk(input: unknown): boolean {
  const expected = process.env.DRAFT_PASSWORD;
  if (!expected || typeof input !== 'string') return false;
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function buildPrompt(keyword: string, reference: string): string {
  const refBlock = reference
    ? `참고 자료 (날짜·금액·조건·기관명은 이 안에서만 쓸 것):\n<<<\n${reference}\n>>>`
    : '참고 자료: 없음. 구체적인 날짜·금액·비율·조건은 쓰지 말고 그 자리에 [확인 필요]라고 적을 것';

  return `너는 네이버 블로그 초안을 쓰는 도우미야.
핵심 키워드: ${keyword}
${refBlock}

아래 세 가지를 만들어서 JSON 하나로만 답해.
{"titles": ["제목1", ... 5개], "body": "본문", "checklist": ["확인할 점1", ...]}

[titles] 제목 후보 5개
- 키워드를 제목 앞부분에 그대로 넣고 30자 안팎
- 수익 금액, 수익률, "무조건", "1%만 아는", "모르면 손해" 같은 표현 금지

[body] titles 첫 번째 제목으로 쓴 본문 초안 (1,500~2,500자)
- 네이버 에디터에 붙여 넣을 거라 마크다운 기호(#, **, |)를 쓰지 말 것. 소제목은 줄 앞에 "■ ", 목록은 "- "
- 문단은 2~3문장, 문단 사이에 빈 줄
- 첫 문단에서 검색한 사람의 질문에 바로 답하기
- 날짜·금액·조건·기관명은 참고 자료에서 확인되는 것만 쓰기. 확인 안 되는 건 [확인 필요]로 비워 두기
- 글쓴이의 경력, 블로그 운영 실적, 방문자 수, 투자 수익, 경험담을 지어내지 말 것. 경험이 들어가면 좋을 자리 1~2곳에 [내 경험: 직접 쓰기]로 비워 두기
- 개별 종목·상품 추천, 수익 약속 금지
- "결론적으로", "요약하자면", "다양한 측면에서" 같은 표현 금지
- 마지막 줄: "출처: 기관명, 확인한 날짜". 모르면 [확인 필요]

[checklist] 발행 전 확인 목록
- 본문 속 날짜·금액·조건마다 근거가 참고 자료에 있는지 한 줄씩
- 근거가 없거나 과장으로 읽힐 수 있는 문장도 한 줄씩`;
}

type Draft = { titles: string[]; body: string; checklist: string[] };

function buildKeywordPrompt(topic: string): string {
  return `너는 네이버 블로그 키워드를 고르는 도우미야.
주제: ${topic}

이 주제로 네이버에서 사람들이 실제로 검색할 만한 블로그 키워드 후보 10개를 JSON 하나로만 답해.
{"keywords": [{"keyword": "키워드", "why": "검색하는 사람이 궁금한 것 한 줄"}, ...]}

- 큰 단어 하나("재테크")보다 2~4단어로 구체적인 검색어("청년도약계좌 중도해지 불이익")를 고를 것
- 신청 방법, 조건, 기간, 비교, 후기처럼 검색하는 사람의 목적이 분명한 것 위주
- 개별 종목 추천, 수익 보장, 도박·불법으로 읽힐 수 있는 것은 빼기
- 날짜·금액·연도를 지어내 넣지 말 것
- 검색량은 모른다는 전제로, 순위나 숫자는 쓰지 말 것`;
}

function parseKeywords(text: string): { keyword: string; why: string }[] {
  const cleaned = text.trim().replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
  try {
    const obj = JSON.parse(cleaned);
    if (!Array.isArray(obj.keywords)) return [];
    return obj.keywords
      .map((k: { keyword?: unknown; why?: unknown }) => ({
        keyword: typeof k?.keyword === 'string' ? k.keyword.trim() : '',
        why: typeof k?.why === 'string' ? k.why.trim() : '',
      }))
      .filter((k: { keyword: string }) => k.keyword)
      .slice(0, 10);
  } catch {
    return [];
  }
}

function parseDraft(text: string): Draft | null {
  const cleaned = text.trim().replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
  try {
    const obj = JSON.parse(cleaned);
    const titles = Array.isArray(obj.titles) ? obj.titles.map(String).filter(Boolean).slice(0, 5) : [];
    const body = typeof obj.body === 'string' ? obj.body.trim() : '';
    const checklist = Array.isArray(obj.checklist) ? obj.checklist.map(String).filter(Boolean) : [];
    if (!body) return null;
    return { titles, body, checklist };
  } catch {
    return null;
  }
}

function findBanned(text: string): string[] {
  const hits: string[] = [];
  for (const [re, label] of BANNED) {
    for (const m of text.matchAll(re)) hits.push(`${label}: "${m[0]}"`);
  }
  return hits;
}

export async function POST(request: Request) {
  let input: {
    password?: unknown;
    keyword?: unknown;
    reference?: unknown;
    checkOnly?: unknown;
    mode?: unknown;
    topic?: unknown;
  };
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: '요청 형식이 잘못됐어요.' }, { status: 400 });
  }

  if (!process.env.DRAFT_PASSWORD) {
    return Response.json({ error: '사이트 비밀번호가 아직 설정되지 않았어요. Vercel 환경변수 DRAFT_PASSWORD를 넣어 주세요.' }, { status: 500 });
  }
  if (!passwordOk(input.password)) {
    return Response.json({ error: '비밀번호가 맞지 않아요.' }, { status: 401 });
  }
  if (input.checkOnly) {
    return Response.json({ ok: true });
  }

  if (input.mode === 'keywords') {
    const topic = typeof input.topic === 'string' ? input.topic.trim().slice(0, 100) : '';
    if (!topic) {
      return Response.json({ error: '주제를 입력해 주세요.' }, { status: 400 });
    }
    const kwResult = await generateDraftJson(buildKeywordPrompt(topic));
    if ('error' in kwResult) {
      return Response.json({ error: kwResult.error }, { status: kwResult.status });
    }
    const keywords = parseKeywords(kwResult.text);
    if (keywords.length === 0) {
      return Response.json({ error: '추천을 읽지 못했어요. 한 번 더 눌러 주세요.' }, { status: 502 });
    }
    return Response.json({ keywords });
  }

  const keyword = typeof input.keyword === 'string' ? input.keyword.trim() : '';
  const reference = typeof input.reference === 'string' ? input.reference.trim().slice(0, 20000) : '';
  if (!keyword) {
    return Response.json({ error: '키워드를 입력해 주세요.' }, { status: 400 });
  }

  const result = await generateDraftJson(buildPrompt(keyword.slice(0, 100), reference));
  if ('error' in result) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  const draft = parseDraft(result.text);
  if (!draft) {
    return Response.json({ error: '초안을 읽지 못했어요. 한 번 더 눌러 주세요.' }, { status: 502 });
  }

  return Response.json({ ...draft, warnings: findBanned(draft.titles.join('\n') + '\n' + draft.body) });
}
