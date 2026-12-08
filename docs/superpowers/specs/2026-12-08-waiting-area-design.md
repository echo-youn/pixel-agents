# 대기용 Area 설계

Directory마다 대기용 Area를 1개 지정합니다. 턴이 완료된 에이전트는 대기용 Area로 걸어가 다음 턴까지 Area 안에서 돌아다닙니다.

## 의도

- 유저가 사무실 화면에서 턴이 완료된 에이전트를 위치로 구분합니다.
- 대기 위치를 Directory별로 다르게 지정합니다.

## 목표

- Directory 모달에서 Directory의 대기용 Area를 선택하고 해제합니다.
- 턴이 완료되면 에이전트가 기다리지 않고 의자에서 일어나 대기용 Area로 걸어갑니다.
- 에이전트는 대기용 Area 안의 걸을 수 있는 타일에서만 돌아다닙니다. 다음 턴이 시작될 때까지 의자로 돌아가지 않습니다.
- 다음 턴이 시작되면 에이전트가 자기 좌석으로 걸어갑니다.
- VS Code 확장과 standalone 양쪽에서 동작합니다.

## 범위 밖

- 레이아웃 편집기 Area 카드에서의 대기용 Area 지정
- Directory 1개에 대기용 Area 여러 개 지정
- 다른 맵에 있는 대기용 Area로의 이동. 에이전트는 스스로 포털을 이동하지 않습니다.
- Sub-agent의 대기용 Area 이동

## 하면 안 되는 것

- 대기용 Area를 지정하지 않은 Directory의 에이전트 동작이 달라지는 것.
- 레이아웃 편집기 Area 카드의 좌석용 Area 저장이 저장된 대기용 Area를 삭제하는 것.

## 방식

| 방식                                | 내용                                                                 | 결과                                                                   |
| ----------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A. 무작위 이동을 대기용 Area로 제한 | 유휴 상태의 무작위 이동 대상 타일을 대기용 Area의 타일로 교체합니다. | 채택. 기존 유휴 이동 코드를 사용합니다.                                |
| B. 좌석용 Area에서 돌아다님         | Area mapping의 Area를 무작위 이동 범위로 사용합니다.                 | 채택하지 않음. 좌석과 떨어진 장소를 지정할 수 없습니다.                |
| C. 대기 지점 타일 1개 지정          | 레이아웃에 대기 지점 타일을 저장합니다.                              | 채택하지 않음. 같은 Directory의 에이전트 여러 명이 한 타일에 겹칩니다. |
| D. 플레이어 앞에서 대기             | 플레이어와 인접한 타일로 이동합니다.                                 | 채택하지 않음. 휴대폰 화면과 읽기 전용 사무실에는 플레이어가 없습니다. |

유저가 A와 "좌석용 Area와 별도의 대기용 Area"를 선택했습니다.

## 설계

아래 항목은 유저가 승인한 초안에서 작성자가 결정한 내용입니다.

### 저장과 메시지 (core, server, adapters/vscode)

- `areaMappingsLoaded`와 `saveAreaMappings`에 선택 필드 `waitingAreas`(Directory 이름 → Area 라벨)를 추가합니다. `core/asyncapi.yaml`을 수정하고 `core/src/messages.ts`를 재생성합니다.
- `config.json`의 `vscode`·`standalone` 아래에 `waitingAreas`를 저장합니다. 좌석용 `areaMappings`와 같은 위치입니다.
- `saveAreaMappings`에 `waitingAreas`가 없으면 저장된 `waitingAreas`를 변경하지 않습니다. 레이아웃 편집기 Area 카드는 `mappings`만 전달합니다.
- `parseWaitingAreas`는 값이 비어 있지 않은 문자열인 항목만 저장합니다.
- 두 화면과 읽기 전용 접속의 재전달은 `areaMappingsLoadedMessage` 하나로 메시지를 작성합니다.

### 이동 (webview `office/engine`)

- `OfficeState.waitingAreas`에 Directory 이름 → Area 라벨을 저장합니다.
- `OfficeState.waitingTilesFor(ch)`는 캐릭터가 서 있는 맵에서 대기용 Area 라벨이 지정된 걸을 수 있는 타일을 전달합니다. 아래 경우는 `null`입니다. `null`이면 기존처럼 맵 전체를 돌아다닙니다.
  - 캐릭터의 Directory에 대기용 Area가 없음
  - 맵에 해당 라벨의 타일이 없음
  - 해당 라벨의 타일 중 걸을 수 있는 타일이 없음
- `waitingTilesFor`의 결과는 맵과 라벨별로 저장합니다. 맵의 `areaTiles` 배열 또는 걸을 수 있는 타일 배열이 교체되면 다시 계산합니다.
- `updateCharacter`에 선택 파라미터 `waitingTiles`를 추가합니다. `waitingTiles`가 있으면 아래처럼 동작합니다.
  - 무작위 이동 대상을 `waitingTiles`에서 선택합니다.
  - 턴이 완료된 프레임에 첫 이동을 시작합니다. `waitingTiles`가 없으면 2~20초 뒤에 시작합니다.
  - 의자에 앉아 쉬는 시간(`seatTimer`)을 적용하지 않습니다. 새로 고침으로 복원된 유휴 에이전트도 대기용 Area로 걸어갑니다.
  - `wanderLimit` 횟수를 채워도 의자로 돌아가지 않습니다.
- Teammate는 lead의 `directoryName`을 사용하므로 lead의 대기용 Area로 이동합니다.
- 키보드로 조종 중인 에이전트는 `updatePlayer`로 동작하므로 대상이 아닙니다.

### 설정 화면 (webview `components/DirectoryModal.tsx`)

- 기존 `Areas` 아래에 `Waiting area` 항목을 추가합니다. 레이아웃에 Area가 없으면 표시하지 않습니다.
- Area 버튼 중 1개만 선택됩니다. 선택된 버튼을 다시 누르면 선택이 해제됩니다.
- 저장은 Directory 저장의 ack(`directorySaved`) 이후에 전달합니다. Directory 이름이 변경되면 대기용 Area도 새 이름으로 옮깁니다. 좌석용 Area mapping과 같은 처리입니다.
- 모달의 Area 버튼은 화면에 표시된 맵의 Area만 나열합니다. 저장된 대기용 Area가 버튼 목록에 없어도 Directory 저장 시 저장된 값을 유지합니다. 좌석용 Area mapping과 같은 처리입니다.

## 확인 필요

- Area 이름을 레이아웃 편집기에서 변경하면 `areaMappings`와 `waitingAreas`의 라벨은 함께 변경되지 않습니다. 변경 전 라벨을 가리키는 대기용 Area는 적용되지 않습니다.
