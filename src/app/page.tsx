'use client';

import { useEffect, useRef, useState } from 'react';
import { blogIdOf, matchPosted } from '@/lib/posted';

type Source = { title: string; url: string };
type KeywordIdea = {
  keyword: string;
  category: string;
  titles: string[];
  checkSources: string[];
  blogCount?: number | null;
  trend?: 'up' | 'flat' | 'down' | 'unknown';
  news?: { title: string; link: string; date: string }[];
};
type Draft = {
  titles: string[];
  body: string;
  hashtags: string[];
  thumbnailPrompt: string;
  thumbnailNote?: string;
  review: { mismatches: string[]; exaggerations: string[]; removed: string[]; gaps?: string[]; rewritten?: boolean };
  warnings: string[];
  sources: EvidenceSource[];
  evidenceCount: number;
};
type EvidenceSource = { n: number; kind: string; title: string; url: string; date: string; used: boolean };

const PW_KEY = 'draftTool.password';
const KW_KEY = 'draftTool.keywords';
const HISTORY_KEY = 'draftTool.recommended';
const BLOG_KEY = 'draftTool.blog';
const POSTED_KEY = 'draftTool.postedTitles'; // 블로그에서 자동으로 읽어 쌓아 둔 글 제목
const PASTED_KEY = 'draftTool.pastedTitles'; // 형이 직접 붙여 넣은 글 제목
const DEFAULT_BLOG = 'https://blog.naver.com/bluewish27';

type BlogStatus = { read: number; latest: string; error: string; at: string } | null;
type Excluded = { keyword: string; title: string; by: 'code' | 'gemini' };

const TREND_LABEL: Record<string, string> = {
  up: '최근 검색 늘어나는 중',
  flat: '최근 검색 비슷함',
  down: '최근 검색 줄어드는 중',
  unknown: '검색 추세 확인 못 함',
};

const PUBLISH_CHECKLIST = [
  '본문의 [번호]마다 근거 자료 링크를 열어 숫자·날짜·대상·조건이 실제로 그렇게 적혀 있는지 확인 (뉴스는 공고문 원문으로 한 번 더)',
  '"근거가 없어서 뺀 것"을 보고, 꼭 필요한 내용이면 공고문 원문을 참고 자료에 넣고 다시 만들기',
  '줄간격 180 적용, 모바일 미리보기 확인',
  '공고문·공식 페이지 실제 화면 캡처 1장 이상 넣기',
  '이미지 대체텍스트(설명) 입력',
];

const box: React.CSSProperties = {
  background: 'var(--card-bg)',
  border: '1px solid var(--card-border)',
  borderRadius: 12,
  padding: '1.25rem',
  marginBottom: '1.25rem',
};
const input: React.CSSProperties = {
  width: '100%',
  padding: '0.7rem 0.8rem',
  borderRadius: 8,
  border: '1px solid var(--card-border)',
  background: '#141414',
  color: 'var(--foreground)',
  fontSize: '1rem',
};
const btn: React.CSSProperties = {
  padding: '0.6rem 1rem',
  borderRadius: 8,
  border: 'none',
  background: 'var(--primary)',
  color: '#fff',
  fontSize: '0.95rem',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
const smallBtn: React.CSSProperties = {
  ...btn,
  padding: '0.3rem 0.7rem',
  fontSize: '0.85rem',
  background: '#262626',
};
const label: React.CSSProperties = { display: 'block', fontWeight: 600, marginBottom: '0.5rem' };
const muted: React.CSSProperties = { color: 'var(--text-muted)', fontSize: '0.9rem' };
const errorText: React.CSSProperties = { color: '#f87171', marginTop: '0.75rem' };

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}

function CopyButton({ text, buttonLabel = '복사' }: { text: string; buttonLabel?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      style={smallBtn}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
    >
      {done ? '복사됨' : buttonLabel}
    </button>
  );
}

