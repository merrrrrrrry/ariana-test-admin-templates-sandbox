import { createTemplate } from '@bstage-sdk/react'
import { cssVar } from '@bstage-sdk/design/admin'
import TypingGameSettings from '../../shared/TypingGameSettings'

// 어드민 설정 화면 — 팬 화면(유저 레포 ariana-test-custom-templates-sandbox)의 "가사 빨리 치기"(/minigame-typing)를
// 코드 수정 없이 운영한다. 설정은 b.stage 저장소(custom-template-data, displayKey 'typing-game-settings')에
// 운영자 로그인으로 저장하고 팬 화면이 그 값을 읽는다(관리 키 없음). 랭킹 서버(ariana-test-viewers-server)는 기록 보기에만 부른다.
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
