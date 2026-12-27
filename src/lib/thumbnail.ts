// 썸네일 이미지 프롬프트가 글마다 똑같아지지 않게, 화풍·구도·색·배경을 코드에서 골라 줍니다.
// 같은 조합이 연달아 나오지 않도록 화면이 보내는 순번(variant)으로 돌려 씁니다.

const STYLES = [
  'flat vector illustration with soft grain texture',
  'isometric 3D illustration',
  'layered paper-cut craft style',
  'soft watercolor illustration',
  'glossy 3D clay render',
  'clean line art with a single bold accent color',
  'risograph print style with two-tone overlay',
  'minimal studio product photography, soft daylight',
];
const COMPOSITIONS = [
  'one large central object, close-up, generous empty space around it',
  'top-down flat lay of 3 to 4 related objects on a table',
  'wide everyday scene with a small faceless person seen from behind',
  'main object on the left third, calm empty space on the right',
  'diagonal arrangement of objects from lower left to upper right',
  'grid of 4 simple icons, evenly spaced',
];
const PALETTES = [
  'warm coral and cream palette',
  'calm navy and sky blue palette',
  'fresh green and lemon yellow palette',
  'muted pastel lavender and mint palette',
  'earthy terracotta and beige palette',
  'high-contrast black, white and one orange accent',
];
const BACKGROUNDS = [
  'plain off-white background',
  'soft gradient background',
  'light warm beige background',
  'pale blue background',
  'subtle paper texture background',
];

export type ThumbLook = { style: string; composition: string; palette: string; background: string };

/** 순번으로 조합을 고릅니다. 순번이 1씩 늘면 화풍·구도·색·배경이 모두 바뀝니다. */
export function pickLook(variant: number): ThumbLook {
  const v = Number.isFinite(variant) && variant >= 0 ? Math.floor(variant) : Math.floor(Math.random() * 10000);
  return {
    style: STYLES[v % STYLES.length],
    composition: COMPOSITIONS[(v * 5 + 1) % COMPOSITIONS.length],
    palette: PALETTES[(v * 7 + 2) % PALETTES.length],
    background: BACKGROUNDS[(v * 3 + 3) % BACKGROUNDS.length],
  };
}

/** 프롬프트에 정한 조합과 공통 조건이 빠졌으면 덧붙입니다. */
export function finalizeThumb(prompt: string, look: ThumbLook): string {
  let p = prompt
    .replace(/\s+/g, ' ')
    .replace(/pure white background|clean minimal vector or isometric illustration/gi, '')
    .replace(/\s*,\s*(,\s*)+/g, ', ')
    .trim()
    .replace(/^,|,$/g, '')
    .trim();
  if (!p) p = 'illustration of the main topic';
  const add = [look.style, look.composition, look.palette, look.background].filter(
    (part) => !p.toLowerCase().includes(part.split(/[ ,]/)[0].toLowerCase() + ' ' + (part.split(' ')[1] ?? '').toLowerCase()),
  );
  const tail = ['16:9 horizontal', 'no text, no letters, no numbers, no logos'].filter((x) => !p.toLowerCase().includes(x.split(',')[0]));
  return [p, ...add, ...tail].join(', ');
}
