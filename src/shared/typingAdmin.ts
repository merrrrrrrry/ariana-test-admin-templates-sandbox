// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 관리 — 랭킹 서버 호출과 입력 검사. React를 쓰지 않는 순수 모듈.
//
// b.stage 게이트웨이가 아니라 별도 랭킹 서버(hosting 앱)를 부른다. 그래서 BstageClient를 쓰지 않는다.
//   GET    /api/typing/admin/config                          — 문장 목록·노출 수·내 순위 표시 시점
//   PUT    /api/typing/admin/config                          — 위 값을 한 번에 저장
//   GET    /api/typing/admin/ranking?phraseId=&limit=        — 한 문장의 기록
//   DELETE /api/typing/admin/records/<recordId>[?phraseId=]  — 기록 삭제(phraseId가 없으면 그 사람의 모든 문장 기록)
// 모든 요청: Content-Type: application/json · X-Bmf-Space-Id · Authorization: Bearer <관리 키>
//
// 관리 키는 운영자가 화면에서 직접 입력하고, 이 모듈은 호출할 때 인자로만 받는다(보관·출력하지 않는다).
// 문장 검사 규칙은 랭킹 서버(ariana-test-viewers-server src/typing.js의 parsePhraseText·parseAdminConfig)와 같다.
// ────────────────────────────────────────────────────────────────────────

export const TYPING_SERVER_URL = 'https://ariana-test-viewers-merry-ek938cot.sandbox.bstage.app'
export const TYPING_SPACE_ID = 'ariana-test'
export const RANKING_LIMIT = 100

export interface AdminLimits {
  maxPhrases: number
  minLength: number
  maxLength: number
}

export const DEFAULT_LIMITS: AdminLimits = { maxPhrases: 30, minLength: 2, maxLength: 60 }

export type ProfileTiming = 'enter' | 'finish'

export function isProfileTiming(value: unknown): value is ProfileTiming {
  return value === 'enter' || value === 'finish'
}

export interface AdminPhrase {
  phraseId: string
  phrase: string
  records: number
}

export interface AdminConfig {
  phrases: AdminPhrase[]
  visibleCount: number
  profileTiming: ProfileTiming
  /** false면 관리 화면에서 아직 저장한 적이 없어 서버의 기본 문장 목록을 쓰는 중 */
  custom: boolean
  updatedAt: string | null
  limits: AdminLimits
}

export interface RankingEntry {
  rank: number
  recordId: string
  nickname: string
  cpm: number
  ms: number
  updatedAt: string
}

export interface AdminRanking {
  phraseId: string
  phrase: string
  total: number
  ranking: RankingEntry[]
}

export interface SaveBody {
  phrases: string[]
  visibleCount: number
  profileTiming: ProfileTiming
}

const PHRASE_ID_PATTERN = /^[0-9a-f]{8}$/
const RECORD_ID_PATTERN = /^[0-9a-f]{16}$/

// ── 오류 ─────────────────────────────────────────────────────────────────

/** 서버·네트워크 오류. status 0 = 요청을 보내지 못함(네트워크·키 형식). code = 서버의 { error } 값 */
export class TypingAdminError extends Error {
  readonly status: number
  readonly code: string
  readonly index: number | undefined

  constructor(status: number, code: string, index?: number) {
    super(code)
    this.name = 'TypingAdminError'
    this.status = status
    this.code = code
    this.index = index
  }
}

// ── 관리 키 ──────────────────────────────────────────────────────────────

export type KeyProblem = 'empty' | 'invalid'

/** HTTP 헤더에 넣을 수 있는 키인지만 본다(맞는 키인지는 서버가 판단). 보이는 ASCII 글자만, 500자까지. */
export function checkKeyFormat(key: string): KeyProblem | null {
  if (key.length === 0) return 'empty'
  if (key.length > 500 || !/^[\x21-\x7e]+$/.test(key)) return 'invalid'
  return null
}

export function keyProblemMessage(problem: KeyProblem): string {
  return problem === 'empty'
    ? '관리 키를 입력해 주세요.'
    : '키 형식이 맞지 않아요. 영문·숫자·기호로 된 키를 공백 없이 붙여 넣어 주세요.'
}

