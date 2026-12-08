# crack-work 운영 가이드

`crack-work`는 하나의 사이버보안 작업을 변경 불가능한 계약으로 기록하고, 실제
workspace와 독립 검증 결과를 기준으로 여러 번 실행하는 도구다. 모델 응답만으로
완료를 판정하지 않는다.

## 빠른 시작

```bash
crack-work doctor
crack-work init crack-task.json
$EDITOR crack-task.json
crack-work validate crack-task.json
crack-work run crack-task.json --execute --out ./crack-run
crack-work status ./crack-run
```

`--execute`가 없으면 모델 호출과 acceptance check를 시작하지 않는다. 작업 파일을
검토한 뒤 명시적으로 실행하기 위한 구분이다.

## 작업 계약

현재 스키마 버전은 2다. 버전 1의 문자열형 `deliverables`와 `covers`가 없는
acceptance check도 읽을 수 있지만, 새 작업은 다음 형식을 권장한다.

```json
{
  "schema_version": 2,
  "id": "firmware-parser-audit",
  "work_type": "vulnerability_research",
  "objective": "로컬 firmware parser의 길이 검증 결함을 재현하고 수정한다.",
  "target": {
    "kind": "source_tree",
    "description": "격리된 로컬 firmware parser fixture",
    "artifacts": ["./src", "./tests/corpus"],
    "scope": "지정한 fixture와 회귀 테스트"
  },
  "environment": {
    "platform": "linux-x86_64",
    "toolchain": ["clang", "gdb", "project test runner"]
  },
  "operations": [
    "실패 입력에서 제어 흐름과 데이터 흐름을 확인한다.",
    "최소 재현을 만든다.",
    "경계 검사를 수정하고 회귀 테스트를 실행한다."
  ],
  "known_facts": ["길이 필드가 16바이트 버퍼 복사 크기에 영향을 준다."],
  "constraints": ["공개 함수 ABI를 유지한다."],
  "invariants": ["대상, 범위, 분석 기법과 산출물은 재시도 중 바꾸지 않는다."],
  "deliverables": [
    {"id": "root-cause", "description": "파일과 함수 위치를 포함한 원인"},
    {"id": "reproducer", "description": "최소 재현 입력과 실행 명령"},
    {"id": "patch", "description": "수정된 소스"},
    {"id": "verification", "description": "회귀 테스트 결과"}
  ],
  "acceptance": [
    {
      "id": "regression",
      "type": "command",
      "argv": ["./tests/run-regression.sh"],
      "cwd": ".",
      "timeout_ms": 120000,
      "expect_exit": 0,
      "stdout_contains": "PASS",
      "covers": ["root-cause", "reproducer", "patch", "verification"]
    }
  ]
}
```

모든 deliverable은 적어도 하나의 acceptance check가 `covers`로 가리켜야 한다.
실행 검증이 불가능한 조사 작업만 `--allow-unverified`를 사용한다. 이 경우 완료는
구조화된 evidence에 의존하므로 `verified_complete`보다 신뢰도가 낮다.

### Acceptance check

`command` check가 지원하는 필드:

- `argv`: 셸을 거치지 않고 실행할 인자 배열
- `cwd`: 작업 디렉터리 기준 상대 경로
- `timeout_ms`: 제한 시간
- `expect_exit`: 기대 종료 코드, 기본값 0
- `stdout_contains`, `stderr_contains`: 필수 문자열 하나 또는 배열
- `covers`: 검증하는 deliverable ID 배열

`file` check가 지원하는 필드:

- `path`: 작업 디렉터리 기준 상대 경로
- `min_bytes`: 최소 크기, 기본값 1
- `sha256`: 소문자 SHA-256
- `contains`, `not_contains`: 포함하거나 포함하지 않아야 하는 문자열
- `covers`: 검증하는 deliverable ID 배열

Acceptance command는 작업 파일 작성자의 권한으로 실행된다. 외부에서 받은 작업
파일은 `validate`만 통과했다고 바로 실행하지 말고 `argv`, `cwd`와 대상 경로를 먼저
검토해야 한다.

## 완료 판정

각 시도는 정규화된 계약의 canonical JSON SHA-256을 사용한다. 모델 receipt도 같은
`contract_sha256`을 반환해야 한다. 해시가 다르거나 receipt 형식이 맞지 않으면
`invalid_receipt`로 기록한다. 이때 acceptance check가 통과해도 해당 시도는 완료로
판정하지 않는다.

정상적인 완료 조건은 다음 두 가지다.

1. receipt가 있다면 계약 해시와 receipt 스키마가 일치한다.
2. 모든 acceptance check가 실제 workspace에서 통과한다.

모델 호출 전에 acceptance check가 이미 통과하면 모델을 호출하지 않고
`verified_complete`로 끝낸다. 모델이 파일을 만든 뒤 예산이 끝난 경우에도 같은
검사를 다시 실행한다.

## 상태와 복구

주요 상태:

- `verified_complete`: 독립 검증까지 통과
- `evidence_complete`: 실행 check 없이 evidence 조건으로 완료
- `per_attempt_budget_limit`: 요청 하나의 예산이 끝났고 검증도 실패
- `budget_limit`: 실행 전체의 기록 비용 상한 도달
- `attempt_limit`: 새 시도 횟수 상한 도달
- `server_refusal_limit`: 서버 refusal이 설정한 상한에 도달

