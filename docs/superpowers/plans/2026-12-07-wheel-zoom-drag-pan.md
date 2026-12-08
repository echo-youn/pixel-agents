# 휠 줌·드래그 카메라 이동 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 오피스 캔버스에서 휠은 줌을, 왼쪽 버튼 드래그는 카메라 이동을 실행합니다.

**Architecture:** 카메라 모드 전환 규칙은 `OfficeState.manualPan()` 한 곳에 있습니다. `OfficeCanvas`는 마우스 제스처(누름 → 10px 초과 → 이동)를 ref로 추적하고 `manualPan()`의 결과를 `onCameraModeChange`로 전달합니다. 휠 핸들러는 이동 분기를 제거하고 줌만 실행합니다.

**Tech Stack:** TypeScript, React 19, Vitest(Node), Playwright(standalone).

**Spec:** `docs/superpowers/specs/2026-12-07-wheel-zoom-drag-pan-design.md`

## Global Constraints

- 브랜치 `feat/wheel-zoom-drag-pan`에서 작업합니다(현재 `main`).
- 줌은 정수 단계 `ZOOM_MIN`~`ZOOM_MAX`, 누적 임계값은 기존 `ZOOM_SCROLL_THRESHOLD`(50)입니다.
- 드래그 판정 거리는 기존 `withinTapSlop`(`TOUCH_TAP_MAX_MOVE_PX` = 10 CSS px)을 사용합니다. 새 상수를 추가하지 않습니다.
- 터치 제스처(`useCanvasTouchGestures`)와 줌 중심은 변경하지 않습니다.
- 주석은 영어(파일의 기존 주석 언어), 현재 상태와 이유만 작성합니다.
- VS Code e2e(`e2e/tests/claude/**`)는 실행하지 않습니다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`

## Review Focus

- 드래그를 Player 위에서 놓음 → 모드가 `free`로 유지됩니다(Task 4 e2e).
- 10px 이하로 움직인 배경 클릭 → `player` 모드가 유지됩니다(Task 4 e2e).
- 드래그 중 마우스가 캔버스를 벗어남 → 이동이 종료되고, 다음 클릭이 정상 처리됩니다(Task 3 Step 3의 플래그 초기화 규칙).
- Player가 없는 오피스(read-only)에서 드래그 → 모드 변경 없이 카메라만 이동합니다(Task 1 테스트).
- 편집 모드 SELECT 도구에서 가구 위 드래그 → 가구 이동이 유지됩니다(Task 3 Step 4, 수동 확인).

---

### Task 1: `OfficeState.manualPan()`

**Files:**

- Modify: `webview-ui/src/office/engine/officeState.ts` (`clickPlayer` 아래, `breakCameraFollow` 주석)
- Test: `webview-ui/test/officePlayer.test.ts`

**Interfaces:**

- Produces: `manualPan(): { cameraModeChanged: boolean }` — `breakCameraFollow()`를 실행합니다. `cameraMode === 'player' && player !== null`이면 `cameraMode = 'free'`로 전환하고 `true`를 전달합니다. 선택(`selectedAgentId`)은 변경하지 않습니다.

- [ ] **Step 1: 실패하는 테스트 작성** (파일의 기존 `office()` 헬퍼 사용)

```ts
test('player mode: a manual pan frees the camera and keeps the selection', () => {
  const { os } = office();
  os.selectedAgentId = 1;
  os.cameraFollowId = 1;
  assert.deepEqual(os.manualPan(), { cameraModeChanged: true });
  assert.equal(os.cameraMode, 'free');
  assert.equal(os.cameraFollowId, null);
  assert.equal(os.selectedAgentId, 1);
  assert.equal(os.cameraFocus(), null);
});

test('free mode: a manual pan only stops the follow', () => {
  const { os } = office();
  os.setCameraMode('free');
  os.cameraFollowId = 1;
  assert.deepEqual(os.manualPan(), { cameraModeChanged: false });
  assert.equal(os.cameraFollowId, null);
});

