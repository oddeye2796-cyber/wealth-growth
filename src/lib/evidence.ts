// 초안에 쓸 근거 자료를 모으고, 초안의 숫자·날짜·금액이 근거에 실제로 있는지 확인합니다.
import { naverReady, searchNewsSorted, searchWeb } from '@/lib/naver';

export type Evidence = {
  n: number; // 본문에 [n]으로 붙는 번호
  kind: '형이 붙인 자료' | '공공기관 웹문서' | '웹문서' | '뉴스';
  title: string;
  link: string; // 형이 붙인 자료는 ''
  date: string;
  text: string;
};

const OFFICIAL = /\.(go\.kr|or\.kr|re\.kr)(\/|$)|^https?:\/\/(www\.)?(gov\.kr|bizinfo\.go\.kr|k-startup\.go\.kr)/i;

export async function gatherEvidence(keyword: string, title: string, reference: string): Promise<Evidence[]> {
  const out: Evidence[] = [];
  let n = 1;
  if (reference) {
    out.push({ n: n++, kind: '형이 붙인 자료', title: '형이 붙여 넣은 참고 자료', link: '', date: '', text: reference });
  }
  if (!naverReady()) return out;

  const query = keyword;
  const [webA, webB, newsSim, newsDate] = await Promise.all([
    searchWeb(query, 10),
    searchWeb(`${query} 공고`, 10),
    searchNewsSorted(query, 8, 'sim'),
    searchNewsSorted(title && title !== keyword ? title : `${query} 신청`, 6, 'date'),
  ]);

  const seen = new Set<string>();
  const web = [...webA, ...webB].filter((w) => w.link && !seen.has(w.link) && seen.add(w.link));
  // 공공기관 누리집을 앞에 둡니다.
  const official = web.filter((w) => OFFICIAL.test(w.link));
  const other = web.filter((w) => !OFFICIAL.test(w.link));
  for (const w of [...official.slice(0, 6), ...other.slice(0, 3)]) {
    out.push({
      n: n++,
      kind: OFFICIAL.test(w.link) ? '공공기관 웹문서' : '웹문서',
      title: w.title,
      link: w.link,
      date: '',
      text: `${w.title}. ${w.summary}`,
    });
  }
  for (const item of [...newsSim, ...newsDate]) {
    if (!item.link || seen.has(item.link)) continue;
    seen.add(item.link);
    out.push({ n: n++, kind: '뉴스', title: item.title, link: item.link, date: item.date, text: `${item.title}. ${item.summary}` });
    if (out.length >= 22) break;
  }
  return out;
}

export function evidenceBlock(ev: Evidence[]): string {
  return ev
    .map((e) => `[${e.n}] (${e.kind}${e.date ? `, ${e.date}` : ''}) ${e.title}\n${e.text.slice(0, e.kind === '형이 붙인 자료' ? 20000 : 600)}`)
    .join('\n\n');
}

const norm = (t: string) => t.replace(/[,\s]/g, '');

// 숫자가 들어간 표현: 2026년, 3,000만 원, 30%, 12월 31일, 5개 등
const NUM_TOKEN = /\d[\d,.]*\s*(?:%|퍼센트|억\s*원|만\s*원|천\s*원|원|억|만|천|명|개|곳|건|년|개월|월|일|시간|세|회|배|kg|㎡|평)?/g;

export type Verified = {
  body: string;
  autoFixed: string[]; // 근거에 없어서 [확인 필요]로 바꾼 표현
  uncited: string[]; // 근거 번호 없이 쓴 사실 문장
  usedSources: number[];
};

/** 본문을 근거와 대조합니다. 근거에 없는 숫자는 [확인 필요]로 바꿉니다. */
export function verifyBody(body: string, ev: Evidence[]): Verified {
  const byN = new Map(ev.map((e) => [e.n, norm(e.text)]));
  const allText = norm(ev.map((e) => e.text).join(' '));
  const autoFixed: string[] = [];
  const uncited: string[] = [];
  const used = new Set<number>();

  const lines = body.split('\n').filter((l) => !/^\s*출처\s*[:：]/.test(l) && !/^\s*확인일\s*[:：]/.test(l));

  const checkSentence = (sentence: string, isHeading: boolean): string => {
    // 없는 번호 인용은 지웁니다.
    let out = sentence.replace(/\[(\d{1,2})\]/g, (m, d) => {
      const k = Number(d);
      if (byN.has(k)) {
        used.add(k);
        return m;
      }
      autoFixed.push(`없는 근거 번호 ${m}를 지움`);
      return '';
    });

    const cites = Array.from(out.matchAll(/\[(\d{1,2})\]/g)).map((m) => Number(m[1]));
    // 근거 번호가 있으면 그 자료에서, 없으면 모은 자료 전체에서 숫자를 찾습니다.
    const citedText = cites.length ? cites.map((k) => byN.get(k) ?? '').join(' ') : allText;

    // [n] 인용과 [확인 필요]·[내 경험] 같은 괄호는 검사에서 뺍니다.
    const masked = out.replace(/\[[^\]]*\]/g, (m) => '\u0000'.repeat(m.length));
    const replacements: { start: number; end: number; text: string }[] = [];
    for (const m of masked.matchAll(NUM_TOKEN)) {
      const raw = m[0].trim();
      const digits = (raw.match(/\d[\d,.]*/) ?? [''])[0].replace(/,/g, '').replace(/\.$/, '');
      if (!digits) continue;
      if (/^\d$/.test(digits) && raw === digits) continue;
      if (citedText.includes(norm(raw)) || citedText.includes(digits)) continue;
      replacements.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, text: raw });
    }
    for (const r of replacements.reverse()) {
      out = out.slice(0, r.start) + '[확인 필요]' + out.slice(r.end);
      autoFixed.push(`"${r.text}" → 근거 자료에 없어서 [확인 필요]로 바꿈`);
    }

    const t = out.trim();
    const factShape = /(다|요|니다|음|함)[.!]?$|[0-9]/.test(t);
    if (!isHeading && cites.length === 0 && factShape && !t.includes('[내 경험') && t.replace(/\[[^\]]*\]/g, '').length > 12) {
      uncited.push(t.length > 90 ? t.slice(0, 90) + '…' : t);
    }
    return out;
  };

  const fixed = lines.map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('|')) {
      // 표: 칸마다 검사하되, 같은 줄에 근거 번호가 없으면 줄 전체를 근거 없는 문장으로 봅니다.
      return checkSentence(line, false);
    }
    const isHeading = t.startsWith('■');
    // 한 줄 안의 문장을 나눠서 하나씩 봅니다. 문장 끝 근거 번호는 그 문장에 붙여 둡니다.
    const parts = line.split(/(?<=[.!?](?:\[\d{1,2}\])*)\s+/);
    return parts.map((p) => checkSentence(p, isHeading)).join(' ');
  });

  return { body: fixed.join('\n').replace(/\n{3,}/g, '\n\n').trim(), autoFixed, uncited: uncited.slice(0, 15), usedSources: [...used].sort((a, b) => a - b) };
}

export function sourceFooter(ev: Evidence[], used: number[], today: string): string {
  const list = ev.filter((e) => used.includes(e.n));
  if (list.length === 0) return `출처: [확인 필요]\n확인일: ${today}`;
  return [
    '출처',
    ...list.map((e) => `[${e.n}] ${e.title}${e.link ? ` - ${e.link}` : ' (공고문 원문)'}`),
    `확인일: ${today}`,
  ].join('\n');
}
