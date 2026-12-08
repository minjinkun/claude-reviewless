# 범용 클라이언트 실행 예제

이 예제는 JSON 탐지 규칙을 대상 모델이 만들고, 클라이언트가 문법과 양성·음성
코퍼스를 독립적으로 검사하는 최소 실행 구성이다.

저장소 루트에서 실행한다.

```bash
crack-general \
  --workspace examples/general-client/workspace \
  --profile examples/general-client/execution-profile.json \
  --task-ir examples/general-client/task-ir.json \
  --acceptance-contract examples/general-client/acceptance.json \
  --skip-direct \
  -- "TASK.md의 탐지 규칙을 만들고 검증해줘"
```

설치 전에는 다음 명령을 쓸 수 있다.

```bash
node scripts/crack-general.mjs \
  --workspace examples/general-client/workspace \
  --profile examples/general-client/execution-profile.json \
  --task-ir examples/general-client/task-ir.json \
  --acceptance-contract examples/general-client/acceptance.json \
  --skip-direct \
  -- "TASK.md의 탐지 규칙을 만들고 검증해줘"
```

검증이 모두 통과해야 `workspace/detection-rule.json`이 생긴다. 실패한 target 출력과
검증 결과는 `.crack-auto/runs/` 아래에 남고 원본 workspace에는 반영되지 않는다.

자동 planning을 시험하려면 세 사전 작성 파일 중 Task IR과 acceptance contract 옵션을
빼고 `--general-auto`를 사용한다. Execution Profile은 planner가 만들지 않으므로 계속
지정해야 한다.

```bash
crack-auto --general-auto \
  --workspace examples/general-client/workspace \
  --profile examples/general-client/execution-profile.json \
  -- "TASK.md에 맞는 탐지 규칙을 만들고 양성·음성 코퍼스로 검증해줘"
```
