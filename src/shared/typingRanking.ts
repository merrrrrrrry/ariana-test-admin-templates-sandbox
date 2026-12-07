// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 관리 — 랭킹 서버에서 기록을 "읽기만" 한다(관리 키 없음). React를 쓰지 않는 순수 모듈.
//
// b.stage 게이트웨이가 아니라 별도 랭킹 서버(hosting 앱 ariana-test-viewers-server)를 부른다. 그래서 BstageClient를 쓰지 않는다.
//   POST /api/typing/boards  { phrases: string[](1~30개, 각 2~100자), limit: 1~50 }
//     → 200 { phrases: [{ phraseId: '8자리 16진수', phrase, ranking: [{ rank, nickname, cpm }] }] }  (보낸 순서 그대로)
//     → 400 { error: 'invalid_phrases' | 'invalid_phrase', index? }
// 요청 헤더: Content-Type: application/json · X-Bmf-Space-Id. 서버는 허용 주소(ALLOWED_ORIGINS)에 있는 화면에만 CORS를 연다.
//
// 설정 저장은 여기서 하지 않는다 — b.stage 저장소(typingStorage.ts)에 운영자 로그인으로 저장한다.
// ────────────────────────────────────────────────────────────────────────

import { MAX_PHRASES, cleanPhrase } from './typingSettings'

export const TYPING_SERVER_URL = 'https://ariana-test-viewers-merry-ek938cot.sandbox.bstage.app'
export const TYPING_SPACE_ID = 'ariana-test'
/** 한 문장에서 한 번에 받아 오는 최대 순위 수(서버 상한과 같다) */
export const BOARD_LIMIT = 50

/**
 * 랭킹 서버의 기본 문장(관리 설정을 저장한 적이 없을 때 팬 화면이 쓰는 목록).
 * 서버 레포 ariana-test-viewers-server의 src/typingPhrases.js PHRASES와 글자까지 같아야 한다 —
 * 문장 id가 글자의 해시라서, 한 글자라도 다르면 그 문장의 기존 랭킹이 이어지지 않는다.
 */
export const DEFAULT_PHRASES: readonly string[] = [
  '오늘도 무대 위에서 가장 빛나는 너를 응원해',
  '함께 보낸 시간이 모두 반짝이는 추억이 될 거야',
  '네가 웃으면 나도 따라 웃게 돼서 행복해',
  '끝까지 포기하지 않는 모습이 정말 멋져',
  '우리 같이 걸어가자 어디든 괜찮아',
  '별빛이 쏟아지는 밤에 네 이름을 불러 볼게',
  '힘든 날에도 곁에 있을게 언제나 여기 있어',
  '박수 소리가 멈추지 않는 오늘 밤이 좋아',
]

export interface RankingRow {
  rank: number
  nickname: string
  cpm: number
}

/** 문장 하나의 순위표 */
export interface PhraseBoard {
  phraseId: string
  phrase: string
  ranking: RankingRow[]
}

/** 서버·네트워크 오류. status 0 = 요청을 보내지 못함(네트워크·CORS·보내기 전 검사). code = 서버의 { error } 값 */
export class TypingRankingError extends Error {
  readonly status: number
  readonly code: string
  readonly index: number | undefined