function escapeHtml(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const CELL = 'border:1px solid #bbbbbb;padding:6px 10px;';

// 본문의 | 표 | 줄을 실제 표(HTML)로 바꿉니다. 네이버 에디터에 붙이면 표로 들어가게 하려는 것.
function bodyToHtml(body: string): string {
  const lines = body.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const raw = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '');
        const cells = raw.split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) rows.push(cells);
        i++;
      }
      if (rows.length > 0) {
        const [head, ...rest] = rows;
        const th = head.map((c) => `<th style="${CELL}background:#f2f2f2;">${escapeHtml(c)}</th>`).join('');
        const trs = rest
          .map((r) => `<tr>${r.map((c) => `<td style="${CELL}">${escapeHtml(c)}</td>`).join('')}</tr>`)
          .join('');
        out.push(`<table style="border-collapse:collapse;"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`);
      }
      continue;
    }
    out.push(line ? `<p>${escapeHtml(lines[i])}</p>` : '<p><br></p>');
    i++;
  }
  return out.join('');
}

async function copyRich(html: string, plain: string): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      }),
    ]);
    return true;
  } catch {
    // 브라우저가 막으면 화면에 그린 본문을 선택해서 복사합니다.
    const div = document.createElement('div');
    div.innerHTML = html;
    div.style.position = 'fixed';
    div.style.left = '-9999px';
    document.body.appendChild(div);
    const range = document.createRange();
    range.selectNodeContents(div);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    const ok = document.execCommand('copy');
    sel?.removeAllRanges();
    document.body.removeChild(div);
    return ok;
  }
}

