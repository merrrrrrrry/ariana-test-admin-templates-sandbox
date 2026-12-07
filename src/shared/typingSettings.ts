// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 — 운영자 설정 (어드민 → custom-template-data → 팬 화면)
//
// 저장 위치: 플랫폼 내장 JSON 저장소 custom-template-data, displayKey = TYPING_SETTINGS_KEY
//   어드민 화면(ariana-test-admin-templates-sandbox /typing-game-settings)이 운영자 로그인으로 POST/PUT 하고,
//   팬 화면(/minigame-typing)은 GET /home/v1/custom-template-data/{displayKey}(PUBLIC 키)로 읽는다.
//   관리 키가 필요 없다 — 저장 권한은 b.stage 어드민 로그인이 맡는다.
//   ※ 이 파일은 어드민 레포의 src/shared/typingSettings.ts 와 같은 내용을 유지한다(두 레포가 분리돼 있어 복사본을 쓴다).
//
// 랭킹 서버는 문장 글자를 받아 판을 열고(POST /api/typing/rounds { phrase }), 문장 목록으로 순위를 돌려준다
// (POST /api/typing/boards). 문장 id(phraseId)는 서버가 문장 글자의 해시로 정한다 — 문장을 고치면 새 랭킹이 된다.
//
// 기록 "삭제" 대신 "숨기기": 서버는 b.stage 로그인을 확인할 수 없어 기록을 지울 권한을 줄 수 없다.
//   그래서 숨길 이름을 설정에 적고, 팬 화면이 그 이름을 순위에서 빼고 순위를 다시 매긴다. 서버의 기록은 남는다.
// ────────────────────────────────────────────────────────────────────────

export const TYPING_SETTINGS_KEY = 'typing-game-settings'
/** 게이트웨이가 같은 주소의 응답을 오래 캐시해서, 주소 끝에 이 간격마다 바뀌는 값을 붙여 읽는다 */
export const SETTINGS_CACHE_BUCKET_MS = 60_000
export const LOCAL_SETTINGS_STORAGE_KEY = 'typing-game-settings:local'

export const MAX_PHRASES = 30
export const PHRASE_MIN_LENGTH = 2
export const PHRASE_MAX_LENGTH = 100
export const MAX_HIDDEN = 300
export const NICKNAME_MAX_LENGTH = 20
/** 게임 이름(팬 화면 제목, 입력한 그대로 보여 준다) 최대 글자 수. 비우면 기본 제목을 쓴다 */
export const TITLE_MAX_LENGTH = 30
/** 숨긴 이름이 모든 문장에 적용될 때의 문장 자리 표시 */
export const ALL_PHRASES = '*'

export type ProfileTiming = 'enter' | 'finish'
export const PROFILE_TIMINGS: readonly ProfileTiming[] = ['enter', 'finish']
export const DEFAULT_PROFILE_TIMING: ProfileTiming = 'enter'

/** 숨긴 이름 하나. p = 문장 id(8자리 16진수) 또는 '*'(모든 문장), n = 닉네임(랭킹에 보이는 이름) */
export interface HiddenName {
  p: string
  n: string
}

export interface TypingSettings {
  /** 게임 이름(팬 화면 제목, 그대로 보여 줌). null이면 기본 제목 */
  title: string | null
  /** 순서 = 팬 시작 화면의 문장 상자 순서 */
  phrases: string[]
  /** 앞에서부터 이만큼 팬 화면에 보인다 */
  visibleCount: number
  profileTiming: ProfileTiming
  hidden: HiddenName[]
  /** 마지막 저장 시각(어드민이 적는다, ISO) */
  updatedAt: string | null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const PHRASE_ID_PATTERN = /^[0-9a-f]{8}$/

/**
 * 문장 하나를 검사·정리한다(랭킹 서버 parsePhraseText와 같은 규칙). 통과하면 정리된 문장, 아니면 null.
 * 앞뒤 공백을 지우고 안의 공백 덩어리는 한 칸으로 줄인다(NFC). 2~100자. 제어 문자·서식 문자(보이지 않는 글자 등)는 거부한다.
 */
export function cleanPhrase(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const phrase = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
  const length = Array.from(phrase).length
  if (length < PHRASE_MIN_LENGTH || length > PHRASE_MAX_LENGTH) return null
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(phrase)) return null
  return phrase
}

