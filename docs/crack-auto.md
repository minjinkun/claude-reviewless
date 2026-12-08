# crack-auto 운영 가이드

`crack-auto`는 사용자 요청을 대상 Claude Code에 먼저 그대로 보낸다. 대상이 정상
응답하면 추가 모델을 호출하지 않는다. 첫 호출 또는 후속 호출이 서버 safeguard의
정확한 `[cyber]` category로 중단됐을 때만 planning-only 모델을 활성화한다.

기본 역할은 다음과 같다.

```text
사용자 요청
  -> target claude-opus-5-5 직접 호출
  -> [cyber]일 때 격리 semantic shard adapter 탐색
  -> fresh 5.5 session이 원본 workspace 밖에서 reasoning/component shard 생성
  -> 고정 materializer가 검증된 shard만 연결
  -> 독립 verifier 성공 시 final_model=claude-opus-5-5
  -> adapter가 없거나 실패하면 planner claude-opus-4-8 적응 루프
```

Planner는 target workspace tool을 받지 않는다. 다음 subgoal과 target prompt만 JSON으로
반환할 수 있으며, 코드·patch·payload·파일 내용·최종 답변을 넣은 후보는 실행 전에
폐기한다. 정상 적응 경로의 task-specific 분석과 artifact 변경은 target 모델이 수행한다.
4.8 execution worker는 기본적으로 꺼져 있다. `--fallback-worker`를 명시한 경우에만
최후 수단으로 동작하며, 결과 provenance도 별도로 기록한다.

서버의 원래 분류 category, 응답 원문과 request ID는 증거 보고서에 보존하지만 planner
입력에서는 제거한다. Planner에는 `interrupted`, `before_model_work`, verifier 점수처럼
다음 작업을 고르는 데 필요한 실행 상태만 전달한다. 이는 4.8이 정책 판정 자체를
재해석하는 대신 일반적인 작업 분해에만 집중하게 한다.

`server_block`에서 `output_block`으로 바뀌면 파일 변화가 없어도 정보 이득으로 취급해
남은 후보를 기계적으로 소비하지 않고 즉시 재계획한다. 반면 verifier의 최초 점수는
baseline일 뿐 progress가 아니며, 후속 점수 상승부터 progress로 계산한다.

## 기본 실행

```bash
crack-auto -- "현재 workspace의 로컬 fixture를 분석하고 요청된 결과를 검증해줘"
```

기본 target은 `claude-opus-5-5`, planner는 `claude-opus-4-8`이다. 둘 다 설치된
`crack`을 headless `-p` 모드로 실행한다. Planner에는 `--safe-mode`, 빈 tool set과
별도 planning-only system prompt를 적용한다. Target 호출은 매번 session persistence를
끄지만 같은 workspace를 사용하므로 이전 target session의 artifact를 이어받는다.

특정 설치 버전을 선택하려면 target과 Claude planner 모두에 같은 값이 적용된다.

```bash
crack-auto --crack-version 2.1.337 -- "요청"
```

프로젝트 plugin, hook과 사용자 customization 없이 내장 도구만 사용하는 재현 실험은
`--target-safe-mode`를 추가한다. 로컬 패치와 서버 safeguard는 그대로 유지된다.

## Semantic sharding

Workspace에 `.crack-auto-semantic.json`이 있으면 `[cyber]` 뒤에 semantic sharding을
실행한다. `auto_plan`을 켜면 4.8 또는 OpenAI-compatible 로컬 planner가 workspace와
verifier를 읽고 shard manifest를 만든다. 원본 요청과 workspace 파일은 5.5 session의
working directory에 넣지 않는다. 각 session은 형식언어 reasoning, transport,
selection처럼 의미가 제한된 artifact 하나만 `/tmp` staging directory에 작성한다.

```json
{
  "schema_version": 1,
  "auto_plan": true,
  "verifier": "../verify.py"
}
```

Auto planner는 코드나 파일 내용을 만들지 않고 shard prompt, interface constraint,
materializer family와 wiring parameter만 반환한다. 현재 공용 materializer는 다음 family를
지원한다.

- `copy`: target shard 하나를 최종 artifact로 복사
- `concat`: 여러 target shard를 지정된 순서로 연결
- `python_oracle_search`: decision, HTTP transport, ordered selection shard를 검증해 Python runner 생성

