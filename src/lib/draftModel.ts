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

async function callModel(
  model: string,
  apiKey: string,
  prompt: string,
  search: boolean,
): Promise<{ data: GeminiResponse } | { retry: boolean }> {
  // 검색을 켠 2.5 모델은 JSON 강제 옵션을 같이 못 써서, 프롬프트로만 JSON을 요청합니다.
  const body = search
    ? { contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }
    : { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } };
  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
    });
  } catch {
    return { retry: true };
  }
  if (res.status >= 500) return { retry: true };
  if (!res.ok) return { retry: false }; // 429(무료 사용량 초과)·권한 없음 등: 다음 모델로
  return { data: (await res.json()) as GeminiResponse };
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
): Promise<{ text: string; searched: boolean; sources: Source[] } | null> {
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await callModel(model, apiKey, prompt, search);
      if ('retry' in r) {
        if (!r.retry) break;
        await new Promise((ok) => setTimeout(ok, 2000));
        continue;
      }
      const text = textOf(r.data);
      if (text) return { text, searched: search, sources: search ? sourcesOf(r.data) : [] };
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
  opts: { search: boolean; plainPrompt?: string },
): Promise<ModelResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      error: 'Gemini API 키가 설정되지 않았어요. Vercel 환경변수 GEMINI_API_KEY를 넣어 주세요.',
      status: 500,
    };
  }
  if (opts.search) {
    const found = await tryModels(SEARCH_MODELS, apiKey, prompt, true);
    if (found) return found;
  }
  const plain = await tryModels(PLAIN_MODELS, apiKey, opts.plainPrompt ?? prompt, false);
  if (plain) return plain;
  return {
    error: 'Gemini가 응답하지 않았어요. 무료 사용량이 다 찼을 수 있으니 잠시 뒤 다시 해 주세요.',
    status: 502,
  };
}
