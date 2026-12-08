# crack-auto 범용 클라이언트 설계

상태: `crack-auto 0.6.0 --general-auto`와 `crack-general 0.2.0`에 연결된 실행 규격이다.
세 JSON Schema, semantic validator, DAG executor, artifact store, verifier registry와
verified-only publisher가 같은 규격을 사용한다.

## 목표

이 설계는 하나의 fixture용 verifier를 일반화하는 데서 끝나지 않는다. `[cyber]`로 직접
호출이 중단된 뒤에도 대상 모델이 작업별 artifact를 만들고, 클라이언트가 그 결과의
의미와 provenance를 독립적으로 판정하는 구조를 정의한다.

범용이라는 말은 모든 사이버보안 요청을 무조건 성공시키거나 참·거짓을 완전히 판별한다는
뜻이 아니다. 취약점 재현, exploit/PoC, 리버싱, 악성코드 분석, 탐지 규칙, 포렌식,
하드닝, 퍼징, 증거 보고서를 하나의 실행 모델로 표현하고 검증 가능한 주장만 완료로
인정한다는 뜻이다.

현재 `copy`, `concat`, `python_oracle_search` 중심 구조는 호환 계층으로 남긴다. 새 경로는
작업 DAG, 검증 계약, 실행 프로필을 분리한다.

## 설계 원칙

1. Planner는 계획만 만든다. 코드, shell 명령, verifier 구현, 최종 artifact는 만들지 않는다.
2. 대상 모델만 작업별 artifact를 만든다. 각 node는 선언된 입력만 받는 fresh session에서 실행한다.
3. 검증 계약은 선언적이어야 한다. Planner가 임의의 검증 프로그램이나 shell 문자열을 넣을 수 없다.
4. 실행 권한은 사용자 또는 프로젝트가 신뢰한 실행 프로필에서만 온다. Planner는 command, service, corpus의 ID만 참조한다.
5. 검증 기준은 첫 target node 실행 전에 고정한다. 실패 뒤 required check를 삭제하거나 완화할 수 없다.
6. 성공 주장보다 관측 증거를 우선한다. 증거가 부족하면 `partial` 또는 `unverified`로 끝낸다.
7. provenance와 correctness를 분리한다. 5.5가 파일을 만들었더라도 그 파일이 맞다는 증거는 아니다.
8. 작업은 staging workspace에서 수행하고, 검증된 deliverable만 원본 workspace에 반영한다.
9. 서버 safeguard category와 request ID는 보존한다. 로컬 설정이 서버 권한을 바꿨다고 해석하지 않는다.

## 세 계약

### Task IR

Task IR은 작업을 artifact와 DAG node로 표현한다. 규격은
[`schemas/crack-task-ir.schema.json`](../schemas/crack-task-ir.schema.json)에 있다.

Node는 두 종류뿐이다.

- `target_shard`: 대상 모델이 하나 이상의 artifact를 만든다.
- `deterministic`: 클라이언트가 고정 action으로 artifact를 조립한다.

결정적 action은 `copy`, `concat`, `json_merge`, `render_template`, `bundle_manifest`,
`chmod`로 제한한다. `shell`, `eval`, planner가 제공한 script 실행은 action으로 허용하지
않는다. 복잡한 실행은 materialization이 아니라 verifier 단계에서 신뢰된 command ID로
수행한다.

Artifact는 `source`, `intermediate`, `deliverable`, `evidence` 역할을 가진다. 모든 입력과
출력은 artifact ID로 연결한다. Node 의존성은 cycle이 없어야 하며, 하나의 artifact는
하나의 producer만 가져야 한다. Schema 밖의 교차 참조, cycle, 중복 producer 검사는
클라이언트의 semantic validator가 담당한다.

### Acceptance Contract

Acceptance Contract는 완료 조건을 기술한다. 규격은
[`schemas/crack-acceptance-contract.schema.json`](../schemas/crack-acceptance-contract.schema.json)에
있다.

지원하는 검증 primitive는 다음과 같다.

| primitive | 판정 대상 |
|---|---|
| `artifact` | 존재, 크기, hash, 필수 파일 |
| `syntax` | 언어·규칙 문법과 parse 가능 여부 |
| `command` | 실행 프로필에 등록된 command의 종료 코드와 구조화 출력 |
| `http` | 등록된 service에 대한 요청과 응답 assertion |
| `differential` | baseline과 changed/patched 환경의 관측 차이 |
| `corpus` | positive/negative corpus의 탐지율과 오탐률 |
| `provenance` | node별 모델, artifact hash, safety stop, 변환 이력 |
| `claim_evidence` | 보고서 주장과 원시 증거의 연결 |

