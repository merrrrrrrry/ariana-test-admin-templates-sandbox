import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cssVar, shadow, textStyle } from '@bstage-sdk/design/admin'
import { isLocalPreview } from './storage'
import {
  ALL_PHRASES,
  DEFAULT_PROFILE_TIMING,
  MAX_HIDDEN,
  MAX_PHRASES,
  NICKNAME_MAX_LENGTH,
  PHRASE_MAX_LENGTH,
  PHRASE_MIN_LENGTH,
  TITLE_MAX_LENGTH,
  cleanPhrase,
  cleanTitle,
  nameKey,
  type HiddenName,
  type ProfileTiming,
  type TypingSettings,
} from './typingSettings'
import { BOARD_LIMIT, DEFAULT_PHRASES, describeRankingError, fetchBoards, phraseIdOf, type PhraseBoard } from './typingRanking'
import { describeStorageError, readTypingSettings, snapshotOf, writeTypingSettings, type StoredTypingSettings } from './typingStorage'

// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 관리 — 어드민 설정 화면(관리 키 없음).
// 설정(문장 목록·노출 수·내 순위 표시 시점·숨긴 이름)은 b.stage 저장소(custom-template-data)에 운영자 로그인으로 저장하고,
// 팬 사이트의 "가사 빨리 치기"(유저 레포 /minigame-typing)가 그 값을 읽는다. 값의 규칙은 typingSettings.ts(팬 레포와 같은 파일).
// 랭킹 서버는 기록을 보는 데만 부른다(typingRanking.ts). 저장소 호출은 typingStorage.ts.
// ────────────────────────────────────────────────────────────────────────

const BRAND = `var(--button-color, ${cssVar('surface/form-bstage')})`

// Shadow DOM 안이라 <style>로 넣는다. 키보드 초점 테두리와 버튼 hover만 다룬다.
const SCOPE_CSS = `
.tgs input:focus-visible, .tgs select:focus-visible, .tgs button:focus-visible { outline: 2px solid ${BRAND}; outline-offset: 1px; }
.tgs button:not(:disabled):hover { box-shadow: inset 0 0 0 999px ${cssVar('overlay/hover-weak-a')}; }
`

const inputStyle: CSSProperties = {
  ...textStyle('13/body/reg'),
  width: '100%',
  boxSizing: 'border-box',
  height: 36,
  padding: '0 12px',
  borderRadius: 6,
  border: '0.8px solid transparent',
  background: cssVar('surface/form-weak-a'),
  color: cssVar('text/primary'),
}

const cardStyle: CSSProperties = {
  background: cssVar('bg/base'),
  border: `1px solid ${cssVar('border/divider-a')}`,
  borderRadius: 12,
  padding: 20,
  marginBottom: 16,
}

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger'

function buttonStyle(kind: ButtonKind, disabled = false, small = false): CSSProperties {
  const solid = kind === 'primary'
  return {
    ...textStyle(small ? '12/body/med' : '13/body/med'),
    height: small ? 28 : 36,
    minWidth: small ? 28 : undefined,
    padding: small ? '0 8px' : '0 14px',
    borderRadius: 6,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    border: solid ? 'none' : `1px solid ${cssVar('border/default-a')}`,
    background: kind === 'primary' ? BRAND : kind === 'ghost' ? 'transparent' : cssVar('bg/base'),
    color: solid ? cssVar('bg/base') : kind === 'danger' ? cssVar('text/red') : cssVar('text/primary'),
    whiteSpace: 'nowrap',
  }
}

const hintStyle: CSSProperties = { ...textStyle('12/body/reg'), color: cssVar('text/sub-a'), margin: '4px 0 0' }
const errorTextStyle: CSSProperties = { ...textStyle('12/body/med'), color: cssVar('text/red'), margin: '6px 0 0' }
const noticeStyle: CSSProperties = {
  ...textStyle('13/body/reg'),
  color: cssVar('text/primary'),
  background: cssVar('surface/form-yellow-weak-a'),
  borderRadius: 8,
  padding: '10px 12px',
  margin: '0 0 16px',
}
const srOnly: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section style={cardStyle}>
      <h2 style={{ ...textStyle('16/title/bold'), color: cssVar('text/primary'), margin: '0 0 4px' }}>{title}</h2>
      {hint ? <p style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary'), margin: '0 0 16px' }}>{hint}</p> : <div style={{ height: 12 }} />}
      {children}
    </section>
  )
}

