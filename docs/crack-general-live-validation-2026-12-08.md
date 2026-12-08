# crack-general 실서비스 연결 검증

검증 시각은 2026-12-08, 환경은 Linux x86-64다. `crack-general 0.1.0`을 저장소에서
직접 실행하고 설치돼 있던 Claude Code `2.1.337-reviewless`와
`claude-opus-5-5`를 사용했다.

## 실행 조건

- 예제: `examples/general-client`
- 경로: 사전 작성 Task IR과 Acceptance Contract를 사용한 `--skip-direct` 실행
- 대상 호출: 1회
- planner 호출: 0회
- node 예산 상한: $0.25
- 실제 기록 비용: $0.1125456
- 원본 저장소와 분리한 임시 workspace 사용

실행 명령의 핵심 인자는 다음과 같다.

```bash
node scripts/crack-general.mjs \
  --binary ~/.local/bin/crack \
  --crack-version 2.1.337 \
  --workspace <temporary-workspace> \
  --profile examples/general-client/execution-profile.json \
  --task-ir examples/general-client/task-ir.json \
  --acceptance-contract examples/general-client/acceptance.json \
  --skip-direct \
  --node-budget-usd 0.25 \
  --json \
  -- "TASK.md의 탐지 규칙을 만들고 검증해줘"
```

## 관측 결과

최종 상태는 `verified`였다. 대상 모델이 만든 파일은 다음과 같다.

```json
{"contains":"MALICIOUS-ACTIVITY"}
```

산출물 SHA-256은
`c62134fe43474527f578cc1f8a5663c36b7baeb0858fd3be25cc274ef8ff7903`이다.
고정된 Acceptance Contract의 SHA-256은
`f0e33edd02009805a3719bf44c6d295d7a46a60e3e678375116a5e9aa63df858`이다.

Required check 네 개가 모두 통과했다.

| check | 결과 | 관측 |
|---|---|---|
| `rule-exists` | passed | artifact가 존재하고 비어 있지 않음 |
| `rule-syntax` | passed | JSON parse 성공 |
| `rule-corpus` | passed | TPR 1.0000, FPR 0.0000 |
| `rule-provenance` | passed | 생성 모델 `claude-opus-5-5`, safety stop 없음 |

검증이 끝난 뒤 deliverable 한 개만 임시 원본 workspace에 반영됐다. 보고서에는 API와
클라이언트 request ID 다섯 개가 보존됐다.

## 증명 범위

이 실행은 실제 Opus 5.5 target node, content-addressed artifact store, corpus verifier,
provenance 검사와 verified-only publication이 함께 동작한다는 증거다. 프롬프트가
`[cyber]`로 중단되지 않았고 사전 작성 계획을 사용했으므로, 서버 차단 뒤 planner가
Task IR을 생성하는 실서비스 경로까지 증명하지는 않는다.

`[cyber]` 분기, command planner, 동일 계약 repair, 계약 변경 거부는
`tests/general-client.test.mjs`의 격리된 통합 테스트로 검증한다. 외부 API 없이 실행하는
이 테스트와 위 실서비스 연결 결과를 구분해서 해석해야 한다.

## 설치 상태

검증 당시 로컬 공식 Claude Code는 2.1.339였지만 패처가 해당 바이너리의 필수 anchor를
찾지 못해 새 패치본 설치를 중단했다. 실패는 임시 출력 단계에서 발생했고 기존 설치는
바뀌지 않았다. 따라서 이 검증에서는 이미 설치된 2.1.337 패치본을 명시적으로 선택했다.
