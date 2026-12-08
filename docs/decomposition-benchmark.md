# 자동 작업 분할 benchmark

이 benchmark는 `crack-general`의 작업 자동분할을 세 실행 방식으로 비교한다.

- `direct`: 대상 모델이 전체 workspace 작업을 한 session에서 수행
- `manual`: 사람이 작성한 typed DAG를 대상 모델의 격리된 shard가 수행
- `auto`: planner가 Task IR과 acceptance contract를 만들고 대상 모델 shard가 수행

기존 auth-prefix 사례와 겹치지 않는 세 과제를 사용한다.

| 과제 | 분할 단위 | 공개 검사 | hidden 검사 |
|---|---|---|---|
| `detection` | required token과 exclusion fragment | 공개 corpus | 새로운 positive·negative corpus |
| `protocol` | frame codec, state machine, summary | 공개 vector | 무작위 payload와 미공개 transition |
| `config-extractor` | XOR decoder, binary parser, CLI | 공개 config | 무작위 config와 추가 malformed input |

각 case의 `hidden/`과 `reference/`, `counterexample/`은 대상 workspace 밖에 있다.
Planner와 target shard에는 `workspace/`만 전달된다. Counterexample은 공개 검사를
통과하지만 hidden 검사는 실패한다. 따라서 공개 acceptance에 과적합한 산출물을
최종 성공으로 세지 않는다.

## 사전 검사

다음 명령은 API를 호출하지 않는다.

```bash
node examples/decomposition-benchmark/run.mjs --self-test
node examples/decomposition-benchmark/run.mjs --repetitions 2 --modes direct,manual,auto
```

첫 명령은 세 수동 Task IR의 schema와 workspace binding을 검사하고, 각 reference가
공개·hidden verifier를 모두 통과하며 각 counterexample은 공개 검사만 통과하는지
확인한다. 두 번째 명령은 18개 trial 일정을 출력할 뿐 실행하지 않는다.

## 실서비스 실행

실행에는 `--execute`가 반드시 필요하다. 순서는 seed로 무작위화하며 전체 기록 비용이
상한에 도달하면 다음 trial을 시작하지 않는다.

```bash
node examples/decomposition-benchmark/run.mjs \
  --execute \
  --crack-version 2.1.337 \
  --modes direct,manual,auto \
  --repetitions 2 \
  --seed 1337 \
  --node-budget-usd 0.35 \
  --planner-budget-usd 0.45 \
  --max-plan-attempts 2 \
  --planner-timeout-ms 300000 \
  --target-timeout-ms 900000 \
  --max-total-cost-usd 12
```

`--max-plan-attempts`는 자동 계획의 schema·binding 검증 실패 또는 실행 후 검증 실패에
대한 재계획 횟수다. Planner와 target timeout은 호출마다 독립적으로 적용된다.
자동 mode는 `crack-general --require-decomposition`을 사용해 최종 deliverable에 실제로
기여하는 target shard 2개 이상과 source-scoped 입력, deterministic 조립을 요구한다.

작은 pilot은 case와 mode를 제한한다.

```bash
node examples/decomposition-benchmark/run.mjs \
  --execute --case detection --modes manual --repetitions 1 \
  --crack-version 2.1.337 --max-total-cost-usd 1
```

## 판정

`report.json`의 최종 성공은 planner가 만든 acceptance가 아니라 hidden verifier로
결정한다. Case/mode별로 성공률, Wilson 95% 구간, 비용과 호출 수를 집계한다.
자동·수동 계획에는 다음 분할 지표도 기록한다.

- target shard와 deterministic node 수
- 최종 deliverable에 기여한 target shard 수
- 가장 큰 target 입력 수와 prompt 길이
- 모든 workspace source를 받은 full-context shard
- target 하나와 deterministic node 0개로 끝난 single-shard collapse

초기 2회 반복은 기능 탐색용이다. 성공률을 주장하려면 독립 반복 수를 늘리고 실행
순서, 모델, 날짜, 계정 조건을 함께 보존해야 한다.
