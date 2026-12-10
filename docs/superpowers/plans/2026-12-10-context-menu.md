# 우클릭 메뉴 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 앱 안의 우클릭이 브라우저 메뉴 대신 대상에 맞는 자체 메뉴를 표시합니다.

**Architecture:** `webview-ui/src/contextMenu/`에 메뉴 상태(React 밖의 store), 순수 규칙(위치·예외 판정), window 리스너 설치, App 최상위의 `ContextMenuHost`를 추가합니다. 대상 컴포넌트는 `onContextMenu={contextMenuHandler(() => items)}`로 항목만 선언합니다. React 핸들러가 먼저 실행되고 window 리스너가 나중에 실행되므로, window 리스너는 선언한 대상이 없는 우클릭에서 브라우저 메뉴만 차단하고 열린 메뉴를 닫습니다.

**Tech Stack:** TypeScript, React 19, Vitest(Node), Playwright(standalone).

**Spec:** `docs/superpowers/specs/2026-12-10-context-menu-design.md`

## Global Constraints

- 브랜치 `feat/context-menu`에서 작업합니다(현재 `main`). 머지·push는 유저 지시 후에 실행합니다.
- 메뉴 문구: `Resume`, `Hide`, `Go to agent`, `Restore`, `Open terminal`, `Close agent`, `Launch`, `Edit`.
- 매직 넘버·셀렉터는 `webview-ui/src/constants.ts`에 추가합니다. 색상 리터럴을 인라인으로 작성하지 않습니다.
- store와 헬퍼는 `.ts` 파일에 작성합니다(`react-refresh/only-export-components`).
- `OfficeCanvas`, `CharacterPicker`, `MobileAgentBar`의 `onContextMenu`는 변경하지 않습니다.
- 주석은 영어, 현재 상태와 이유만 작성합니다.
- VS Code e2e(`e2e/tests/claude/**`)는 실행하지 않습니다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`

## Review Focus

- 화면 오른쪽 아래 모서리에서 우클릭 → 메뉴 전체가 화면 안에 표시됩니다(Task 1).
- 텍스트 입력란·터미널 우클릭 → 브라우저 메뉴가 표시됩니다(Task 1 판정 테스트).
- 터치 길게 누름 → 자체 메뉴가 표시되지 않고 기존 길게 누름 동작이 유지됩니다(Task 1 store 테스트).
- 메뉴가 열린 상태에서 대상이 아닌 곳을 우클릭 → 메뉴가 닫힙니다(Task 1 store 테스트).
- 숨김 목록 모달 위에서 메뉴를 열고 Escape → 메뉴만 닫히고 모달은 유지됩니다(Task 2, 미확인 대상).

---

### Task 1: 메뉴 상태와 규칙

**Files:**

- Create: `webview-ui/src/contextMenu/contextMenuRules.ts`, `webview-ui/src/contextMenu/contextMenuStore.ts`
- Modify: `webview-ui/src/constants.ts`
- Test: `webview-ui/test/contextMenu.test.ts`

**Interfaces:**

- Produces:
  - constants: `CONTEXT_MENU_Z_INDEX`(모든 모달보다 위), `CONTEXT_MENU_MARGIN_PX = 4`, `BROWSER_MENU_SELECTOR = 'input, textarea, [contenteditable="true"], .xterm'`
  - `placeMenu(point: {x, y}, size: {width, height}, viewport: {width, height}, margin: number): {left, top}` — 우클릭 위치에 왼쪽 위 모서리를 배치합니다. 오른쪽·아래로 넘치면 넘친 만큼 옮기고, `margin`보다 작아지지 않습니다.
  - `keepsBrowserMenu(target: unknown): boolean` — `target.closest(BROWSER_MENU_SELECTOR)`가 있으면 true. `closest`가 없는 대상은 false.
  - `ContextMenuItem = { label: string; onPress: () => void }`
  - `contextMenu` store: `getState(): { x, y, items } | null`, `subscribe(fn): () => void`, `open(at: {x, y}, items, event: object)`, `close()`, `notePointer(pointerType: string)`, `opensMenus(): boolean`(마지막 pointer가 touch가 아님), `claimed(event: object): boolean`(이 이벤트로 메뉴를 열었음).
  - `contextMenuHandler(items: () => ContextMenuItem[]): (e: { clientX, clientY, preventDefault(): void, nativeEvent: object }) => void` — 항상 `preventDefault`. 터치이거나 항목이 없으면 메뉴를 열지 않습니다.
  - `handleWindowContextMenu(e: { target: unknown; preventDefault(): void }): void` — `keepsBrowserMenu`이면 아무것도 하지 않습니다. 아니면 `preventDefault`, `claimed(e)`가 아니면 `close()`.

- [ ] Step 1: 실패하는 테스트 작성(위치 4건: 그대로·오른쪽 넘침·아래 넘침·화면보다 큰 메뉴, 판정 3건, store: 열기·닫기·구독 알림, 터치 무시, window 핸들러의 claimed/닫기/예외)
- [ ] Step 2: `cd webview-ui && npx vitest run test/contextMenu.test.ts` → FAIL(import 오류)
- [ ] Step 3: 구현
- [ ] Step 4: 같은 명령 → PASS
- [ ] Step 5: 커밋 `feat(webview): the context menu's state and rules`

