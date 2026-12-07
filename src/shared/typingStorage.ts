import { client } from './client'
import { isLocalPreview } from './storage'
import {
  LOCAL_SETTINGS_STORAGE_KEY,
  TYPING_SETTINGS_KEY,
  parseTypingSettings,
  unwrapStoredData,
  type TypingSettings,
} from './typingSettings'

// ────────────────────────────────────────────────────────────────────────
// 가사 빨리 치기 설정 저장소 (플랫폼 내장 JSON 저장소 custom-template-data, displayKey = TYPING_SETTINGS_KEY)
//
//   GET  /home/v1/custom-template-data/{displayKey}   — 조회 (없으면 404)
//   POST /home/v1/custom-template-data                — 생성 { displayKey, data }
//   PUT  /home/v1/custom-template-data/{displayKey}   — 수정 { data }   (없는 키는 404 — upsert 아님)
//   (포털 API 레퍼런스 › 운영자 탭 › Gateway - 커스텀 템플릿 데이터 — storage.ts와 같은 API)
//
// 저장 권한은 어드민 게이트웨이가 운영자 로그인 쿠키 + MANAGEMENT 키(bsm_)로 확인한다 — 관리 키가 필요 없다.
// 팬 화면(/minigame-typing)은 같은 displayKey를 PUBLIC 키로 읽는다(1분 단위 값을 붙여 읽어서 1분 안에 반영).
// 로컬(localhost)에는 어드민 로그인이 없어 호출이 안 되므로, 브라우저 저장(localStorage, LOCAL_SETTINGS_STORAGE_KEY)으로 대신한다.
// ────────────────────────────────────────────────────────────────────────

const PATH = '/home/v1/custom-template-data/{displayKey}'
const CREATE_PATH = '/home/v1/custom-template-data'

export interface StoredTypingSettings {
  /** 저장된 설정. 저장한 적이 없거나(404) 저장된 값을 읽을 수 없으면 null — 팬 화면은 이때 랭킹 서버의 기본 문장을 쓴다 */
  settings: TypingSettings | null
  /** 저장소에 값이 있는지 — 있으면 PUT, 없으면 POST로 저장한다 */
  exists: boolean
}

/** 저장할 때 충돌(다른 운영자가 먼저 바꿈)을 알아채는 기준 */
export function snapshotOf(stored: StoredTypingSettings): string {
  return stored.exists ? JSON.stringify(stored.settings) : ''
}

/** 화면에서 바로 보여 줄 수 있는 오류(저장 전 검사 등) */
export class TypingStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TypingStorageError'
  }
}

const statusOf = (err: unknown): number | null => {
  const status = typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined
  return typeof status === 'number' ? status : null
}

function readLocal(): StoredTypingSettings {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(LOCAL_SETTINGS_STORAGE_KEY)
  } catch {
    return { settings: null, exists: false }
  }
  if (!raw) return { settings: null, exists: false }
  try {
    return { settings: parseTypingSettings(JSON.parse(raw)), exists: true }
  } catch {
    return { settings: null, exists: true }
  }
}

export async function readTypingSettings(): Promise<StoredTypingSettings> {
  if (isLocalPreview()) return readLocal()
  try {
    const res = await client.get<unknown>(PATH, { path: { displayKey: TYPING_SETTINGS_KEY } })
    return { settings: parseTypingSettings(unwrapStoredData(res.data)), exists: true }
  } catch (err) {
    if (statusOf(err) === 404) return { settings: null, exists: false }
    throw err
  }
}

export type SaveOutcome = { ok: true; stored: StoredTypingSettings } | { ok: false; conflict: true; at: string | null }

/**
 * 저장. 저장 직전에 한 번 더 읽어, 처음 불러온 값(loadedSnapshot)과 다르면(다른 운영자가 먼저 바꿈) conflict를 돌려준다.
 * force면 그대로 덮어쓴다. 보내기 전에 typingSettings.ts의 규칙(parseTypingSettings)으로 다시 검사해,
 * 규칙에 걸려 빠지는 값이 하나라도 있으면 저장하지 않는다.
 */
export async function writeTypingSettings(next: TypingSettings, loadedSnapshot: string, force = false): Promise<SaveOutcome> {
  const clean = parseTypingSettings(next)
  if (
    !clean ||
    clean.title !== next.title ||
    clean.phrases.length !== next.phrases.length ||
    clean.visibleCount !== next.visibleCount ||
    clean.profileTiming !== next.profileTiming ||
    clean.hidden.length !== next.hidden.length ||
    clean.updatedAt !== next.updatedAt
  ) {
    throw new TypingStorageError('저장 규칙에 맞지 않는 값이 있어 저장하지 않았어요. 게임 이름·문장·숨긴 이름을 확인해 주세요.')
  }

  const current = await readTypingSettings()
  if (!force && current.exists && snapshotOf(current) !== loadedSnapshot) {
    return { ok: false, conflict: true, at: current.settings?.updatedAt ?? null }
  }

  if (isLocalPreview()) {
    window.localStorage.setItem(LOCAL_SETTINGS_STORAGE_KEY, JSON.stringify(clean))
  } else if (current.exists) {
    await client.put(PATH, { path: { displayKey: TYPING_SETTINGS_KEY }, body: { data: clean } })
  } else {
    await client.post(CREATE_PATH, { body: { displayKey: TYPING_SETTINGS_KEY, data: clean } })
  }
  return { ok: true, stored: { settings: clean, exists: true } }
}

/** 저장소(b.stage 게이트웨이) 오류를 운영자에게 보여 줄 말로 바꾼다. 응답 본문은 화면에 그대로 내보내지 않는다. */
export function describeStorageError(err: unknown, action: 'read' | 'write' = 'read'): string {
  if (err instanceof TypingStorageError) return err.message
  const status = statusOf(err)
  if (status === 401 || status === 403) {
    return '권한이 없어요. 운영자로 로그인했는지, 이 스테이지의 관리 권한이 있는지 확인해 주세요.'
  }
  if (status === 409) return '저장하는 사이에 다른 운영자가 먼저 저장했어요. 다시 불러온 뒤 저장해 주세요.'
  if (status !== null && status >= 500) return `저장소에 일시적인 문제가 있어요. 잠시 뒤 다시 시도해 주세요 (HTTP ${status}).`
  if (status !== null && status >= 400) {
    return action === 'write'
      ? `저장소가 요청을 받지 않았어요 (HTTP ${status}). 문장·이름에 <script> 같은 글자가 있으면 거부될 수 있어요.`
      : `저장소가 요청을 받지 않았어요 (HTTP ${status}).`
  }
  if (typeof err === 'object' && err !== null && typeof (err as { timeout?: unknown }).timeout === 'number') {
    return '응답이 너무 늦어요. 잠시 뒤 다시 시도해 주세요.'
  }
  return '저장소에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.'
}