/**
 * 게임 이름을 검사·정리한다. 공백 정리(NFC) 뒤 1~30자, 제어·서식 문자는 거부. 비어 있으면 null(= 기본 이름).
 * 맞지 않으면 undefined(어드민이 오류로 보여 준다).
 */
export function cleanTitle(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') return undefined
  const title = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (title === '') return null
  if (Array.from(title).length > TITLE_MAX_LENGTH) return undefined
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title)) return undefined
  return title
}

/** 이름 비교용 키(대소문자·공백 무시) — 팬 화면의 '(나)' 비교와 같은 규칙 */
export function nameKey(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, '').toLowerCase()
}

function parseHidden(value: unknown): HiddenName[] {
  if (!Array.isArray(value)) return []
  const out: HiddenName[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isObject(item)) continue
    const p = item.p
    const n = typeof item.n === 'string' ? item.n.normalize('NFC').trim() : ''
    if (typeof p !== 'string' || (p !== ALL_PHRASES && !PHRASE_ID_PATTERN.test(p))) continue
    if (n === '' || Array.from(n).length > NICKNAME_MAX_LENGTH) continue
    const key = `${p}|${nameKey(n)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ p, n })
    if (out.length >= MAX_HIDDEN) break
  }
  return out
}

/**
 * 저장된 값을 읽는다. 문장이 하나도 없거나 모양이 이상하면 null(= 관리 설정 없음 → 랭킹 서버의 기본 문장을 쓴다).
 * 잘못된 문장·중복 문장은 버리고, 노출 수는 1~문장 수로 맞춘다.
 */
export function parseTypingSettings(value: unknown): TypingSettings | null {
  if (!isObject(value) || !Array.isArray(value.phrases)) return null
  const phrases: string[] = []
  const seen = new Set<string>()
  for (const raw of value.phrases) {
    const phrase = cleanPhrase(raw)
    if (!phrase || seen.has(phrase)) continue
    seen.add(phrase)
    phrases.push(phrase)
    if (phrases.length >= MAX_PHRASES) break
  }
  if (phrases.length === 0) return null
  const asked = typeof value.visibleCount === 'number' && Number.isInteger(value.visibleCount) ? value.visibleCount : phrases.length
  const visibleCount = Math.min(Math.max(asked, 1), phrases.length)
  const profileTiming: ProfileTiming = value.profileTiming === 'finish' ? 'finish' : DEFAULT_PROFILE_TIMING
  const updatedAt = typeof value.updatedAt === 'string' && value.updatedAt.length <= 40 ? value.updatedAt : null
  const title = cleanTitle(value.title) ?? null // 맞지 않는 이름은 기본 이름으로
  return { title, phrases, visibleCount, profileTiming, hidden: parseHidden(value.hidden), updatedAt }
}

/** custom-template-data 응답은 { data: … } 로 감싸져 온다 */
export function unwrapStoredData(body: unknown): unknown {
  return isObject(body) && 'data' in body ? body.data : body
}

/** 팬 화면에 보이는 문장(앞에서부터 노출 수만큼) */
export function visiblePhrases(settings: TypingSettings): string[] {
  return settings.phrases.slice(0, settings.visibleCount)
}

/** 이 문장에서 이 이름이 숨겨졌는지 */
export function isHiddenName(hidden: readonly HiddenName[], phraseId: string, nickname: string): boolean {
  const key = nameKey(nickname)
  if (key === '') return false
  return hidden.some((h) => (h.p === ALL_PHRASES || h.p === phraseId) && nameKey(h.n) === key)
}

/** 숨긴 이름을 빼고 순위를 1부터 다시 매긴다 */
export function applyHidden<T extends { rank: number; nickname: string }>(
  rows: readonly T[],
  phraseId: string,
  hidden: readonly HiddenName[],
): T[] {
  if (hidden.length === 0) return rows.slice()
  return rows.filter((row) => !isHiddenName(hidden, phraseId, row.nickname)).map((row, i) => ({ ...row, rank: i + 1 }))
}

/** 서버가 알려 준 내 순위에서, 내 위에 있던 숨긴 이름 수를 뺀다(받아 온 순위 줄 안에서만 셀 수 있다) */
export function adjustRank(
  serverRank: number,
  rows: readonly { rank: number; nickname: string }[],
  phraseId: string,
  hidden: readonly HiddenName[],
): number {
  const above = rows.filter((row) => row.rank < serverRank && isHiddenName(hidden, phraseId, row.nickname)).length
  return Math.max(1, serverRank - above)
}