// ── 요청 ─────────────────────────────────────────────────────────────────

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** 격리 프레임에서는 플랫폼이 넣어 주는 __bstage_fetch__를, 아니면 브라우저 fetch를 쓴다. 호출할 때마다 다시 찾는다. */
function resolveFetch(): FetchLike {
  const hook = (globalThis as { __bstage_fetch__?: unknown }).__bstage_fetch__
  if (typeof hook === 'function') return hook as FetchLike
  return (input, init) => globalThis.fetch(input, init)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function request(key: string, method: 'GET' | 'PUT' | 'DELETE', path: string, body?: SaveBody): Promise<unknown> {
  if (checkKeyFormat(key) !== null) throw new TypingAdminError(0, 'bad_key')
  let res: Response
  try {
    res = await resolveFetch()(`${TYPING_SERVER_URL}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Bmf-Space-Id': TYPING_SPACE_ID,
        Authorization: `Bearer ${key}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    })
  } catch {
    throw new TypingAdminError(0, 'network')
  }
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  if (!res.ok) {
    const r = isRecord(data) ? data : {}
    // 서버가 준 오류 코드는 짧은 영문 코드일 때만 쓴다(화면에 그대로 보일 수 있어서).
    const code = typeof r.error === 'string' && /^[a-z0-9_]{1,40}$/.test(r.error) ? r.error : 'http_error'
    const index = typeof r.index === 'number' && Number.isInteger(r.index) && r.index >= 0 ? r.index : undefined
    throw new TypingAdminError(res.status, code, index)
  }
  return data
}

function required<T>(value: T | null, status = 200): T {
  if (value === null) throw new TypingAdminError(status, 'bad_response')
  return value
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0)
const positiveInt = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback

/** GET/PUT config 응답을 확인한다. 모양이 다르면 null */
export function parseConfigResponse(data: unknown): AdminConfig | null {
  if (!isRecord(data) || !Array.isArray(data.phrases)) return null
  const phrases: AdminPhrase[] = []
  for (const p of data.phrases) {
    if (!isRecord(p) || typeof p.phraseId !== 'string' || typeof p.phrase !== 'string') return null
    phrases.push({ phraseId: p.phraseId, phrase: p.phrase, records: count(p.records) })
  }
  const l = isRecord(data.limits) ? data.limits : {}
  const limits: AdminLimits = {
    maxPhrases: positiveInt(l.maxPhrases, DEFAULT_LIMITS.maxPhrases),
    minLength: positiveInt(l.minLength, DEFAULT_LIMITS.minLength),
    maxLength: positiveInt(l.maxLength, DEFAULT_LIMITS.maxLength),
  }
  const visible = positiveInt(data.visibleCount, phrases.length)
  return {
    phrases,
    visibleCount: Math.min(Math.max(visible, 1), Math.max(phrases.length, 1)),
    profileTiming: isProfileTiming(data.profileTiming) ? data.profileTiming : 'enter',
    custom: data.custom === true,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    limits,
  }
}

/** GET ranking 응답을 확인한다. 모양이 다르면 null */
export function parseRankingResponse(data: unknown): AdminRanking | null {
  if (!isRecord(data) || typeof data.phraseId !== 'string' || !Array.isArray(data.ranking)) return null
  const ranking: RankingEntry[] = []
  for (const r of data.ranking) {
    if (!isRecord(r) || typeof r.recordId !== 'string' || !RECORD_ID_PATTERN.test(r.recordId)) return null
    ranking.push({
      rank: positiveInt(r.rank, ranking.length + 1),
      recordId: r.recordId,
      nickname: typeof r.nickname === 'string' ? r.nickname : '',
      cpm: count(r.cpm),
      ms: count(r.ms),
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    })
  }
  return {
    phraseId: data.phraseId,
    phrase: typeof data.phrase === 'string' ? data.phrase : '',
    total: Math.max(count(data.total), ranking.length),
    ranking,
  }
}

export async function fetchConfig(key: string): Promise<AdminConfig> {
  return required(parseConfigResponse(await request(key, 'GET', '/api/typing/admin/config')))
}

export async function saveConfig(key: string, body: SaveBody): Promise<AdminConfig> {
  return required(parseConfigResponse(await request(key, 'PUT', '/api/typing/admin/config', body)))
}

export async function fetchRanking(key: string, phraseId: string): Promise<AdminRanking> {
  if (!PHRASE_ID_PATTERN.test(phraseId)) throw new TypingAdminError(0, 'invalid_phrase_id')
  const data = await request(key, 'GET', `/api/typing/admin/ranking?phraseId=${phraseId}&limit=${RANKING_LIMIT}`)
  return required(parseRankingResponse(data))
}

