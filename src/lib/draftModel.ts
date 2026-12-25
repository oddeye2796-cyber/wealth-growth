// 초안을 만드는 AI 모델 호출은 이 파일 한 곳에만 있습니다.
// 나중에 다른 모델(예: Claude)로 바꾸려면 이 파일의 generateJson만 바꾸면 됩니다.

// 웹 검색(구글 검색 연동)이 무료로 되는 모델. 무료 사용량은 하루 500회 (Gemini 2.5 Flash 계열 공용).
const SEARCH_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
// 검색 없이 쓰는 모델. 무료 사용량 안에서 앞에서부터 차례로 시도합니다.
const PLAIN_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];

export type Source = { title: string; url: string };
export type ModelResult =
  | { text: string; searched: boolean; sources: Source[] }
  | { error: string; status: number };

type GeminiResponse = {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
  }[];
};

type CallResult = { data: GeminiResponse } | { retry: boolean; reason: string; dropThinking?: boolean };

async function callModel(
  model: string,
  apiKey: string,
  prompt: string,
  search: boolean,
  timeoutMs: number,
  lightThinking: boolean,
): Promise<CallResult> {
  // 검색을 켠 2.5 모델은 JSON 강제 옵션을 같이 못 써서, 프롬프트로만 JSON을 요청합니다.
  // 생각(추론)을 길게 하면 시간 한도를 넘기기 쉬워서 짧게 하라고 지정합니다.
  // Gemini 3 이후는 thinkingLevel, 2.5는 thinkingBudget을 씁니다.
  const thinkingConfig = /^gemini-2\./.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: 'LOW' };
  const generationConfig = {
    ...(search ? {} : { responseMimeType: 'application/json' }),
    ...(lightThinking ? { thinkingConfig } : {}),
  };
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    ...(search ? { tools: [{ google_search: {} }] } : {}),
    ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
  };
  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    // 시간 초과는 같은 모델로 다시 해도 오래 걸리니 다음 모델로 넘어갑니다.
    return timedOut ? { retry: false, reason: `${Math.round(timeoutMs / 1000)}초 안에 답이 없음` } : { retry: true, reason: '연결 실패' };
  }
  if (res.status >= 500) return { retry: true, reason: `Gemini 서버 오류 ${res.status}` };
  if (res.status === 429) return { retry: false, reason: '무료 사용량 초과(429)' };
  // 생각 설정을 모델이 받지 않으면(400) 설정을 빼고 한 번 더 시도합니다.
  if (res.status === 400 && lightThinking) return { retry: true, reason: '설정 거절(400)', dropThinking: true };
  if (!res.ok) return { retry: false, reason: `거절됨(${res.status})` };
  try {
    return { data: (await res.json()) as GeminiResponse };
  } catch {
    return { retry: false, reason: '응답을 읽지 못함' };
  }
}

function textOf(data: GeminiResponse): string {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => p.text ?? '').join('').trim();
}

function sourcesOf(data: GeminiResponse): Source[] {
  const chunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const out: Source[] = [];
  for (const c of chunks) {
    const url = c.web?.uri;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ title: c.web?.title || url, url });
  }
  return out.slice(0, 10);
}

async function tryModels(
  models: string[],
  apiKey: string,
  prompt: string,
  search: boolean,
  deadline: number,
  reasons: string[],
): Promise<{ text: string; searched: boolean; sources: Source[] } | null> {
  for (const model of models) {
    let light = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = deadline - Date.now();
      if (left < 8000) {
        reasons.push(`${model}: 남은 시간이 없어 건너뜀`);
        return null;
      }
      const r = await callModel(model, apiKey, prompt, search, Math.min(80000, left - 3000), light);
      if ('retry' in r) {
        if (!r.retry || attempt === 1) {
          reasons.push(`${model}: ${r.reason}`);
          break;
        }
        if (r.dropThinking) light = false;
        else await new Promise((ok) => setTimeout(ok, 2000));
        continue;
      }
      const text = textOf(r.data);
      if (text) return { text, searched: search, sources: search ? sourcesOf(r.data) : [] };
      reasons.push(`${model}: 빈 답`);
      break;
    }
  }
  return null;
}

/**
 * 프롬프트를 보내고 JSON 텍스트를 받습니다.
 * search가 true면 먼저 웹 검색을 켜고 시도하고, 안 되면 검색 없이 만듭니다.
 * 검색 없이 만들 때는 plainPrompt가 있으면 그걸 씁니다.
 */
export async function generateJson(
  prompt: string,
  opts: { search: boolean; plainPrompt?: string; deadline?: number },
): Promise<ModelResult> {
  // deadline: 이 시각(ms)까지 답을 못 받으면 멈추고 이유를 돌려줍니다. 기본은 지금부터 100초.
  const deadline = opts.deadline ?? Date.now() + 100000;
  const reasons: string[] = [];
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      error: 'Gemini API 키가 설정되지 않았어요. Vercel 환경변수 GEMINI_API_KEY를 넣어 주세요.',
      status: 500,
    };
  }
  if (opts.search) {
    const found = await tryModels(SEARCH_MODELS, apiKey, prompt, true, deadline, reasons);
    if (found) return found;
  }
  const plain = await tryModels(PLAIN_MODELS, apiKey, opts.plainPrompt ?? prompt, false, deadline, reasons);
  if (plain) return plain;
  return {
    error: `Gemini가 초안을 돌려주지 않았어요. 모델별 이유: ${reasons.join(' / ') || '알 수 없음'}. 무료 사용량 초과라면 잠시 뒤, 시간 초과라면 한 번 더 눌러 주세요.`,
    status: 502,
  };
}