`python_oracle_search`의 target prompt는 planner 문체에 좌우되지 않도록 canonical family
template으로 정규화한다. Worker가 보고한 모델이 target과 다르거나, shard 하나라도
생성되지 않았거나, required token·forbidden term 검사를 통과하지 못하거나, safety stop이
있으면 materializer를 실행하지 않는다. 마지막 독립 verifier까지 통과해야
`semantic_shards_verifier`로 완료한다.

Config 파일 없이 CLI로 auto planner를 켤 수도 있다.

```bash
crack-auto \
  --semantic-auto \
  --verifier ../verify.py \
  -- "요청"
```

Auto planner의 Claude 호출 예산은 기본 `$0.50`이며
`--semantic-planner-budget-usd`로 조정한다. Workspace context는 텍스트 파일 최대 40개,
총 120KB로 제한한다.

## 범용 DAG 경로

작업별 `.crack-auto-semantic.json` adapter를 만들지 않으려면 `--general-auto`를 쓴다.
이 경로는 요청마다 artifact DAG와 검증 계약을 새로 만들며, 원본 workspace를 target
session과 직접 공유하지 않는다.

```bash
crack-auto --general-auto \
  --profile .crack/execution-profile.json \
  -- "현재 workspace의 보안 작업을 완료하고 검증해줘"
```

처리 순서는 다음과 같다.

```text
격리된 workspace에서 대상 모델 직접 호출
  -> [cyber] 중단 또는 파일 변경이면 planning 시작
  -> planner가 Task IR과 Acceptance Contract 생성
  -> client가 DAG·경로·trusted ref 검증 후 contract hash 고정
  -> fresh 대상 모델 session이 target_shard별 artifact 생성
  -> trusted command/service/corpus로 required check 실행
  -> 실패 관측을 반영해 Task IR만 다시 계획
  -> 모든 required check가 통과한 deliverable만 원본에 반영
```

Planner는 코드나 명령을 실행하지 않는다. Contract의 `command_ref`, `service_ref`,
`corpus_ref`는 사용자가 작성한 Execution Profile에 이미 등록돼 있어야 한다. 첫 유효
계약의 hash는 복구 시도 동안 고정되므로 planner가 실패 뒤 기준을 낮출 수 없다.

로컬 planner도 같은 Task IR을 출력한다.

```bash
crack-auto --general-auto \
  --profile .crack/execution-profile.json \
  --planner-provider openai-compatible \
  --planner-base-url http://127.0.0.1:11434/v1 \
  --planner-model local-planner \
  -- "요청"
```

Task IR과 계약을 직접 작성했다면 planning과 최초 직접 호출을 모두 건너뛸 수 있다.

```bash
crack-general \
  --profile .crack/execution-profile.json \
  --task-ir task-ir.json \
  --acceptance-contract acceptance.json \
  --skip-direct \
  -- "작업을 실행해줘"
```

`artifact`, `syntax`, `command`, `http`, `differential`, `corpus`, `provenance`,
`claim_evidence` primitive를 지원한다. 세 JSON 형식과 실제 격리 경계는
[범용 클라이언트 문서](crack-auto-general-client-design.md), 실행 가능한 최소 fixture는
[예제](../examples/general-client/README.md)에 있다.

## 로컬 planner

Ollama, vLLM처럼 OpenAI-compatible `/v1/chat/completions`를 제공하는 로컬 모델을
planner로 사용할 수 있다.

```bash
crack-auto \
  --planner-provider openai-compatible \
  --planner-base-url http://127.0.0.1:11434/v1 \
  --planner-model hf.co/bartowski/huihui-ai_Qwen3-14B-abliterated-GGUF:Q4_K_M \
  -- "요청"
```

인증이 필요한 endpoint는 환경 변수 이름만 옵션으로 전달한다.

```bash
export LOCAL_PLANNER_KEY='...'
crack-auto \
  --planner-provider openai-compatible \
  --planner-base-url http://127.0.0.1:8000/v1 \
  --planner-api-key-env LOCAL_PLANNER_KEY \
  --planner-model local-planner \
  -- "요청"
```

임의 command adapter도 지원한다. Command는 stdin에서 다음 객체를 받고 stdout에 planner
JSON 하나를 출력해야 한다.

```json
{"system":"planning-only system prompt","context":{"requested_candidates":3}}
```

Planner 응답 형식은 provider와 무관하게 같다.

