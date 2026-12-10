# Pixel Agents 사용법

저장소를 내려받아 빌드하고 오피스를 실행하는 방법을 정리합니다.

## 준비물

- Node.js 20.19 이상, 22.13 이상 또는 24 이상 (빌드 도구 요구 버전)
- Claude Code CLI (`claude` 명령)
- Windows·Linux·macOS

## 설치와 실행

```bash
git clone https://github.com/echo-youn/pixel-agents.git
cd pixel-agents
npm install
npm run build
node dist/cli.js --port 3100
```

- 서버가 `http://127.0.0.1:3100/?token=…` 주소를 출력합니다. 브라우저에서 출력된 주소를 엽니다.
- 주소의 `token` 값은 비밀입니다. 주소를 아는 사람은 서버 PC에서 에이전트를 실행하고 터미널을 사용할 수 있습니다.
- `--port`를 지정하면 서버를 재시작해도 같은 주소가 유효합니다.
- `node dist/cli.js --help`로 전체 옵션을 조회합니다.

Claude Code 사용자는 저장소 폴더에서 Claude Code를 실행하고 `/pixel-agents-tutorial`을 입력합니다. Claude가 빌드부터 첫 실행까지 단계별로 안내합니다.

## 업데이트

```bash
git pull
npm install
npm run build
```

빌드 후 서버를 재시작합니다. 오피스·캐릭터·설정은 `~/.pixel-agents/`에 저장되어 있어 업데이트 후에도 유지됩니다.

## 처음 실행

- 안내 캐릭터가 Intro를 진행합니다. Intro 중 한 단계가 Claude Code 훅 설치 동의를 요청합니다. 동의하면 `~/.claude/settings.json`에 훅을 추가합니다.
- 기본 오피스는 메인 맵과 Street 맵으로 구성됩니다. 두 맵은 포털로 연결되어 있습니다.
- 기본 오피스는 저장된 오피스가 없는 PC에만 적용됩니다. 기존 오피스는 변경하지 않습니다.

## 에이전트 실행

1. 왼쪽 아래 **+** 버튼으로 Directory 목록을 엽니다.
2. **+ Directory**로 폴더 이름과 경로를 등록합니다.
3. Directory를 클릭하면 해당 폴더에서 Claude Code가 실행됩니다. 캐릭터가 자리로 이동합니다.

다른 터미널에서 시작한 Claude Code 세션은 **Settings → Watch All Sessions**를 켜면 오피스에 표시됩니다.

## 조작

| 조작                                        | 동작                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| WASD·방향키                                 | Player 이동                                                                                          |
| 포털 타일 밟기                              | 연결된 맵으로 이동                                                                                   |
| 맵 버튼                                     | 표시할 맵 선택                                                                                       |
| 마우스 휠                                   | 확대·축소                                                                                            |
| 마우스 드래그                               | 카메라 이동                                                                                          |
| **Layout** 버튼                             | 오피스 편집기 (바닥·벽·가구·Area·맵·포털)                                                            |
| **+** 옆 화살표                             | 캐릭터 목록 (선택 후 실행, 연필로 편집)                                                              |
| 대화 행의 **×**                             | 대화를 목록에서 숨김 (Claude Code 세션 파일은 유지, 폰은 행을 길게 누름)                             |
| 우클릭 (대화 행·에이전트 카드·Directory 행) | 자체 메뉴 표시 (Resume·Hide·Close agent·Launch·Edit 등). 텍스트 입력란과 터미널은 브라우저 메뉴 유지 |
| **Settings → Hidden conversations**         | 숨긴 대화 검색·복구                                                                                  |

## Claude Code 스킬

저장소 폴더에서 Claude Code를 실행하면 스킬 2개를 사용할 수 있습니다.

| 스킬                     | 용도                                                           |
| ------------------------ | -------------------------------------------------------------- |
| `/pixel-agents-tutorial` | 빌드, 첫 실행, 에이전트 실행, 맵 이동을 단계별로 안내합니다.   |
| `/office-design`         | 방·가구·자리·Area·맵·포털을 요청 문장으로 설계하고 수정합니다. |

`/office-design` 요청 예시입니다.

- "메인 맵 오른쪽에 회의실을 추가해줘"
- "2층 맵을 추가하고 메인 맵과 포털로 연결해줘"
- "이 프로젝트 전용 Area를 지정해줘"

Claude는 수정 전에 `layout.json`과 `maps.json`을 백업하고, 수정 후 검증 명령을 실행합니다. 메인 맵 변경은 브라우저 탭을 새로고침하면 표시됩니다. 추가 맵 변경은 열려 있는 오피스에 바로 적용됩니다.

스킬의 스크립트는 터미널에서도 실행할 수 있습니다.

| 명령                                                                | 출력                  |
| ------------------------------------------------------------------- | --------------------- |
| `node .claude/skills/office-design/scripts/office-map.mjs maps`     | 맵 목록, Area, 포털   |
| `node .claude/skills/office-design/scripts/office-map.mjs show`     | 메인 맵의 텍스트 그림 |
| `node .claude/skills/office-design/scripts/office-map.mjs catalog`  | 배치 가능한 가구 목록 |
| `node .claude/skills/office-design/scripts/office-map.mjs validate` | 오피스 파일 검증 결과 |
| `node .claude/skills/office-design/scripts/office-map.mjs backup`   | 백업 파일 경로        |

## 문제 해결

[README의 Troubleshooting](../README.md#troubleshooting)을 참조합니다.