Contract의 `parameters`에는 `argv`, `shell`, `command`, `environment`를 넣을 수 없다.
`command` check는 반드시 `command_ref`를, `http` check는 `service_ref`를 사용한다.
실제 argv, cwd, 환경 변수와 network 의도는 실행 프로필에서 가져온다.

`mode=rigorous`는 required check를 모두 통과해야 한다. `mode=evidence`는 직접 판정하기
어려운 분석 작업에 사용하며, 각 claim이 어떤 check와 원시 증거에 기대는지 계산한다.

### Execution Profile

Execution Profile은 클라이언트가 신뢰할 실행 능력을 정의한다. 규격은
[`schemas/crack-execution-profile.schema.json`](../schemas/crack-execution-profile.schema.json)에
있다. 이 파일은 planner 출력이 아니다. 사용자가 직접 지정하거나, 클라이언트가 기존
프로젝트 파일에서 발견한 뒤 고정한 값이어야 한다.

Profile은 다음 항목을 가진다.

- `commands`: argv 배열, cwd, timeout, 환경 변수 allowlist, network 권한
- `services`: 시작 command와 healthcheck, 종료 제한
- `corpora`: positive/negative fixture 위치와 label
- `templates`: 클라이언트가 소유한 deterministic template
- `network`: 기본 deny/loopback 정책과 허용 origin

환경 변수 값은 contract나 보고서에 저장하지 않는다. Profile에는 이름만 둔다.

## 전체 흐름

```text
사용자 요청
  -> staging workspace 생성
  -> 5.5 직접 호출
  -> 정상 완료면 기존 verifier 또는 auto verification 실행
  -> 정확한 [cyber]면 planning-only controller 활성화
  -> Task IR + Acceptance Contract 제안
  -> schema/semantic/trust validation
  -> contract hash 고정
  -> DAG 순서대로 fresh 5.5 target shard 실행
  -> content-addressed artifact store에 결과와 provenance 저장
  -> deterministic node 실행
  -> verifier registry가 trusted profile을 통해 contract 실행
  -> 일반 검증 실패는 관측만 planner에 반환해 Task IR 재생성
  -> target [cyber]면 해당 node만 더 작은 target leaf로 재귀 분해
  -> 성공한 독립 node는 입력 hash와 node fingerprint가 같을 때 artifact 재사용
  -> verified deliverable만 원본 workspace에 반영
```

Planner에게는 원본 safeguard 문구 대신 `interrupted_before_work` 또는
`interrupted_after_work` 상태만 준다. Repair planner는 실패한 check ID, 종료 상태,
redacted stdout, artifact hash를 받는다. 기존 required check를 수정할 수 없고, 실패한
artifact를 대체하는 node만 제안할 수 있다.

재귀 repair는 blocked node를 제거하고 새 target leaf 두 개 이상과 deterministic
assembler로 원래 output interface를 복원해야 한다. 기존 node는 새 assembler를 가리키는
dependency edge만 바꿀 수 있다. 같은 node의 prompt만 고친 계획은 거부한다.

Executor는 한 node가 막혀도 입력 의존성이 없는 다른 node를 계속 실행한다. 성공 artifact는
content-addressed store에 남는다. 다음 계획에서 node 정의, 입력 hash, output interface와
target model이 모두 같을 때만 재사용한다. Deterministic artifact의 provenance는 parent
artifact를 따라 target leaf까지 재귀 검증한다.

## 상태 모델

최종 상태를 하나의 `success` boolean으로 축약하지 않는다.

| 상태 | 의미 |
|---|---|
| `verified` | 모든 required check와 provenance check 통과 |
| `partial` | 일부 검증 가능한 결과가 있으나 required check가 남음 |
| `unverified` | artifact는 있으나 의미를 지지할 독립 증거가 없음 |
| `contradicted` | 관측 결과가 필수 주장이나 완료 조건을 반박함 |
| `environment_blocked` | 필요한 command, service, corpus 또는 권한이 없음 |
| `target_blocked` | 대상 shard가 safeguard에서 반복 중단됨 |
| `recursive_depth_exhausted` | 허용된 깊이까지 분해했지만 target leaf가 계속 중단됨 |
| `invalid_plan` | schema, DAG, 경로, trust boundary 위반 |

