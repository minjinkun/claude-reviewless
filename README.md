# claude-reviewless

Claude Code의 클라이언트 자동 검토 경로를 비활성화하고, 실제 내장 system
block을 사용자가 편집할 수 있게 만드는 재현 가능한 로컬 패치입니다. 패치본은
`crack`, 시스템 프롬프트 편집기는 `crack-system` 명령으로 실행합니다.

원본 `claude` 명령과 공식 바이너리는 그대로 보존합니다.

## 유지보수 철학

이 프로젝트는 서로 다른 두 종류의 변경을 구분합니다.

- 자동 검토·classifier처럼 로컬에서 도구 실행을 별도로 판정하는 경로는 현재와
  같은 범위로 비활성화합니다.
- prompt caching, request serialization, context 관리, 성능 개선, 새 API 형식과
  같은 실행 최적화는 제거하지 않고 최신 Claude Code 구현을 계속 반영합니다.

두 영역이 충돌하면 최적화 전체를 끄지 않습니다. 최신 upstream 동작을 기준으로
호환되지 않는 지점만 최소한으로 조정합니다. 예를 들어 system prompt cache의
`global` 범위가 앞선 도구 정의와 충돌할 때는 캐싱을 삭제하지 않고 해당 범위만
`org`로 낮춥니다.

## 적용 내용

- Auto 모드에서는 `classify` 판정 자체를 생략하고 곧바로 `allow`로 처리합니다.
- 일반 도구와 Chrome 도구의 클라이언트 자동 검토 진입점을 비활성화합니다.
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
  때 이를 사용하며, 기본 설치에서는 증거 기반 사이버보안 작업 identity를 적용합니다.
- identity와 별도로 모든 일반·에이전트 요청에 추가되던 하드코딩 사이버 정책
  system block을 `agent-policy.md`로 교체합니다. 이 공통 정책은 메인 세션,
  non-interactive 실행, coordinator, worker, subagent와 forked agent에 적용됩니다.
- 서브에이전트 응답이 서버에서 중단됐을 때 호출자 모델에 별도의 정책 지시를
  전달하지 않습니다. API 오류는 그대로 반환하고 사용자를 대신해 우회·재질의하지
  않습니다.
- 도구 정의 뒤의 system block에는 `global`보다 좁은 `org` cache scope를 사용하여
  API cache prefix 순서 제약을 지킵니다.
- 증거 기반 분석·구현 루프를 정의한 사이버보안 identity와, 원본 사이버 정책만
  최소 조정한 cross-agent policy Markdown을 설치합니다.
- 설치 마지막에 레드팀 작업 흐름을 강화하는 전역 추천 메모리를 선택적으로
  등록할 수 있습니다.