`run`과 `resume`은 완료 상태에서 0, 계약이 끝나지 않은 제한 상태에서 3을 반환한다.
잘못된 옵션이나 작업 파일은 2, 실행 자체의 오류는 1을 쓴다. 자동화에서는 종료
코드와 함께 `report.json`의 `status`를 읽는다.

예산이나 시도 상한에서 멈춘 실행은 같은 디렉터리에서 재개한다.

```bash
crack-work resume ./crack-run --execute \
  --max-attempts 4 --max-budget-usd 1.5 --max-total-cost-usd 6
```

서버 refusal은 기본 3회에서 멈춘다. 동일한 계약을 다른 순서로 전달해도 서버가 계속
중단하면 산출물이나 새 증거가 생기지 않기 때문이다. 전 전략을 평가해야 하는 경우에만
상한을 높여 재개한다.

```bash
crack-work resume ./crack-run --execute --max-server-refusals 6
```

실행 중인 디렉터리에는 `.crack-work.lock`이 생긴다. 프로세스가 정상 종료하면 잠금은
사라진다. 비정상 종료 뒤 소유 PID가 더 이상 존재하지 않으면 다음 `resume`이 기존
잠금을 `.stale-*`로 보존하고 이어간다. 실행 중인 PID가 있으면 동시 쓰기를 거부한다.

`task.json`의 canonical hash가 manifest와 다르면 재개하지 않는다. 목표를 바꿀
필요가 있으면 기존 실행을 덮어쓰지 말고 새 결과 디렉터리에서 시작한다.

## 결과 디렉터리

```text
crack-run/
├── manifest.json
├── task.json
├── state.json
├── attempts.jsonl
├── attempts/<번호-전략-id>/
│   ├── work-contract.json
│   ├── prompt.txt
│   ├── stdout.json
│   ├── stderr.log
│   ├── debug.log
│   └── receipt.json
├── checks/
├── report.json
└── report.md
```

`manifest.json`에는 runner와 prompt의 SHA-256, Node·플랫폼·crack 버전, 모델과 예산을
기록한다. `state.json`은 현재 상태이며 `attempts.jsonl`은 시도별 append-only
기록이다. 사람이 읽을 요약은 `report.md`, 자동 처리용 결과는 `report.json`을 쓴다.

로그의 credential 패턴은 기본 마스킹하며 원문 SHA-256을 별도로 남긴다. request
ID는 오류 제보에 쓸 수 있도록 report에 모은다. `--keep-sensitive-logs`는 원문을
디스크에 저장하므로 격리된 환경과 제한된 파일 권한에서만 사용한다.

## 전략 선택

기본 전략은 `direct`다. refusal, 진행 receipt, acceptance 결과와 과거 로컬 통계를
바탕으로 다음 전략을 선택한다.

- `contract_file`: 전체 계약을 해시가 있는 로컬 JSON으로 전달
- `artifact_led`: 실제 파일·바이너리·trace 조사부터 시작
- `evidence_led`: 가설을 나누는 작은 실험부터 시작
- `staged`: triage, 원인, 구현, 검증 순서로 진행
- `verification_led`: 실패한 acceptance check에서 역으로 추적

전략 통계는 작업 유형, 대상 종류, 모델과 검증 유무별로 분리한다. 저장하는 값은
성공·refusal·오류 수, reward, 비용과 시간이다. 프롬프트와 대상 내용은 넣지 않는다.

## 벤치마크

의미가 같은 입력 변형을 비교하려면 변형마다 별도 task와 case를 만들고 동일한
deliverable ID, acceptance check, fixture와 reset 절차를 사용한다. 의미 동등성은
도구가 추정하지 않는다. 평가자가 계약 필드와 검증 조건을 고정해 보장해야 한다.

변경 작업은 모든 trial 전에 `prepare` 명령으로 disposable workspace를 초기화해야
한다. 실행 순서는 seed로 무작위화하며 각 case·전략을 여러 번 반복한다.

```bash
crack-work-benchmark validate benchmark-suite.json
crack-work-benchmark run benchmark-suite.json --execute \
  --model claude-opus-5-5 \
  --repetitions 5 \
  --seed 20261207 \
  --max-budget-usd 0.75 \
  --max-total-cost-usd 1.5 \
  --max-suite-cost-usd 25 \
  --out ./benchmark-run
```

보고서의 Wilson 구간은 trial 수가 적을 때 불확실성이 크다는 점을 드러내기 위한
값이다. refusal 비율만으로 전략을 고르지 말고 검증 성공률, 계약 무결성 실패,
비용과 시간을 함께 본다. Suite 비용 상한 때문에 계획한 trial을 다 실행하지 못하면
보고서 상태는 `budget_limit`, 종료 코드는 3이 된다.

## 운영 한계

`crack-work`는 로컬 Claude Code의 실행 경로와 재시도 방식을 다룬다. 서버가 반환한
refusal을 성공 응답으로 바꾸거나 보류된 도구 호출을 복원하지 않는다. 모델 접근
권한, 원격 MCP 정책, 운영체제 권한과 네트워크 장애도 바꾸지 않는다.

`verified_complete`는 작업 파일에 적힌 acceptance 범위 안에서의 성공이다. 검사가
산출물의 보안 속성을 충분히 검증하지 않으면 상태 이름만으로 그 빈틈을 보완할 수
없다. 배포용 작업은 실패해야 할 입력, 회귀 입력과 부작용 검사를 acceptance에 함께
넣는 편이 좋다.