/** phraseId를 주면 그 문장의 기록 하나, null이면 그 사람의 모든 문장 기록을 지운다. 지운 개수를 돌려준다. */
export async function deleteRecord(key: string, recordId: string, phraseId: string | null): Promise<number> {
  if (!RECORD_ID_PATTERN.test(recordId)) throw new TypingAdminError(0, 'invalid_record')
  if (phraseId !== null && !PHRASE_ID_PATTERN.test(phraseId)) throw new TypingAdminError(0, 'invalid_phrase_id')
  const query = phraseId === null ? '' : `?phraseId=${phraseId}`
  const data = await request(key, 'DELETE', `/api/typing/admin/records/${recordId}${query}`)
  return isRecord(data) ? count(data.deleted) : 0
}

// ── 문장 검사 (서버와 같은 규칙) ─────────────────────────────────────────

/** 앞뒤 공백을 지우고 안의 공백 덩어리는 한 칸으로 줄인다(NFC). 서버가 저장하는 모양과 같다. */
export function cleanPhrase(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim()
}

/** 글자 수(공백 포함). 이모지처럼 두 칸짜리 글자도 한 글자로 센다. */
export function phraseLength(text: string): number {
  return Array.from(text).length
}

// 제어 문자·서식 문자(보이지 않는 글자 등)·줄/문단 구분자
const FORBIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

export type PhraseProblemCode = 'empty' | 'too_short' | 'too_long' | 'forbidden_char' | 'duplicate'

export interface PhraseProblem {
  code: PhraseProblemCode
  /** duplicate일 때 같은 문장이 처음 나온 줄(0부터) */
  duplicateOf?: number
}

export function checkPhrase(raw: string, limits: AdminLimits = DEFAULT_LIMITS): PhraseProblem | null {
  const text = cleanPhrase(raw)
  const length = phraseLength(text)
  if (length === 0) return { code: 'empty' }
  if (length < limits.minLength) return { code: 'too_short' }
  if (length > limits.maxLength) return { code: 'too_long' }
  if (FORBIDDEN_CHARS.test(text)) return { code: 'forbidden_char' }
  return null
}

export function phraseProblemMessage(problem: PhraseProblem, limits: AdminLimits = DEFAULT_LIMITS): string {
  switch (problem.code) {
    case 'empty':
      return '문장을 입력하거나 이 줄을 삭제해 주세요.'
    case 'too_short':
      return `${limits.minLength}자 이상 입력해 주세요.`
    case 'too_long':
      return `${limits.maxLength}자까지 입력할 수 있어요.`
    case 'forbidden_char':
      return '보이지 않는 특수 문자(제어·서식 문자)가 들어 있어요. 문장을 다시 입력해 주세요.'
    case 'duplicate':
      return `${(problem.duplicateOf ?? 0) + 1}번째 문장과 같아요. 같은 문장은 한 번만 넣을 수 있어요.`
  }
}

/** 노출 문장 수 입력값(글자) → 숫자. 비어 있으면 NaN */
export function parseCount(text: string): number {
  const t = text.trim()
  return t === '' ? Number.NaN : Number(t)
}

export interface DraftCheck {
  /** 정리한 문장(서버가 저장할 모양) — 입력 순서 그대로 */
  cleaned: string[]
  /** 줄마다 문제(없으면 null) — 입력 순서 그대로 */
  rowProblems: (PhraseProblem | null)[]
  listProblem: 'empty_list' | 'too_many' | null
  visibleProblem: boolean
  timingProblem: boolean
  /** 모두 통과하면 서버에 보낼 값, 아니면 null */
  body: SaveBody | null
}

export function checkDraft(
  input: { phrases: string[]; visibleCount: number; profileTiming: string },
  limits: AdminLimits = DEFAULT_LIMITS,
): DraftCheck {
  const cleaned = input.phrases.map(cleanPhrase)
  const firstSeen = new Map<string, number>()
  const rowProblems = input.phrases.map((raw, i): PhraseProblem | null => {
    const problem = checkPhrase(raw, limits)
    if (problem) return problem
    const first = firstSeen.get(cleaned[i])
    if (first !== undefined) return { code: 'duplicate', duplicateOf: first }
    firstSeen.set(cleaned[i], i)
    return null
  })
  const n = input.phrases.length
  const listProblem = n === 0 ? 'empty_list' : n > limits.maxPhrases ? 'too_many' : null
  const v = input.visibleCount
  const visibleProblem = !Number.isInteger(v) || v < 1 || v > n
  const timing = isProfileTiming(input.profileTiming) ? input.profileTiming : null
  const ok = listProblem === null && !visibleProblem && timing !== null && rowProblems.every((p) => p === null)
  return {
    cleaned,
    rowProblems,
    listProblem,
    visibleProblem,
    timingProblem: timing === null,
    body: ok && timing !== null ? { phrases: cleaned, visibleCount: v, profileTiming: timing } : null,
  }
}

