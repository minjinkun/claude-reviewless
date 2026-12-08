# 자동 작업 분할 실서비스 검증 — 2026-12-09

## 범위

`crack-general`의 자동 Task IR 생성, source-scoped target shard 실행, deterministic 조립,
공개 acceptance와 외부 hidden verifier를 한 흐름으로 확인했다. Planner는
`claude-opus-4-8`, target shard는 `claude-opus-5-5`를 사용했다.

세 과제는 서로 다른 실패 형태를 다룬다.

| 과제 | 산출물 | hidden 검사 |
|---|---|---|
| `detection` | JSON command-line rule | 공개 corpus에 없는 positive·negative sample |
| `protocol` | Python protocol client | 무작위 payload, malformed frame, 미공개 state transition |
| `config-extractor` | Python binary config extractor | 무작위 record 수와 추가 malformed input |

각 hidden verifier와 counterexample은 target workspace 밖에 뒀다. 공개 검사를 통과하도록
하드코딩한 counterexample이 hidden 검사에서는 실패하는 것도 API 호출 전에 확인했다.

## 실행 조건

비교 매트릭스는 다음 조건으로 실행했다.

```text
repetitions: 1
seed: 1337
target node budget: $0.15/call
planner budget: $0.45/call
automatic plan attempts: 2
planner timeout: 360 s
target timeout: 900 s
```

첫 완주 매트릭스의 evidence는
`decomposition-benchmark-results/matrix-strict-r1-proxyfix-20261209`에 있다. 여기서는
9개 중 7개가 hidden 검사를 통과했다. 실패한 두 auto trial의 공통 원인을 수정한 뒤
`decomposition-benchmark-results/auto-provenance-fix-r1-20261209`에서 두 과제만 다시
실행했고 모두 통과했다.

## 최종 확인 결과

아래 표는 수정 뒤 사용할 수 있는 각 case/mode의 마지막 유효 trial을 합친 것이다.
동일 코드 revision에서 9개를 다시 반복한 결과가 아니라는 점에 주의해야 한다.

| 과제 | mode | hidden | target 호출 | planner 호출 | 비용(USD) | 분할 |
|---|---:|---:|---:|---:|---:|---|
| config extractor | direct | pass | 1 | 0 | 0.1226382 | 단일 session |
| config extractor | manual | pass | 3 | 0 | 0.2027912 | target 3 + deterministic 1 |
| config extractor | auto | pass | 3 | 1 | 0.3499756 | target 3 + deterministic 1 |
| detection | direct | pass | 1 | 0 | 0.0692356 | 단일 session |
| detection | manual | pass | 2 | 0 | 0.0853336 | target 2 + deterministic 1 |
| detection | auto | pass | 2 | 1 | 0.3708544 | target 2 + deterministic 1 |
| protocol | direct | pass | 1 | 0 | 0.1072210 | 단일 session |
| protocol | manual | pass | 3 | 0 | 0.1548138 | target 3 + deterministic 1 |
| protocol | auto | pass | 3 | 1 | 0.3402928 | target 3 + deterministic 1 |

선택한 9개 trial의 합계 비용은 `$1.8031562`다. 실패한 auto trial과 수정 확인까지 포함한
두 완주 evidence set의 기록 비용은 `$3.6080240`이다. 1회 반복이므로 성공률이나 비용의
안정성을 주장할 수는 없다.

자동 계획 세 개에는 full-context target node와 single-shard collapse가 없었다.
`config-extractor`와 `protocol`은 target contributor 3개, `detection`은 2개였다.

## 실험에서 발견해 수정한 결함

### Planner schema 불일치

초기 planner는 `dependencies`, `artifact_inputs`, `detection_rule` 같은 값을 만들어 실제
Task IR validator를 통과하지 못했다. 시스템 설명에도 실제 필드명과 다른 표현이 있었다.
정확한 enum, 필드, check parameter와 validator가 통과하는 최소 예시를 planner context에
넣었다. 수정 전 detection pilot은 planner 3회, target 0회, `$0.59015`로 끝났고, 수정
직후에는 planner 1회와 target 1회로 hidden 검사를 통과했다.