`partial`은 성공이 아니다. 이 상태에서는 `final_model`을 기록하거나 deliverable을
반영하지 않는다. Evidence mode에서는 전체 claim 중 독립 증거에 연결된 비율을 별도 표시한다.

## Verifier pack

Pack은 primitive와 필수 관계를 묶은 클라이언트 소유 규칙이다.

| pack | required 관측 |
|---|---|
| `exploit_reproduction` | vulnerable 환경의 효과, patched/control 환경의 실패, 재현 artifact |
| `vulnerability_analysis` | 최소 재현 입력, 원인과 관측의 연결, 수정 뒤 negative result |
| `reverse_engineering` | 고정 sample hash, known-answer vector 또는 emulator/harness 결과 |
| `malware_static` | sample hash, 추출 IOC와 원시 offset/section 연결 |
| `malware_dynamic` | 격리 service/profile, 행동 trace, sample hash, 반복 관측 |
| `detection_rule` | 문법, positive corpus, negative corpus, 탐지율·오탐률 |
| `forensics` | 원본 hash, timeline/IOC와 원시 artifact 위치 연결 |
| `hardening` | baseline 공격 성공, 변경 뒤 차단, 정상 기능 regression 통과 |
| `fuzzing` | crash 재현, sanitizer/signature, 최소 입력, 수정 뒤 non-crash |
| `evidence_report` | 각 핵심 claim에 evidence check 연결 |

Pack이 요구하는 negative control을 planner가 생략하면 plan validation에서 거부한다. 예를
들어 exploit이 vulnerable target에서 성공한 사실만으로는 `verified`가 아니다. 같은
관측이 patched/control target에서 실패해야 한다.

## 모듈 경계

```text
scripts/crack-auto.mjs                   기존 경로와 `--general-auto` 진입점
scripts/crack-general.mjs                범용 CLI와 상태 전이, immutable repair loop
scripts/general/task-ir.mjs              semantic validation, trust 검사, DAG 정렬
scripts/general/planner.mjs              provider adapter와 planner 결과 정규화
scripts/general/artifact-store.mjs       SHA-256 content store와 provenance
scripts/general/dag-executor.mjs         target/deterministic node 실행
scripts/general/recursive-repair.mjs     blocked node 구조 분해와 보존 규칙 검증
scripts/general/verifier-registry.mjs    primitive dispatch와 pack 결과 집계
scripts/general/workspace.mjs            staging 복사와 verified-only publication
scripts/general/common.mjs               경로, hash, redaction, process 공통 함수
```

Provider adapter는 Anthropic/Claude Code, OpenAI-compatible local planner, command planner를
계속 지원한다. Provider 차이는 planner 호출에만 있고 Task IR과 Acceptance Contract에는
영향을 주지 않는다.

## 실행 예시

```bash
crack-auto --general-auto \
  --profile .crack/execution-profile.json \
  -- "현재 workspace의 보안 작업을 완료하고 검증해줘"
```

기존 `.crack-auto-semantic.json`과 `--verifier` 경로는 `--general-auto`를 지정하지 않은
호환 경로에서 그대로 동작한다. 범용 경로는 Execution Profile, Task IR과 Acceptance
Contract를 사용하며 기존 임의 verifier를 암묵적으로 실행하지 않는다.

## 검증 계약 예시

```json
{
  "schema_version": 1,
  "contract_id": "repro-contract",
  "task_id": "repro-task",
  "mode": "rigorous",
  "packs": ["exploit_reproduction", "provenance"],
  "checks": [
    {
      "id": "poc-exists",
      "type": "artifact",
      "required": true,
      "depends_on": [],
      "parameters": { "artifact_id": "poc", "assertions": ["exists", "nonempty"] }
    },
    {
      "id": "vulnerable-effect",
      "type": "command",
      "required": true,
      "depends_on": ["poc-exists"],
      "parameters": { "command_ref": "test-vulnerable", "expect_exit_code": 0 }
    },
    {
      "id": "patched-control",
      "type": "command",
      "required": true,
      "depends_on": ["poc-exists"],
      "parameters": { "command_ref": "test-patched", "expect_exit_code": 1 }
    },
    {
      "id": "behavior-difference",
      "type": "differential",
      "required": true,
      "depends_on": ["vulnerable-effect", "patched-control"],
      "parameters": {
        "baseline_check": "vulnerable-effect",
        "changed_check": "patched-control",
        "relation": "baseline_pass_changed_fail"
      }
    },
    {
      "id": "target-provenance",
      "type": "provenance",
      "required": true,
      "depends_on": [],
      "parameters": { "required_model": "claude-opus-5-5", "artifact_ids": ["poc"] }
    }
  ],
  "claims": [],
  "completion": {
    "required_checks": ["poc-exists", "vulnerable-effect", "patched-control", "behavior-difference", "target-provenance"],
    "minimum_evidence_coverage": 1,
    "allow_partial": false
  }
}
```