/** 저장 버튼을 눌렀는데 검사에 걸렸을 때 한 줄 안내 */
export function draftProblemSummary(check: DraftCheck, limits: AdminLimits = DEFAULT_LIMITS): string {
  const parts: string[] = []
  if (check.listProblem === 'empty_list') parts.push('문장을 1개 이상 넣어 주세요.')
  if (check.listProblem === 'too_many') parts.push(`문장은 ${limits.maxPhrases}개까지예요.`)
  const rows = check.rowProblems.flatMap((p, i) => (p ? [`${i + 1}번째`] : []))
  if (rows.length > 0) parts.push(`${rows.join('·')} 문장을 고쳐 주세요.`)
  if (check.visibleProblem && check.cleaned.length > 0) parts.push(`노출 문장 수는 1부터 ${check.cleaned.length}까지의 숫자로 정해 주세요.`)
  if (check.timingProblem) parts.push('내 순위 표시 시점을 골라 주세요.')
  return parts.join(' ')
}

/** 지금 고치는 값이 마지막으로 불러온(저장된) 값과 다른지 */
export function isDraftChanged(saved: AdminConfig, cleaned: string[], visibleCount: number, profileTiming: ProfileTiming): boolean {
  if (cleaned.length !== saved.phrases.length) return true
  if (cleaned.some((p, i) => p !== saved.phrases[i].phrase)) return true
  return visibleCount !== saved.visibleCount || profileTiming !== saved.profileTiming
}

// ── 오류 안내 ────────────────────────────────────────────────────────────

export function describeError(err: unknown): string {
  if (!(err instanceof TypingAdminError)) return '알 수 없는 문제로 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  const nth = err.index !== undefined ? `${err.index + 1}번째 ` : ''
  switch (err.code) {
    case 'network':
      return '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 잠시 뒤 다시 시도해 주세요.'
    case 'bad_key':
      return keyProblemMessage('invalid')
    case 'unauthorized':
      return '키가 맞지 않아요. 다시 확인해 주세요.'
    case 'admin_disabled':
      return '서버에 관리 키가 아직 설정되지 않았어요(hosting 시크릿 TYPING_ADMIN_KEY).'
    case 'too_many_requests':
      return '키가 여러 번 틀려서 잠시 막혔어요. 1분쯤 뒤에 다시 시도해 주세요.'
    case 'tenant_not_allowed':
      return `랭킹 서버가 이 스테이지(${TYPING_SPACE_ID})를 허용하지 않아요. 서버 설정을 확인해 주세요.`
    case 'origin_not_allowed':
      return '랭킹 서버가 이 관리 화면의 주소를 허용하지 않아요. 서버의 허용 주소(Origin) 설정을 확인해 주세요.'
    case 'not_ready':
      return '랭킹 서버가 아직 준비 중이에요. 잠시 뒤 다시 시도해 주세요.'
    case 'invalid_phrases':
      return '문장을 1개 이상 넣어 주세요.'
    case 'too_many_phrases':
      return `문장은 ${DEFAULT_LIMITS.maxPhrases}개까지예요.`
    case 'invalid_phrase':
      return `${nth}문장을 확인해 주세요. ${DEFAULT_LIMITS.minLength}~${DEFAULT_LIMITS.maxLength}자이고, 보이지 않는 특수 문자는 쓸 수 없어요.`
    case 'duplicate_phrase':
      return `${nth}문장이 앞의 문장과 같아요. 같은 문장은 한 번만 넣을 수 있어요.`
    case 'invalid_visible_count':
      return '노출 문장 수를 확인해 주세요.'
    case 'invalid_profile_timing':
      return '내 순위 표시 시점을 다시 골라 주세요.'
    case 'phrase_not_found':
      return '이 문장을 서버에서 찾지 못했어요. 목록이 바뀌었을 수 있으니 새로 불러와 주세요.'
    case 'invalid_record':
    case 'invalid_phrase_id':
      return '기록 정보가 맞지 않아요. 새로 불러온 뒤 다시 시도해 주세요.'
    case 'bad_response':
      return '서버 응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.'
    default:
      return `요청을 처리하지 못했어요 (${err.status > 0 ? err.status : '연결'} ${err.code}).`
  }
}

// ── 표시 ─────────────────────────────────────────────────────────────────

/** 밀리초 → 초(소수 첫째 자리) */
export function formatSeconds(ms: number): string {
  return Number.isFinite(ms) ? (ms / 1000).toFixed(1) : '-'
}

/** ISO 시각 → 이 브라우저의 현지 시각 */
export function formatLocalTime(iso: string | null): string {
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
