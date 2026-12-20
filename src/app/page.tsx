'use client';

import { useEffect, useState } from 'react';

type Draft = { titles: string[]; body: string; checklist: string[]; warnings: string[] };

const PW_KEY = 'draftTool.password';
const KW_KEY = 'draftTool.keywords';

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

export default function DraftTool() {
  const [password, setPassword] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [ready, setReady] = useState(false);

  const [keywords, setKeywords] = useState<string[]>([]);
  const [newKeyword, setNewKeyword] = useState('');
  const [keyword, setKeyword] = useState('');
  const [reference, setReference] = useState('');

  const [topic, setTopic] = useState('');
  const [suggestions, setSuggestions] = useState<{ keyword: string; why: string }[]>([]);
  const [kwLoading, setKwLoading] = useState(false);
  const [kwError, setKwError] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    const savedPw = localStorage.getItem(PW_KEY);
    const savedKw = localStorage.getItem(KW_KEY);
    if (savedKw) {
      try {
        const list = JSON.parse(savedKw);
        if (Array.isArray(list)) setKeywords(list.map(String));
      } catch {}
    }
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

  async function unlock() {
    setError('');
    const res = await fetch('/api/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, checkOnly: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      localStorage.setItem(PW_KEY, password);
      setUnlocked(true);
    } else {
      setError(data.error || '열지 못했어요.');
    }
  }

  function lock() {
    localStorage.removeItem(PW_KEY);
    setPassword('');
    setUnlocked(false);
    setDraft(null);
  }

  function addKeyword() {
    const k = newKeyword.trim();
    if (!k || keywords.includes(k)) return;
    saveKeywords([...keywords, k]);
    setNewKeyword('');
  }

  async function recommend() {
    if (!topic.trim()) {
      setKwError('주제를 입력해 주세요.');
      return;
    }
    setKwError('');
    setSuggestions([]);
    setKwLoading(true);
    try {
      const res = await fetch('/api/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, mode: 'keywords', topic }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        lock();
        setError('비밀번호가 바뀌었어요. 다시 입력해 주세요.');
      } else if (!res.ok) {
        setKwError(data.error || '추천을 받지 못했어요.');
      } else {
        setSuggestions(Array.isArray(data.keywords) ? data.keywords : []);
      }
    } catch {
      setKwError('연결이 끊겼어요. 다시 눌러 주세요.');
    } finally {
      setKwLoading(false);
    }
  }

  async function generate() {
    if (!keyword.trim()) {
      setError('키워드를 입력하거나 목록에서 골라 주세요.');
      return;
    }
    setError('');
    setDraft(null);
    setLoading(true);
    try {
      const res = await fetch('/api/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, keyword, reference }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        lock();
        setError('비밀번호가 바뀌었어요. 다시 입력해 주세요.');
      } else if (!res.ok) {
        setError(data.error || '초안을 만들지 못했어요.');
      } else {
        setDraft(data as Draft);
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
          {error && <p style={{ color: '#f87171', marginTop: '0.75rem' }}>{error}</p>}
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

      <div style={box}>
        <label style={label} htmlFor="topic">키워드 추천 받기</label>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '0.5rem' }}>
          주제를 넣으면 후보 10개가 나와요. AI가 뽑은 후보라 실제 검색량은 네이버 데이터랩 등에서 확인하고 고르세요.
        </p>
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <input
            id="topic"
            style={input}
            placeholder="예: 청년 지원금, 연말정산"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !kwLoading && recommend()}
          />
          <button style={{ ...btn, opacity: kwLoading ? 0.6 : 1 }} onClick={recommend} disabled={kwLoading}>
            {kwLoading ? '찾는 중…' : '추천 받기'}
          </button>
        </div>
        {kwError && <p style={{ color: '#f87171', marginBottom: '0.5rem' }}>{kwError}</p>}
        {suggestions.length > 0 && (
          <ul style={{ listStyle: 'none' }}>
            {suggestions.map((s) => {
              const saved = keywords.includes(s.keyword);
              return (
                <li
                  key={s.keyword}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    alignItems: 'center',
                    padding: '0.5rem 0',
                    borderTop: '1px solid var(--card-border)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{s.keyword}</div>
                    {s.why && <div style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>{s.why}</div>}
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <button
                      style={smallBtn}
                      disabled={saved}
                      onClick={() => saveKeywords([...keywords, s.keyword])}
                    >
                      {saved ? '담김' : '목록에 담기'}
                    </button>
                    <button style={smallBtn} onClick={() => setKeyword(s.keyword)}>이걸로 쓰기</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div style={box}>
        <span style={label}>내 키워드 목록</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
          {keywords.length === 0 && (
            <span style={{ color: 'var(--text-muted)' }}>아직 없어요. 아래에서 추가해 두면 눌러서 바로 고를 수 있어요.</span>
          )}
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
                onClick={() => setKeyword(k)}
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
            onKeyDown={(e) => e.key === 'Enter' && addKeyword()}
          />
          <button style={btn} onClick={addKeyword}>추가</button>
        </div>
      </div>

      <div style={box}>
        <label style={label} htmlFor="kw">이번 글 키워드</label>
        <input
          id="kw"
          style={{ ...input, marginBottom: '1rem' }}
          placeholder="직접 쓰거나 위 목록에서 누르세요"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <label style={label} htmlFor="ref">참고 자료 (선택)</label>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginBottom: '0.5rem' }}>
          정부·기관 공고문 내용을 붙여 넣으면 날짜·금액을 그 안에서만 씁니다. 비워 두면 그 자리에 [확인 필요]가 들어가요.
        </p>
        <textarea
          id="ref"
          rows={6}
          style={{ ...input, resize: 'vertical', marginBottom: '1rem' }}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
        <button style={{ ...btn, width: '100%', opacity: loading ? 0.6 : 1 }} onClick={generate} disabled={loading}>
          {loading ? '초안 만드는 중… (최대 1분)' : '초안 만들기'}
        </button>
        {error && <p style={{ color: '#f87171', marginTop: '0.75rem' }}>{error}</p>}
      </div>

      {draft && (
        <>
          {draft.warnings.length > 0 && (
            <div style={{ ...box, borderColor: '#f87171' }}>
              <span style={{ ...label, color: '#f87171' }}>고쳐야 할 표현</span>
              <ul style={{ paddingLeft: '1.2rem' }}>
                {draft.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          <div style={box}>
            <span style={label}>제목 후보</span>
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <span style={{ fontWeight: 600 }}>본문 초안</span>
              <CopyButton text={draft.body} buttonLabel="본문 복사" />
            </div>
            <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>{draft.body}</div>
          </div>

          <div style={box}>
            <span style={label}>발행 전 확인 목록</span>
            <ul style={{ paddingLeft: '1.2rem' }}>
              {draft.checklist.map((c, i) => <li key={i} style={{ marginBottom: '0.4rem' }}>{c}</li>)}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
