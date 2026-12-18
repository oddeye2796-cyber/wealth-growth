"""
네이버 블로그 초안 생성기

형이 고른 키워드를 넣으면 Gemini로 제목 후보 5개와 본문 초안을 만들고,
초안에서 사실 확인이 필요한 부분을 따로 뽑아 drafts/ 폴더에 텍스트 파일로 저장합니다.
네이버에는 아무것도 올리지 않습니다. 형이 파일을 열어 고친 뒤 직접 붙여 넣습니다.

사용법 (PowerShell 또는 터미널):
  python draft_generator.py "청년도약계좌 중도해지 불이익"
  python draft_generator.py "청년도약계좌 중도해지 불이익" --ref 공고문.txt
  python draft_generator.py "청년도약계좌 중도해지 불이익" --ref 공고문.txt --title "원하는 제목"
  python draft_generator.py --file keywords.txt      (한 줄에 키워드 하나, 여러 개를 한 번에)

--ref 에는 공고문이나 공식 홈페이지 본문을 복사해 저장한 텍스트 파일을 넣습니다.
참고 자료가 있으면 날짜·금액·조건을 그 안에서만 쓰고, 없으면 [확인 필요]로 비워 둡니다.

필요한 것: 환경변수 GEMINI_API_KEY (Google AI Studio에서 무료 발급), pip install requests
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime

import requests

# Windows 콘솔에서 한글이 깨지지 않게
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]
MAX_RETRIES_PER_MODEL = 3
BACKOFF_BASE = 10
OUTPUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "drafts")

# 초안에 들어가면 안 되는 표현 (지어낸 경력·수익 약속). 걸리면 파일 맨 위에 경고를 붙입니다.
BANNED_PATTERNS = [
    (r"\d+\s*만\s*PV", "방문자 수 자랑"),
    (r"\d+\s*년\s*(이상\s*)?(경력|경험)", "경력 주장"),
    (r"(제가|저는|필자는).{0,20}(운영|투자|벌었|수익)", "1인칭 실적·경험담"),
    (r"월\s*[\d,]+\s*만\s*원.{0,10}(수익|벌|만들)", "월 수익 약속"),
    (r"연\s*[\d.]+\s*%\s*(수익|복리|달성)", "수익률 약속"),
    (r"(무조건|100%|1%만\s*아는|모르면\s*손해)", "과장 표현"),
]


def call_gemini(prompt, api_key):
    """모델을 순서대로 시도하고, 429·5xx는 기다렸다가 다시 시도합니다. 모두 실패하면 None."""
    payload = {"contents": [{"parts": [{"text": prompt}]}]}
    headers = {"Content-Type": "application/json"}
    for model in MODELS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        for attempt in range(MAX_RETRIES_PER_MODEL):
            try:
                r = requests.post(url, headers=headers, data=json.dumps(payload), timeout=120)
            except requests.exceptions.RequestException as e:
                print(f"  연결 오류({model}): {e}. 10초 뒤 다시 시도합니다.")
                time.sleep(10)
                continue
            if r.status_code == 429 or r.status_code >= 500:
                wait = BACKOFF_BASE * (2 ** attempt)
                print(f"  {model} 응답 {r.status_code}. {wait}초 뒤 다시 시도합니다.")
                time.sleep(wait)
                continue
            if r.status_code in (403, 404):
                print(f"  {model} 사용 불가({r.status_code}). 다음 모델로 넘어갑니다.")
                break
            r.raise_for_status()
            data = r.json()
            try:
                return data["candidates"][0]["content"]["parts"][0]["text"].strip()
            except (KeyError, IndexError):
                print(f"  {model} 빈 응답. 다시 시도합니다.")
                time.sleep(5)
    return None


def strip_code_fence(text):
    text = text.strip()
    text = re.sub(r"^```[a-zA-Z]*\s*\n", "", text)
    text = re.sub(r"\n?```\s*$", "", text)
    return text.strip()


def make_titles(keyword, api_key):
    prompt = f"""키워드: {keyword}
