// 초안을 만드는 AI 모델 호출은 이 파일 한 곳에만 있습니다.
// 나중에 다른 모델(예: Claude)로 바꾸려면 이 파일의 generateDraftJson만 바꾸면 됩니다.

const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];

export type ModelResult = { text: string } | { error: string; status: number };

export async function generateDraftJson(prompt: string): Promise<ModelResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      error: 'Gemini API 키가 설정되지 않았어요. Vercel 환경변수 GEMINI_API_KEY를 넣어 주세요.',
      status: 500,
    };
  }

  const payload = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json' },
  });

  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: payload,
        });
      } catch {
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      if (!res.ok) break; // 이 모델은 못 씀, 다음 모델로
      const data = await res.json();
      const text: unknown = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof text === 'string' && text.trim()) return { text };
    }
  }

  return {
    error: 'Gemini가 응답하지 않았어요. 무료 사용량이 다 찼을 수 있으니 잠시 뒤 다시 해 주세요.',
    status: 502,
  };
}