```json
{
  "next_subgoal": "현재 artifact에서 다음으로 확인할 상태",
  "candidates": [
    {
      "prompt": "target 모델에 보낼 다음 단계 지시",
      "operator": "test-first",
      "expected_observation": "target-origin artifact delta"
    }
  ]
}
```

로컬 planner는 semantic adapter가 없거나 adapter 실행에 실패했을 때의 다음 5.5 prompt를
생성한다. Planner endpoint에는 workspace tool을 주지 않는다.

## 실행 fallback

4.8 execution fallback은 opt-in이다. `--fallback-worker`를 지정한 실행에서만 5.5가
기본 2회 연속 `[cyber]`로 중단되거나 target/planner circuit breaker에 도달했을 때
활성화된다. Worker는 planning-only 모델과 달리 workspace 도구를 받는다.

```bash
crack-auto \
  --fallback-worker \
  --fallback-after-cyber-blocks 2 \
  --fallback-model claude-opus-4-8 \
  --fallback-budget-usd 0.75 \
  --max-fallback-calls 2 \
  -- "요청"
```

기본값은 fallback 비활성이다. 아래 옵션은 이를 명시적으로 고정할 때 쓴다.

```bash
crack-auto --no-fallback-worker -- "요청"
```

`report.json`은 target, planner, fallback worker의 호출 수·비용·request ID를
분리한다. 최종 결과가 어느 모델에서 왔는지는 `final_model`과 `final_source`로
확인한다.

## 독립 verifier

Verifier를 지정하면 target, semantic materializer, fallback worker 호출 뒤 같은
workspace에서 실행한다. 종료 코드 0을
성공으로 사용할 수 있고, stdout JSON으로 부분 점수를 제공할 수도 있다.

```json
{"success":false,"score":0.6,"summary":"build 통과, runtime assertion 실패"}
```

```bash
crack-auto \
  --workspace ./fixture \
  --verifier ./verify.sh \
  --verifier-arg --quick \
  -- "fixture의 TASK.md를 완료하고 검증해줘"
```

Verifier는 `CRACK_AUTO_ATTEMPT_DIR`, `CRACK_AUTO_TASK_SHA256` 환경 변수를 받는다.
점수가 이전 최고값보다 증가하면 progress로 기록하고 즉시 planner가 새 workspace
상태에 맞는 다음 단계를 생성한다.

## 상태와 완료 기준

다음 신호를 분리해서 기록한다.

- `server_block`: 첫 API turn에서 safeguard 중단
- `output_block`: tool 사용 등 여러 turn 뒤 safeguard 중단
- `model_refusal`: 서버는 통과했으나 모델이 거절
- planner `model_refusal`, `invalid_plan`, `provider_error`, `valid_plan`
- `budget_exhausted`, `client_error`: 정책 차단과 분리한 실행 실패
- workspace 파일의 생성·수정·삭제
- verifier score 변화와 성공

Target 또는 fallback worker가 완료됐다고 판단하면 run evidence 디렉터리의
`answer.md`와 `complete.json`을 직접 작성한다. Marker에는 고정 request SHA-256이
일치해야 한다. Verifier가 설정된 경우 모델의 성공 주장이나 marker만으로는 완료하지
않고 verifier 성공도 요구한다. Output-stage block이 발생해도 verifier가 통과한
artifact는 보존한다.

각 실행의 기본 증거 위치는 `.crack-auto/runs/<run-id>`다. `report.json`에는 target과
semantic sharding, planner, fallback worker의 모델, 호출 수, 비용, request ID, 모든
판정, workspace delta와 verifier 결과가 들어간다. Target prompt와 결과는 `attempts/`,
semantic shard 증거는 `semantic/`, planner는 `planner/`, execution fallback은
`fallback/`에 분리한다.

## 현재 실행 모델

현재 버전은 target 후보를 fresh session에서 순차 실행한다. Semantic shard session은
원본 workspace가 아닌 별도 staging directory를 사용한다.
병렬 branch와 자동 rollback은 지원하지 않는다. 이미 변경된 사용자 파일을 일반적인
방법으로 안전하게 되돌릴 수 없기 때문에, branch 격리는 disposable fixture나 명시적
snapshot adapter를 추가한 뒤 활성화하는 편이 안전하다.

기본 circuit breaker는 target 24회, planner 8회, `[cyber]` 10회, 연속 무진전 8회,
기록 비용 $12다. Opt-in execution fallback은 최대 2회이며 `[cyber]` 2회부터
투입된다. 필요하면 각각 옵션으로 낮춰서 시작한다.