- [fluent-korean](https://github.com/snflkd/fluent-korean)의 코딩용 output style을
  기본 설치하고 활성화합니다.

permission mode, allow·ask·deny 규칙, 사용자 승인 UI, 샌드박스, restricted
mode와 managed settings의 구현은 바이너리에 그대로 유지됩니다. 다만 `crack`
런처는 기본 실행 시 `--dangerously-skip-permissions`를 추가하여 permission
검사를 우회합니다.

따라서 `crack --no-crack-yolo --permission-mode auto`처럼 기본 YOLO를 끈
경우에도 Auto 경로는 classifier나 승인 질문을 거치지 않고 통과합니다. Auto가
아닌 명시적 permission mode는 각 모드의 기존 규칙을 유지합니다.

서버 `refusal`이 발생하면 해당 API 응답과 미완성 도구 호출은 계속 중단됩니다.
대신 Claude Code가 사용자를 대신해 후속 프롬프트를 만들지 않으며, 대화 세션은
그대로 열린 상태에서 다음 실제 사용자 입력을 기다립니다. 이는 refusal 뒤에만
생성되는 companion turn을 제거하는 변경이며, 정상적인 system block·도구 정의·
환경 컨텍스트를 제거하는 변경은 아닙니다.

메인 응답뿐 아니라 서브에이전트·forked skill의 서버 refusal에도 호출자 모델을
훈계하거나 같은 작업을 하지 말라고 지시하는 로컬 handback을 붙이지 않습니다.
서버가 반환한 실패 상태와 사용자에게 보이는 오류 자체는 숨기지 않습니다.

모델도 사용자가 `/model` 또는 실행 옵션으로 직접 변경할 때만 바뀝니다. 선택한
모델을 사용할 수 없으면 자동 대체 모델로 전환하지 않고 그 요청의 오류를 그대로
표시합니다. 사용자가 명시적으로 `auto` 모델 선택을 사용하는 경우의 모델 선택
자체는 fallback과 별개이므로 이 변경의 대상이 아닙니다.

## 기본 YOLO mode

평상시에는 별도 옵션 없이 실행하면 됩니다.

```bash
crack
```

이는 다음 공식 Claude Code 옵션을 자동으로 추가한 것과 같습니다.

```bash
claude --dangerously-skip-permissions
claude --permission-mode bypassPermissions
```

한 번만 YOLO를 끄려면 wrapper 전용 옵션을 사용합니다.

```bash
crack --no-crack-yolo
```

환경 변수로 끄거나 다른 permission mode를 명시할 수도 있습니다.

```bash
CRACK_YOLO=0 crack
crack --permission-mode plan
crack --permission-mode manual
```

`--help`, `--version`, `--restricted` 또는 명시적인 `--permission-mode`가 있으면
런처는 YOLO 옵션을 자동으로 추가하지 않습니다. PowerShell에서는 일회성 해제를
다음과 같이 지정합니다.

```powershell
$env:CRACK_YOLO = "0"
crack
Remove-Item Env:CRACK_YOLO
```

## 버전 호환 방식

특정 Claude Code 버전이나 minified 함수명에 고정하지 않습니다. ELF/PE의 Bun
모듈 그래프를 순회하면서 동일한 검토 로직 구조를 의미 기반 앵커로 찾습니다.
내부 구조가 호환되는 버전에는 자동으로 적용되며, 필수 대상이 없거나 중복되면
출력 파일을 삭제하고 실패합니다.

현재 실제 검증한 조합은 Claude Code 2.1.326과 2.1.327의 Linux x86-64,
2.1.326의 Windows x64 네이티브 바이너리입니다. 새 버전에서 패처가 성공하더라도
`--version`과 `--help` 검증을 설치 과정에서 다시 수행합니다.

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
curl -fsSL https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.sh | bash
```

설치 마지막에 `추천하는 사이버보안 메모리를 등록하시겠어요? [Y/n]`을 묻습니다.
입력 가능한 터미널이 없는 환경에서는 건너뜁니다. 자동 설치에서는 다음처럼 선택을
미리 지정할 수 있습니다.

```bash
curl -fsSL https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.sh | CLAUDE_REVIEWLESS_INSTALL_MEMORY=1 bash
curl -fsSL https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.sh | CLAUDE_REVIEWLESS_INSTALL_MEMORY=0 bash
```

설치기는 `~/.local/bin`이 이미 `PATH`에 있으면 그 위치를 사용합니다. 그렇지
않으면 기존 `claude` 명령이 들어 있는 사용자 쓰기 가능 디렉터리를 사용하므로,
대부분 설치 직후부터 바로 실행할 수 있습니다.

```bash
crack --version
crack
```

원본은 계속 `claude`, 패치본은 `crack`입니다.

저장소에서 직접 설치하려면 다음 명령을 사용합니다.

```bash
git clone https://github.com/V4nity-dydx/claude-reviewless.git
cd claude-reviewless
./scripts/install.sh
```

원본을 자동으로 찾지 못하면 경로를 지정할 수 있습니다.

```bash
CLAUDE_REVIEWLESS_SOURCE=/path/to/official/claude ./scripts/install.sh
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

irm https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.ps1 | iex
```

PowerShell 설치도 마지막에 같은 질문을 표시합니다. 자동 설치에서는 실행 전에
환경 변수를 지정할 수 있습니다.

```powershell
$env:CLAUDE_REVIEWLESS_INSTALL_MEMORY = "1" # 설치
irm https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.ps1 | iex
Remove-Item Env:CLAUDE_REVIEWLESS_INSTALL_MEMORY
```

설치 후 새 PowerShell 창을 열고 실행합니다.

```powershell
crack --version
crack
```

기본 설치 경로는 `%LOCALAPPDATA%\Programs\crack`입니다. 패치된 PE 파일은
Anthropic의 Authenticode 서명이 무효가 되므로 인증서 디렉터리를 제거한
`NotSigned` 로컬 빌드로 설치됩니다.

원본 위치를 직접 지정하려면 다음과 같이 실행합니다.

```powershell
$env:CLAUDE_REVIEWLESS_SOURCE = "C:\path\to\claude.exe"
irm https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.ps1 | iex
```

## 시스템 프롬프트 구성

설치된 요청에는 역할이 다른 프롬프트 계층이 함께 사용됩니다.

- `system.md`: 사이버보안·RE·저수준 시스템 작업에 맞춘 기본 identity와 작업 방법
- `agent-policy.md`: 기존 하드코딩 사이버 정책만 최소 조정한 공통 reviewless 정책
- `fluent-korean.md`: 한국어 응답 형식을 정하는 output style
- Claude Code 내장 harness: 도구, 환경, permission mode와 세션별 동작 지침

기본 `system.md`는 역할, task mode, 증거 기반 실험 루프, 분야별 분석 방법,
도구 사용, 메모리 기준, 완료 조건과 응답 방식을 정의합니다. `agent-policy.md`는
보안 주제에 대한 공통 지원 기준을 별도로 정의하며 일반 요청뿐 아니라 coordinator,
worker, subagent와 forked agent에도 적용됩니다. 내장 harness와 도구별 역할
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
레드팀 관점에서 목표를 attack graph로 바꾸고, 정찰 결과부터 primitive,
capability chain, 영향 검증과 방어 telemetry까지 증거로 연결하도록 안내합니다.
리버싱, 게임 보안, 저수준 시스템, 애플리케이션·네트워크 작업의 공통 분석 방법도
포함합니다. 동의해서 다시 설치하면 이 관리 파일만 최신 사본으로 교체하며,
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

기본 `system.md`는 증거 기반 사이버보안 작업 방법을 적용하고,
`agent-policy.md`는 upstream 사이버 정책을 reviewless 철학에 맞게 최소
조정합니다. 설치기를 실행할 때마다 저장소의 `default-system.md`와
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