이 키워드로 네이버에서 검색하는 사람이 클릭할 블로그 제목 5개를 만들어 줘.
- 키워드를 제목 앞부분에 그대로 넣을 것
- 30자 안팎
- 글에서 실제로 답할 수 있는 내용만 약속할 것. 수익 금액, 수익률, "무조건", "1%만 아는", "모르면 손해" 같은 표현 금지
반드시 JSON 배열 하나로만 답할 것. 예: ["제목1", "제목2", "제목3", "제목4", "제목5"]"""
    raw = call_gemini(prompt, api_key)
    if not raw:
        return []
    raw = strip_code_fence(raw)
    try:
        titles = json.loads(raw)
        return [str(t).strip() for t in titles if str(t).strip()][:5]
    except json.JSONDecodeError:
        # JSON이 아니면 줄 단위로 받아 둡니다
        lines = [re.sub(r"^[\s\-\d.\"']+|[\"',]+$", "", l).strip() for l in raw.splitlines()]
        return [l for l in lines if l][:5]


def make_body(keyword, title, reference, api_key):
    if reference:
        ref_block = f"참고 자료 (이 안의 내용만 근거로 쓸 것):\n<<<\n{reference}\n>>>"
        ref_rule = "- 참고 자료에 없는 날짜·금액·조건·기관명은 쓰지 말고 그 자리에 [확인 필요]라고 적을 것"
    else:
        ref_block = "참고 자료: 없음"
        ref_rule = "- 참고 자료가 없으므로 구체적인 날짜·금액·비율·조건은 쓰지 말고 그 자리에 [확인 필요]라고 적을 것"

    prompt = f"""제목: {title}
핵심 키워드: {keyword}
{ref_block}

네이버 블로그에 붙여 넣을 글 초안을 써 줘.