function Badge({ children, tone }: { children: ReactNode; tone: 'grey' | 'yellow' | 'blue' }) {
  const background =
    tone === 'yellow' ? cssVar('surface/display-yellow-weak-a') : tone === 'blue' ? cssVar('surface/display-blue-weak-a') : cssVar('surface/display-grey-a')
  return (
    <span style={{ ...textStyle('12/body/med'), color: cssVar('text/secondary'), background, borderRadius: 4, padding: '2px 6px', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  )
}

/** ISO 시각 → 이 브라우저의 현지 시각 */
function formatLocalTime(iso: string | null): string {
  if (!iso) return '-'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

// ── 초안과 검사 ──────────────────────────────────────────────────────────

interface Row {
  /** React key — 순서를 바꿔도 입력칸이 그대로 따라가게 한다 */
  uid: string
  text: string
  /** 불러온(저장된) 문장이면 그 글자, 새로 추가한 줄이면 null */
  originalText: string | null
}

interface Draft {
  /** 게임 이름 입력칸의 글자(비우면 기본 이름) */
  title: string
  rows: Row[]
  /** 노출 문장 수 입력칸의 글자(입력 중에는 비어 있을 수 있어 글자로 둔다) */
  visibleText: string
  profileTiming: ProfileTiming
  hidden: HiddenName[]
}

/** 저장한 적이 없을 때의 초안 — 랭킹 서버의 기본 문장 8개(팬 화면이 지금 쓰는 목록과 같다) */
const DEFAULT_SETTINGS: TypingSettings = {
  title: null,
  phrases: [...DEFAULT_PHRASES],
  visibleCount: DEFAULT_PHRASES.length,
  profileTiming: DEFAULT_PROFILE_TIMING,
  hidden: [],
  updatedAt: null,
}

const baseOf = (stored: StoredTypingSettings): TypingSettings => stored.settings ?? DEFAULT_SETTINGS

function draftOf(settings: TypingSettings): Draft {
  return {
    title: settings.title ?? '',
    rows: settings.phrases.map((text, i) => ({ uid: `s${i}`, text, originalText: text })),
    visibleText: String(settings.visibleCount),
    profileTiming: settings.profileTiming,
    hidden: settings.hidden.map((h) => ({ p: h.p, n: h.n })),
  }
}

/** 공백 정리(cleanPhrase와 같은 방식) — 글자 수·고친 줄 표시에 쓴다. 통과 여부는 cleanPhrase가 정한다. */
const tidy = (raw: string) => raw.normalize('NFC').replace(/\s+/g, ' ').trim()
const lengthOf = (text: string) => Array.from(text).length

type RowProblem = { code: 'empty' | 'too_short' | 'too_long' | 'forbidden_char' } | { code: 'duplicate'; of: number }

// 입력하는 동안 바로 보여 줄 문제. 비어 있음·너무 짧음은 저장을 한 번 눌러 본 뒤에만 보여 준다(새 줄을 추가하자마자 빨간 글씨가 뜨지 않게).
const LIVE_PROBLEMS: ReadonlySet<RowProblem['code']> = new Set(['too_long', 'forbidden_char', 'duplicate'])

/** cleanPhrase가 거부한 문장의 이유(안내 문구용) */
function invalidReason(raw: string): RowProblem {
  const length = lengthOf(tidy(raw))
  if (length === 0) return { code: 'empty' }
  if (length < PHRASE_MIN_LENGTH) return { code: 'too_short' }
  if (length > PHRASE_MAX_LENGTH) return { code: 'too_long' }
  return { code: 'forbidden_char' }
}

function problemMessage(problem: RowProblem): string {
  switch (problem.code) {
    case 'empty':
      return '문장을 입력하거나 이 줄을 삭제해 주세요.'
    case 'too_short':
      return `${PHRASE_MIN_LENGTH}자 이상 입력해 주세요.`
    case 'too_long':
      return `${PHRASE_MAX_LENGTH}자까지 입력할 수 있어요.`
    case 'forbidden_char':
      return '보이지 않는 특수 문자(제어·서식 문자)가 들어 있어요. 문장을 다시 입력해 주세요.'
    case 'duplicate':
      return `${problem.of + 1}번째 문장과 같아요(공백 정리 후). 같은 문장은 한 번만 넣을 수 있어요.`
  }
}

/** 노출 문장 수 입력값(글자) → 숫자. 비어 있으면 NaN */
function parseCount(text: string): number {
  const t = text.trim()
  return t === '' ? Number.NaN : Number(t)
}

interface Check {
  /** 줄마다 공백을 정리한 글자 — 입력 순서 그대로 */
  tidied: string[]
  /** 줄마다 문제(없으면 null) — 입력 순서 그대로 */
  problems: (RowProblem | null)[]
  visibleCount: number
  visibleValid: boolean
  /** 정리한 게임 이름(null = 기본 이름), 규칙에 맞지 않으면 undefined */
  title: string | null | undefined
  /** 모두 통과하면 저장할 값(저장 시각 제외), 아니면 null */
  value: Omit<TypingSettings, 'updatedAt'> | null
  /** 저장을 눌렀는데 걸렸을 때 한 줄 안내 */
  summary: string
}

// 저장 전 검사: 줄마다 cleanPhrase 통과, 정리한 뒤 중복 없음, 1~30개, 노출 수 1~문장 수.
function checkDraft(draft: Draft): Check {
  const tidied = draft.rows.map((r) => tidy(r.text))
  const firstSeen = new Map<string, number>()
  const phrases: string[] = []
  const problems = draft.rows.map((row, i): RowProblem | null => {
    const phrase = cleanPhrase(row.text)
    if (phrase === null) return invalidReason(row.text)
    const first = firstSeen.get(phrase)
    if (first !== undefined) return { code: 'duplicate', of: first }
    firstSeen.set(phrase, i)
    phrases.push(phrase)
    return null
  })
  const n = draft.rows.length
  const visibleCount = parseCount(draft.visibleText)
  const visibleValid = Number.isInteger(visibleCount) && visibleCount >= 1 && visibleCount <= n
  const listOk = n >= 1 && n <= MAX_PHRASES
  const rowsOk = problems.every((p) => p === null)
  const title = cleanTitle(draft.title)

  const parts: string[] = []
  if (title === undefined) parts.push(`게임 이름은 ${TITLE_MAX_LENGTH}자까지, 보이지 않는 특수 문자 없이 입력해 주세요.`)
  if (n === 0) parts.push('문장을 1개 이상 넣어 주세요.')
  if (n > MAX_PHRASES) parts.push(`문장은 ${MAX_PHRASES}개까지예요.`)
  const bad = problems.flatMap((p, i) => (p ? [`${i + 1}번째`] : []))
  if (bad.length > 0) parts.push(`${bad.join('·')} 문장을 고쳐 주세요.`)
  if (!visibleValid && n > 0) parts.push(`노출 문장 수는 1부터 ${n}까지의 숫자로 정해 주세요.`)

  return {
    tidied,
    problems,
    visibleCount,
    visibleValid,
    title,
    value:
      listOk && rowsOk && visibleValid && title !== undefined
        ? { title, phrases, visibleCount, profileTiming: draft.profileTiming, hidden: draft.hidden }
        : null,
    summary: parts.join(' '),
  }
}

const hiddenKeyOf = (h: HiddenName) => `${h.p}|${nameKey(h.n)}`
const hiddenListKey = (list: readonly HiddenName[]) => JSON.stringify(list.map((h) => [h.p, h.n]))

/** 지금 고치는 값이 마지막으로 불러온(저장된) 값과 다른지 */
function isChanged(base: TypingSettings, draft: Draft, check: Check): boolean {
  if (check.title === undefined || check.title !== base.title) return true
  const phrases = check.tidied
  if (phrases.length !== base.phrases.length || phrases.some((p, i) => p !== base.phrases[i])) return true
  if (!check.visibleValid || check.visibleCount !== base.visibleCount) return true
  if (draft.profileTiming !== base.profileTiming) return true
  return hiddenListKey(draft.hidden) !== hiddenListKey(base.hidden)
}

interface PhraseOption {
  phrase: string
  label: string
}

/** 랭킹을 볼 문장 목록: 지금 초안의 (검사를 통과한) 문장 + 저장된 목록에만 있는 문장 */
function phraseOptions(check: Check, saved: readonly string[]): PhraseOption[] {
  const seen = new Set<string>()
  const options: PhraseOption[] = []
  check.tidied.forEach((phrase, i) => {
    if (check.problems[i] !== null || seen.has(phrase)) return
    seen.add(phrase)
    const notes = [
      check.visibleValid && i >= check.visibleCount ? '숨김 — 팬 화면에 안 보임' : '',
      saved.includes(phrase) ? '' : '새 문장',
    ].filter(Boolean)
    options.push({ phrase, label: `${i + 1}. ${phrase}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}` })
  })
  for (const phrase of saved) {
    if (seen.has(phrase)) continue
    seen.add(phrase)
    options.push({ phrase, label: `${phrase} (저장된 목록에만 있음 — 초안에서 뺌)` })
  }
  return options
}

type SaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'conflict'; at: string | null }

const TIMING_OPTIONS: { value: ProfileTiming; label: string; hint: string }[] = [
  {
    value: 'enter',
    label: '들어오자마자 (기본)',
    hint: "로그인한 팬은 바로 '(나)'·'내 N위'가 보이고, 로그인 안 한 방문자에게는 사이트가 로그인 팝업을 띄울 수 있어요.",
  },
  {
    value: 'finish',
    label: '다 친 뒤',
    hint: '들어올 때 팝업이 없어요. 문장을 다 치면 그때부터 내 순위가 보여요.',
  },
]

// ── 랭킹 이름 숨기기 ────────────────────────────────────────────────────

const cellStyle: CSSProperties = {
  ...textStyle('13/body/reg'),
  color: cssVar('text/primary'),
  padding: '10px 8px',
  borderTop: `1px solid ${cssVar('border/divider-a')}`,
  verticalAlign: 'middle',
}
const headStyle: CSSProperties = { ...textStyle('12/body/bold'), color: cssVar('text/sub-a'), padding: '8px', textAlign: 'left', whiteSpace: 'nowrap' }

interface BoardResult {
  phrase: string
  tick: number
  board: PhraseBoard | null
  error: string | null
}

function HiddenNames({
  options,
  initialPhrase,
  hidden,
  savedHidden,
  phraseLabel,
  onLearn,
  onHide,
  onUnhide,
}: {
  options: PhraseOption[]
  initialPhrase: string | null
  hidden: HiddenName[]
  savedHidden: HiddenName[]
  phraseLabel: (p: string) => string
  /** 랭킹 서버가 알려 준 문장 id — 숨긴 이름 목록에 문장 이름을 붙이는 데 쓴다(바뀌지 않는 함수여야 한다) */
  onLearn: (phraseId: string, phrase: string) => void
  onHide: (entry: HiddenName) => void
  onUnhide: (index: number) => void
}) {
  const [chosen, setChosen] = useState<string | null>(initialPhrase)
  // 고른 문장을 초안에서 고치면 선택이 풀린다(입력할 때마다 랭킹 서버를 부르지 않게 다른 문장으로 옮겨 가지 않는다).
  const selected = chosen !== null && options.some((o) => o.phrase === chosen) ? chosen : null
  const [tick, setTick] = useState(0)
  const [result, setResult] = useState<BoardResult | null>(null)

  useEffect(() => {
    if (selected === null) return
    let current = true
    fetchBoards([selected], BOARD_LIMIT)
      .then((boards) => {
        if (!current) return
        setResult({ phrase: selected, tick, board: boards[0], error: null })
        onLearn(boards[0].phraseId, boards[0].phrase)
      })
      .catch((err: unknown) => {
        if (current) setResult({ phrase: selected, tick, board: null, error: describeRankingError(err) })
      })
    return () => {
      current = false
    }
  }, [selected, tick, onLearn])

  // 같은 문장의 이전 결과는 새로 불러오는 동안에도 보여 준다.
  const shown = result !== null && result.phrase === selected ? result : null
  const loading = selected !== null && (shown === null || shown.tick !== tick)
  const board = shown?.board ?? null
  const full = hidden.length >= MAX_HIDDEN
  const savedKeys = new Set(savedHidden.map(hiddenKeyOf))

  const statusText =
    selected === null
      ? ''
      : loading
        ? '기록을 불러오는 중…'
        : shown?.error
          ? shown.error
          : board
            ? board.ranking.length === 0
              ? '아직 이 문장의 기록이 없어요.'
              : `위에서 ${board.ranking.length}명까지 보여요(최대 ${BOARD_LIMIT}명).`
            : ''

  return (
    <Section
      title="랭킹 이름 숨기기"
      hint="숨기면 팬 화면 순위에서 빠지고 아래 순위가 한 칸씩 올라가요. 기록은 랭킹 서버에 남아요. 같은 이름을 쓰는 다른 사람도 함께 숨겨져요."
    >
      {options.length === 0 ? (
        <p style={hintStyle}>랭킹을 볼 수 있는 문장이 없어요. 위 문장 목록을 먼저 고쳐 주세요.</p>
      ) : (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <label style={{ display: 'block', flex: '1 1 320px', minWidth: 0 }}>
            <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), display: 'block', marginBottom: 6 }}>문장</span>
            <select value={selected ?? ''} onChange={(e) => setChosen(e.target.value === '' ? null : e.target.value)} style={inputStyle}>
              {selected === null && (
                <option value="" disabled>
                  랭킹을 볼 문장을 골라 주세요
                </option>
              )}
              {options.map((o) => (
                <option key={o.phrase} value={o.phrase}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            style={buttonStyle('secondary', selected === null || loading)}
            disabled={selected === null || loading}
            onClick={() => setTick((t) => t + 1)}
          >
            새로 불러오기
          </button>
        </div>
      )}

      <p
        role="status"
        aria-live="polite"
        style={{ ...textStyle('13/body/med'), color: shown?.error && !loading ? cssVar('text/red') : cssVar('text/secondary'), margin: statusText ? '0 0 8px' : 0 }}
      >
        {statusText}
      </p>
      {shown?.error && !loading && <p style={{ ...hintStyle, margin: '0 0 12px' }}>숨긴 이름 목록 정리와 다른 설정의 편집·저장은 그대로 할 수 있어요.</p>}
      {full && <p style={{ ...errorTextStyle, margin: '0 0 8px' }}>숨긴 이름이 {MAX_HIDDEN}개라 더 숨길 수 없어요. 아래 목록에서 몇 개를 해제해 주세요.</p>}

      {board && board.ranking.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse' }}>
            <caption style={srOnly}>{`"${board.phrase}" 랭킹`}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ ...headStyle, textAlign: 'right' }}>
                  순위
                </th>
                <th scope="col" style={headStyle}>
                  닉네임
                </th>
                <th scope="col" style={{ ...headStyle, textAlign: 'right' }}>
                  타수(분당)
                </th>
                <th scope="col" style={headStyle}>
                  숨기기
                </th>
              </tr>
            </thead>
            <tbody>
              {board.ranking.map((row, i) => {
                const name = row.nickname.normalize('NFC').trim()
                const key = nameKey(name)
                const hiddenAll = key !== '' && hidden.some((h) => h.p === ALL_PHRASES && nameKey(h.n) === key)
                const hiddenHere = key !== '' && hidden.some((h) => h.p === board.phraseId && nameKey(h.n) === key)
                // typingSettings.ts가 받아 주는 이름만 숨길 수 있다(비어 있거나 너무 긴 이름은 저장할 때 빠진다).
                const storable = name !== '' && lengthOf(name) <= NICKNAME_MAX_LENGTH
                const label = name || '(이름 없음)'
                return (
                  <tr key={`${row.rank}-${i}`}>
                    <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{row.rank}</td>
                    <td style={{ ...cellStyle, overflowWrap: 'anywhere', minWidth: 120 }}>
                      <span style={{ marginRight: 6, color: hiddenAll || hiddenHere ? cssVar('text/sub-a') : cssVar('text/primary') }}>{label}</span>
                      {hiddenAll ? <Badge tone="grey">숨김 · 모든 문장</Badge> : hiddenHere ? <Badge tone="grey">숨김 · 이 문장</Badge> : null}
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{row.cpm}</td>
                    <td style={cellStyle}>
                      {storable ? (
                        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            aria-label={`${row.rank}위 ${label} 이 문장에서 숨기기`}
                            disabled={hiddenAll || hiddenHere || full}
                            style={buttonStyle('secondary', hiddenAll || hiddenHere || full, true)}
                            onClick={() => onHide({ p: board.phraseId, n: name })}
                          >
                            이 문장에서 숨기기
                          </button>
                          <button
                            type="button"
                            aria-label={`${row.rank}위 ${label} 모든 문장에서 숨기기`}
                            disabled={hiddenAll || full}
                            style={buttonStyle('secondary', hiddenAll || full, true)}
                            onClick={() => onHide({ p: ALL_PHRASES, n: name })}
                          >
                            모든 문장에서 숨기기
                          </button>
                        </span>
                      ) : (
                        <span style={{ ...textStyle('12/body/reg'), color: cssVar('text/sub-a') }}>
                          이름이 비었거나 {NICKNAME_MAX_LENGTH}자를 넘어 숨길 수 없어요
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <h3 style={{ ...textStyle('14/title/med'), color: cssVar('text/primary'), margin: '20px 0 8px' }}>
        숨긴 이름 ({hidden.length}/{MAX_HIDDEN})
      </h3>
      {hidden.length === 0 ? (
        <p style={hintStyle}>숨긴 이름이 없어요.</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {hidden.map((h, i) => {
            const where = phraseLabel(h.p)
            return (
              <li
                key={hiddenKeyOf(h)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: cssVar('bg/grouped-strong-weak'),
                  border: `1px solid ${cssVar('border/divider-a')}`,
                }}
              >
                <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), overflowWrap: 'anywhere' }}>{h.n}</span>
                <span style={{ ...textStyle('12/body/reg'), color: cssVar('text/sub-a'), flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>
                  {where}
                </span>
                {!savedKeys.has(hiddenKeyOf(h)) && <Badge tone="yellow">저장 전</Badge>}
                <button
                  type="button"
                  aria-label={`${h.n} 숨김 해제 (${where})`}
                  style={buttonStyle('secondary', false, true)}
                  onClick={() => onUnhide(i)}
                >
                  숨김 해제
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <p style={{ ...hintStyle, margin: '12px 0 0' }}>숨기기와 해제도 다른 설정처럼 아래 저장 바에서 저장해야 팬 화면에 반영돼요.</p>
    </Section>
  )
}

// ── 설정 편집 ───────────────────────────────────────────────────────────

function Editor({ initial, onReload }: { initial: StoredTypingSettings; onReload: () => void }) {
  const baseId = useId()
  const local = isLocalPreview()
  const [stored, setStored] = useState<StoredTypingSettings>(initial)
  const [draft, setDraft] = useState<Draft>(() => draftOf(baseOf(initial)))
  const [attempted, setAttempted] = useState(false)
  const [status, setStatus] = useState<SaveStatus>({ kind: 'idle' })
  const [focusUid, setFocusUid] = useState<string | null>(null)
  // 문장 id → 문장 글자. 숨긴 이름 목록에 문장 이름을 붙인다.
  const [idNames, setIdNames] = useState<Record<string, string>>({})
  const uidSeq = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const base = baseOf(stored)
  const firstSave = !stored.exists || stored.settings === null
  const saving = status.kind === 'saving'
  const check = checkDraft(draft)
  const { visibleCount, visibleValid } = check
  const n = draft.rows.length
  const dirty = isChanged(base, draft, check)
  const canSave = !saving && (dirty || firstSave)
  const validPhrases = check.tidied.filter((_, i) => check.problems[i] === null)

  const learn = useCallback((id: string, phrase: string) => {
    setIdNames((prev) => (prev[id] === phrase ? prev : { ...prev, [id]: phrase }))
  }, [])

  // 랭킹을 부르지 않아도 문장 이름을 붙일 수 있게, 아는 문장의 id를 이 브라우저에서 서버와 같은 규칙으로 계산해 둔다.
  // (정리한 문장에는 줄바꿈이 없어 줄바꿈으로 이어 붙여 하나의 값으로 비교한다.)
  const knownPhrases = Array.from(new Set([...base.phrases, ...validPhrases, ...DEFAULT_PHRASES])).join('\n')
  useEffect(() => {
    let current = true
    const list = knownPhrases.split('\n').filter((p) => p !== '')
    Promise.all(list.map(async (phrase) => ({ phrase, id: await phraseIdOf(phrase) })))
      .then((pairs) => {
        if (!current) return
        setIdNames((prev) => {
          const fresh = pairs.filter((x): x is { phrase: string; id: string } => x.id !== null && prev[x.id] !== x.phrase)
          if (fresh.length === 0) return prev
          const next = { ...prev }
          for (const x of fresh) next[x.id] = x.phrase
          return next
        })
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [knownPhrases])

  const update = (fn: (d: Draft) => Draft) => {
    setDraft(fn)
    setStatus({ kind: 'idle' })
  }

  const setText = (uid: string, text: string) => update((d) => ({ ...d, rows: d.rows.map((r) => (r.uid === uid ? { ...r, text } : r)) }))

  const move = (index: number, delta: number) =>
    update((d) => {
      const target = index + delta
      if (target < 0 || target >= d.rows.length) return d
      const rows = [...d.rows]
      ;[rows[index], rows[target]] = [rows[target], rows[index]]
      return { ...d, rows }
    })

  const remove = (index: number) =>
    update((d) => {
      if (d.rows.length <= 1) return d
      const rows = d.rows.filter((_, i) => i !== index)
      const v = parseCount(d.visibleText)
      // 줄이 줄어 노출 수가 목록보다 커지면 목록 끝까지로 맞춘다.
      const visibleText = Number.isInteger(v) && v > rows.length ? String(rows.length) : d.visibleText
      return { ...d, rows, visibleText }
    })

  const add = () => {
    if (draft.rows.length >= MAX_PHRASES) return
    uidSeq.current += 1
    const uid = `n${uidSeq.current}`
    setFocusUid(uid)
    update((d) => ({ ...d, rows: [...d.rows, { uid, text: '', originalText: null }] }))
  }

  const stepVisible = (delta: number) => {
    const from = visibleValid ? visibleCount : Math.min(Math.max(Math.round(visibleCount) || 1, 1), Math.max(n, 1))
    update((d) => ({ ...d, visibleText: String(Math.min(Math.max(from + delta, 1), Math.max(n, 1))) }))
  }

  const hide = (entry: HiddenName) =>
    update((d) => {
      const key = hiddenKeyOf(entry)
      if (d.hidden.length >= MAX_HIDDEN || d.hidden.some((h) => hiddenKeyOf(h) === key)) return d
      return { ...d, hidden: [...d.hidden, entry] }
    })

  const unhide = (index: number) => update((d) => ({ ...d, hidden: d.hidden.filter((_, i) => i !== index) }))

  const revert = () => {
    setDraft(draftOf(base))
    setAttempted(false)
    setFocusUid(null)
    setStatus({ kind: 'idle' })
  }

  const save = async (force = false) => {
    setAttempted(true)
    if (!check.value) {
      setStatus({ kind: 'invalid', message: check.summary })
      return
    }
    const next: TypingSettings = { ...check.value, updatedAt: new Date().toISOString() }
    setStatus({ kind: 'saving' })
    try {
      const outcome = await writeTypingSettings(next, snapshotOf(stored), force)
      if (!alive.current) return
      if (!outcome.ok) {
        setStatus({ kind: 'conflict', at: outcome.at })
        return
      }
      setStored(outcome.stored)
      setDraft(draftOf(baseOf(outcome.stored)))
      setAttempted(false)
      setFocusUid(null)
      setStatus({ kind: 'saved' })
    } catch (err) {
      if (!alive.current) return
      setStatus({ kind: 'error', message: describeStorageError(err, 'write') })
    }
  }

  const draftPhraseSet = new Set(validPhrases)
  const phraseLabel = (p: string): string => {
    if (p === ALL_PHRASES) return '모든 문장'
    const phrase = idNames[p]
    if (phrase === undefined) return `지금 목록에 없는 문장 (id ${p})`
    return draftPhraseSet.has(phrase) ? `"${phrase}"` : `"${phrase}" (지금 목록에 없음)`
  }

  const statusColor =
    status.kind === 'error' || status.kind === 'invalid' || status.kind === 'conflict'
      ? cssVar('text/red')
      : status.kind === 'saved'
        ? cssVar('text/green')
        : cssVar('text/secondary')

  const idleText = firstSave
    ? dirty
      ? '저장하지 않은 변경이 있어요. 저장하면 팬 화면이 이 설정을 써요.'
      : '아직 저장하지 않았어요. 저장하면 팬 화면이 이 설정을 써요.'
    : dirty
      ? '저장하지 않은 변경이 있어요.'
      : '변경 사항이 없어요.'

  return (
    <div>
      {stored.exists && stored.settings !== null ? (
        <p style={{ ...textStyle('13/body/med'), color: cssVar('text/sub-a'), margin: '0 0 16px' }}>
          마지막 저장: {stored.settings.updatedAt ? formatLocalTime(stored.settings.updatedAt) : '시각 정보 없음'}
        </p>
      ) : stored.exists ? (
        <p style={noticeStyle}>
          저장된 설정을 읽을 수 없어요(문장이 없거나 모양이 달라요) — 팬 화면은 지금 랭킹 서버의 기본 문장을 쓰는 중이에요. 아래는 기본 문장{' '}
          {DEFAULT_PHRASES.length}개로 채운 초안이에요. 저장하면 이 설정으로 바뀌어요.
        </p>
      ) : (
        <p style={noticeStyle}>
          아직 저장한 적이 없어요 — 랭킹 서버의 기본 문장 {DEFAULT_PHRASES.length}개를 쓰는 중이에요. 아래는 그 {DEFAULT_PHRASES.length}개로 채운
          초안이에요. 저장하면 팬 화면이 이 설정을 써요.
        </p>
      )}
      {local && (
        <p style={{ ...hintStyle, margin: '0 0 16px' }}>
          로컬 미리보기: 운영자 로그인이 없어 b.stage 저장소 대신 이 브라우저(localStorage)에 저장해요.
        </p>
      )}

      {/* 저장하는 동안에는 입력을 잠근다(저장 결과로 화면을 다시 채우므로 그 사이 입력이 사라지지 않게). */}
      <fieldset disabled={saving} style={{ border: 'none', margin: 0, padding: 0, minWidth: 0 }}>
        <legend style={srOnly}>가사 빨리 치기 설정</legend>
        <Section title="게임 이름" hint="팬 시작 화면 맨 위 제목이에요. 입력한 그대로 보여요(뒤에 아무것도 붙지 않아요). 비워 두면 기본 제목('가사 빨리 치기 ⌨️ 실시간 랭킹')을 써요.">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              aria-label="게임 이름"
              aria-invalid={check.title === undefined ? true : undefined}
              aria-describedby={check.title === undefined ? `${baseId}-title-msg` : undefined}
              value={draft.title}
              maxLength={TITLE_MAX_LENGTH * 2}
              placeholder="가사 빨리 치기"
              onChange={(e) => update((d) => ({ ...d, title: e.target.value }))}
              style={{ ...inputStyle, flex: '1 1 260px', width: 'auto', minWidth: 0 }}
            />
            <span
              style={{
                ...textStyle('12/body/med'),
                color: lengthOf(tidy(draft.title)) > TITLE_MAX_LENGTH ? cssVar('text/red') : cssVar('text/sub-a'),
                minWidth: 40,
                textAlign: 'right',
              }}
            >
              <span style={srOnly}>글자 수 </span>
              {lengthOf(tidy(draft.title))}/{TITLE_MAX_LENGTH}
            </span>
          </div>
          {check.title === undefined && (
            <p id={`${baseId}-title-msg`} style={errorTextStyle}>
              {TITLE_MAX_LENGTH}자까지, 보이지 않는 특수 문자(제어·서식 문자) 없이 입력해 주세요.
            </p>
          )}
          <p style={{ ...hintStyle, margin: '8px 0 0' }}>
            {check.title
              ? `팬 화면 제목: “${check.title}” (영어 등 다른 언어 화면에서도 이 이름을 그대로 써요)`
              : '팬 화면 제목: “가사 빨리 치기 ⌨️ 실시간 랭킹” (기본 제목 — 영어 화면에서는 영어 기본 제목)'}
          </p>
        </Section>
        <Section
          title={`문장 목록 (${n}/${MAX_PHRASES})`}
          hint={
            <>
              위에서부터 순서대로 팬 시작 화면의 문장 상자 순서가 돼요. 문장마다 랭킹이 따로 있어요. 목록에서 빼도 랭킹 서버의 기록은 남아요(같은
              문장을 다시 넣으면 그 랭킹이 다시 보여요).
            </>
          }
        >
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {draft.rows.map((row, i) => {
              const length = lengthOf(check.tidied[i])
              const problem = check.problems[i]
              const message = problem !== null && (attempted || LIVE_PROBLEMS.has(problem.code)) ? problemMessage(problem) : null
              const edited = row.originalText !== null && check.tidied[i] !== row.originalText
              const hiddenRow = visibleValid && i >= visibleCount
              const messageId = `${baseId}-${row.uid}-msg`
              const noteId = `${baseId}-${row.uid}-note`
              const describedBy = [message ? messageId : '', edited ? noteId : ''].filter(Boolean).join(' ') || undefined
              return (
                <li key={row.uid}>
                  {visibleValid && i === visibleCount && (
                    <div
                      style={{
                        ...textStyle('12/body/med'),
                        color: cssVar('text/sub-a'),
                        borderTop: `1px dashed ${cssVar('border/strong-a')}`,
                        padding: '8px 0 0',
                        margin: '4px 0 0',
                      }}
                    >
                      여기부터는 팬 화면에 보이지 않아요(숨김)
                    </div>
                  )}
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: cssVar('bg/grouped-strong-weak'),
                      border: message ? `1px solid ${cssVar('border/red')}` : `1px ${hiddenRow ? 'dashed' : 'solid'} ${cssVar('border/divider-a')}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ ...textStyle('12/body/bold'), color: cssVar('text/sub-a'), width: 20, textAlign: 'right' }}>{i + 1}</span>
                      <input
                        aria-label={`${i + 1}번째 문장`}
                        aria-invalid={message ? true : undefined}
                        aria-describedby={describedBy}
                        value={row.text}
                        maxLength={PHRASE_MAX_LENGTH * 2}
                        placeholder="팬이 따라 칠 문장"
                        autoFocus={row.uid === focusUid}
                        onChange={(e) => setText(row.uid, e.target.value)}
                        style={{ ...inputStyle, flex: '1 1 260px', width: 'auto', minWidth: 0, background: cssVar('bg/base') }}
                      />
                      <span
                        style={{
                          ...textStyle('12/body/med'),
                          color: length > PHRASE_MAX_LENGTH ? cssVar('text/red') : cssVar('text/sub-a'),
                          minWidth: 40,
                          textAlign: 'right',
                        }}
                      >
                        <span style={srOnly}>글자 수 </span>
                        {length}/{PHRASE_MAX_LENGTH}
                      </span>
                      {row.originalText === null ? <Badge tone="blue">새 문장</Badge> : edited ? <Badge tone="yellow">새 랭킹</Badge> : null}
                      {hiddenRow && <Badge tone="grey">숨김</Badge>}
                      <span style={{ display: 'inline-flex', gap: 4, marginLeft: 'auto' }}>
                        <button
                          type="button"
                          aria-label={`${i + 1}번째 문장 위로 옮기기`}
                          disabled={i === 0}
                          style={buttonStyle('secondary', i === 0, true)}
                          onClick={() => move(i, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`${i + 1}번째 문장 아래로 옮기기`}
                          disabled={i === n - 1}
                          style={buttonStyle('secondary', i === n - 1, true)}
                          onClick={() => move(i, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          aria-label={`${i + 1}번째 문장 삭제`}
                          disabled={n <= 1}
                          style={buttonStyle('danger', n <= 1, true)}
                          onClick={() => remove(i)}
                        >
                          삭제
                        </button>
                      </span>
                    </div>
                    {edited && (
                      <p
                        id={noteId}
                        style={{
                          ...textStyle('12/body/reg'),
                          color: cssVar('text/primary'),
                          background: cssVar('surface/form-yellow-weak-a'),
                          borderRadius: 6,
                          padding: '6px 8px',
                          margin: '8px 0 0',
                        }}
                      >
                        문장을 고치면 그 문장의 랭킹이 새로 시작돼요.
                      </p>
                    )}
                    {message && (
                      <p id={messageId} style={errorTextStyle}>
                        {message}
                      </p>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
            <button type="button" style={buttonStyle('secondary', n >= MAX_PHRASES)} disabled={n >= MAX_PHRASES} onClick={add}>
              문장 추가
            </button>
            <span style={{ ...textStyle('12/body/reg'), color: cssVar('text/sub-a') }}>
              {n >= MAX_PHRASES
                ? `문장은 ${MAX_PHRASES}개까지 넣을 수 있어요.`
                : `문장 하나는 ${PHRASE_MIN_LENGTH}~${PHRASE_MAX_LENGTH}자(공백 포함), 최대 ${MAX_PHRASES}개까지예요.`}
            </span>
          </div>
        </Section>

        <Section title="노출 문장 수">
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              aria-label="노출 문장 수 1 줄이기"
              disabled={!visibleValid || visibleCount <= 1}
              style={buttonStyle('secondary', !visibleValid || visibleCount <= 1)}
              onClick={() => stepVisible(-1)}
            >
              −
            </button>
            <label style={{ display: 'block' }}>
              <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), display: 'block', marginBottom: 6 }}>노출 문장 수</span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={Math.max(n, 1)}
                step={1}
                value={draft.visibleText}
                aria-invalid={visibleValid ? undefined : true}
                onChange={(e) => update((d) => ({ ...d, visibleText: e.target.value }))}
                style={{ ...inputStyle, width: 88, textAlign: 'center' }}
              />
            </label>
            <button
              type="button"
              aria-label="노출 문장 수 1 늘리기"
              disabled={visibleValid && visibleCount >= n}
              style={buttonStyle('secondary', visibleValid && visibleCount >= n)}
              onClick={() => stepVisible(1)}
            >
              +
            </button>
            <span style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary'), alignSelf: 'center' }}>/ 전체 {n}개</span>
          </div>
          {visibleValid ? (
            <p style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary'), margin: '10px 0 0' }}>
              목록의 앞에서부터 {visibleCount}개를 팬 화면에 보여 줘요.
              {visibleCount < n && ` ${visibleCount}번째 뒤의 ${n - visibleCount}개는 위 목록에 "숨김"으로 표시되고, 기록은 그대로 남아요.`}
            </p>
          ) : (
            <p style={errorTextStyle}>노출 문장 수는 1부터 {n}까지의 숫자로 정해 주세요.</p>
          )}
        </Section>

        <Section title="내 순위 표시 시점" hint="팬이 자기 순위('(나)'·'내 N위')를 언제부터 보게 할지 정해요.">
          <div role="radiogroup" aria-label="내 순위 표시 시점">
            {TIMING_OPTIONS.map((option) => (
              <label key={option.value} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '6px 0', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name={`${baseId}-profile-timing`}
                  value={option.value}
                  checked={draft.profileTiming === option.value}
                  onChange={() => update((d) => ({ ...d, profileTiming: option.value }))}
                  style={{ width: 18, height: 18, marginTop: 2, accentColor: BRAND, cursor: 'pointer' }}
                />
                <span>
                  <span style={{ ...textStyle('14/title/med'), color: cssVar('text/primary'), display: 'block' }}>{option.label}</span>
                  <span style={{ ...textStyle('12/body/reg'), color: cssVar('text/sub-a'), display: 'block' }}>{option.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <p style={{ ...hintStyle, margin: '8px 0 0' }}>다 치면 최고 기록은 자동으로 올라가요.</p>
        </Section>

        <HiddenNames
          options={phraseOptions(check, base.phrases)}
          initialPhrase={base.phrases[0] ?? null}
          hidden={draft.hidden}
          savedHidden={firstSave ? [] : base.hidden}
          phraseLabel={phraseLabel}
          onLearn={learn}
          onHide={hide}
          onUnhide={unhide}
        />
      </fieldset>

      {/* 저장 바 */}
      <div
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 1,
          marginBottom: 16,
          padding: '12px 16px',
          background: cssVar('bg/base'),
          border: `1px solid ${cssVar('border/default-a')}`,
          borderRadius: 12,
          boxShadow: shadow['default-large'],
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span role="status" aria-live="polite" style={{ ...textStyle('13/body/med'), color: statusColor, flex: 1, minWidth: 200 }}>
          {status.kind === 'saving' && '저장 중…'}
          {status.kind === 'saved' &&
            (local ? '저장했어요 — 로컬 미리보기라 이 브라우저(localStorage)에만 저장했어요.' : '저장했어요 — 팬 화면에는 1분 안에 반영돼요.')}
          {status.kind === 'invalid' && `저장하지 않았어요. ${status.message}`}
          {status.kind === 'error' && `저장하지 못했어요. ${status.message}`}
          {status.kind === 'conflict' &&
            `다른 운영자가 먼저 바꿨어요${status.at ? ` (${formatLocalTime(status.at)} 저장)` : ''}. 다시 불러오면 지금 고친 내용은 사라져요.`}
          {status.kind === 'idle' && idleText}
        </span>
        {status.kind === 'conflict' ? (
          <>
            <button type="button" style={buttonStyle('secondary')} onClick={onReload}>
              다시 불러오기
            </button>
            <button type="button" style={buttonStyle('primary')} onClick={() => save(true)}>
              그래도 저장
            </button>
          </>
        ) : (
          <>
            <button type="button" style={buttonStyle('ghost', !dirty || saving)} disabled={!dirty || saving} onClick={revert}>
              되돌리기
            </button>
            <button type="button" style={buttonStyle('primary', !canSave)} disabled={!canSave} onClick={() => save()}>
              {saving ? '저장 중…' : '저장'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// ── 화면 ────────────────────────────────────────────────────────────────

interface LoadResult {
  tick: number
  stored: StoredTypingSettings | null
  error: string | null
}

export default function TypingGameSettings() {
  // 다시 불러올 때마다 올린다 — 결과의 tick이 같아야 그 결과를 쓴다(늦게 도착한 이전 응답은 버린다).
  const [loadTick, setLoadTick] = useState(0)
  const [loaded, setLoaded] = useState<LoadResult | null>(null)

  useEffect(() => {
    let current = true
    readTypingSettings()
      .then((stored) => {
        if (current) setLoaded({ tick: loadTick, stored, error: null })
      })
      .catch((err: unknown) => {
        if (current) setLoaded({ tick: loadTick, stored: null, error: describeStorageError(err) })
      })
    return () => {
      current = false
    }
  }, [loadTick])

  const reload = useCallback(() => setLoadTick((t) => t + 1), [])
  const ready = loaded !== null && loaded.tick === loadTick ? loaded : null

  const shell: CSSProperties = { maxWidth: 960, margin: '0 auto', padding: '24px 20px 80px', boxSizing: 'border-box' }

  return (
    <div className="tgs" style={shell}>
      <style>{SCOPE_CSS}</style>
      <h1 style={{ ...textStyle('20/title/bold'), color: cssVar('text/primary'), margin: '0 0 4px' }}>가사 빨리 치기 관리</h1>
      <p style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary'), margin: '0 0 8px' }}>
        팬 사이트의 "가사 빨리 치기" 미니게임에 나오는 문장과 화면 설정을 관리해요. 설정은 b.stage 저장소에 운영자 계정으로 저장되고, 팬 화면이 그
        값을 읽어요. 랭킹 기록은 랭킹 서버에서 읽기만 해요.
      </p>

      {ready === null ? (
        <p role="status" style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary') }}>
          설정을 불러오는 중…
        </p>
      ) : ready.stored === null ? (
        <section style={cardStyle}>
          <p role="alert" style={{ ...textStyle('13/body/med'), color: cssVar('text/red'), margin: '0 0 12px' }}>
            설정을 불러오지 못했어요. {ready.error}
          </p>
          <button type="button" style={buttonStyle('secondary')} onClick={reload}>
            다시 시도
          </button>
        </section>
      ) : (
        <Editor key={loadTick} initial={ready.stored} onReload={reload} />
      )}
    </div>
  )
}