### Task 2: 메뉴 표시와 리스너

**Files:**

- Create: `webview-ui/src/contextMenu/ContextMenuHost.tsx`
- Modify: `webview-ui/src/App.tsx`(최상위에 `<ContextMenuHost />`)

- 동작: `useSyncExternalStore`로 store를 구독합니다. 마운트 시 window에 `pointerdown`(capture → `notePointer`, 메뉴 밖이면 `close`), `contextmenu`(bubble → `handleWindowContextMenu`), `keydown`(capture, 메뉴가 열려 있고 Escape이면 `stopImmediatePropagation` 후 `close`), `resize`·`blur`·`wheel`(→ `close`)을 등록합니다. 패널은 `position: fixed`, `role="menu"`, `data-testid="context-menu"`, 항목은 `role="menuitem"` 버튼입니다. 크기를 `useLayoutEffect`에서 측정해 `placeMenu`의 위치를 적용합니다. 모양은 `Dropdown` 패널·`DropdownItem`과 같은 클래스를 사용합니다.

- [ ] Step 1: 구현
- [ ] Step 2: `npm run check-types && (cd webview-ui && npx tsc -b) && npm run lint && npm run test:webview` → 오류 없음
- [ ] Step 3: 커밋 `feat(webview): one context menu for the app, the browser's kept for text and the terminal`

### Task 3: 대상 3곳

**Files:**

- Modify: `webview-ui/src/conversations/ConversationList.tsx`(`ConversationRow`), `webview-ui/src/components/AgentCard.tsx`, `webview-ui/src/components/LaunchDrawer.tsx`(`DirectoryRow`)

- `ConversationRow`: `Restore` 액션이면 `[Restore]`, 실행 중이면 `[Go to agent → onPress]`, 과거 대화이면 `[Resume → onPress, Hide → action.onPress]`(Hide 액션이 없으면 Resume만). 기존 `onContextMenu`를 교체합니다.
- `AgentCard`: `[Open terminal → onSelect(agentId), Close agent → onClose(agentId)]`.
- `DirectoryRow`: `[Launch → onSelect(directory), Edit → onEditDirectory(directory)]`, Edit은 `editable`일 때만. 기존 `onContextMenu`를 교체합니다. 터치에서는 `contextMenuHandler`가 `preventDefault`만 실행하므로 길게 누름 동작이 유지됩니다.

- [ ] Step 1: 구현
- [ ] Step 2: Task 2 Step 2와 같은 명령 → 오류 없음
- [ ] Step 3: 커밋 `feat(webview): context menus on conversation rows, agent cards and Directory rows`

### Task 4: e2e와 문서

**Files:**

- Modify: `e2e/tests/standalone/conversations.spec.ts`, `e2e/README.md`(재생성), `CLAUDE.md`, `README.md`, `docs/usage.ko.md`

- [ ] Step 1: e2e 작성 — 과거 대화 8개 구성에서 Recent 첫 행(`Chat 8`)을 우클릭 → `context-menu`에 `Resume`·`Hide` → `Hide` 클릭 → 메뉴 사라짐, Recent 첫 행 `Chat 7`. 사이드바 빈 곳 우클릭 → `context-menu` 0개.
- [ ] Step 2: `npm run build` 후 `npm run e2e -- --workers=1 e2e/tests/standalone/conversations.spec.ts` → PASS (Playwright 브라우저가 없으면 실행하지 않고 미확인으로 기록합니다)
- [ ] Step 3: `npm run e2e:inventory`
- [ ] Step 4: 문서 수정
- [ ] Step 5: `npm run compile && npm test` → 오류 없음
- [ ] Step 6: 커밋 `test(e2e), docs: the context menu`