[형식] 네이버 에디터에 그대로 붙여 넣으므로 마크다운 기호(#, **, |, ```)를 쓰지 말 것.
- 소제목은 줄 맨 앞에 "■ "를 붙인 한 줄로 쓸 것 (3~4개)
- 목록은 줄 맨 앞에 "- "를 붙일 것
- 문단은 2~3문장, 문단 사이에 빈 줄 하나

[내용]
- 첫 문단에서 검색한 사람의 질문에 바로 답할 것
{ref_rule}
- 글쓴이의 경력, 블로그 운영 실적, 방문자 수, 투자 수익, 경험담을 지어내지 말 것.
  글쓴이 경험이 들어가면 좋을 자리 1~2곳에 [내 경험: 여기에 직접 쓰기]라고 비워 둘 것
- 개별 종목이나 상품을 추천하지 말 것. 수익 금액·수익률을 약속하지 말 것
- "결론적으로", "요약하자면", "다양한 측면에서" 같은 상투적 표현 금지
- 마지막 줄: "출처: [기관명], [확인 날짜]" 형식. 모르면 [확인 필요]
- 분량: 1,500~2,500자"""
    raw = call_gemini(prompt, api_key)
    return strip_code_fence(raw) if raw else None


def make_checklist(body, reference, api_key):
    ref = reference if reference else "(없음)"
    prompt = f"""아래 블로그 초안을 발행 전에 검수하려고 해.
1. 초안 속 날짜·금액·비율·조건·기관명 가운데 참고 자료와 다르거나 참고 자료에 없는 것을 모두 나열할 것
2. 과장되거나 약속처럼 읽히는 문장을 나열할 것
3. 각 항목은 "- " 로 시작하는 한 줄. 고칠 게 없으면 "없음"이라고만 답할 것
마크다운 기호(#, **)는 쓰지 말 것.

[초안]
{body}

[참고 자료]
{ref}"""
    raw = call_gemini(prompt, api_key)
    return strip_code_fence(raw) if raw else "(검수 목록을 만들지 못했습니다. 직접 확인해 주세요.)"


def find_banned(text):
    hits = []
    for pattern, label in BANNED_PATTERNS:
        for m in re.finditer(pattern, text):
            hits.append(f"- {label}: \"{m.group(0)}\"")
    return hits


def safe_filename(text):
    name = re.sub(r"[\\/:*?\"<>|]", "", text).strip().replace(" ", "_")
    return name[:40] or "draft"


def generate(keyword, reference, title_override, api_key):
    print(f"\n[{keyword}] 제목 후보를 만드는 중...")
    titles = make_titles(keyword, api_key)
    title = title_override or (titles[0] if titles else keyword)

    print(f"[{keyword}] 본문 초안을 쓰는 중... (제목: {title})")
    body = make_body(keyword, title, reference, api_key)
    if not body:
        print(f"[{keyword}] 본문 생성 실패. Gemini 무료 사용량이 다 찼을 수 있습니다.")
        return None

    print(f"[{keyword}] 사실 확인 목록을 만드는 중...")
    checklist = make_checklist(body, reference, api_key)

    banned = find_banned(body)
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    path = os.path.join(OUTPUT_DIR, f"{datetime.now():%Y%m%d}_{safe_filename(keyword)}.txt")

    parts = []
    if banned:
        parts += ["※ 지워야 할 표현이 들어 있습니다", *banned, ""]
    parts += [
        f"키워드: {keyword}",
        f"참고 자료: {'있음' if reference else '없음 (날짜·금액은 [확인 필요]로 비워 둠)'}",
        "",
        "[제목 후보]",
        *[f"{i}. {t}" for i, t in enumerate(titles, 1)],
        "",
        "[발행 전 할 일]",
        "- [확인 필요] 자리를 공고문·공식 홈페이지로 채우기",
        "- [내 경험] 자리에 직접 쓴 문단 넣기 (못 쓰면 그 줄을 지우기)",
        "- 아래 검수 목록 확인하기",
        "- 사진 또는 공고문 캡처 1장 이상 넣기",
        "",
        "[검수 목록]",
        checklist,
        "",
        "=" * 40,
        "[본문 초안] 이 아래를 네이버에 붙여 넣으세요",
        "=" * 40,
        "",
        title,
        "",
        body,
        "",
    ]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(parts))
    print(f"[{keyword}] 저장: {path}" + (f"  (지워야 할 표현 {len(banned)}곳)" if banned else ""))
    return path


def main():
    parser = argparse.ArgumentParser(description="네이버 블로그 초안 생성기")
    parser.add_argument("keyword", nargs="?", help="핵심 키워드")
    parser.add_argument("--file", help="키워드 목록 파일 (한 줄에 하나)")
    parser.add_argument("--ref", help="참고 자료 텍스트 파일 (공고문 등)")
    parser.add_argument("--title", help="쓸 제목을 직접 정할 때")
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        print("GEMINI_API_KEY 환경변수가 없습니다. Google AI Studio에서 키를 받아 설정해 주세요.")
        sys.exit(1)

    keywords = []
    if args.file:
        with open(args.file, encoding="utf-8") as f:
            keywords = [l.strip() for l in f if l.strip() and not l.startswith("#")]
    elif args.keyword:
        keywords = [args.keyword]
    else:
        parser.print_help()
        sys.exit(1)

    reference = ""
    if args.ref:
        with open(args.ref, encoding="utf-8") as f:
            reference = f.read().strip()

    done = 0
    for i, kw in enumerate(keywords):
        if generate(kw, reference, args.title if len(keywords) == 1 else None, api_key):
            done += 1
        if i < len(keywords) - 1:
            time.sleep(5)  # 무료 사용량 보호
    print(f"\n완료: {done}/{len(keywords)}개 초안. drafts 폴더를 확인하세요.")


if __name__ == "__main__":
    main()
