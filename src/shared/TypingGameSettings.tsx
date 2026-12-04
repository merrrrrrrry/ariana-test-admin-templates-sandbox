import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cssVar, shadow, textStyle } from '@bstage-sdk/design/admin'
import {
  RANKING_LIMIT,
  TypingAdminError,
  checkDraft,
  checkKeyFormat,
  deleteRecord,
  describeError,
  draftProblemSummary,
  fetchConfig,
  fetchRanking,
  formatLocalTime,
  formatSeconds,
  isDraftChanged,
  keyProblemMessage,
  parseCount,
  phraseLength,
  phraseProblemMessage,
  saveConfig,
  type AdminConfig,
  type AdminPhrase,
  type AdminRanking,
  type PhraseProblemCode,
  type ProfileTiming,
} from './typingAdmin'

// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 관리 — 어드민 설정 화면.
// 팬 사이트의 "가사 빨리 치기"(유저 레포 /minigame-typing)가 쓰는 랭킹 서버를 직접 부른다(b.stage 게이트웨이 아님).
// 관리 키는 운영자가 입력하고 이 화면의 메모리(React 상태)에만 둔다 — 브라우저 저장소·주소·콘솔에 남기지 않고 다시 보여 주지도 않는다.
// HTTP 호출·검사 규칙은 typingAdmin.ts.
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

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid'

function buttonStyle(kind: ButtonKind, disabled = false, small = false): CSSProperties {
  const solid = kind === 'primary' || kind === 'danger-solid'
  return {
    ...textStyle(small ? '12/body/med' : '13/body/med'),
    height: small ? 28 : 36,
    minWidth: small ? 28 : undefined,
    padding: small ? '0 8px' : '0 14px',
    borderRadius: 6,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    border: solid ? 'none' : `1px solid ${cssVar('border/default-a')}`,
    background:
      kind === 'primary' ? BRAND : kind === 'danger-solid' ? cssVar('surface/form-red') : kind === 'ghost' ? 'transparent' : cssVar('bg/base'),
    color: solid ? cssVar('bg/base') : kind === 'danger' ? cssVar('text/red') : cssVar('text/primary'),
    whiteSpace: 'nowrap',
  }
}

const hintStyle: CSSProperties = { ...textStyle('12/body/reg'), color: cssVar('text/sub-a'), margin: '4px 0 0' }
const errorTextStyle: CSSProperties = { ...textStyle('12/body/med'), color: cssVar('text/red'), margin: '6px 0 0' }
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

// ── 문장 목록 · 노출 수 · 내 순위 표시 시점 ───────────────────────────────

interface Row {
  /** React key — 순서를 바꿔도 입력칸이 그대로 따라가게 한다 */
  uid: string
  text: string
  /** 불러온(저장된) 문장이면 그 id와 글자, 새로 추가한 줄이면 null */
  originalId: string | null
  originalText: string | null
}

interface Draft {
  rows: Row[]
  /** 노출 문장 수 입력칸의 글자(입력 중에는 비어 있을 수 있어 글자로 둔다) */
  visibleText: string
  profileTiming: ProfileTiming
}

function draftOf(config: AdminConfig): Draft {
  return {
    rows: config.phrases.map((p) => ({ uid: `p-${p.phraseId}`, text: p.phrase, originalId: p.phraseId, originalText: p.phrase })),
    visibleText: String(config.visibleCount),
    profileTiming: config.profileTiming,
  }
}

type SaveStatus = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'invalid'; message: string } | { kind: 'error'; message: string }

// 입력하는 동안 바로 보여 줄 문제. 비어 있음·너무 짧음은 저장을 한 번 눌러 본 뒤에만 보여 준다(새 줄을 추가하자마자 빨간 글씨가 뜨지 않게).
const LIVE_PROBLEMS: ReadonlySet<PhraseProblemCode> = new Set(['too_long', 'forbidden_char', 'duplicate'])

const TIMING_OPTIONS: { value: ProfileTiming; label: string; hint: string }[] = [
  {
    value: 'enter',
    label: '들어오자마자 (기본)',
    hint: "로그인한 팬은 들어오자마자 '(나)'·'내 N위'가 보여요. 로그인 안 한 방문자에게는 사이트가 로그인 팝업을 띄워요.",
  },
  {
    value: 'finish',
    label: '문장을 다 친 뒤',
    hint: '들어올 때 팝업이 없어요. 첫 판을 다 치면 그때부터 내 순위가 보여요.',
  },
]

