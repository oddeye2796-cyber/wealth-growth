// 썸네일 이미지 프롬프트를 만듭니다.
// 형이 정한 규격(16:9, 순백 배경, 깔끔한 미니멀 벡터·아이소메트릭 일러스트, 글자 없음)은 그대로 두고,
// 글마다 장면(소재)·구도·강조색이 달라지게 합니다.
// Gemini에게는 이 글만의 장면만 쓰게 하고, 규격 문구는 코드가 뒤에 붙입니다.

const STYLES = ['clean minimal flat vector illustration', 'clean minimal isometric illustration'];
const COMPOSITIONS = [
  'one large central object with generous empty space around it',
  'top-down view of 3 to 4 related objects neatly arranged',
  'small everyday scene with a faceless person seen from behind',
  'main subject on the left third, empty space on the right',
  'objects arranged along a diagonal from lower left to upper right',
  'close-up of hands using the main object',
];
const PALETTES = [
  'navy and sky blue accents',
  'coral and soft orange accents',
  'fresh green and lemon yellow accents',
  'lavender and mint accents',
  'teal and warm gray accents',
  'red and charcoal accents',
];
export const THUMB_SPEC = 'pure white background, 16:9 horizontal, no text, no letters';

export type ThumbLook = { style: string; composition: string; palette: string };

/** 화면이 보내는 순번으로 조합을 고릅니다. 순번이 1씩 늘면 화풍·구도·강조색이 모두 바뀝니다. */
export function pickLook(variant: number): ThumbLook {
  const v = Number.isFinite(variant) && variant >= 0 ? Math.floor(variant) : Math.floor(Math.random() * 10000);
  return {
    style: STYLES[v % STYLES.length],
    composition: COMPOSITIONS[(v * 5 + 1) % COMPOSITIONS.length],
    palette: PALETTES[(v * 7 + 2) % PALETTES.length],
  };
}

// 규격 문구(Gemini가 지시문을 베껴 낸 부분)를 지웁니다.
const SPEC_WORDS =
  /16\s*:\s*9|horizontal|pure white background|white background|clean minimal|minimal|flat vector|vector|isometric|illustration|no text|no letters|no numbers|no logos/gi;

/** Gemini가 쓴 장면에서 규격 문구를 빼고, 장면이 남아 있는지 봅니다. */
export function cleanScene(raw: string): string {
  return raw
    .replace(SPEC_WORDS, ' ')
    .replace(/\s*,\s*(,\s*)+/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.]+|[\s,.]+$/g, '')
    .trim();
}

/** 장면 + 구도 + 강조색 + 형이 정한 규격으로 최종 프롬프트를 만듭니다. 장면이 비면 null. */
export function buildThumbPrompt(scene: string, look: ThumbLook): string | null {
  const s = cleanScene(scene);
  if (s.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w)).length < 5) return null;
  return [s, look.style, look.composition, look.palette, THUMB_SPEC].join(', ');
}