function RichCopyButton({ html, plain, buttonLabel }: { html: string; plain: string; buttonLabel: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      style={smallBtn}
      onClick={async () => {
        if (await copyRich(html, plain)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
    >
      {done ? '복사됨' : buttonLabel}
    </button>
  );
}

function SectionTitle({ n, text, right }: { n: number; text: string; right?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
      <span style={{ fontWeight: 700 }}>
        {n}. {text}
      </span>
      {right}
    </div>
  );
}

function SourceList({ sources }: { sources: Source[] }) {
  if (sources.length === 0) return null;
  return (
    <div style={{ marginTop: '0.75rem' }}>
      <div style={{ ...muted, marginBottom: '0.3rem' }}>검색에 쓴 페이지 (직접 열어 확인하세요)</div>
      <ul style={{ paddingLeft: '1.2rem', fontSize: '0.88rem' }}>
        {sources.map((s) => (
          <li key={s.url}>
            <a href={s.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary-hover)' }}>
              {s.title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EvidenceList({ sources }: { sources: EvidenceSource[] }) {
  if (sources.length === 0) return null;
  const used = sources.filter((s) => s.used);
  const unused = sources.filter((s) => !s.used);
  const row = (s: EvidenceSource) => (
    <li key={s.n} style={{ marginBottom: '0.2rem' }}>
      [{s.n}] <span style={muted}>({s.kind}{s.date ? `, ${s.date}` : ''})</span>{' '}
      {s.url ? (
        <a href={s.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary-hover)' }}>
          {s.title}
        </a>
      ) : (
        s.title
      )}
    </li>
  );
  return (
    <div style={{ marginTop: '1rem' }}>
      <div style={{ fontWeight: 600, marginBottom: '0.3rem' }}>본문에 쓴 근거 자료</div>
      {used.length === 0 ? (
        <p style={muted}>본문에 근거 번호가 하나도 없어요. 사실 문장은 모두 확인이 필요해요.</p>
      ) : (
        <ul style={{ listStyle: 'none', fontSize: '0.9rem' }}>{used.map(row)}</ul>
      )}
      {unused.length > 0 && (
        <details style={{ marginTop: '0.5rem' }}>
          <summary style={{ ...muted, cursor: 'pointer' }}>가져왔지만 본문에 안 쓴 자료 {unused.length}개</summary>
          <ul style={{ listStyle: 'none', fontSize: '0.9rem', marginTop: '0.3rem' }}>{unused.map(row)}</ul>
        </details>
      )}
    </div>
  );
}

function ReviewList({ title, items, warn }: { title: string; items: string[]; warn?: boolean }) {
  return (
    <div style={{ marginBottom: '0.75rem' }}>
      <div style={{ fontWeight: 600, marginBottom: '0.3rem' }}>{title}</div>
      {items.length === 0 ? (
        <p>없음</p>
      ) : (
        <ul style={{ paddingLeft: '1.2rem' }}>
          {items.map((m, i) => (
            <li key={i} style={warn ? { color: '#fbbf24' } : undefined}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function DraftTool() {
  const [password, setPassword] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [ready, setReady] = useState(false);

  const [keywords, setKeywords] = useState<string[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [newKeyword, setNewKeyword] = useState('');

  const [topic, setTopic] = useState('');
  const [ideas, setIdeas] = useState<KeywordIdea[]>([]);
  const [ideasSearched, setIdeasSearched] = useState(true);
  const [ideasBasis, setIdeasBasis] = useState('');
  const [naverError, setNaverError] = useState('');
  const [ideasSources, setIdeasSources] = useState<Source[]>([]);
  const [kwLoading, setKwLoading] = useState(false);
  const [kwError, setKwError] = useState('');

  const [blog, setBlog] = useState(DEFAULT_BLOG);
  const [postedTitles, setPostedTitles] = useState<string[]>([]);
  const [pasted, setPasted] = useState('');
  const [blogStatus, setBlogStatus] = useState<BlogStatus>(null);
  const [blogLoading, setBlogLoading] = useState(false);
  const [excluded, setExcluded] = useState<Excluded[]>([]);
  const [judged, setJudged] = useState(true);

  const [keyword, setKeyword] = useState('');
  const [title, setTitle] = useState('');
  const [reference, setReference] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [errorRemoved, setErrorRemoved] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);

  const draftFormRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const readList = (key: string): string[] => {
      try {
        const v = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(v) ? v.map(String) : [];
      } catch {
        return [];
      }
    };
    setKeywords(readList(KW_KEY));
    setHistory(readList(HISTORY_KEY));
    setPostedTitles(readList(POSTED_KEY));
    setPasted(localStorage.getItem(PASTED_KEY) || '');
    setBlog(localStorage.getItem(BLOG_KEY) || DEFAULT_BLOG);
    const savedPw = localStorage.getItem(PW_KEY);
    if (savedPw) {
      setPassword(savedPw);
      setUnlocked(true);
    }
    setReady(true);
  }, []);

  function saveKeywords(list: string[]) {
    setKeywords(list);
    localStorage.setItem(KW_KEY, JSON.stringify(list));
  }

  // 붙여 넣은 제목은 한 줄에 하나씩
  const pastedList = pasted.split('\n').map((t) => t.trim()).filter(Boolean);
  const allPosted = Array.from(new Set([...postedTitles, ...pastedList]));
  const overlap = keyword.trim() ? matchPosted(keyword, allPosted) : null;

  function rememberPosted(titles: string[]) {
    if (!titles.length) return;
    const merged = Array.from(new Set([...titles, ...postedTitles])).slice(0, 500);
    setPostedTitles(merged);
    localStorage.setItem(POSTED_KEY, JSON.stringify(merged));
  }

  function nowLabel(): string {
    return new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function showBlog(read: string[], error: string) {
    setBlogStatus({ read: read.length, latest: read[0] || '', error, at: nowLabel() });
    rememberPosted(read);
  }

  async function loadPosts() {
    if (!blogIdOf(blog)) {
      setBlogStatus({ read: 0, latest: '', error: '블로그 주소를 읽지 못했어요. blog.naver.com/아이디 형태로 넣어 주세요.', at: nowLabel() });
      return;
    }
    localStorage.setItem(BLOG_KEY, blog.trim());
    setBlogLoading(true);
    try {
      const { res, data } = await post({ mode: 'posts', blogId: blog });
      if (res.ok) showBlog(Array.isArray(data.titles) ? data.titles : [], typeof data.error === 'string' ? data.error : '');
      else if (res.status !== 401) setBlogStatus({ read: 0, latest: '', error: data.error || '글 목록을 읽지 못했어요.', at: nowLabel() });
    } catch {
      setBlogStatus({ read: 0, latest: '', error: '연결이 끊겼어요. 다시 눌러 주세요.', at: nowLabel() });
    } finally {
      setBlogLoading(false);
    }
  }

  function savePasted(v: string) {
    setPasted(v);
    localStorage.setItem(PASTED_KEY, v);
  }

  function saveHistory(list: string[]) {
    const trimmed = list.slice(-60);
    setHistory(trimmed);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
  }

  async function post(body: Record<string, unknown>) {
    const res = await fetch('/api/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      lock();
      setError('비밀번호가 바뀌었어요. 다시 입력해 주세요.');
    }
    return { res, data };
  }

  async function unlock() {
    setError('');
    const { res, data } = await post({ checkOnly: true });
    if (res.ok) {
      localStorage.setItem(PW_KEY, password);
      setUnlocked(true);
    } else if (res.status !== 401) {
      setError(data.error || '열지 못했어요.');
    }
  }

  function lock() {
    localStorage.removeItem(PW_KEY);
    setPassword('');
    setUnlocked(false);
    setDraft(null);
  }

  function addKeyword(k: string) {
    const v = k.trim();
    if (!v || keywords.includes(v)) return;
    saveKeywords([...keywords, v]);
  }

  function pickForDraft(k: string, t: string) {
    setKeyword(k);
    setTitle(t);
    draftFormRef.current?.scrollIntoView({ behavior: 'smooth' });
  }

  async function recommend() {
    setKwError('');
    setIdeas([]);
    setExcluded([]);
    setKwLoading(true);
    try {
      const exclude = Array.from(new Set([...keywords, ...history]));
      if (blogIdOf(blog)) localStorage.setItem(BLOG_KEY, blog.trim());
      const { res, data } = await post({ mode: 'keywords', topic, exclude, blogId: blog, postedTitles: allPosted });
      if (data.blog && typeof data.blog === 'object') {
        showBlog(Array.isArray(data.blog.read) ? data.blog.read : [], typeof data.blog.error === 'string' ? data.blog.error : '');
      }
      if (Array.isArray(data.excluded)) setExcluded(data.excluded);
      setJudged(data.judged !== false);
      if (res.ok) {
        const list: KeywordIdea[] = Array.isArray(data.keywords) ? data.keywords : [];
        setIdeas(list);
        setIdeasSearched(Boolean(data.searched));
        setIdeasBasis(typeof data.basis === 'string' ? data.basis : '');
        setNaverError(typeof data.naverError === 'string' ? data.naverError : '');
        setIdeasSources(Array.isArray(data.sources) ? data.sources : []);
        saveHistory([...history, ...list.map((i) => i.keyword)]);
      } else if (res.status !== 401) {
        setKwError(data.error || '추천을 받지 못했어요.');
      }
    } catch {
      setKwError('연결이 끊겼어요. 다시 눌러 주세요.');
    } finally {
      setKwLoading(false);
    }
  }

  async function generate() {
    if (!keyword.trim()) {
      setError('키워드를 입력하거나 추천·목록에서 골라 주세요.');
      return;
    }
    setError('');
    setErrorRemoved([]);
    setDraft(null);
    setLoading(true);
    try {
      // 썸네일 화풍·구도가 매번 달라지게 순번을 하나씩 올려 보냅니다.
      const variant = (Number(localStorage.getItem('draftTool.thumbVariant')) || 0) + 1;
      localStorage.setItem('draftTool.thumbVariant', String(variant));
      const { res, data } = await post({ keyword, title, reference, variant });
      if (res.ok) {
        setDraft(data as Draft);
        if (!history.includes(keyword.trim())) saveHistory([...history, keyword.trim()]);
      } else if (res.status !== 401) {
        setError(
          data.error ||
            (res.status === 504
              ? '서버 처리 시간을 넘겨서 멈췄어요. 한 번 더 눌러 주세요.'
              : `초안을 만들지 못했어요. (응답 코드 ${res.status})`),
        );
        setErrorRemoved([
          ...(Array.isArray(data.gaps) && data.gaps.length ? [`자료를 못 찾은 항목: ${data.gaps.join(', ')}`] : []),
          ...(Array.isArray(data.removed) ? data.removed : []),
        ]);
      }
    } catch {
      setError('연결이 끊겼어요. 다시 눌러 주세요.');
    } finally {
      setLoading(false);
    }
  }

  if (!ready) return null;

  if (!unlocked) {
    return (
      <div style={{ maxWidth: 420, margin: '4rem auto' }}>
        <h1 style={{ fontSize: '1.5rem', marginBottom: '1rem' }}>네이버 블로그 초안 도구</h1>
        <div style={box}>
          <label style={label} htmlFor="pw">비밀번호</label>
          <input
            id="pw"
            type="password"
            style={{ ...input, marginBottom: '0.75rem' }}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && unlock()}
          />
          <button style={{ ...btn, width: '100%' }} onClick={unlock}>열기</button>
          {error && <p style={errorText}>{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
        <h1 style={{ fontSize: '1.5rem' }}>네이버 블로그 초안 도구</h1>
        <button style={smallBtn} onClick={lock}>잠그기</button>
      </div>

      {/* 모드 A: 키워드 추천 */}
      <div style={box}>
        <label style={label} htmlFor="topic">오늘 키워드 추천 받기</label>
        <p style={{ ...muted, marginBottom: '0.5rem' }}>
          네이버 최신 뉴스에서 후보를 뽑고, 블로그 글 수(경쟁)와 검색 추세로 순위를 매겨 일상/생활 5개, IT/컴퓨터 3개를 보여 줘요. 위에 있을수록 경쟁이 적고 검색이 느는 키워드예요. 이미 추천받았거나 목록에 있는 키워드, 블로그에 이미 쓴 글과 같은 주제는 빼요. 원하는 방향이 있으면 적어 주세요(비워도 돼요).
        </p>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            id="topic"
            style={input}
            placeholder="예: 연말정산, 청년 지원금 (선택)"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !kwLoading && recommend()}
          />
          <button style={{ ...btn, opacity: kwLoading ? 0.6 : 1 }} onClick={recommend} disabled={kwLoading}>
            {kwLoading ? '찾는 중… (1~2분)' : '추천 받기'}
          </button>
        </div>
        <div style={{ marginTop: '0.9rem', paddingTop: '0.9rem', borderTop: '1px solid var(--card-border)' }}>
          <label style={label} htmlFor="blog">내 블로그 (이미 쓴 글과 겹치는 주제는 추천에서 빼요)</label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input id="blog" style={input} value={blog} onChange={(e) => setBlog(e.target.value)} placeholder="https://blog.naver.com/아이디" />
            <button style={{ ...smallBtn, whiteSpace: 'nowrap', opacity: blogLoading ? 0.6 : 1 }} onClick={loadPosts} disabled={blogLoading}>
              {blogLoading ? '읽는 중…' : '글 목록 읽기'}
            </button>
          </div>
          {blogStatus && (
            <p style={{ ...muted, marginTop: '0.4rem', color: blogStatus.error ? '#fbbf24' : undefined }}>
              {blogStatus.error
                ? `${blogStatus.at} 블로그 글 목록을 자동으로 못 읽었어요. 이유: ${blogStatus.error}`
                : `${blogStatus.at} 블로그에서 글 ${blogStatus.read}개를 읽었어요. 가장 최근 글: "${blogStatus.latest}"`}
            </p>
          )}
          <p style={{ ...muted, marginTop: '0.3rem' }}>
            대조에 쓰는 글 제목 {allPosted.length}개 (자동으로 읽어 모아 둔 {postedTitles.length}개, 직접 붙여 넣은 {pastedList.length}개). 블로그는 최근 글만 알려 줄 수 있어서, 한 번 읽은 제목은 이 브라우저에 계속 모아 둬요.
          </p>
          <details style={{ marginTop: '0.4rem' }}>
            <summary style={{ ...muted, cursor: 'pointer' }}>자동으로 못 읽을 때: 글 제목 직접 붙여 넣기</summary>
            <textarea
              style={{ ...input, minHeight: 110, marginTop: '0.5rem', fontFamily: 'inherit' }}
              placeholder={'한 줄에 글 제목 하나씩\n예: 농식품 바우처 신청 방법 총정리'}
              value={pasted}
              onChange={(e) => savePasted(e.target.value)}
            />
          </details>
        </div>

        {kwError && <p style={errorText}>{kwError}</p>}
        {(ideas.length > 0 || excluded.length > 0) && (
          <div style={{ marginTop: '0.75rem' }}>
            {allPosted.length === 0 && (
              <p style={{ ...muted, color: '#fbbf24' }}>
                대조할 글 제목이 없어서, 이번 추천은 이미 쓴 글과 비교하지 않았어요.
              </p>
            )}
            {allPosted.length > 0 && !judged && (
              <p style={{ ...muted, color: '#fbbf24' }}>
                이번엔 Gemini 비교가 실패해서 글자 비교로만 걸렀어요. 표현이 많이 다른 같은 주제는 남았을 수 있어요.
              </p>
            )}
            {excluded.length > 0 && (
              <details>
                <summary style={{ ...muted, cursor: 'pointer' }}>이미 쓴 글과 겹쳐서 뺀 후보 {excluded.length}개</summary>
                <ul style={{ paddingLeft: '1.2rem', fontSize: '0.9rem', marginTop: '0.4rem' }}>
                  {excluded.map((x) => (
                    <li key={x.keyword}>
                      {x.keyword} <span style={muted}>→ 겹친 글: "{x.title}"</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {ideas.length > 0 && (
          <div style={{ marginTop: '1rem' }}>
            {ideasBasis === 'gemini-no-naver-key' && (
              <p style={{ ...muted, color: '#fbbf24', marginBottom: '0.75rem' }}>
                네이버 API 키가 아직 없어서 Gemini만으로 뽑았어요. Vercel 환경변수에 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET을 넣으면 네이버 기준으로 바뀌어요.
              </p>
            )}
            {ideasBasis === 'gemini-fallback' && (
              <p style={{ ...muted, color: '#fbbf24', marginBottom: '0.75rem' }}>
                네이버 뉴스를 가져오지 못해서 이번엔 Gemini만으로 뽑았어요. 네이버 키가 맞는지 확인해 주세요.
                {naverError && (
                  <>
                    <br />
                    네이버가 알려 준 이유: {naverError}
                  </>
                )}
              </p>
            )}
            {ideasBasis !== 'naver' && !ideasSearched && (
              <p style={{ ...muted, color: '#fbbf24', marginBottom: '0.75rem' }}>
                웹 검색 없이 뽑은 후보예요. 실제 공고가 있는지 꼭 확인하세요.
              </p>
            )}
            {ideas.map((idea) => {
              const saved = keywords.includes(idea.keyword);
              return (
                <div key={idea.keyword} style={{ borderTop: '1px solid var(--card-border)', padding: '0.9rem 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', alignItems: 'center' }}>
                    <div>
                      {idea.category && (
                        <span style={{ ...muted, fontSize: '0.8rem', marginRight: '0.4rem' }}>[{idea.category}]</span>
                      )}
                      <span style={{ fontWeight: 700, fontSize: '1.05rem' }}>{idea.keyword}</span>
                    </div>
                    <button style={smallBtn} disabled={saved} onClick={() => addKeyword(idea.keyword)}>
                      {saved ? '담김' : '목록에 담기'}
                    </button>
                  </div>
                  {(idea.blogCount !== undefined || idea.trend) && (
                    <div style={{ ...muted, marginTop: '0.3rem' }}>
                      {typeof idea.blogCount === 'number'
                        ? `네이버 블로그 글 ${idea.blogCount.toLocaleString('ko-KR')}개`
                        : idea.blogCount === null
                          ? '블로그 글 수 확인 못 함'
                          : ''}
                      {idea.trend ? ` · ${TREND_LABEL[idea.trend]}` : ''}
                    </div>
                  )}
                  {idea.news && idea.news.length > 0 && (
                    <>
                      <div style={{ ...muted, margin: '0.6rem 0 0.3rem' }}>근거 뉴스</div>
                      <ul style={{ paddingLeft: '1.2rem', fontSize: '0.9rem' }}>
                        {idea.news.map((n) => (
                          <li key={n.link}>
                            <a href={n.link} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary-hover)' }}>
                              {n.title}
                            </a>{' '}
                            <span style={muted}>{n.date}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <div style={{ ...muted, margin: '0.6rem 0 0.3rem' }}>제목 후보 (누르면 이 제목으로 초안 준비)</div>
                  <ol style={{ paddingLeft: '1.2rem' }}>
                    {idea.titles.map((t) => (
                      <li key={t} style={{ marginBottom: '0.25rem' }}>
                        <button
                          onClick={() => pickForDraft(idea.keyword, t)}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--foreground)',
                            cursor: 'pointer',
                            textAlign: 'left',
                            fontSize: '0.95rem',
                            textDecoration: 'underline dotted',
                          }}
                        >
                          {t}
                        </button>
                      </li>
                    ))}
                  </ol>
                  {idea.checkSources.length > 0 && (
                    <>
                      <div style={{ ...muted, margin: '0.6rem 0 0.3rem' }}>사실 확인처</div>
                      <ul style={{ paddingLeft: '1.2rem', fontSize: '0.92rem' }}>
                        {idea.checkSources.map((c) => <li key={c}>{c}</li>)}
                      </ul>
                    </>
                  )}
                </div>
              );
            })}
            <SourceList sources={ideasSources} />
            <p style={{ ...muted, marginTop: '0.75rem' }}>
              제목을 누르면 아래 초안 칸에 채워져요. 공고문 본문을 참고 자료에 붙여 넣으면 그 안에서만 날짜·금액을 써요. 블로그 글 수와 추세는 네이버 API 값이고, 정확한 월 검색량은 아니에요.
            </p>
          </div>
        )}
      </div>

      {/* 저장한 키워드 */}
      <div style={box}>
        <span style={label}>내 키워드 목록</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
          {keywords.length === 0 && <span style={muted}>아직 없어요. 추천에서 담거나 아래에서 추가하세요.</span>}
          {keywords.map((k) => (
            <span
              key={k}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.35rem 0.7rem',
                borderRadius: 999,
                border: `1px solid ${k === keyword ? 'var(--primary)' : 'var(--card-border)'}`,
                background: k === keyword ? 'rgba(59,130,246,0.15)' : 'transparent',
              }}
            >
              <button
                onClick={() => pickForDraft(k, '')}
                style={{ background: 'none', border: 'none', color: 'var(--foreground)', cursor: 'pointer', fontSize: '0.95rem' }}
              >
                {k}
              </button>
              <button
                aria-label={`${k} 지우기`}
                onClick={() => saveKeywords(keywords.filter((x) => x !== k))}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            style={input}
            placeholder="목록에 넣을 키워드"
            value={newKeyword}
            onChange={(e) => setNewKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                addKeyword(newKeyword);
                setNewKeyword('');
              }
            }}
          />
          <button
            style={btn}
            onClick={() => {
              addKeyword(newKeyword);
              setNewKeyword('');
            }}
          >
            추가
          </button>
        </div>
      </div>

      {/* 모드 B: 초안 */}
      <div style={box} ref={draftFormRef}>
        <label style={label} htmlFor="kw">초안 만들기: 키워드</label>
        <input
          id="kw"
          style={{ ...input, marginBottom: '1rem' }}
          placeholder="직접 쓰거나 위에서 고르세요"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        {overlap && (
          <p style={{ ...muted, color: '#fbbf24', marginTop: '-0.4rem', marginBottom: '0.75rem' }}>
            이미 쓴 글과 주제가 겹칠 수 있어요: "{overlap.title}". 그래도 만들 수는 있어요.
          </p>
        )}
        <label style={label} htmlFor="title">제목 (선택)</label>
        <input
          id="title"
          style={{ ...input, marginBottom: '1rem' }}
          placeholder="비워 두면 제목 후보 5개 중 첫 번째로 써요"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <label style={label} htmlFor="ref">참고 자료 (선택)</label>
        <p style={{ ...muted, marginBottom: '0.5rem' }}>
          공고문·공식 페이지 본문을 붙여 넣으면 가장 정확해요. 비워 두면 네이버 웹문서(공공기관 우선)·뉴스 검색 결과만 근거로 써요. 근거로 확인되지 않는 문장은 본문에서 빼고, 뺀 내용은 맨 아래 검수 결과에만 보여 줘요.
        </p>
        <textarea
          id="ref"
          rows={6}
          style={{ ...input, resize: 'vertical', marginBottom: '1rem' }}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
        <button style={{ ...btn, width: '100%', opacity: loading ? 0.6 : 1 }} onClick={generate} disabled={loading}>
          {loading ? '초안 만드는 중… (최대 3분)' : '초안 만들기'}
        </button>
        {error && <p style={errorText}>{error}</p>}
        {errorRemoved.length > 0 && (
          <div style={{ marginTop: '0.75rem' }}>
            <ReviewList title="근거가 없어서 뺀 것" items={errorRemoved} />
          </div>
        )}
      </div>

      {draft && (
        <>
          <div style={box}>
            <SectionTitle n={1} text="제목 후보" />
            <ol style={{ paddingLeft: '1.2rem' }}>
              {draft.titles.map((t, i) => (
                <li key={i} style={{ marginBottom: '0.5rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', alignItems: 'center' }}>
                    <span>{t}</span>
                    <CopyButton text={t} />
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div style={box}>
            <SectionTitle
              n={2}
              text="복붙용 본문"
              right={<RichCopyButton html={bodyToHtml(draft.body)} plain={draft.body} buttonLabel="본문 복사 (표 포함)" />}
            />
            <p style={{ ...muted, marginBottom: '0.75rem' }}>
              네이버 에디터에 그대로 붙여 넣으면 표가 표로 들어가요. 표가 깨지면 알려 주세요.
            </p>
            <div className="draft-body" style={{ lineHeight: 1.8 }} dangerouslySetInnerHTML={{ __html: bodyToHtml(draft.body) }} />
            <EvidenceList sources={draft.sources} />
          </div>

          <div style={box}>
            <SectionTitle n={3} text="해시태그" right={<CopyButton text={draft.hashtags.join(' ')} buttonLabel="전체 복사" />} />
            <div>{draft.hashtags.join(' ')}</div>
          </div>

          <div style={box}>
            <SectionTitle n={4} text="썸네일 이미지 프롬프트" right={<CopyButton text={draft.thumbnailPrompt} />} />
            <div style={{ marginBottom: '0.5rem' }}>{draft.thumbnailPrompt || draft.thumbnailNote || '없음'}</div>
            <p style={muted}>
              Gemini 앱에 &quot;이 프롬프트로 이미지 만들어줘&quot;와 함께 붙여 넣으면 그림을 만들어 줘요. (사이트에서 바로 그리는 건 무료 API로는 안 돼요)
            </p>
          </div>

          <div style={box}>
            <SectionTitle n={5} text="자동 검수 결과" />
            {draft.review.rewritten && (
              <p style={{ ...muted, marginBottom: '0.75rem' }}>첫 초안이 근거 대조 뒤 너무 짧아서, 같은 자료로 한 번 더 써서 더 나은 쪽을 보여 드려요.</p>
            )}
            <ReviewList
              title="자료를 못 찾아서 본문에 없는 항목 (공고문을 참고 자료에 넣으면 채울 수 있어요)"
              items={draft.review.gaps ?? []}
            />
            <ReviewList title="근거가 없어서 본문에서 뺀 것" items={draft.review.removed} />
            <ReviewList title="자료가 부족하거나 자료끼리 다른 점" items={draft.review.mismatches} />
            <ReviewList
              title="과장·약속으로 읽힐 문장"
              items={[...draft.review.exaggerations, ...draft.warnings]}
              warn
            />
            <p style={{ ...muted, marginTop: '0.5rem' }}>
              본문에는 근거 번호가 있고, 숫자·날짜·금액이 그 번호의 자료에 글자 그대로 있는 문장만 남겼어요. 문장 뜻이 자료와 맞는지까지는 기계로 다 못 잡으니, 아래 체크리스트대로 링크를 열어 확인해 주세요.
            </p>
          </div>

          <div style={box}>
            <SectionTitle n={6} text="발행 전 체크리스트" />
            <ul style={{ paddingLeft: '1.2rem' }}>
              {PUBLISH_CHECKLIST.map((c) => <li key={c} style={{ marginBottom: '0.3rem' }}>{c}</li>)}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