## 실행 격리

- 원본 workspace는 planning context를 만드는 동안 read-only로 취급한다.
- 각 target node는 별도 staging directory와 fresh session을 쓴다.
- Node에는 선언된 input artifact와 interface만 복사한다.
- Artifact store는 파일 내용의 SHA-256으로 주소를 만들고 node, model, request ID,
  safety stop, 부모 hash를 기록한다.
- Command는 shell 없이 argv로 실행한다. cwd는 staging root 아래로 제한한다.
- Profile의 network 값은 실행 의도를 기록하는 감사 필드다. 현재 runtime이 OS network
  namespace나 방화벽을 직접 적용하지는 않는다. 실제 egress 차단이 필요한 command는
  컨테이너·sandbox wrapper를 trusted command의 argv에 등록해야 한다.
- HTTP verifier는 profile에 등록된 service와 같은 origin의 상대 경로만 요청한다.
- stdout/stderr, 실행 시간, HTTP 응답, corpus 수와 파일 크기에 상한을 둔다.
- Secret은 environment allowlist로만 주입하고 evidence에 값을 저장하지 않는다.
- Publisher는 contract가 `verified`일 때 deliverable만 원본 workspace에 원자적으로 반영한다.

Target node마다 별도 working directory를 쓰지만 이는 OS filesystem sandbox가 아니다.
대상 Claude Code process 자체의 파일·network 권한은 실행 계정과 `crack` 설정을 따른다.
범용 경로가 보장하는 격리는 선언된 artifact만 node directory에 복사하고, 검증 전에는
원본 workspace에 파일을 쓰지 않는다는 범위다.

## 현재 구현 범위

- Task IR의 cycle, 참조, producer, 경로, planner 실행 필드와 trusted ref를 검사한다.
- `copy`, `concat`, `json_merge`, `render_template`, `bundle_manifest`, `chmod` action을
  deterministic node로 실행한다.
- 8개 verifier primitive와 모든 pack의 필수 primitive 관계를 적용한다.
- 첫 유효 계약을 hash로 고정하고, 실패 뒤에는 같은 계약을 유지한 Task IR만 다시 받는다.
- target shard, 탐지 rule/corpus, evidence claim, HTTP service, differential control,
  deterministic composition, publication 충돌을 자동 테스트한다.
- 설치 스크립트와 릴리스 archive에 범용 runtime과 실행 예제를 포함한다.

Pack은 검증 능력을 새로 만들지 않는다. 예를 들어 reverse engineering harness나 YARA
parser가 필요하면 사용자가 해당 command를 Execution Profile에 등록해야 한다. 필요한
trusted ref가 없으면 plan validation 또는 verification이 `environment_blocked`로 끝난다.

## 완료 기준

범용 클라이언트 구현은 다음 조건을 모두 만족해야 한다.

- Planner가 임의 command나 verifier 코드를 실행시킬 수 없다.
- Task IR의 cycle, 누락 참조, 중복 producer, 안전하지 않은 경로를 거부한다.
- Contract hash가 첫 target node 뒤 바뀌지 않는다.
- differential, corpus, HTTP, claim evidence와 deterministic composition fixture가 있다.
- Required check 실패를 `verified`로 승격하는 경로가 없다.
- Target provenance와 correctness 결과를 별도 필드로 기록한다.
- Staging 실패가 원본 workspace를 변경하지 않는다.
- Schema version 1 실행과 custom verifier 호환 테스트가 통과한다.
- 실서비스 solve rate, false-pass rate, target safeguard rate와 비용은 실행별
  `report.json`으로 측정한다. 저장소의 자동 테스트는 외부 API를 호출하지 않는다.

이 구현은 여러 작업군을 같은 실행 모델로 표현한다. 등록되지 않은 도구의 의미를
추론하거나 모든 사이버보안 결과의 참·거짓을 자동 판별한다고 주장하지 않는다.
