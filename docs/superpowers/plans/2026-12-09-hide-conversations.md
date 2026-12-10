# 대화 숨김 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 대화 목록의 대화를 Pixel Agents 안에서만 숨기고, Settings의 `Hidden conversations`에서 복구합니다.

**Architecture:** 숨긴 세션 ID는 서버가 `~/.pixel-agents/hidden-conversations.json`에 저장합니다. `listConversations`와 `searchConversations`가 숨긴 세션을 제외하므로 개수·`more`·Recent가 서버 결과 그대로 유지됩니다. 클라이언트는 `setConversationHidden`을 전달하고, 서버가 브로드캐스트하는 `conversationsChanged`를 수신하면 목록을 다시 요청합니다. 복구 화면은 `ConversationSearch`의 숨김 목록 상태입니다.

**Tech Stack:** TypeScript, Fastify 서버, AsyncAPI 3.0 + Modelina, React 19, Vitest, Playwright(standalone).

**Spec:** `docs/superpowers/specs/2026-12-09-hide-conversations-design.md`

## Global Constraints

- 브랜치 `feat/hide-conversations`에서 작업합니다(현재 `main`).
- 트랜스크립트 파일과 `conversations.json`을 변경하지 않습니다.
- 화면 문구: `Hide`, `Restore`, `Hidden conversations`, `No hidden conversations.`
- 매직 넘버·문자열은 `server/src/constants.ts`, `webview-ui/src/constants.ts`에 추가합니다.
- 아이콘은 `PixelIcon`(`close`, scale 1)을 사용합니다. 색상 리터럴을 인라인으로 작성하지 않습니다.
- server 상대 import는 `.js` 확장자를 사용합니다. `core/src/messages.ts`는 직접 수정하지 않습니다.
- 주석은 영어(파일의 기존 주석 언어), 현재 상태와 이유만 작성합니다.
- VS Code e2e(`e2e/tests/claude/**`)는 실행하지 않습니다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`

## Review Focus

- `hidden-conversations.json`이 깨졌거나 배열이 아님 → 숨긴 대화가 없는 것으로 처리하고, 다음 숨김이 정상 파일을 저장합니다(Task 1).
- 트랜스크립트 6개 중 최신 1개를 숨김 → 목록이 5개이고 `more`가 없습니다(Task 2).
- 숨긴 세션을 오피스의 에이전트가 실행 중 → 목록에 표시되고 숨김 검색 결과에는 없습니다(Task 2).
- 다른 기기의 오래된 화면이 실행 중인 세션을 숨김 요청 → 저장하지 않고 브로드캐스트하지 않습니다(Task 3).
- UUID가 아닌 `sessionId`, boolean이 아닌 `hidden` → 저장하지 않습니다(Task 3).

---

### Task 1: 숨김 목록 저장

**Files:**

- Create: `server/src/sessionId.ts`, `server/src/hiddenConversations.ts`
- Modify: `server/src/constants.ts` (`CONVERSATIONS_FILE_NAME` 아래), `server/src/conversations.ts` (`SESSION_ID_PATTERN` 제거, `isSessionId` 사용)
- Test: `server/__tests__/hiddenConversations.test.ts`

**Interfaces:**

- Produces:
  - `isSessionId(value: unknown): value is string` — `conversations.ts`의 UUID 패턴을 옮깁니다.
  - `HIDDEN_CONVERSATIONS_FILE_NAME = 'hidden-conversations.json'`, `HIDDEN_CONVERSATIONS_MAX = 5_000`
  - `hiddenSessionIds(): ReadonlySet<string>` — 파일을 조회합니다. 파일이 없거나 형식이 다르면 빈 Set입니다. `sessionIds` 중 `isSessionId`인 값만 포함합니다.
  - `setConversationHidden(sessionId: string, hidden: boolean): boolean` — 목록이 변경되어 저장했으면 `true`. 이미 같은 상태이거나 저장이 실패하면 `false`(실패는 `console.error`). 저장 형식 `{ version: 1, sessionIds }`, 숨긴 순서 유지, `HIDDEN_CONVERSATIONS_MAX` 초과 시 앞쪽 ID부터 제거, `writeJsonAtomic` 사용.

- [ ] **Step 1: 실패하는 테스트 작성** (`$HOME`은 `isolateHome.setup.ts`가 임시 폴더로 지정합니다)

```ts
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = () => path.join(os.homedir(), PIXEL_AGENTS_DIR, HIDDEN_CONVERSATIONS_FILE_NAME);