  constructor(status: number, code: string, index?: number) {
    super(code)
    this.name = 'TypingRankingError'
    this.status = status
    this.code = code
    this.index = index
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** 격리 프레임에서는 플랫폼이 넣어 주는 __bstage_fetch__를, 아니면 브라우저 fetch를 쓴다. 호출할 때마다 다시 찾는다. */
function resolveFetch(): FetchLike {
  const hook = (globalThis as { __bstage_fetch__?: unknown }).__bstage_fetch__
  if (typeof hook === 'function') return hook as FetchLike
  return (input, init) => globalThis.fetch(input, init)
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const PHRASE_ID_PATTERN = /^[0-9a-f]{8}$/

function parseRows(value: unknown): RankingRow[] | null {
  if (!Array.isArray(value)) return null
  const rows: RankingRow[] = []
  for (const row of value) {
    if (!isRecord(row)) return null
    const { rank, nickname, cpm } = row
    if (!isCount(rank) || !Number.isInteger(rank) || rank < 1 || typeof nickname !== 'string' || !isCount(cpm)) return null
    rows.push({ rank, nickname, cpm })
  }
  return rows
}

/** boards 응답을 확인한다. 보낸 문장과 수·글자가 다르거나 모양이 다르면 null */
export function parseBoardsResponse(data: unknown, sent: readonly string[]): PhraseBoard[] | null {
  if (!isRecord(data) || !Array.isArray(data.phrases) || data.phrases.length !== sent.length) return null
  const boards: PhraseBoard[] = []
  for (let i = 0; i < data.phrases.length; i++) {
    const item: unknown = data.phrases[i]
    if (!isRecord(item)) return null
    const { phraseId, phrase } = item
    // 숨긴 이름이 엉뚱한 문장에 붙지 않게, 보낸 문장과 글자가 같은 줄만 받는다.
    if (typeof phraseId !== 'string' || !PHRASE_ID_PATTERN.test(phraseId) || phrase !== sent[i]) return null
    const ranking = parseRows(item.ranking)
    if (!ranking) return null
    boards.push({ phraseId, phrase, ranking })
  }
  return boards
}

/** 문장들의 상위 순위를 받아 온다(보낸 순서 그대로). 문장은 보내기 전에 cleanPhrase로 정리한다. */
export async function fetchBoards(phrases: readonly string[], limit = BOARD_LIMIT): Promise<PhraseBoard[]> {
  const list: string[] = []
  for (const raw of phrases) {
    const phrase = cleanPhrase(raw)
    if (phrase === null) throw new TypingRankingError(0, 'invalid_phrase', list.length)
    list.push(phrase)
  }
  if (list.length === 0 || list.length > MAX_PHRASES) throw new TypingRankingError(0, 'invalid_phrases')
  const n = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), BOARD_LIMIT) : BOARD_LIMIT

  let res: Response
  try {
    res = await resolveFetch()(`${TYPING_SERVER_URL}/api/typing/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bmf-Space-Id': TYPING_SPACE_ID },
      body: JSON.stringify({ phrases: list, limit: n }),
    })
  } catch {
    // CORS로 막힌 경우도 브라우저는 여기(네트워크 오류)로 알려 준다.
    throw new TypingRankingError(0, 'network')
  }
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  if (!res.ok) {
    const r = isRecord(data) ? data : {}
    // 서버가 준 오류 코드는 짧은 영문 코드일 때만 쓴다(화면 문구를 고를 때만 쓰고 그대로 보여 주지 않는다).
    const code = typeof r.error === 'string' && /^[a-z0-9_]{1,40}$/.test(r.error) ? r.error : 'http_error'
    const index = typeof r.index === 'number' && Number.isInteger(r.index) && r.index >= 0 ? r.index : undefined
    throw new TypingRankingError(res.status, code, index)
  }
  const boards = parseBoardsResponse(data, list)
  if (!boards) throw new TypingRankingError(res.status, 'bad_response')
  return boards
}

/** 랭킹 서버 오류를 운영자에게 보여 줄 말로 바꾼다 */
export function describeRankingError(err: unknown): string {
  if (!(err instanceof TypingRankingError)) return '랭킹 기록을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  switch (err.code) {
    case 'network':
    case 'origin_not_allowed':
      return '랭킹 서버에 연결하지 못했어요. 서버의 허용 주소(ALLOWED_ORIGINS)에 이 관리 화면 주소가 있어야 해요.'
    case 'tenant_not_allowed':
      return `랭킹 서버가 이 스테이지(${TYPING_SPACE_ID})를 허용하지 않아요. 서버 설정을 확인해 주세요.`
    case 'invalid_phrase':
    case 'invalid_phrases':
      return '랭킹 서버가 이 문장을 받지 않았어요. 문장을 확인해 주세요.'
    case 'too_many_requests':
      return '요청이 많아 랭킹 서버가 잠시 막았어요. 조금 뒤에 다시 불러와 주세요.'
    case 'bad_response':
      return '랭킹 서버 응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.'
    default:
      return `랭킹 서버가 요청을 처리하지 못했어요 (HTTP ${err.status}). 잠시 뒤 다시 시도해 주세요.`
  }
}

/**
 * 문장 id를 이 브라우저에서 계산한다 — 서버(phraseIdOf)와 같은 규칙: 정리한 문장(NFC)의 SHA-256 앞 8자리(16진수).
 * 숨긴 이름 목록에 문장 이름을 붙이는 데만 쓴다(숨길 때 저장하는 id는 서버 응답의 phraseId를 쓴다).
 * 브라우저 암호화 API를 쓸 수 없으면 null.
 */
export async function phraseIdOf(phrase: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(phrase.normalize('NFC')))
    return Array.from(new Uint8Array(digest).slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}