function PhraseEditor({ adminKey, config, onSaved }: { adminKey: string; config: AdminConfig; onSaved: (next: AdminConfig) => void }) {
  const limits = config.limits
  const baseId = useId()
  const [draft, setDraft] = useState<Draft>(() => draftOf(config))
  const [attempted, setAttempted] = useState(false)
  const [serverRow, setServerRow] = useState<{ uid: string; message: string } | null>(null)
  const [status, setStatus] = useState<SaveStatus>({ kind: 'idle' })
  const [focusUid, setFocusUid] = useState<string | null>(null)
  const uidSeq = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const saving = status.kind === 'saving'
  const n = draft.rows.length
  const visibleCount = parseCount(draft.visibleText)
  const visibleValid = Number.isInteger(visibleCount) && visibleCount >= 1 && visibleCount <= n
  const check = checkDraft({ phrases: draft.rows.map((r) => r.text), visibleCount, profileTiming: draft.profileTiming }, limits)
  const dirty = isDraftChanged(config, check.cleaned, visibleCount, draft.profileTiming)
  const recordsById = new Map(config.phrases.map((p) => [p.phraseId, p.records]))

  const update = (fn: (d: Draft) => Draft) => {
    setDraft(fn)
    setServerRow(null)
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
    if (draft.rows.length >= limits.maxPhrases) return
    uidSeq.current += 1
    const uid = `n${uidSeq.current}`
    setFocusUid(uid)
    update((d) => ({ ...d, rows: [...d.rows, { uid, text: '', originalId: null, originalText: null }] }))
  }

  const stepVisible = (delta: number) => {
    const base = visibleValid ? visibleCount : Math.min(Math.max(Math.round(visibleCount) || 1, 1), Math.max(n, 1))
    update((d) => ({ ...d, visibleText: String(Math.min(Math.max(base + delta, 1), Math.max(n, 1))) }))
  }

  const revert = () => {
    setDraft(draftOf(config))
    setAttempted(false)
    setServerRow(null)
    setFocusUid(null)
    setStatus({ kind: 'idle' })
  }

  const save = async () => {
    setAttempted(true)
    setServerRow(null)
    if (!check.body) {
      setStatus({ kind: 'invalid', message: draftProblemSummary(check, limits) })
      return
    }
    const rowsAtSave = draft.rows
    setStatus({ kind: 'saving' })
    try {
      const saved = await saveConfig(adminKey, check.body)
      if (!alive.current) return
      setDraft(draftOf(saved))
      setAttempted(false)
      setFocusUid(null)
      setStatus({ kind: 'saved' })
      onSaved(saved)
    } catch (err) {
      if (!alive.current) return
      const message = describeError(err)
      // 서버가 몇 번째 문장이 문제인지 알려 주면 그 줄을 표시한다(보낸 목록은 화면의 줄 순서 그대로다).
      if (err instanceof TypingAdminError && err.index !== undefined && rowsAtSave[err.index]) {
        setServerRow({ uid: rowsAtSave[err.index].uid, message })
      }
      setStatus({ kind: 'error', message })
    }
  }

  const statusColor =
    status.kind === 'error' || status.kind === 'invalid' ? cssVar('text/red') : status.kind === 'saved' ? cssVar('text/green') : cssVar('text/secondary')

  return (
    <div>
      {/* 저장하는 동안에는 입력을 잠근다(저장 결과로 화면을 다시 채우므로 그 사이 입력이 사라지지 않게). */}
      <fieldset disabled={saving} style={{ border: 'none', margin: 0, padding: 0, minWidth: 0 }}>
        <legend style={srOnly}>문장 설정</legend>
        <Section
          title={`문장 목록 (${n}/${limits.maxPhrases})`}
          hint={
            <>
              위에서부터 순서대로 팬 시작 화면의 문장 상자 순서가 돼요. 문장마다 랭킹이 따로 있어요. 목록에서 빼도 그 문장의 기록은 지워지지
              않아요(같은 문장을 다시 넣으면 그 랭킹이 다시 보여요).
            </>
          }
        >
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {draft.rows.map((row, i) => {
              const cleaned = check.cleaned[i]
              const length = phraseLength(cleaned)
              const problem = check.rowProblems[i]
              const showProblem = problem !== null && (attempted || LIVE_PROBLEMS.has(problem.code))
              const message = serverRow?.uid === row.uid ? serverRow.message : showProblem ? phraseProblemMessage(problem, limits) : null
              const edited = row.originalText !== null && cleaned !== row.originalText
              const hidden = visibleValid && i >= visibleCount
              const records = row.originalId !== null ? recordsById.get(row.originalId) : undefined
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
                      border: message ? `1px solid ${cssVar('border/red')}` : `1px ${hidden ? 'dashed' : 'solid'} ${cssVar('border/divider-a')}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ ...textStyle('12/body/bold'), color: cssVar('text/sub-a'), width: 20, textAlign: 'right' }}>{i + 1}</span>
                      <input
                        aria-label={`${i + 1}번째 문장`}
                        aria-invalid={message ? true : undefined}
                        aria-describedby={describedBy}
                        value={row.text}
                        maxLength={limits.maxLength * 2}
                        placeholder="팬이 따라 칠 문장"
                        autoFocus={row.uid === focusUid}
                        onChange={(e) => setText(row.uid, e.target.value)}
                        style={{ ...inputStyle, flex: '1 1 260px', width: 'auto', minWidth: 0, background: cssVar('bg/base') }}
                      />
                      <span
                        style={{
                          ...textStyle('12/body/med'),
                          color: length > limits.maxLength ? cssVar('text/red') : cssVar('text/sub-a'),
                          minWidth: 40,
                          textAlign: 'right',
                        }}
                      >
                        <span style={srOnly}>글자 수 </span>
                        {length}/{limits.maxLength}
                      </span>
                      {row.originalId === null ? (
                        <Badge tone="blue">새 문장</Badge>
                      ) : edited ? (
                        <Badge tone="yellow">새 랭킹</Badge>
                      ) : (
                        <Badge tone="grey">기록 {records ?? 0}개</Badge>
                      )}
                      {hidden && <Badge tone="grey">숨김</Badge>}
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
                        글자를 바꾸면 이 문장의 랭킹이 새로 시작돼요(기존 기록은 숨겨짐).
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
            <button type="button" style={buttonStyle('secondary', n >= limits.maxPhrases)} disabled={n >= limits.maxPhrases} onClick={add}>
              문장 추가
            </button>
            <span style={{ ...textStyle('12/body/reg'), color: cssVar('text/sub-a') }}>
              {n >= limits.maxPhrases
                ? `문장은 ${limits.maxPhrases}개까지 넣을 수 있어요.`
                : `문장 하나는 ${limits.minLength}~${limits.maxLength}자(공백 포함), 최대 ${limits.maxPhrases}개까지예요.`}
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
              {visibleCount < n && ` 나머지 ${n - visibleCount}개는 위 목록에 "숨김"으로 표시되고, 기록은 그대로 남아요.`}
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
          <p style={{ ...hintStyle, margin: '8px 0 0' }}>어느 쪽이든 다 치면 최고 기록은 자동으로 랭킹에 올라가요.</p>
        </Section>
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
          {status.kind === 'saved' && '저장했어요 — 팬 화면에 바로(늦어도 5초 안에) 반영돼요'}
          {status.kind === 'invalid' && `저장하지 않았어요. ${status.message}`}
          {status.kind === 'error' && `저장하지 못했어요. ${status.message}`}
          {status.kind === 'idle' && (dirty ? '저장하지 않은 변경이 있어요.' : '변경 사항이 없어요.')}
        </span>
        <button type="button" style={buttonStyle('ghost', !dirty || saving)} disabled={!dirty || saving} onClick={revert}>
          되돌리기
        </button>
        <button type="button" style={buttonStyle('primary', !dirty || saving)} disabled={!dirty || saving} onClick={save}>
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
    </div>
  )
}

// ── 랭킹 기록 관리 ───────────────────────────────────────────────────────

interface RankingResult {
  phraseId: string
  tick: number
  data: AdminRanking | null
  error: string | null
}

type Confirm = { recordId: string; scope: 'one' | 'all' } | null

const cellStyle: CSSProperties = {
  ...textStyle('13/body/reg'),
  color: cssVar('text/primary'),
  padding: '10px 8px',
  borderTop: `1px solid ${cssVar('border/divider-a')}`,
  verticalAlign: 'middle',
}
const headStyle: CSSProperties = { ...textStyle('12/body/bold'), color: cssVar('text/sub-a'), padding: '8px', textAlign: 'left', whiteSpace: 'nowrap' }

function RankingManager({
  adminKey,
  phrases,
  visibleCount,
  onRecordsChanged,
}: {
  adminKey: string
  phrases: AdminPhrase[]
  visibleCount: number
  onRecordsChanged: () => void
}) {
  const [chosen, setChosen] = useState<string | null>(phrases[0]?.phraseId ?? null)
  // 저장으로 고른 문장이 목록에서 빠졌으면 첫 문장을 보여 준다.
  const selected = chosen !== null && phrases.some((p) => p.phraseId === chosen) ? chosen : (phrases[0]?.phraseId ?? null)
  const [tick, setTick] = useState(0)
  const [result, setResult] = useState<RankingResult | null>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (selected === null) return
    let current = true
    fetchRanking(adminKey, selected)
      .then((data) => {
        if (current) setResult({ phraseId: selected, tick, data, error: null })
      })
      .catch((err: unknown) => {
        if (current) setResult({ phraseId: selected, tick, data: null, error: describeError(err) })
      })
    return () => {
      current = false
    }
  }, [adminKey, selected, tick])

  // 같은 문장의 이전 결과는 새로 불러오는 동안에도 보여 준다.
  const shown = result !== null && result.phraseId === selected ? result : null
  const loading = selected !== null && (shown === null || shown.tick !== tick)
  const data = shown?.data ?? null
  // 지우는 중이거나, 지운 뒤 목록을 다시 불러오는 중에는 표의 삭제 버튼을 잠근다(이미 지운 줄을 또 누르지 않게).
  const locked = busy || loading

  const reload = () => {
    setConfirm(null)
    setTick((t) => t + 1)
  }

  const remove = async (recordId: string, scope: 'one' | 'all') => {
    if (selected === null) return
    setBusy(true)
    setNotice(null)
    try {
      const deleted = await deleteRecord(adminKey, recordId, scope === 'one' ? selected : null)
      if (!alive.current) return
      setNotice({
        ok: true,
        text:
          scope === 'one'
            ? deleted > 0
              ? '기록을 지웠어요.'
              : '이미 지워진 기록이에요.'
            : `이 사람의 기록 ${deleted}개를 지웠어요(모든 문장).`,
      })
      setConfirm(null)
      setTick((t) => t + 1)
      onRecordsChanged()
    } catch (err) {
      if (!alive.current) return
      setNotice({ ok: false, text: `지우지 못했어요. ${describeError(err)}` })
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const statusText = loading
    ? '기록을 불러오는 중…'
    : shown?.error
      ? `기록을 불러오지 못했어요. ${shown.error}`
      : data
        ? `전체 기록 ${data.total}개${data.total > data.ranking.length ? ` · 위에서 ${data.ranking.length}개까지 보여요` : ''}`
        : ''

  return (
    <Section
      title="랭킹 기록 관리"
      hint="저장된 목록의 문장마다 기록을 보고 지울 수 있어요. 지워도 같은 사람이 다시 치면 다시 올라와요."
    >
      {phrases.length === 0 ? (
        <p style={hintStyle}>저장된 문장이 없어요.</p>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <label style={{ display: 'block', flex: '1 1 320px', minWidth: 0 }}>
              <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), display: 'block', marginBottom: 6 }}>문장</span>
              <select
                value={selected ?? ''}
                disabled={busy}
                onChange={(e) => {
                  setChosen(e.target.value)
                  setConfirm(null)
                  setNotice(null)
                }}
                style={inputStyle}
              >
                {phrases.map((p, i) => (
                  <option key={p.phraseId} value={p.phraseId}>
                    {`${i + 1}. ${p.phrase} — 기록 ${p.records}개${i >= visibleCount ? ' (숨김)' : ''}`}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" style={buttonStyle('secondary', locked)} disabled={locked} onClick={reload}>
              새로 불러오기
            </button>
          </div>
          <p style={{ ...hintStyle, margin: '0 0 12px' }}>
            아직 저장하지 않은 문장은 여기에 나오지 않아요. 문장을 고쳤다면 위에서 먼저 저장해 주세요.
          </p>

          <p role="status" aria-live="polite" style={{ ...textStyle('13/body/med'), color: shown?.error ? cssVar('text/red') : cssVar('text/secondary'), margin: '0 0 8px' }}>
            {statusText}
          </p>
          <p
            role="status"
            aria-live="polite"
            style={{ ...textStyle('13/body/med'), color: notice?.ok === false ? cssVar('text/red') : cssVar('text/green'), margin: notice ? '0 0 8px' : 0 }}
          >
            {notice?.text ?? ''}
          </p>

          {data && data.ranking.length === 0 && <p style={hintStyle}>아직 이 문장의 기록이 없어요.</p>}
          {data && data.ranking.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse' }}>
                <caption style={srOnly}>{`"${data.phrase}" 랭킹 기록`}</caption>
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
                    <th scope="col" style={{ ...headStyle, textAlign: 'right' }}>
                      시간(초)
                    </th>
                    <th scope="col" style={headStyle}>
                      올린 시각
                    </th>
                    <th scope="col" style={headStyle}>
                      관리
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.ranking.map((r) => {
                    const asking = confirm?.recordId === r.recordId ? confirm : null
                    return (
                      <tr key={r.recordId}>
                        <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{r.rank}</td>
                        <td style={{ ...cellStyle, overflowWrap: 'anywhere', minWidth: 100 }}>{r.nickname || '(이름 없음)'}</td>
                        <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{r.cpm}</td>
                        <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{formatSeconds(r.ms)}</td>
                        <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{formatLocalTime(r.updatedAt)}</td>
                        <td style={cellStyle}>
                          {asking ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ ...textStyle('12/body/med'), color: cssVar('text/red') }}>
                                {asking.scope === 'one' ? '이 기록을 지울까요?' : '이 사람의 모든 문장 기록을 지울까요?'}
                              </span>
                              <button
                                type="button"
                                disabled={locked}
                                style={buttonStyle('danger-solid', locked, true)}
                                onClick={() => remove(r.recordId, asking.scope)}
                              >
                                {busy ? '지우는 중…' : '정말 삭제'}
                              </button>
                              <button type="button" autoFocus disabled={busy} style={buttonStyle('secondary', busy, true)} onClick={() => setConfirm(null)}>
                                취소
                              </button>
                            </span>
                          ) : (
                            <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                aria-label={`이 기록 삭제 (${r.rank}위 ${r.nickname})`}
                                disabled={locked}
                                style={buttonStyle('danger', locked, true)}
                                onClick={() => {
                                  setNotice(null)
                                  setConfirm({ recordId: r.recordId, scope: 'one' })
                                }}
                              >
                                이 기록 삭제
                              </button>
                              <button
                                type="button"
                                aria-label={`이 사람 기록 모두 삭제 (${r.nickname}, 모든 문장)`}
                                disabled={locked}
                                style={buttonStyle('danger', locked, true)}
                                onClick={() => {
                                  setNotice(null)
                                  setConfirm({ recordId: r.recordId, scope: 'all' })
                                }}
                              >
                                이 사람 기록 모두 삭제
                              </button>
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
          <p style={{ ...hintStyle, margin: '12px 0 0' }}>
            "이 기록 삭제"는 이 문장의 기록 하나만, "이 사람 기록 모두 삭제"는 그 사람이 모든 문장에 남긴 기록을 지워요. 한 번에 {RANKING_LIMIT}
            개까지 보여요.
          </p>
        </>
      )}
    </Section>
  )
}

// ── 화면 ────────────────────────────────────────────────────────────────

export default function TypingGameSettings() {
  const [keyInput, setKeyInput] = useState('')
  const [adminKey, setAdminKey] = useState<string | null>(null)
  const [config, setConfig] = useState<AdminConfig | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  // 연결할 때마다 올린다 — 연결을 끊은 뒤 늦게 도착한 응답은 버린다.
  const session = useRef(0)
  // 설정을 바꿀 때마다 올린다 — 저장보다 먼저 시작한 새로고침 응답이 저장 결과를 덮지 않게 한다.
  const configSeq = useRef(0)

  const connect = async () => {
    const key = keyInput.trim()
    const problem = checkKeyFormat(key)
    if (problem) {
      setConnectError(keyProblemMessage(problem))
      return
    }
    session.current += 1
    const mine = session.current
    setConnecting(true)
    setConnectError(null)
    try {
      const loaded = await fetchConfig(key)
      if (session.current !== mine) return
      configSeq.current += 1
      setConfig(loaded)
      setAdminKey(key)
      setKeyInput('')
    } catch (err) {
      if (session.current === mine) setConnectError(describeError(err))
    } finally {
      if (session.current === mine) setConnecting(false)
    }
  }

  const disconnect = () => {
    session.current += 1
    setAdminKey(null)
    setConfig(null)
    setKeyInput('')
    setConnectError(null)
    setConnecting(false)
  }

  const applySaved = (next: AdminConfig) => {
    configSeq.current += 1
    setConfig(next)
  }

  // 기록을 지운 뒤 문장별 기록 수를 다시 읽는다(고치던 문장 목록은 그대로 둔다).
  const refreshRecordCounts = () => {
    if (adminKey === null) return
    const mySession = session.current
    configSeq.current += 1
    const mine = configSeq.current
    fetchConfig(adminKey)
      .then((fresh) => {
        if (session.current === mySession && configSeq.current === mine) setConfig(fresh)
      })
      .catch(() => undefined)
  }

  const shell: CSSProperties = { maxWidth: 960, margin: '0 auto', padding: '24px 20px 80px', boxSizing: 'border-box' }
  const connected = adminKey !== null && config !== null

  return (
    <div className="tgs" style={shell}>
      <style>{SCOPE_CSS}</style>
      <h1 style={{ ...textStyle('20/title/bold'), color: cssVar('text/primary'), margin: '0 0 4px' }}>가사 빨리 치기 관리</h1>
      <p style={{ ...textStyle('13/body/reg'), color: cssVar('text/secondary'), margin: '0 0 16px' }}>
        팬 사이트의 "가사 빨리 치기" 미니게임에 나오는 문장과 랭킹 기록을 관리해요. 랭킹 서버에 바로 저장돼요.
      </p>

      <Section
        title="관리 키 연결"
        hint={
          connected
            ? '연결됐어요. 키는 이 화면을 연 동안에만 기억해요. 새로고침하거나 연결을 끊으면 다시 입력해야 해요.'
            : '랭킹 서버의 관리 키를 직접 입력해 주세요. 키는 이 화면을 연 동안에만 기억하고 브라우저에 저장하지 않아요.'
        }
      >
        {connected ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), flex: '1 1 240px' }}>
              {config.custom
                ? `마지막 저장: ${formatLocalTime(config.updatedAt)}`
                : '아직 이 화면에서 저장한 적이 없어요. 지금 팬 화면은 기본 문장 목록을 써요.'}
            </span>
            <button type="button" style={buttonStyle('secondary')} onClick={disconnect}>
              연결 끊기
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'block', flex: '1 1 320px', minWidth: 0 }}>
              <span style={{ ...textStyle('13/body/med'), color: cssVar('text/primary'), display: 'block', marginBottom: 6 }}>관리 키</span>
              <input
                type="password"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={keyInput}
                disabled={connecting}
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (!connecting) connect()
                  }
                }}
                style={inputStyle}
              />
            </label>
            <button
              type="button"
              style={buttonStyle('primary', connecting || keyInput.trim() === '')}
              disabled={connecting || keyInput.trim() === ''}
              onClick={connect}
            >
              {connecting ? '연결 중…' : '연결'}
            </button>
          </div>
        )}
        <p role="status" aria-live="polite" style={{ ...errorTextStyle, margin: connectError ? '8px 0 0' : 0 }}>
          {connectError ?? ''}
        </p>
      </Section>

      {connected && (
        <>
          <PhraseEditor adminKey={adminKey} config={config} onSaved={applySaved} />
          <RankingManager
            adminKey={adminKey}
            phrases={config.phrases}
            visibleCount={config.visibleCount}
            onRecordsChanged={refreshRecordCounts}
          />
        </>
      )}
    </div>
  )
}