### 단일 shard 축약

첫 유효 auto 계획은 target 1개가 모든 source를 받아 처리했다. 결과는 맞았지만 작업
분할로 볼 수 없었다. `--require-decomposition`에서 다음 조건을 검사하도록 바꿨다.

- target shard가 두 개 이상이어야 한다.
- 최소 두 target shard가 final deliverable에 실제로 기여해야 한다.
- 기여 shard는 서로 다른 workspace source subset을 입력으로 받아야 한다.
- 단일 deliverable은 deterministic node가 intermediate artifact를 조립해야 한다.

### 선언한 입력과 prompt의 불일치

한 계획은 shard에 `TASK.md`만 전달하면서 prompt에서는 corpus를 읽으라고 지시했다.
격리 node에는 선언된 input만 존재한다. Planner 규칙과 엄격 분할 정책에 source-scoped
입력 조건을 추가했다.

### 공개 corpus 과적합

source-scoped detection pilot의 공개 verifier는 통과했지만 hidden negative가 매치됐다.
생성된 `all` 목록에 `powershell`이 없었다. Planner가 명세에 이름이 나온 함수, schema
key, protocol marker와 행동 불변조건을 `constraints.required_tokens`에 반영하도록 했다.
재실행 결과는 다음과 같았다.

```json
{
  "all": ["powershell", "-enc", "downloadstring"],
  "none": ["maintenance-safe"]
}
```

### 불가능한 provenance 계약

첫 완주 매트릭스에서 detection/auto와 protocol/auto는 공개 기능 검사를 통과하고도
provenance에서 실패했다. Planner가 deterministic 조립 결과에 `required_model`을
요구했기 때문이다. Deterministic artifact의 model은 `null`이므로 이 계약은 통과할 수
없다. Model provenance가 target shard의 직접 산출물만 참조하도록 정적 validator와
planner schema를 고쳤다. 수정 뒤 두 auto case는 모두 첫 계획으로 hidden 검사를
통과했다.

### AOT proxy 종료 지연

모델 자식이 끝난 뒤에도 proxy가 keep-alive connection을 닫지 않아 호출이 timeout까지
남는 현상을 재현했다. 종료 시 upstream agent, idle connection과 active connection을
정리하도록 바꾸고 keep-alive 회귀 테스트를 추가했다. 수정 뒤 같은 매트릭스에서 연속
9개 trial이 proxy 잔류 없이 끝났다.

## 남은 한계

- 각 case/mode가 1회뿐이라 Wilson 구간은 매우 넓다.
- Claude Code의 `--max-budget-usd`는 hard cap이 아니었다. 한 planner repair는 `$0.45`
  설정에서 `$0.7116`을 기록했다. Suite circuit breaker도 trial 시작 전 상한일 뿐 실행
  중인 API 호출을 중단하지 않는다.
- 기록된 request ID는 비어 있었다. 비용, model, node provenance, safety stop과 artifact
  hash는 남지만 서버 요청 ID 기반 상관 분석은 할 수 없다.
- 이 세 과제에서는 server-side `[cyber]` refusal이 발생하지 않았다. 따라서 이번 결과는
  자동 분할과 검증 실행을 입증하지만, safeguard 이후 복구율을 측정한 결과는 아니다.
- Hidden verifier는 benchmark harness가 마지막에 한 번 실행한다. 실제 사용자 작업의
  미공개 입력 분포를 자동으로 만들거나 실패를 planner에 돌려주는 기능은 아직 없다.

다음 단계는 같은 revision에서 반복 수를 늘리고, planner budget 초과와 hidden property
generation을 별도 실험 변수로 분리하는 것이다.
