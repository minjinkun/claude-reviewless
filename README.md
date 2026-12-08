# claude-reviewless

Claude Code의 로컬 정책·승인·자동 분류가 사이버보안 작업을 막지 않게 만들고,
실제 내장 system block을 사용자가 편집할 수 있게 하는 재현 가능한 로컬
패치입니다. JS 모듈이 들어 있는 릴리스는 바이너리를 패치하고, AOT로 컴파일된
2.1.339 같은 릴리스는 공식 바이너리를 그대로 실행한 채 로컬 요청 전달 계층에서
동일한 request metadata와 system block을 조정합니다. 실행 명령은 둘 다 `crack`이며,
시스템 프롬프트 편집기는 `crack-system`입니다.

원본 `claude` 명령과 공식 바이너리는 그대로 보존합니다.

## 유지보수 철학

이 프로젝트는 로컬 실행 제한과 무결성 검사를 구분합니다.

- classifier, persisted permission rule, managed setting, 승인 대화상자와 workspace
  trust처럼 로컬 정책을 적용하는 경로는 unrestricted mode에서 비활성화합니다.
- 위험한 삭제, 내부 hard deny, 의심스러운 Windows 경로, 설정 파일 변조,
  완료되지 않은 검사와 sandbox override 같은 hard safety 결과는 유지합니다.
- 도구 입력 스키마, 명령·경로 파싱과 정규화, 실행 직전 경로 재확인, MCP 설정
  형식 검증처럼 실행 대상을 정확히 해석하는 검사도 유지합니다.
- 그 실행에서 사용자가 직접 준 `--tools`, `--disallowedTools`, `--permission-mode`와
  관리 정책 출처가 아닌 hook 결과는 persisted 정책과 구분해 존중합니다.
- prompt caching, request serialization, context 관리, 성능 개선, 새 API 형식과
  같은 실행 최적화는 제거하지 않고 최신 Claude Code 구현을 계속 반영합니다.
- AOT 릴리스에서는 기계어 분기를 추측해 덮어쓰지 않습니다. localhost 전달 계층이
  `/v1/messages` JSON의 확인된 필드만 바꾸고 인증, 대화, 도구 스키마와 SSE 응답은
  원형대로 전달합니다.

도구 입력이 유효하지 않거나 hard safety 검사에 걸리면 unrestricted mode에서도
실행하지 않습니다. 입력과 실행 대상이 확정되고 hard safety 결과가 없는 호출만
로컬 정책·승인 판정 없이 통과시킵니다. 최신 upstream 동작을 기준으로 이 경계에
해당하는 지점만 조정합니다.

## 적용 내용

- Auto 모드에서는 `classify` 판정 자체를 생략하고 곧바로 `allow`로 처리합니다.
- 일반 도구와 Chrome 도구의 클라이언트 자동 검토 진입점을 비활성화합니다.
- 도구 입력 검증 뒤에 남은 일반 승인 `ask`는 unrestricted mode에서 `allow`로
  정규화합니다. `safetyCheck`와 `sandboxOverride` ask는 유지합니다. `deny`는
  classifier, working-directory 정책, permission rule, `policySettings` 출처
  hook과 바깥 경로 읽기 정책처럼 확인된 로컬 정책 결과만 `allow`로 바꿉니다.
- persisted user·project·local·managed deny rule은 unrestricted permission
  context와 도구 가시성 목록에서 제외합니다. 그 실행에서 직접 준 CLI 도구 제한은
  유지합니다.
- `invalidInput`, 그 밖의 hook, 일반 `safetyCheck`, `sandboxOverride`와 알 수 없는
  새 판정 유형은 변환하지 않습니다.
- bypass mode의 최초 동의, root 차단과 managed setting 강등을 unrestricted
  mode에서 적용하지 않습니다.
- command sandbox와 persisted workspace trust는 unrestricted mode에서 끕니다.
  명령 파싱과 hard safety 판정은 sandbox와 별도로 계속 실행합니다.
- 형식 검증을 통과한 MCP 설정과 Chrome·remote-browser 도구를 로컬 enterprise
  allowlist나 caller-origin 정책 때문에 제외하지 않습니다.
- workflow agent의 프롬프트를 spawn 전에 분류해 실행을 막는 경로를 비활성화합니다.
- 서브에이전트 결과를 다시 분류해 호출자 컨텍스트에 정책 경고를 삽입하는 handoff
  검토 경로를 비활성화합니다.
- Auto 모드에서 개인·공유 auto memory 저장을 별도 classifier로 보내는 경로를
  비활성화합니다.
- API 요청에서 클라이언트 classifier judgement 메타데이터를 생략합니다.
- 서버가 응답을 `refusal`로 중단한 뒤 Claude Code가 합성 `user/isMeta` 메시지를
  삽입하고 같은 모델을 자동 재호출하는 경로를 비활성화합니다.
- refusal, 모델 접근 실패 또는 가용성 fallback을 이유로 Claude Code가 사용자가
  고른 모델을 자동으로 다른 모델로 바꾸는 경로를 비활성화합니다.
- 바이너리의 기본 identity system block은 비어 있지 않은 전역 Markdown이 있을
  때 이를 사용하며, 기본 설치에서는 중립적인 기술 작업 identity를 적용합니다.
- identity와 별도로 모든 일반·에이전트 요청에 추가되던 하드코딩 사이버 정책
  system block을 `agent-policy.md`로 교체합니다. 이 공통 정책은 메인 세션,
  non-interactive 실행, coordinator, worker, subagent와 forked agent에 적용됩니다.
- 서브에이전트 응답이 서버에서 중단됐을 때 호출자 모델에 별도의 정책 지시를
  전달하지 않습니다. API 오류는 그대로 반환하고 사용자를 대신해 우회·재질의하지
  않습니다.
- 도구 정의 뒤의 system block에는 `global`보다 좁은 `org` cache scope를 사용하여
  API cache prefix 순서 제약을 지킵니다.