it('hides and restores a session, saving only on a change', () => {
  expect(hiddenSessionIds().size).toBe(0);
  expect(setConversationHidden(uuid(1), true)).toBe(true);
  expect(setConversationHidden(uuid(1), true)).toBe(false);
  expect([...hiddenSessionIds()]).toEqual([uuid(1)]);
  expect(JSON.parse(fs.readFileSync(file(), 'utf-8'))).toEqual({
    version: 1,
    sessionIds: [uuid(1)],
  });
  expect(setConversationHidden(uuid(1), false)).toBe(true);
  expect(setConversationHidden(uuid(1), false)).toBe(false);
  expect(hiddenSessionIds().size).toBe(0);
});

it('reads a broken or foreign file as nothing hidden, and the next hide rewrites it', () => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  for (const body of ['{not json', '[]', '{"version":1,"sessionIds":"x"}']) {
    fs.writeFileSync(file(), body);
    expect(hiddenSessionIds().size).toBe(0);
  }
  fs.writeFileSync(file(), JSON.stringify({ version: 1, sessionIds: [uuid(2), '--flag', 7] }));
  expect([...hiddenSessionIds()]).toEqual([uuid(2)]);
  expect(setConversationHidden(uuid(3), true)).toBe(true);
  expect([...hiddenSessionIds()]).toEqual([uuid(2), uuid(3)]);
});

it('keeps the newest HIDDEN_CONVERSATIONS_MAX', () => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const full = Array.from({ length: HIDDEN_CONVERSATIONS_MAX }, (_, i) => uuid(i));
  fs.writeFileSync(file(), JSON.stringify({ version: 1, sessionIds: full }));
  setConversationHidden(uuid(HIDDEN_CONVERSATIONS_MAX), true);
  const ids = [...hiddenSessionIds()];
  expect(ids).toHaveLength(HIDDEN_CONVERSATIONS_MAX);
  expect(ids[0]).toBe(uuid(1));
  expect(ids.at(-1)).toBe(uuid(HIDDEN_CONVERSATIONS_MAX));
});

