# 대화 숨김 설계

대화 목록의 대화를 Pixel Agents 안에서만 숨기고 다시 복구합니다. Claude Code의 세션 파일은 변경하지 않습니다.

## 의도

- 유저가 다시 열지 않을 대화를 Recent와 Directory별 목록에서 제거합니다.
- 숨긴 대화를 Pixel Agents 안에서 복구합니다.

## 목표

- 대화 행에서 대화를 숨깁니다.
- 숨긴 대화는 Recent, Directory별 목록, 대화 검색 결과에 표시하지 않습니다.
- Settings의 `Hidden conversations` 항목에서 숨긴 대화를 제목으로 검색하고 복구합니다.
- 숨김 목록은 데스크톱과 폰이 함께 사용합니다.

## 범위 밖

- 세션 파일(`~/.claude/projects/`의 트랜스크립트) 삭제
- 여러 대화를 한 번에 숨기는 기능
- VS Code 확장. 대화 목록이 standalone에만 있습니다.

## 하면 안 되는 것

- 트랜스크립트 파일과 `conversations.json`(대화별 캐릭터·좌석)을 변경하는 것.
- 숨긴 대화 때문에 Directory별 목록이 5개보다 적게 표시되거나 `Show 5 more`가 잘못 표시되는 것.

## 방식

| 방식                                  | 내용                                                                                     | 결과                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1. 대화 검색 창을 숨김 목록 상태로 엶 | Settings의 `Hidden conversations` 항목이 `ConversationSearch`를 숨김 목록 상태로 엽니다. | 채택. 제목 검색과 스크롤 페이징을 그대로 사용합니다.                   |
| 2. Settings 모달 안에 목록 표시       | Settings 모달이 숨긴 대화를 직접 나열합니다.                                             | 채택하지 않음. 숨긴 대화가 많으면 Settings가 길어지고 검색이 없습니다. |

유저가 1을 선택했습니다.

## 설계

아래 항목은 작성자가 결정한 내용입니다.

### 저장 (server)

- 숨긴 세션 ID를 `~/.pixel-agents/hidden-conversations.json`에 `{ version: 1, sessionIds: string[] }`로 저장합니다. `conversations.json`은 최신 500개만 유지하므로 사용하지 않습니다.
- 저장은 `writeJsonAtomic`을 사용합니다.
- 세션 ID는 UUID 형식만 저장합니다. 개수 상한을 상수로 지정하고, 상한을 넘으면 가장 먼저 숨긴 ID를 제거합니다.

### 메시지 (core, server)

- ClientMessage `setConversationHidden { sessionId, hidden }`를 추가합니다. `hidden: true`는 숨김, `false`는 복구입니다.
  - 오피스의 에이전트가 실행 중인 세션을 숨기는 요청은 처리하지 않습니다.
- ServerMessage `conversationsChanged`(필드 없음)를 추가합니다. 숨김 목록을 저장한 뒤 모든 접속에 전달합니다. 대화 목록과 검색 창은 `conversationsChanged`를 수신하면 목록을 다시 요청합니다.
- `searchConversations`에 선택 필드 `hidden`을 추가합니다. `hidden: true`이면 숨긴 대화만 결과로 전달합니다. `conversationSearchResults`는 `hidden`을 그대로 포함합니다.
- `core/asyncapi.yaml`을 수정하고 `core/src/messages.ts`를 재생성합니다.

### 목록 (server `conversations.ts`)

- `listConversations`와 `searchConversations`가 숨긴 세션을 제외합니다. 5개 개수, `limits`, `more`는 제외한 뒤의 대화로 계산합니다.
- 오피스의 에이전트가 실행 중인 세션은 숨김 목록에 있어도 표시합니다. 에이전트가 종료되면 다시 표시하지 않습니다.
- `hidden: true` 검색은 Directory의 트랜스크립트 중 숨김 목록에 있고 실행 중이 아닌 대화를 전달합니다. 삭제된 Directory의 숨긴 대화는 결과에 없습니다.

### 화면 (webview)

- 대화 행(`ConversationRow`)에 숨김 버튼(`close` 아이콘, 접근성 이름 `Hide`)을 추가합니다. 행은 `<button>`이므로 행과 숨김 버튼을 같은 부모 아래에 나란히 배치합니다.
  - 데스크톱: 행에 마우스를 올리면 시간 자리에 표시합니다.
  - 폰: 행을 길게 누르면(`useLongPress`) 표시합니다. 다른 곳을 누르면 사라집니다.
  - 실행 중인 대화의 행에는 표시하지 않습니다.
  - Recent, Directory별 목록, 대화 검색 결과의 행에 모두 적용합니다.
- 숨김 버튼을 누르면 확인 창 없이 숨깁니다.
- Settings에 `Hidden conversations` 항목을 추가합니다. 대화 목록이 있는 화면(standalone, 토큰 접속, 터미널 사용)에만 표시합니다. 누르면 Settings를 닫고 `ConversationSearch`를 숨김 목록 상태로 엽니다.
- 숨김 목록 상태의 `ConversationSearch`:
  - 제목은 `Hidden conversations`입니다.
  - 각 행의 끝에 `Restore` 버튼을 표시합니다. 행을 눌러도 대화를 재개하지 않습니다.
  - 결과가 없으면 `No hidden conversations.`를 표시합니다.

### 테스트와 문서

- server Vitest: 숨김 저장·복구, 목록 개수와 `more`, 검색의 `hidden`, 실행 중인 세션 표시.
- standalone e2e: 숨김 → 목록에서 사라짐 → Settings에서 복구 → 목록에 다시 표시.
- 프로젝트 `CLAUDE.md`의 Recent conversations 절·메시지 개수·Persistence 목록, `README.md`, `docs/usage.ko.md`를 수정합니다.