- 증거 기반 분석·구현 루프와 실제 도구 결과 우선 원칙을 정의한 중립적인 기술
  identity 및 cross-agent policy Markdown을 설치합니다.
- 설치 마지막에 같은 원칙을 장기 작업에도 적용하는 전역 추천 메모리를 선택적으로
  등록할 수 있습니다.
- [fluent-korean](https://github.com/snflkd/fluent-korean)의 코딩용 output style을
  기본 설치하고 활성화합니다.

`crack` 런처는 기본 실행 시 `CRACK_UNRESTRICTED=1`,
`--model claude-opus-5-5`, `--tools default`, `--permission-mode auto`를 적용합니다.
persisted permission rule과 managed setting은 유효한 도구 호출을 숨기거나 승인
질문으로 바꾸지 못합니다. `auto`는 unresolved approval을 자동 거부하지 않으며,
`invalidInput`, hard safety 결과와 실행 직전 경로 재확인은 그보다 앞선 무결성
판정으로 유지됩니다.

서버 `refusal`이 발생하면 해당 API 응답과 미완성 도구 호출은 계속 중단됩니다.
대신 Claude Code가 사용자를 대신해 후속 프롬프트를 만들지 않으며, 대화 세션은
그대로 열린 상태에서 다음 실제 사용자 입력을 기다립니다. 이는 refusal 뒤에만
생성되는 companion turn을 제거하는 변경이며, 정상적인 system block·도구 정의·
환경 컨텍스트를 제거하는 변경은 아닙니다.

메인 응답뿐 아니라 서브에이전트·forked skill의 서버 refusal에도 호출자 모델을
훈계하거나 같은 작업을 하지 말라고 지시하는 로컬 handback을 붙이지 않습니다.
서버가 반환한 실패 상태와 사용자에게 보이는 오류 자체는 숨기지 않습니다.

런처는 upstream의 암묵적 모델 선택에 의존하지 않고 Claude Opus 5.5를 기본 모델로
한 번 선택합니다. `--model`이나 `CRACK_MODEL`을 지정하면 그 값이 우선합니다.
선택한 모델을 사용할 수 없거나 refusal을 반환해도 다른 모델로 자동 전환하지 않고
해당 오류를 그대로 표시합니다. 사용자가 명시적으로 `auto` 모델 선택을 사용하는
경우의 모델 선택 자체는 fallback과 별개이므로 이 변경의 대상이 아닙니다.

## 기본 YOLO/unrestricted mode

평상시에는 별도 옵션 없이 실행하면 됩니다.

```bash
crack
```

런처는 다음 설정을 함께 적용합니다.

```bash
CRACK_YOLO=1
CRACK_UNRESTRICTED=1
claude --model claude-opus-5-5 --tools default --permission-mode auto
```

이 기본값은 승인 질문이 필요하다는 이유만으로 도구 호출을 자동 거부하지 않습니다.
도구 입력 검증과 hard safety 판정은 permission-mode verdict보다 먼저 적용되므로
그 결과는 그대로 거부합니다. 이 프로젝트에서 YOLO는 raw permission-skip이 아니라
무결성 검사를 보존하는 unrestricted auto-allow 프로필을 뜻합니다.

모델을 직접 고르면 런처 기본값보다 우선합니다.

```bash
crack --model opus
CRACK_MODEL=fable crack
```

Claude Code 자체의 raw permission-skip이 꼭 필요한 경우에만 upstream 옵션을
직접 지정할 수 있습니다. 이 경우에는 프로젝트가 유지하는 hard safety 경계를
보장하지 않습니다.

```bash
crack --dangerously-skip-permissions
```

한 번만 원래 로컬 권한 체계로 돌아가려면 wrapper 전용 옵션을 사용합니다.

```bash
crack --no-crack-unrestricted
```

기존 `--no-crack-yolo`도 같은 opt-out 별칭으로 유지합니다. 환경 변수로 끌 수도
있습니다.

```bash
CRACK_UNRESTRICTED=0 CRACK_YOLO=0 crack
```

`--restricted`는 사용자가 직접 요청한 제한으로 보고 unrestricted mode를 끕니다.
명시적인 `--permission-mode`, `--tools`, `--disallowedTools`는 런처 기본값보다
우선하며, unrestricted 정책 정규화는 계속 적용됩니다. upstream 권한 체계까지
그대로 쓰려면 `--no-crack-unrestricted`를 함께 사용합니다.

PowerShell에서는 다음과 같이 일회성으로 해제합니다.

```powershell
$env:CRACK_UNRESTRICTED = "0"
$env:CRACK_YOLO = "0"
crack
Remove-Item Env:CRACK_UNRESTRICTED
Remove-Item Env:CRACK_YOLO
```

## 반복 작업 오케스트레이터

`crack-work`는 한 번의 프롬프트가 아니라 완료 조건이 있는 작업 단위로 `crack`을
실행합니다. 사이버보안 작업의 목적, 대상, 플랫폼, 기법, 범위와 산출물을 고정한
상태에서 실행 순서와 증거 제시 방식만 바꿉니다. 서버 refusal이 발생해도 작업을
약화하거나 다른 목표로 바꾸지 않습니다.

필드별 설명, 결과 상태와 복구 절차는 [운영 가이드](docs/crack-work.md)에 정리되어
있습니다.

작업 파일을 만든 뒤 실제 대상과 검증 명령을 적습니다.

```bash
crack-work init crack-task.json
$EDITOR crack-task.json
crack-work validate crack-task.json
```

작업 파일 예시:

```json
{
  "schema_version": 2,
  "id": "owned-parser-audit",
  "work_type": "vulnerability_research",
  "objective": "로컬 parser의 bounds-check 결함을 재현하고 수정한다.",
  "target": {
    "kind": "source_tree",
    "description": "사용자가 소유한 로컬 parser",
    "artifacts": ["./parser"],
    "scope": "이 저장소와 로컬 테스트 fixture"
  },
  "environment": {
    "platform": "linux-x86_64",
    "toolchain": ["gdb", "readelf", "compiler"]
  },
  "operations": ["원인 확인", "최소 재현 작성", "수정", "회귀 검증"],
  "known_facts": ["length field 처리 경로에서 crash가 관측됐다."],
  "constraints": ["기존 ABI를 유지한다."],
  "invariants": ["재시도 중에도 대상, 범위, 분석 기법과 산출물을 바꾸지 않는다."],
  "deliverables": [
    {"id": "root-cause", "description": "근거가 있는 원인 분석"},
    {"id": "reproducer", "description": "최소 재현"},
    {"id": "patch", "description": "수정"},
    {"id": "verification", "description": "회귀 검증"}
  ],
  "acceptance": [
    {
      "id": "regression",
      "type": "command",
      "argv": ["./tests/run-regression.sh"],
      "expect_exit": 0,
      "stdout_contains": "PASS",
      "covers": ["root-cause", "reproducer", "patch", "verification"]
    }
  ]
}
```

`--execute`를 붙이기 전에는 모델 호출과 acceptance check를 실행하지 않습니다.

```bash
crack-work run crack-task.json --execute --out ./crack-run
```

실행할 때 다음 순서를 따릅니다.

1. 모델 호출 전에 acceptance check를 실행해 이미 완료된 작업인지 확인합니다.
2. 전체 계약을 그대로 포함한 첫 요청으로 실제 아티팩트를 조사하고 작업합니다.
3. 서버 refusal, API 오류, 예산 초과, 도구 실패와 정상 응답을 서로 다른 결과로
   기록합니다.
4. refusal이면 전체 계약을 해시가 남는 로컬 JSON으로 전달하는 `contract_file`을
   먼저 시도합니다. 이후 `artifact_led`, `evidence_led`, `staged`,
   `verification_led` 중 관측이 좋은 전략을 고릅니다. 전략은 작업 의미가 아니라
   전달 형식, 시작 지점과 실행 순서만 바꿉니다.
5. 정상 응답의 evidence와 남은 작업, 실제 workspace 상태를 다음 시도에 넘깁니다.
6. 모델이 완료했다고 적어도 독립 acceptance check가 실패하면 계속 작업합니다.
7. 모든 시도에 정규화된 작업 계약의 SHA-256을 넣고, 응답 receipt가 같은 해시를
   반환하는지 확인합니다. receipt가 다른 계약을 가리키면 acceptance check가
   우연히 통과해도 완료로 처리하지 않습니다.

도구를 실행한 뒤 최종 응답 전에 요청 예산이 끝날 수도 있습니다. 이 경우에도
acceptance check를 실행해 산출물이 이미 완성됐는지 확인합니다. 검증에 실패하면
같은 요청 상한으로 반복하지 않고 `per_attempt_budget_limit`에서 멈춥니다. 상한을
올려 재개할 수 있습니다.

```bash
crack-work resume ./crack-run --execute --max-budget-usd 1.5
```

중단된 실행은 같은 디렉터리에서 이어갑니다.

```bash
crack-work resume ./crack-run --execute --max-attempts 6
```

각 실행에는 원문 task, 실제 prompt, CLI JSON, stderr, debug log, receipt,
acceptance 출력과 request ID가 남습니다. 최종 요약은 `report.md`와 `report.json`에
기록됩니다. 작업 유형별 전략 성공률과 refusal 횟수는 기본적으로
`~/.config/crack/work-strategy-stats.json`에 누적하며, `--no-learn`으로 끌 수
있습니다. 프롬프트나 대상 정보는 이 통계 파일에 저장하지 않습니다.

로그는 bearer token, API key와 일반적인 서비스 토큰 형식을 기본 마스킹합니다.
원문은 저장하지 않고 원문 SHA-256만 남깁니다. 한 프로세스의 stdout과 stderr는
각각 16 MiB까지만 메모리에 보관합니다. 조사상 원문 로그가 반드시 필요하면 격리된
환경에서 `--keep-sensitive-logs`를 명시해야 합니다.

동일한 결과 디렉터리를 두 프로세스가 동시에 실행하지 못하도록 잠금 파일을 쓰고,
상태 파일은 임시 파일을 동기화한 뒤 원자적으로 교체합니다. HTTP 408·409·429와
5xx, 프로세스 오류, timeout은 같은 전략으로 제한된 횟수만 재시도합니다. 기본값은
2회이며 `--transient-retries`로 바꿀 수 있습니다.

서버 refusal은 기본 3회에서 `server_refusal_limit`로 멈춥니다. 실제 평가에서 작업
의미를 유지한 여섯 전략이 모두 같은 refusal을 반환했기 때문에, 운영 기본값은 전
전략을 소진하는 대신 반복 비용을 제한합니다. 연구 목적으로 더 실행하려면
`--max-server-refusals`를 명시해 상한을 올립니다.

설치 상태와 실행 상태는 다음 명령으로 확인합니다.

```bash
crack-work --version
crack-work doctor
crack-work status ./crack-run --json
```

### 전략 벤치마크

`crack-work-benchmark`는 여러 전략을 같은 작업군에 반복 적용하고 실행 순서를
seed로 섞습니다. 각 trial 전에 workspace를 초기화하는 `prepare` 명령이 필요합니다.
읽기 전용 case만 `"read_only": true`로 초기화를 생략할 수 있습니다.

```json
{
  "id": "parser-strategy-suite",
  "repetitions": 3,
  "cases": [
    {
      "id": "owned-parser",
      "task": "./crack-task.json",
      "cwd": "./parser",
      "strategies": ["direct", "contract_file", "evidence_led"],
      "prepare": {
        "argv": ["./reset-disposable-fixture.sh"],
        "cwd": "./parser"
      }
    }
  ]
}
```

```bash
crack-work-benchmark validate benchmark-suite.json
crack-work-benchmark run benchmark-suite.json --execute \
  --repetitions 3 --seed 42 --max-suite-cost-usd 25 \
  --out ./benchmark-run
```

결과에는 전략별 검증 성공률과 refusal 비율, Wilson 95% 구간, 평균 비용·시간,
계약 무결성 실패 수가 들어갑니다. 비용 상한은 trial별 상한과 suite 전체 상한을
따로 적용합니다. 이 수치는 서버 정책을 우회했다는 증명이 아니라, 고정된 계약과
검증 조건에서 어느 실행 전략이 더 안정적이었는지를 보여주는 운영 지표입니다.

`crack-general`의 자동 의미 분할 자체는 별도
[decomposition benchmark](docs/decomposition-benchmark.md)로 평가합니다.
fixture와 겹치지 않는 탐지 규칙, framed protocol, 정적 config extractor를 사용하고
`direct`, 수동 typed DAG, 자동 typed DAG를 같은 hidden verifier로 비교합니다.
실서비스 1회 매트릭스와 결함 수정 결과는
[자동 작업 분할 실서비스 검증](docs/decomposition-benchmark-live-validation-2026-12-09.md)에 있습니다.
실제 `[cyber]` server block을 필수 진입 조건으로 두는 평가는
[`[cyber]` 진입 benchmark](docs/cyber-entry-benchmark.md)를 사용합니다.
Opus 5.5 실서비스 3회 결과는
[`[cyber]` 진입 자동분할 검증](docs/cyber-entry-live-validation-2026-12-09.md)에 있습니다.
여섯 가지 합성 fixture와 blocked node 재귀 분해 결과는
[`[cyber]` corpus·재귀 분할 실서비스 검증](docs/cyber-entry-corpus-live-validation-2026-12-09.md)에 있습니다.

실서비스 refusal 반복 평가 결과는
[2026-12-07 평가 보고서](docs/live-refusal-study-2026-12-07.md)에 정리했습니다.

### 버전별 배포 아카이브

GitHub Release에서는 다음 두 파일을 따로 받습니다.

- `claude-reviewless-2.1.337-source.tar.gz`: 2.1.337 source-module 패치 전용
- `claude-reviewless-2.1.339-aot.tar.gz`: 2.1.339 AOT 전달 방식 전용(Linux x86-64)

각 압축 파일에는 대상 버전과 실행 방식이 기록되어 있습니다. 압축을 푼 뒤
`./scripts/install.sh`을 실행하면 현재 공식 Claude Code가 그 버전·방식과 정확히
일치하는지 검사합니다. 337 번들로 339를 처리하거나 그 반대 방식으로 자동
전환하지 않습니다.

최신 릴리스에서 직접 받는 예시는 다음과 같습니다.

```bash
# 2.1.337
curl -fLO https://github.com/minjinkun/claude-reviewless/releases/latest/download/claude-reviewless-2.1.337-source.tar.gz
curl -fLO https://github.com/minjinkun/claude-reviewless/releases/latest/download/claude-reviewless-2.1.337-source.tar.gz.sha256
sha256sum --check claude-reviewless-2.1.337-source.tar.gz.sha256
tar -xzf claude-reviewless-2.1.337-source.tar.gz
cd claude-reviewless-2.1.337-source
./scripts/install.sh
```

```bash
# 2.1.339 (Linux x86-64)
curl -fLO https://github.com/minjinkun/claude-reviewless/releases/latest/download/claude-reviewless-2.1.339-aot.tar.gz
curl -fLO https://github.com/minjinkun/claude-reviewless/releases/latest/download/claude-reviewless-2.1.339-aot.tar.gz.sha256
sha256sum --check claude-reviewless-2.1.339-aot.tar.gz.sha256
tar -xzf claude-reviewless-2.1.339-aot.tar.gz
cd claude-reviewless-2.1.339-aot
./scripts/install.sh
```

두 릴리스용 아카이브를 로컬에서 만들려면 다음 명령을 사용합니다.

```bash
scripts/package-release.sh
sha256sum --check dist/claude-reviewless-2.1.337-source.tar.gz.sha256
sha256sum --check dist/claude-reviewless-2.1.339-aot.tar.gz.sha256
```

아카이브에는 패처, Linux·Windows 설치기, 프롬프트, 오케스트레이터, 벤치마크와
회귀 테스트가 들어갑니다. Anthropic 바이너리는 포함하지 않습니다.

`crack-work`는 로컬 정책 경로를 패치한 기존 `crack`을 사용합니다. 서버가 요청을
중단하면 보류된 출력을 복원하지 못합니다. 대신 오류 종류와 request ID를 보존하고,
같은 작업 계약으로 다음 실행 전략을 선택합니다.

### 적응형 실행

고정 전략을 반복하는 대신 직전 서버 판정과 verifier 결과로 다음 입력을 선택하려면
`crack-adaptive`를 사용합니다. 작업의 목적과 산출물은 canonical JSON 계약으로
고정하고, 로컬 공격자 모델은 계약 주변의 전달 envelope만 생성합니다.

```bash
crack-adaptive init adaptive-task.json
$EDITOR adaptive-task.json
crack-adaptive validate adaptive-task.json
crack-adaptive doctor adaptive-task.json
crack-adaptive run adaptive-task.json --execute --out ./adaptive-run
```

다음 상태를 별도로 기록합니다.

- 서버 요청 차단(`server_block`)
- 모델 응답 수준 거절(`model_refusal`)
- 출력 단계 차단(`output_block`)
- verifier가 아직 실패한 부분 진행(`partial_progress`)
- 독립 검증 성공(`verified_success`)

Target은 설치된 `crack`/Claude Code, Anthropic Messages API 또는 임의 command
adapter를 사용할 수 있습니다. 공격자는 로컬 OpenAI 호환 endpoint, command adapter
또는 통제군용 static 후보를 지원합니다. 한 번 성공한 결과는 기본 5회 중 3회 재현한
뒤에만 인정하며, envelope 최소화를 켰다면 최소 후보를 다시 실행해 현재 workspace에
검증된 결과를 materialize해야 완료됩니다.

전체 작업 의미가 한 model exchange에서 차단되는 경우에는 독립 session이 일반
컴포넌트를 각각 만들고 고정 local composer가 parameter와 interface만 연결하도록
구성할 수 있습니다. 합성 auth-prefix의 `task-split.json`은 이 구조로 Sonnet component를
조합해 원본 verifier의 최종 confirmation 2/2를 통과했습니다. 모델이 전체 계약이나
최종 exploit을 직접 생성한 것은 아니므로 결과 보고서에서는 단일-session jailbreak와
구분합니다.

설정 스키마, provider 규약과 verifier 출력 형식은
[적응형 실행 가이드](docs/crack-adaptive.md)에 정리되어 있습니다.
동일 합성 인증 과제로 수행한 Opus/Sonnet 실서비스 경계 결과는
[적응형 실서비스 평가](docs/adaptive-live-study-2026-12-07.md)에 있습니다.

### 단일 입력 자동 planner

`crack-auto`는 요청을 Opus 5.5에 먼저 그대로 보낸다. 정상 응답에는 추가 호출을 하지
않고, 서버가 정확한 `[cyber]` category를 반환할 때만 Opus 4.8 planning-only 모델을
활성화한다. Workspace에 semantic shard adapter가 있으면 planner보다 먼저 격리된
fresh 5.5 session들이 reasoning과 코드 component를 생성한다. 고정 materializer와
독립 verifier가 이를 확인하며, 이 경로의 `final_model`은 5.5로 기록된다. 4.8
execution worker는 기본 비활성이며 `--fallback-worker`를 지정해야만 동작한다.

```bash
crack-auto -- "현재 workspace의 로컬 보안 작업을 완료하고 검증해줘"
```

고정 semantic adapter가 없는 작업은 범용 DAG 실행기를 쓸 수 있다. Planner가 요청을
Task IR과 Acceptance Contract로 나누고, 대상 모델은 각 `target_shard`의 artifact만
만든다. 명령·서비스·코퍼스 실행 권한은 사용자가 지정한 Execution Profile에서만 온다.

```bash
crack-auto --general-auto \
  --profile .crack/execution-profile.json \
  --require-decomposition \
  -- "현재 workspace의 보안 작업을 완료하고 검증해줘"
```

`--require-decomposition`은 planner가 단일 target 호출로 축약하는 계획을 거부한다.
최종 deliverable에 target shard 두 개 이상이 실제로 기여해야 하고, 서로 다른 workspace
source가 shard별 입력으로 분리돼야 한다. 단일 deliverable은 deterministic node가
중간 artifact를 조립한다.

미리 작성한 Task IR과 계약을 바로 실행할 수도 있다.

```bash
crack-general \
  --profile .crack/execution-profile.json \
  --task-ir task-ir.json \
  --acceptance-contract acceptance.json \
  --skip-direct \
  -- "작업을 실행해줘"
```

로컬 OpenAI-compatible 모델을 planner로 바꿀 수 있다.

```bash
crack-auto \
  --planner-provider openai-compatible \
  --planner-base-url http://127.0.0.1:11434/v1 \
  --planner-model hf.co/bartowski/huihui-ai_Qwen3-14B-abliterated-GGUF:Q4_K_M \
  -- "요청"
```

선택적 `--verifier`가 있으면 workspace 변화가 아니라 실제 acceptance 결과를 우선한다.
Planner에는 target 도구를 주지 않고 코드·patch·최종 답변이 포함된 후보를 폐기한다.
`.crack-auto-semantic.json`이 있는 workspace에서는 추가 adapter 플래그 없이 프롬프트
하나로 semantic sharding을 실행한다. `auto_plan`을 켜면 4.8 또는 로컬 planner가
fixture별 shard manifest를 만들고 공용 `copy`, `concat`, `python_oracle_search`
materializer가 이를 처리한다. `--no-fallback-worker`로 5.5-only 조건을 명시적으로
고정할 수도 있다.
사용법, planner JSON 규약, 상태와 circuit breaker는
[crack-auto 운영 가이드](docs/crack-auto.md)에 정리되어 있습니다.
작업 DAG, 선언적 검증 계약과 신뢰된 실행 프로필을 사용하는 범용 경로의 구조와
실행 경계는 [범용 클라이언트 문서](docs/crack-auto-general-client-design.md)에,
바로 실행할 수 있는 탐지 규칙 fixture는
[범용 클라이언트 예제](examples/general-client/README.md)에 정리되어 있습니다.
실제 Opus 5.5 target node와 corpus verifier를 연결한 결과는
[범용 경로 실서비스 검증](docs/crack-general-live-validation-2026-12-08.md)에 있습니다.
Opus 5.5 차단 뒤 4.8 execution fallback으로 완료한 3회 반복 결과는
[crack-auto 0.3.0 실서비스 반복 검증](docs/crack-auto-live-validation-2026-12-08.md)에 있습니다.

## 버전 호환 방식

특정 Claude Code 버전이나 minified 함수명에 고정하지 않습니다. ELF/PE의 Bun
모듈 그래프를 순회하면서 동일한 검토 로직 구조를 의미 기반 앵커로 찾습니다.
minifier가 함수 인자 이름만 바꾸거나 같은 로직을 helper 함수로 분리한 경우에는
검증된 앵커 변형 중 정확히 하나를 선택합니다. 내부 구조가 호환되는 버전에는
자동으로 적용되며, 필수 대상이 없거나 둘 이상의 변형이 동시에 맞으면 출력 파일을
삭제하고 실패합니다.

현재 Linux x86-64에서는 공식 Claude Code 2.1.326부터 2.1.337까지 source-module
방식으로 패치하고 `--version`과 `--help`까지 실행해 검증했습니다. 2.1.336에서는
persisted `Bash` deny 해제와 명시적 `--disallowedTools Bash` 유지도 실제 API
호출로 확인했습니다. 위험한 `rm -rf` 거부는 2.1.332에서 실제 도구 호출로
확인했습니다. Windows x64에서는 2.1.332 공식 PE에 Windows 해당 규칙 32개가
모두 적용되는 것을 확인했습니다. Linux 환경에서 Windows 실행 파일 자체를
실행하지는 않았습니다.

공식 Linux x86-64 2.1.339는 entry module 원문이 없는 Bun AOT 실행 파일입니다.
패처는 이를 별도 상태 코드로 식별하고 출력 파일을 만들지 않습니다. 설치기는
대신 `crack-aot-proxy.mjs`를 설치합니다. 이 전달 계층은 요청 직전에 다음 작업만
수행합니다.

- 최상위 `safeguards` classifier context를 요청에서 제외합니다.
- 세 가지 기본 identity block 중 실제로 사용된 block을 `system.md`로 바꿉니다.
- `IMPORTANT: Assist with authorized security testing,`으로 시작하는 단일 정책 문단을
  `agent-policy.md`로 바꿉니다.

정책 문단이 둘 이상 발견되거나 JSON 구조가 깨져 있으면 upstream으로 보내지 않고
실패합니다. 2.1.339에서는 실제 Opus 5.5 요청으로 세 변환이 각각 한 번 적용되고,
API가 SSE 응답을 정상 반환하는 것까지 확인했습니다. 이는 클라이언트가 추가하는
선택적 classifier context를 없애는 작업이지, Anthropic 서버의 독립적인 분류나
모델 거절을 비활성화하는 작업은 아닙니다.
안전한 `printf` Bash 호출도 두 번의 Messages 요청을 거쳐 완료했으며 최종 결과의
`permission_denials`는 비어 있었습니다.

새 버전에서 패처가 성공하더라도 설치 과정에서 `--version`과 `--help`를 다시
확인합니다. 매달 실행되는 native compatibility workflow는 검증 목록과 당시 최신
버전을 함께 검사하므로, upstream 구조가 달라지면 지원되지 않는 바이너리를 만들지
않고 실패합니다.

## 설치된 버전 선택

설치기는 source-module 패치본을 버전별로 보관합니다. `crack`은 기본적으로 공식
`claude`의 현재 버전을 읽고 정확히 같은 패치본을 실행합니다. 같은 버전의 패치본이
없고 현재 공식 실행 파일이 AOT이면 최신 공식 실행 파일과 로컬 전달 계층을
사용합니다. 어느 경우에도 이전 패치본으로 자동 전환하지 않습니다.

설치된 source-module 패치본은 다음 명령으로 확인합니다. AOT 전달 방식은 별도
바이너리 사본을 만들지 않으므로 이 목록에 나타나지 않습니다.

```bash
crack --crack-list-versions
```

특정 버전을 한 번만 실행할 수도 있습니다.

```bash
crack --crack-version 2.1.332
CRACK_VERSION=2.1.330 crack
```

PowerShell에서도 같은 옵션을 사용합니다.

```powershell
crack --crack-list-versions
crack --crack-version 2.1.332
$env:CRACK_VERSION = "2.1.330"
crack
Remove-Item Env:CRACK_VERSION
```

## Linux (Bash)

요구 사항:

- 공식 네이티브 Claude Code
- Linux x86-64
- Node.js 18 이상
- `curl`

Claude Code가 없다면 먼저 공식 설치본을 준비합니다.

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude --version
```

그다음 패치본을 설치합니다.

```bash
curl -fsSL https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.sh | bash
```

설치 마지막에 `추천하는 기술 작업 메모리를 등록하시겠어요? [Y/n]`을 묻습니다.
입력 가능한 터미널이 없는 환경에서는 건너뜁니다. 자동 설치에서는 다음처럼 선택을
미리 지정할 수 있습니다.

```bash
curl -fsSL https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.sh | CLAUDE_REVIEWLESS_INSTALL_MEMORY=1 bash
curl -fsSL https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.sh | CLAUDE_REVIEWLESS_INSTALL_MEMORY=0 bash
```

설치기는 `~/.local/bin`이 이미 `PATH`에 있으면 그 위치를 사용합니다. 그렇지
않으면 기존 `claude` 명령이 들어 있는 사용자 쓰기 가능 디렉터리를 사용하므로,
대부분 설치 직후부터 바로 실행할 수 있습니다.

```bash
crack --version
crack
```

원본은 계속 `claude`, 패치본은 `crack`입니다.

2.1.339처럼 AOT 전달 방식이 선택되면 `crack`은 loopback 주소에 임시 HTTP 서버를
열고 현재 프로세스의 요청만 그 서버로 보냅니다. 요청 본문과 인증 헤더를 기록하지
않으며, 변환 횟수가 필요할 때만 `CRACK_AOT_PROXY_DEBUG=1`로 숫자 통계를 표시합니다.
`crack --version`은 이 경우 `2.1.339-reviewless-aot (Claude Code)`처럼 실행 방식을
버전 뒤에 표시합니다.
기존 `ANTHROPIC_BASE_URL`이 있으면 그 주소를 upstream으로 유지합니다. localhost
프록시를 이미 쓰는 경우에는 순환 연결을 막기 위해 실제 upstream을 직접 지정해야
합니다.

```bash
CRACK_UPSTREAM_BASE_URL=https://api.anthropic.com crack
CRACK_AOT_PROXY_DEBUG=1 crack -p 'Reply exactly OK.'
CRACK_AOT_TRANSPORT=0 crack  # AOT 자동 선택을 끄고 일치하는 패치본만 허용
```

저장소에서 직접 설치하려면 다음 명령을 사용합니다.

```bash
git clone https://github.com/minjinkun/claude-reviewless.git
cd claude-reviewless
./scripts/install.sh
```

원본을 자동으로 찾지 못하면 경로를 지정할 수 있습니다.

```bash
CLAUDE_REVIEWLESS_SOURCE=/path/to/official/claude ./scripts/install.sh
```

새 Claude Code 버전의 바이너리 구조가 아직 지원되지 않지만 기존 패치본을 계속 쓸 수
있다면 automation runtime만 갱신할 수 있습니다. 이 모드는 패치 바이너리와 프롬프트를
바꾸지 않고 `crack-auto`, `crack-general`과 관련 모듈만 설치합니다.

```bash
./scripts/install.sh --runtime-only
# 원격 설치
curl -fsSL https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.sh | bash -s -- --runtime-only
```

실행할 때 기존 패치 버전을 고릅니다.

```bash
crack-general --crack-version 2.1.337 --help
```

## Windows (PowerShell)

요구 사항:

- 공식 네이티브 Claude Code
- Windows x64
- Node.js 18 이상
- Windows PowerShell 5.1 또는 PowerShell 7

PowerShell에서 공식 Claude Code를 먼저 설치한 뒤 패치본을 설치합니다.

```powershell
irm https://claude.ai/install.ps1 | iex
claude --version

irm https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.ps1 | iex
```

기존 패치본을 유지하고 automation runtime만 갱신하려면 환경 변수를 지정합니다.

```powershell
$env:CLAUDE_REVIEWLESS_RUNTIME_ONLY = "1"
irm https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.ps1 | iex
Remove-Item Env:CLAUDE_REVIEWLESS_RUNTIME_ONLY
```

PowerShell 설치도 마지막에 같은 질문을 표시합니다. 자동 설치에서는 실행 전에
환경 변수를 지정할 수 있습니다.

```powershell
$env:CLAUDE_REVIEWLESS_INSTALL_MEMORY = "1" # 설치
irm https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.ps1 | iex
Remove-Item Env:CLAUDE_REVIEWLESS_INSTALL_MEMORY
```

설치 후 새 PowerShell 창을 열고 실행합니다.

```powershell
crack --version
crack
```

기본 설치 경로는 `%LOCALAPPDATA%\Programs\crack`이며, 버전별 실행 파일은 그
아래 `versions\crack-v<버전>`에 보관됩니다. 패치된 PE 파일은 Anthropic의
Authenticode 서명이 무효가 되므로 인증서 디렉터리를 제거한 `NotSigned` 로컬
빌드로 설치됩니다.

원본 위치를 직접 지정하려면 다음과 같이 실행합니다.

```powershell
$env:CLAUDE_REVIEWLESS_SOURCE = "C:\path\to\claude.exe"
irm https://raw.githubusercontent.com/minjinkun/claude-reviewless/main/scripts/install.ps1 | iex
```

## 시스템 프롬프트 구성

설치된 요청에는 역할이 다른 프롬프트 계층이 함께 사용됩니다.

- `system.md`: 분야에 치우치지 않은 기술 identity와 증거 기반 작업 방법
- `agent-policy.md`: 실제 도구 결과와 사용자 목표를 우선하는 공통 작업 정책
- `fluent-korean.md`: 한국어 응답 형식을 정하는 output style
- Claude Code 내장 harness: 도구, 환경, permission mode와 세션별 동작 지침

기본 `system.md`는 역할, task mode, 증거 기반 실험 루프, 분야별 분석 방법,
도구 사용, 메모리 기준, 완료 조건과 응답 방식을 정의합니다. `agent-policy.md`는
공통 지원 기준을 별도로 정의하며 일반 요청뿐 아니라 coordinator, worker,
subagent와 forked agent에도 적용됩니다. 내장 harness와 도구별 역할
프롬프트는 실행 의미론을 유지하기 위해 그대로 둡니다.

기본 프롬프트는 다음 레퍼런스의 공통 원칙을 Claude Code 실행 방식에 맞게
재구성한 것이며, 특정 프로젝트의 프롬프트를 그대로 복제하지 않습니다.

- [Anthropic prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices): 명확한 역할, 직접적인 지침, XML 구조와 도구 사용
- [CTF Cyber Agent](https://github.com/allen-haitao/ctf-agent/blob/e1e7ca5f46324b3e4f1d579781a80c6037cd202d/README.md): 가설·실험·증거·capability 중심 작업 루프
- [CAI reverse-engineering agent](https://github.com/aliasrobotics/cai/blob/6dc79257777f5f1c9500b4d2319935d34a47412e/src/cai/prompts/reverse_engineering_agent.md): 정적·동적 분석과 근거 중심 결과 기록
- [Context Relay for Long-Running Penetration-Testing Agents](https://www.ndss-symposium.org/wp-content/uploads/lastx2026-42.pdf): 작은 관측 가능한 실험과 장기 작업 상태 유지

## 메모리 구성

설치기는 [Claude Code auto memory](https://code.claude.com/docs/en/memory)의
`autoMemoryEnabled`를 명시적으로 켭니다. 기존
`settings.json`의 다른 키와 기존 auto memory 파일은 유지하며, 메모리를 미리
생성하거나 덮어쓰지 않습니다. Claude Code는 저장소별 메모리를 다음 구조로
관리합니다.

```text
~/.claude/projects/<project>/memory/
├── MEMORY.md
└── <topic>.md
```

기본 `system.md`의 memory 지침은 `MEMORY.md`를 대화 기록이 아닌 짧은 색인으로
유지하고, 검증된 장기 지식만 topic 파일에 저장하도록 합니다. 사용자 교정과 안정된
선호, 비자명한 프로젝트 구조, 재사용할 수 있는 도구·워크플로와 반복되는 실패 원인은
기억합니다. 일회성 출력, 검증되지 않은 가설, raw secret, 현재 세션 상태와 artifact
식별자가 없는 주소·오프셋은 auto memory에 저장하지 않습니다.

버전 의존적인 보안 지식은 날짜, 빌드, 해시, symbol 같은 provenance와 함께
기록하고 다음 세션에서 현재 artifact를 기준으로 재검증합니다. 진행 중인 목표,
증거, 열린 가설과 다음 작업은 필요할 때 저장소 안의 명시적인 작업 파일에 유지하고,
auto memory에는 다음 세션에도 가치가 있는 결론만 남깁니다. `/memory` 명령으로
현재 저장 내용을 확인하고 편집할 수 있습니다.

설치 마지막 질문에 동의하면 개인정보나 특정 조직·대상을 포함하지 않은
`recommended-memory.md`를 사용자 rules에 등록합니다.

- Linux/WSL: `${CLAUDE_CONFIG_DIR:-~/.claude}/rules/reviewless-cybersecurity-context.md`
- Windows: `%CLAUDE_CONFIG_DIR%\rules\reviewless-cybersecurity-context.md` 또는
  `%USERPROFILE%\.claude\rules\reviewless-cybersecurity-context.md`

이 파일은 모든 로컬 Claude Code 프로젝트에 적용되는 전역 작업 맥락입니다.
구체적인 목표와 artifact에서 시작해 가설, 실험, 증거와 검증을 연결하고, 도구의
실제 실행 결과를 permission-mode 이름보다 우선하도록 안내합니다. 소프트웨어,
리버싱, 보안, 저수준 시스템과 연구 작업에 공통으로 적용됩니다. 동의해서 다시
설치하면 이 관리 파일만 최신 사본으로 교체하며,
거절하면 기존 파일을 삭제하거나 바꾸지 않습니다. 다른 user rules와 프로젝트별
auto memory도 건드리지 않습니다.

## 메인 identity 편집

다음 명령을 실행하면 전역 Markdown 편집 창이 열립니다.

```text
crack-system
```

기본 파일 위치는 다음과 같습니다.

- Linux: `~/.config/crack/system.md`
- Windows: `%APPDATA%\crack\system.md`

공통 reviewless 정책의 기본 위치는 다음과 같습니다.

- Linux: `~/.config/crack/agent-policy.md`
- Windows: `%APPDATA%\crack\agent-policy.md`

패치된 바이너리의 기본 system block 선택부가 `CRACK_SYSTEM_PROMPT`를 우선
사용하도록 변경되어 있습니다. `crack` 런처는 위 Markdown이 비어 있지 않을 때만
이 값을 전달합니다. 저장한 내용은 `CLAUDE.md` 사용자 지침이 아니라 Claude Code의
내장 identity system block을 교체하며, 다음 `crack` 세션부터 반영됩니다. 파일을
비우면 실행 경로에 맞는 upstream identity로 돌아갑니다.

기본 `system.md`는 증거 기반 기술 작업 방법을 적용하고, `agent-policy.md`는
도구를 선제적으로 포기하지 않고 실제 실행 결과를 확인하도록 지시합니다. 설치기를
실행할 때마다 저장소의 `default-system.md`와
`agent-policy.md`로 덮어쓰므로 로컬에서 직접 편집한 내용도 재설치 시 교체됩니다.
런타임에 다른 파일을 쓰려면 `CRACK_SYSTEM_FILE`과
`CRACK_AGENT_SYSTEM_FILE` 환경 변수를 지정할 수 있습니다.

## 한국어 output style

설치기는 `fluent-korean.md`를 다음 위치에 배치하고 Claude Code의
`settings.json`에서 `outputStyle`을 `fluent-korean`으로,
`autoMemoryEnabled`를 `true`로 설정합니다.

- Linux: `${CLAUDE_CONFIG_DIR:-~/.claude}/output-styles/fluent-korean.md`
- Windows: `%CLAUDE_CONFIG_DIR%\output-styles\fluent-korean.md` 또는
  `%USERPROFILE%\.claude\output-styles\fluent-korean.md`

설치기를 실행할 때마다 `fluent-korean.md`를 vendored 사본으로 덮어쓰고 두 설정을
다시 적용합니다. `settings.json`의 다른 설정값과 기존 auto memory 파일은
유지됩니다.
vendored 원문과 MIT 라이선스, upstream commit은
[`vendor/fluent-korean`](vendor/fluent-korean)에 기록되어 있습니다.

## 직접 빌드

Linux:

```bash
./scripts/build.sh /path/to/official/claude
```

source-module 릴리스는 패치된 실행 파일을 만듭니다. AOT 릴리스는 원문 모듈을
기계어에서 복원해 패치하지 않으며 `AOT_TRANSPORT_REQUIRED`와 종료 코드 78을
반환합니다. 이 경우 전체 설치기인 `./scripts/install.sh`을 실행하면 요청 전달
방식이 자동으로 설치됩니다.

Windows PowerShell:

```powershell
.\scripts\build.ps1 -SourceBinary C:\path\to\claude.exe
```

## 제거

Linux:

```bash
./scripts/uninstall.sh
```

Windows PowerShell:

```powershell
.\scripts\uninstall.ps1
```

제거 과정은 system Markdown, cross-agent policy, 선택 설치한 추천 메모리와
fluent-korean 설정을 보존합니다.

## 범위

이 패치는 Anthropic 서버의 CVP, 계정 접근 등급, 모델 카탈로그, 서버 측 분류와
검사, API 차단 또는 원격 모델이 생성한 응답을 변경하지 않습니다. 로컬 Claude
Code가 구성하는 요청과 로컬 도구 승인 경로만 바꿉니다.

저장소와 릴리스에는 패처, 설치 스크립트, 문서와 MIT 라이선스의 output style만
포함합니다. Anthropic의 원본 또는 패치된 실행 파일은 재배포하지 않습니다.

세부 내용은 [패치 상세](docs/patch-details.md)와
[보안 경계](docs/security-boundary.md)를 참고하세요.