it('isSessionId takes only UUIDs', () => {
  expect(isSessionId(uuid(1))).toBe(true);
  expect(isSessionId('--resume')).toBe(false);
  expect(isSessionId(1)).toBe(false);
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run --root server __tests__/hiddenConversations.test.ts` → import 오류로 FAIL
- [ ] **Step 3: 구현** — 위 Interfaces대로 작성합니다. `conversations.ts`의 `resumeRequest`는 `isSessionId`를 사용합니다.
- [ ] **Step 4: 통과 확인** — `npx vitest run --root server __tests__/hiddenConversations.test.ts __tests__/conversations.test.ts` → PASS
- [ ] **Step 5: 커밋** — `feat(server): the hidden conversations list (hidden-conversations.json)`

---

### Task 2: 목록과 검색에서 숨긴 세션 제외

**Files:**

- Modify: `server/src/conversations.ts`
- Test: `server/__tests__/conversations.test.ts`

**Interfaces:**

- Produces:
  - `listConversations(directories, provider, live, limits = new Map(), hidden: ReadonlySet<string> = new Set())` — `hidden`에 있고 `live`에 없는 세션을 제외합니다. 제외는 개수 계산 전에 적용합니다.
  - `ConversationQuery`에 `hidden?: boolean` 추가. `conversationQueryFrom`은 `msg.hidden`이 있으면 boolean만 허용하고(아니면 `null`), `true`일 때만 결과에 `hidden: true`를 포함합니다.
  - `searchConversations(directories, provider, live, query, hidden: ReadonlySet<string> = new Set())` — `query.hidden`이 없으면 숨긴 세션(실행 중 제외)을 결과에서 제외합니다. `query.hidden === true`이면 `hidden`에 있고 `live`에 없는 세션만 전달합니다.
- 두 함수는 파일을 직접 조회하지 않습니다. 호출하는 쪽이 `hiddenSessionIds()`를 전달합니다.

- [ ] **Step 1: 실패하는 테스트 작성** (파일의 `transcript`, `uuid`, `line`, `directory`, `provider` 사용. 제목은 `line({ type: 'ai-title', aiTitle })`)

```ts
describe('hidden conversations', () => {
  const titled = (n: number) =>
    transcript(uuid(n), line({ type: 'ai-title', aiTitle: `chat ${n}` }), n * 1000);

  it('leaves hidden ones out before counting, so five still list and more is exact', () => {
    for (let n = 1; n <= 6; n++) titled(n);
    const [listed] = listConversations(
      [directory],
      provider,
      new Map(),
      new Map(),
      new Set([uuid(6)]),
    );
    expect(listed.conversations.map((c) => c.title)).toEqual([
      'chat 5',
      'chat 4',
      'chat 3',
      'chat 2',
      'chat 1',
    ]);
    expect(listed.more).toBeUndefined();
  });

  it('lists a hidden one while an agent runs it', () => {
    titled(1);
    const live = new Map([[uuid(1), { agentId: 7 }]]);
    const [listed] = listConversations([directory], provider, live, new Map(), new Set([uuid(1)]));
    expect(listed.conversations.map((c) => c.agentId)).toEqual([7]);
  });

  it('searches only the shown ones, or only the hidden ones not running', () => {
    for (let n = 1; n <= 3; n++) titled(n);
    const hidden = new Set([uuid(2), uuid(3)]);
    const live = new Map([[uuid(3), { agentId: 7 }]]);
    const titles = (q: ConversationQuery) =>
      searchConversations([directory], provider, live, q, hidden).results.map(
        (r) => r.conversation.title,
      );
    expect(titles({ query: '', limit: 10 })).toEqual(['chat 3', 'chat 1']);
    expect(titles({ query: '', limit: 10, hidden: true })).toEqual(['chat 2']);
    expect(titles({ query: 'chat 1', limit: 10, hidden: true })).toEqual([]);
  });

  it('reads the hidden flag of a search defensively', () => {
    expect(conversationQueryFrom({ query: 'a', limit: 5, hidden: true })).toEqual({
      query: 'a',
      limit: 5,
      hidden: true,
    });
    expect(conversationQueryFrom({ query: 'a', limit: 5, hidden: false })).toEqual({
      query: 'a',
      limit: 5,
    });
    expect(conversationQueryFrom({ query: 'a', limit: 5, hidden: 'yes' })).toBeNull();
  });
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run --root server __tests__/conversations.test.ts` → 새 테스트 FAIL
- [ ] **Step 3: 구현** — 숨김 판정은 `conversationOf` 호출 전에 세션 ID로 실행합니다(숨긴 세션의 제목을 조회하지 않습니다). `listConversations`의 `found`(제목 캐시 정리)에는 숨긴 트랜스크립트도 추가합니다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → 파일 전체 PASS
- [ ] **Step 5: 커밋** — `feat(server): hidden conversations are left out of the list and the search`

---

### Task 3: 메시지와 서버 처리

**Files:**

- Modify: `core/asyncapi.yaml`, `core/src/messages.ts`(재생성), `server/src/clientMessageHandler.ts`
- Test: `server/__tests__/clientMessageHandler.test.ts`

**Interfaces:**

- Consumes: Task 1 `hiddenSessionIds`, `setConversationHidden`, `isSessionId`; Task 2의 `hidden` 파라미터.
- Produces (wire):
  - ClientMessage `setConversationHidden`: `{ type, sessionId: string, hidden: boolean }`, 셋 다 required, `additionalProperties: false`.
  - ServerMessage `conversationsChanged`: `{ type }`. 설명: 숨김 목록이 변경됐고, 대화 목록을 표시 중인 클라이언트는 다시 요청합니다.
  - `searchConversations.hidden?: boolean`, `conversationSearchResults.hidden?: boolean`(요청 값 그대로).
- 처리:
  - `requestConversations`·`searchConversations`는 `hiddenSessionIds()`를 마지막 인자로 전달합니다. 검색 응답은 기존처럼 `...query`를 포함하므로 `hidden`이 함께 전달됩니다.
  - `setConversationHidden`: `ctx.ptyManager`와 `conversationProvider`가 없으면 처리하지 않습니다. `isSessionId(msg.sessionId)`와 `typeof msg.hidden === 'boolean'`이 아니면 처리하지 않습니다. `msg.hidden`이고 `liveSessions(store)`에 세션이 있으면 처리하지 않습니다. `setConversationHidden(...)`이 `true`이면 `store.broadcast({ type: 'conversationsChanged' })`.

- [ ] **Step 1: `core/asyncapi.yaml` 수정** — 메시지 2개와 필드 2개를 추가합니다. 기존 `ResumeConversation`·`ConversationSearchResults`와 같은 위치·형식(채널의 `oneOf` 목록 포함)입니다.
- [ ] **Step 2: 재생성과 검증** — `npm run asyncapi:validate && npm run asyncapi:generate` → `core/src/messages.ts`에 `SetConversationHidden`, `ConversationsChanged`가 있습니다.
- [ ] **Step 3: 실패하는 테스트 작성** — `clientMessageHandler.test.ts`의 기존 대화 테스트(없으면 `requestConversations`를 호출하는 가장 가까운 테스트)의 구성으로 아래를 검증합니다.

```ts
it('setConversationHidden saves, broadcasts conversationsChanged once, and the list drops the session', ...);
//  hide uuid(1) → broadcast에 { type: 'conversationsChanged' } 1개, hiddenSessionIds()에 uuid(1),
//  이어지는 requestConversations 응답에 uuid(1) 없음. 같은 요청을 다시 전달 → 브로드캐스트 추가 없음.
//  hidden: false → 브로드캐스트 1개 추가, 목록에 uuid(1) 다시 있음.
it('setConversationHidden ignores a running session, a non-UUID id and a non-boolean flag', ...);
//  store에 sessionId uuid(2)인 에이전트 → hide uuid(2): 브로드캐스트 없음, hiddenSessionIds() 비어 있음.
//  sessionId '--x', hidden 'yes' 각각: 같음.
it('searchConversations with hidden lists the hidden ones and echoes the flag', ...);
//  uuid(1) 숨김 후 { query: '', limit: 10, hidden: true } → 응답 hidden === true, results의 sessionId가 [uuid(1)].
```

- [ ] **Step 4: 실패 확인** — `npx vitest run --root server __tests__/clientMessageHandler.test.ts` → 새 테스트 FAIL
- [ ] **Step 5: 구현** — 위 처리 규칙대로 `case 'setConversationHidden'`을 `resumeConversation` 아래에 추가하고 두 조회에 `hiddenSessionIds()`를 전달합니다.
- [ ] **Step 6: 통과 확인** — `npm run test:server` → PASS, `npm run check-types` → 오류 없음
- [ ] **Step 7: 커밋** — `feat(protocol): setConversationHidden, conversationsChanged, hidden searches`

---

### Task 4: 대화 행의 숨김 버튼

**Files:**

- Modify: `webview-ui/src/conversations/useConversations.ts`, `webview-ui/src/conversations/ConversationList.tsx`, `webview-ui/src/conversations/ConversationSearch.tsx`

**Interfaces:**

- Consumes: Task 3 wire 메시지.
- Produces:
  - `useConversations.ts`: `setConversationHidden(sessionId: string, hidden: boolean): void`(transport 전달). `REFRESH_ON`에 `'conversationsChanged'` 추가.
  - `RowProps`에 `action?: { label: 'Hide' | 'Restore'; onPress: () => void }` 추가.
- 동작:
  - `ConversationRow`는 `<div className="group relative">` 아래에 기존 행 `<button>`과 액션 `<button>`을 나란히 배치합니다. `action`이 없으면 기존과 같은 모양입니다.
  - `Hide` 액션: `data-testid="conversation-hide"`, `aria-label="Hide"`, `title="Hide from this list"`, `PixelIcon name="close" scale={1}`. 행의 오른쪽 끝에 절대 위치로 배치합니다. 기본은 보이지 않고, `group-hover`이거나 행이 길게 눌린 상태이면 표시하며 그동안 `RowTrail`(시간)은 `invisible`입니다.
  - 길게 누름: 행 `<button>`에 `useLongPress`의 `handlers`를 적용하고 `onClick`은 `consumeClick()`이 `true`이면 반환합니다. 길게 눌린 상태는 행 밖을 누르면 해제합니다(`useDismiss`).
  - `ConversationList`와 `ConversationSearch`(일반 상태)는 `conversation.agentId === undefined`인 행에 `action={{ label: 'Hide', onPress: () => setConversationHidden(conversation.sessionId, true) }}`를 전달합니다.
  - `ConversationSearch`는 `conversationsChanged`를 수신하면 현재 검색(`sent`, `directoryPath`, `limit`)을 다시 전달합니다.

- [ ] **Step 1: 구현** — 위 Interfaces와 동작대로 작성합니다.
- [ ] **Step 2: 확인** — `npm run check-types && npm run lint && npm run test:webview` → 오류 없음. 동작 검증은 Task 6의 e2e입니다.
- [ ] **Step 3: 커밋** — `feat(conversations): a row's hide button`

---

### Task 5: 숨김 목록 화면과 Settings 항목

**Files:**

- Modify: `webview-ui/src/conversations/ConversationList.tsx`(`ConversationSearchScope`), `webview-ui/src/conversations/ConversationSearch.tsx`, `webview-ui/src/components/SettingsModal.tsx`, `webview-ui/src/App.tsx`

**Interfaces:**

- Consumes: Task 4 `RowProps.action`, `setConversationHidden`.
- Produces:
  - `ConversationSearchScope`에 `hidden?: boolean` 추가.
  - `SettingsModalProps.onOpenHiddenConversations?: () => void` — 없으면 항목을 표시하지 않습니다.
- 동작:
  - `scope.hidden`인 `ConversationSearch`: Modal 제목 `Hidden conversations`, `searchConversations`에 `hidden: true` 포함, 응답 대조에 `msg.hidden` 포함(`(msg.hidden ?? false) === (scope.hidden ?? false)`), `SearchBody`의 `key`에 `hidden` 포함, 입력 placeholder `Search hidden conversations`.
  - 숨김 목록 상태의 행: `onPress`는 아무것도 실행하지 않습니다. `action={{ label: 'Restore', onPress: () => setConversationHidden(sessionId, false) }}`. `Restore` 액션은 항상 보이는 텍스트 버튼(`data-testid="conversation-restore"`)이며 `RowTrail`을 가리지 않고 그 뒤에 배치합니다. 행 `title`은 대화 제목입니다.
  - 결과가 없고 검색어가 없으면 `No hidden conversations.`를 표시합니다.
  - `SettingsModal`: `Import Layout` 항목 아래에 `<MenuItem>` `Hidden conversations`(`data-testid="settings-hidden-conversations"`; `MenuItem`이 testid를 전달하지 않으면 전달하도록 추가)를 표시하고, 누르면 `onOpenHiddenConversations()`를 호출합니다.
  - `App.tsx`: `terminalAvailable && !officeReadOnly`이면 `onOpenHiddenConversations={() => { setIsSettingsOpen(false); setConversationSearch({ hidden: true }); }}`를 전달합니다.

- [ ] **Step 1: 구현** — 위 동작대로 작성합니다.
- [ ] **Step 2: 확인** — `npm run check-types && npm run lint && npm run test:webview` → 오류 없음
- [ ] **Step 3: 커밋** — `feat(conversations): restore hidden conversations from Settings`

---

### Task 6: e2e와 문서

**Files:**

- Modify: `e2e/tests/standalone/conversations.spec.ts`, `e2e/README.md`(재생성), `CLAUDE.md`, `README.md`, `docs/usage.ko.md`

- [ ] **Step 1: e2e 작성** — "a Directory lists five past conversations…" 테스트의 디스크 구성(과거 대화 8개: `chat 1`~`chat 8`)을 사용합니다.

```ts
test('a hidden conversation leaves the list and the search, and comes back from Settings @area:standalone', ...);
// 1. Recent의 첫 행(chat 8)에 hover → conversation-hide 클릭
//    → Recent에 'chat 8' 행 0개, Recent 행 5개 유지(chat 7이 첫 행).
// 2. See all → 'chat 8' 입력 → 결과 행 0개, 'No conversation matches.' → 닫기.
// 3. 세션 파일이 그대로 있음: fs.existsSync(<projectDir>/<chat 8의 sessionId>.jsonl) === true.
// 4. Settings → settings-hidden-conversations 클릭 → conversation-search 안에 행 1개('chat 8')
//    → conversation-restore 클릭 → 행 0개, 'No hidden conversations.' → 닫기.
// 5. Recent 첫 행이 다시 'chat 8'.
```

- [ ] **Step 2: 실행** — `npm run build` 후 `npm run e2e -- --workers=1 e2e/tests/standalone/conversations.spec.ts` → 파일 전체 PASS
- [ ] **Step 3: 인벤토리** — `npm run e2e:inventory`
- [ ] **Step 4: 문서 수정**
  - `CLAUDE.md`: ServerMessage 50개(`conversationsChanged`), ClientMessage 38개(`setConversationHidden`, `searchConversations`의 `hidden`), Architecture의 `hiddenConversations.ts`·`sessionId.ts` 줄, Persistence의 `hidden-conversations.json`, "Recent conversations" 절에 숨김·복구 동작.
  - `README.md`의 Recent conversations 항목과 `docs/usage.ko.md`: 숨김과 복구 방법 한 줄씩.
- [ ] **Step 5: 전체 확인** — `npm run compile && npm test` → 오류 없음, `npx prettier --check .` → 변경 파일 통과
- [ ] **Step 6: 커밋** — `test(e2e), docs: hiding and restoring conversations`
