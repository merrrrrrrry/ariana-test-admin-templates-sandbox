import { createTemplate } from '@bstage-sdk/react'
import { cssVar } from '@bstage-sdk/design/admin'
import TypingGameSettings from '../../shared/TypingGameSettings'

// 어드민 설정 화면 — 팬 화면(유저 레포 ariana-test-custom-templates-sandbox)의 "가사 빨리 치기"(/minigame-typing)를
// 코드 수정 없이 운영한다. 저장 위치는 b.stage가 아니라 랭킹 서버(ariana-test-viewers-server)의 관리 API다.
// 메뉴 위치는 코드가 아니라 포털 페이지 설정의 GNB 메뉴에서 정한다.
export default function TypingGameSettingsPage() {
  return (
    <div style={{ minHeight: '100vh', background: cssVar('bg/grouped-default') }}>
      <TypingGameSettings />
    </div>
  )
}

createTemplate(TypingGameSettingsPage, {
  name: 'ariana-test-typing-game-settings',
})