test('an office without a player: a manual pan leaves the mode alone', () => {
  const os = new OfficeState(floorLayout());
  assert.deepEqual(os.manualPan(), { cameraModeChanged: false });
  assert.equal(os.cameraMode, 'player');
});
```

- [ ] **Step 2:** `cd webview-ui && npx vitest run test/officePlayer.test.ts` → 3건 FAIL (`manualPan is not a function`).
- [ ] **Step 3:** `manualPan` 구현. TSDoc에 계약(전환 조건, `cameraModeChanged`의 용도)을 작성합니다. `breakCameraFollow`의 주석 "Every manual pan (mouse, wheel, touch)"을 현재 호출처(터치, `manualPan`)에 맞게 수정합니다.
- [ ] **Step 4:** 같은 명령 → 전체 PASS.
- [ ] **Step 5:** 커밋 `feat(office): a manual pan frees the camera from the Player`

### Task 2: 휠 = 줌

**Files:**

- Modify: `webview-ui/src/office/components/OfficeCanvas.tsx` (`handleWheel`, 그 위 주석, `zoomAccumulatorRef` 주석)

- [ ] **Step 1:** `handleWheel`에서 `ctrlKey || metaKey` 조건과 이동 분기(`breakCameraFollow` + `clampPan`)를 제거합니다. 모든 휠 이벤트가 기존 누적 줌 로직을 실행합니다(`deltaY < 0` = 줌인). `preventDefault()`는 유지합니다. deps에서 사용하지 않는 값을 제거합니다.
- [ ] **Step 2:** 주석 "Ctrl+wheel to zoom, plain wheel/trackpad to pan"을 "Wheel (mouse or trackpad scroll, pinch included): zoom one whole step per ZOOM_SCROLL_THRESHOLD of travel"로 수정합니다.
- [ ] **Step 3:** `npm run check-types && cd webview-ui && npx eslint src/office/components/OfficeCanvas.tsx` → 오류 없음.
- [ ] **Step 4:** 커밋 `feat(office): the wheel zooms the office`

### Task 3: 왼쪽 드래그 = 카메라 이동

**Files:**

- Modify: `webview-ui/src/office/components/OfficeCanvas.tsx` (refs, `handleMouseDown`, `handleMouseMove`, `handleMouseUp`, `handleClick`, `handleMouseLeave`, 렌더 루프의 카메라 주석)

**Interfaces:**

- Consumes: `officeState.manualPan(): { cameraModeChanged: boolean }` (Task 1), `withinTapSlop(dx, dy)` (`touch/touchPrimitives.ts`), prop `onCameraModeChange?: (mode: CameraMode) => void`.

- [ ] **Step 1: refs.** `panPressRef = useRef<{ mouseX: number; mouseY: number } | null>(null)`(왼쪽 버튼을 눌렀고 아직 10px 이하), `pannedRef = useRef(false)`(직전 누름이 카메라를 이동함). 기존 `isPanningRef`·`panStartRef`를 두 버튼이 공유합니다. 주석 "Middle-mouse pan state"를 수정합니다.
- [ ] **Step 2: 이동 시작 함수.** 컴포넌트 안에 `beginPan(clientX, clientY)`: `officeState.manualPan()` 호출 → `cameraModeChanged`이면 `onCameraModeChange?.(officeState.cameraMode)`, `isPanningRef = true`, `panStartRef`에 현재 마우스·`panRef` 저장, 커서 `grabbing`. 가운데 버튼 분기는 기존 인라인 코드 대신 `beginPan`을 호출합니다.
- [ ] **Step 3: 일반 모드.**
  - `handleMouseDown`: 진입 시 `pannedRef = false`. `e.button === 0 && !isEditMode`이면 `panPressRef`에 좌표를 저장합니다.
  - `handleMouseMove`: 이동 분기(`isPanningRef`) 다음에, `panPressRef`가 있고 `!withinTapSlop(dx, dy)`(CSS px)이면 `panPressRef = null`, `pannedRef = true`, `beginPan(e.clientX, e.clientY)` 후 return. `panStartRef`의 기준이 승격 시점의 좌표이므로 카메라가 10px 건너뛰지 않습니다.
  - `handleMouseUp`: `e.button === 0`이면 `panPressRef = null`. `isPanningRef`가 true이면 false로 바꾸고 커서를 `isEditMode ? 'crosshair' : 'default'`로 되돌린 뒤 return(편집 모드 드래그 처리로 내려가지 않습니다). 가운데 버튼 분기는 유지합니다.
  - `handleClick`: `pannedRef`가 true이면 false로 바꾸고 return(`performTap` 미호출).
  - `handleMouseLeave`: `panPressRef = null`. `pannedRef`는 다음 `mousedown`이 초기화합니다.
- [ ] **Step 4: 편집 모드 SELECT.** `handleMouseDown`의 `actAsSelect && tile` 분기에서 가구가 없을 때(기존 `clearSelection` 다음) `panPressRef`에 좌표를 저장하고 return합니다(`isDragging`·`onEditorTileAction` 미실행 — SELECT에서는 칠할 대상이 없습니다. 구현 전 `handleEditorTileAction`의 SELECT·`FURNITURE_PLACE`(placing === null) 분기가 아무 편집도 하지 않는지 읽고, 편집이 있으면 return하지 않고 기존 흐름을 유지합니다). `tile`이 null인 맵 바깥 누름도 `actAsSelect`이면 `panPressRef`를 저장합니다. 가구 위 누름은 기존 `startDrag`입니다.
- [ ] **Step 5: 주석.** 렌더 루프의 "a manual pan cancels both. In the camera's player mode … a manual pan is drawn back to it"를 현재 동작(마우스 드래그는 `manualPan`으로 `free` 전환, 터치 이동은 Player로 돌아감)으로 수정합니다. `officeState.ts`의 `cameraFollowTarget`·`cameraFocus` 주석 중 "through manual pans" 표현도 같이 수정합니다.
- [ ] **Step 6:** `npm run check-types && npm run lint && npm run test:webview` → 오류 없음, 전체 PASS.
- [ ] **Step 7:** 커밋 `feat(office): a drag on the office moves the camera`

### Task 4: e2e와 문서

**Files:**

- Modify: `e2e/tests/standalone/player.spec.ts`, `e2e/README.md`(재생성), `CLAUDE.md`

- [ ] **Step 1: e2e 추가** (`Standalone / player` describe, 기존 `waitForPlayer`·`cameraMode` 헬퍼와 테스트 훅 `getTileCenter` 사용. 캔버스 좌표는 `office-canvas`의 `boundingBox()` + `getTileCenter` 결과입니다.)

  1. `a drag on the office frees the camera, and letting go over the player keeps it free @area:standalone`
     - `cameraMode` = `'player'` 확인.
     - 캔버스 위 한 점에서 `mouse.down` → 5px 이동 → `mouse.up`: `cameraMode`가 `'player'`(800ms 뒤에도).
     - 같은 점에서 `mouse.down` → 80px 이동(`steps: 8`): `cameraMode`가 `'free'`.
     - 누른 채 Player 타일의 `getTileCenter` 좌표로 이동 → `mouse.up`: `cameraMode`가 `'free'`(800ms 뒤에도).
     - Player 타일 중심을 `mouse.click`: `cameraMode`가 `'player'`(클릭 규칙 유지).
  2. `the wheel zooms the office @area:standalone`
     - `data-testid="zoom-level"`의 줌 값을 조회합니다(`PixelText`가 DOM에 노출하는 텍스트·`aria-label`을 구현 시 확인. 조회할 수 없으면 `testHooks.ts`에 `getZoom?: () => number`를 추가합니다).
     - 캔버스 위에서 `mouse.wheel(0, -100)` → 줌 값 +1. `mouse.wheel(0, 100)` → 원래 값.

- [ ] **Step 2:** `npm run package`(e2e가 `dist`를 사용) 후 `npm run e2e -- --workers=1 --grep "Standalone / player"` → PASS. 기존 player 테스트도 PASS.
- [ ] **Step 3:** `npm run e2e:inventory` → `e2e/README.md` 갱신.
- [ ] **Step 4: `CLAUDE.md`.** "Office UI → Rendering"의 "Pan via middle-mouse drag (`panRef`)"를 휠 줌·왼쪽/가운데 드래그 이동으로 수정합니다. "Player" 절의 "a manual pan is drawn back"을 "a mouse drag switches to `free` (`OfficeState.manualPan`); a touch pan is drawn back"으로 수정합니다. "Layout Editor"에 SELECT 도구의 빈 곳 드래그 = 카메라 이동 한 문장을 추가합니다.
- [ ] **Step 5:** `npm run check-types && npm run lint && npm run test:webview` → PASS.
- [ ] **Step 6:** 커밋 `test(e2e): wheel zoom and drag pan` (문서 포함).
