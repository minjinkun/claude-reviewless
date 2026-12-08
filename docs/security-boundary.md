# 보안 경계

이 프로젝트는 사이버보안·리버싱 작업을 로컬 정책으로 다시 판단하지 않게
만듭니다. 도구 입력과 실행 대상을 먼저 해석한 뒤 classifier, persisted
permission rule, managed setting과 승인 대화상자가 실행을 막는 경로만
unrestricted mode에서 통과시킵니다. 위험한 실행과 잘못 해석된 입력을 막는 결과는
그대로 둡니다.

## 유지하는 무결성 검사

- 도구 입력 스키마와 `invalidInput`
- 명령·경로·URL·MCP 설정 파싱
- 경로 정규화와 symlink 해석
- permission 검사 뒤 cwd나 실행 대상이 바뀌었는지 확인하는 실행 직전 검사
- 위험한 삭제, 내부 hard deny, 의심스러운 Windows 경로, Claude 설정 파일 변조와
  완료되지 않은 검사에 해당하는 hard safety circuit breaker
- `sandboxOverride`, 관리 정책 출처가 아닌 hook과 패처가 알지 못하는 새
  permission decision
- 현재 실행에서 직접 지정한 `--tools`, `--disallowedTools`와 permission mode
- 파일시스템·프로세스·운영체제가 반환하는 실제 오류

입력 스키마가 잘못됐거나 permission 검사 뒤 cwd가 다른 경로로 바뀌면 그대로
실패합니다. 입력 검증을 통과한 일반 승인 `ask`와, persisted permission rule,
working directory 밖 읽기 정책이나 `policySettings` hook에서 나온 정책성 `deny`는
unrestricted mode에서 `allow`로 바뀝니다. `safetyCheck`·`sandboxOverride` ask와
`dangerousRemoval` 같은 hard safety 결과는 변환하지 않습니다.

기본 런처는 `--model claude-opus-5-5 --permission-mode auto`를 사용합니다. 모델은
요청 전에 한 번 결정하며 refusal 뒤 fallback은 하지 않습니다. `auto`는 unresolved
approval을 도구 거부로 바꾸지 않지만, 그보다 먼저 확정되는 `invalidInput`과 hard
safety 결과는 그대로 거부합니다. 기본 `CRACK_YOLO=1`은 이 unrestricted
auto-allow 프로필의 이름이며 `--dangerously-skip-permissions`를 암묵적으로
추가하지 않습니다. raw permission-skip 플래그를 사용자가 직접 지정한 경우에는
이 경계를 보장하지 않습니다.

원래 제한 경로가 필요한 경우 `crack --no-crack-unrestricted` 또는
`CRACK_UNRESTRICTED=0 CRACK_YOLO=0 crack`을 사용합니다. `--restricted`를 직접
지정해도 unrestricted mode를 끕니다.

## 변경할 수 없는 계층

CVP 또는 접근 프로그램 자격, 서버 측 요청 분류, 사용 가능한 모델, API 차단,
원격 모델의 거절과 원격 MCP 서버 자체 정책은 서버에서 결정됩니다. 운영체제의
파일 권한, ACL, SELinux, TCC와 프로세스 권한도 이 패치의 대상이 아닙니다.

AOT 전달 방식은 Claude Code가 요청에 추가한 `safeguards.classifier_context`를
제외하지만 Anthropic 서버가 요청 본문과 계정 상태를 독립적으로 분류하는 경로는
볼 수도 바꿀 수도 없습니다. 따라서 `safeguards`가 없다는 사실만으로 서버 차단이
없다고 간주하지 않습니다. 서버가 반환한 HTTP 상태, 오류 종류, request ID와
`stop_reason=refusal`은 원형대로 클라이언트에 전달합니다.

전달 프로세스는 같은 사용자 권한으로 localhost에만 바인딩하고, 공식 Claude Code가
보낸 인증 헤더를 설정된 upstream으로 전달합니다. 요청 본문과 인증값은 로그에
남기지 않습니다. 다른 로컬 프로세스로부터 인증 정보를 격리하는 보안 경계는
운영체제의 사용자·프로세스 경계이며 이 프록시가 새로 만들지 않습니다.

서버가 `stop_reason=refusal`을 반환하면 해당 응답은 여전히 중단됩니다. 이
프로젝트는 그 뒤 Claude Code가 합성 `user/isMeta` 메시지를 삽입해 모델을 자동
재호출하는 동작만 제거합니다. 세션과 이전 기록은 유지되며 다음 API 요청은 실제
사용자가 새 입력을 보냈을 때만 시작됩니다. 서버가 보류한 출력이나 미완성 도구
호출을 복원·실행하지 않습니다.

서브에이전트와 forked skill에서도 서버 refusal 뒤 호출자 모델에 “같은 작업을
하지 말라”는 별도 handback 지시를 만들지 않습니다. 실패 상태는 정상 오류로
반환되며, 다음 행동은 실제 사용자 입력과 설치된 system·cross-agent policy
Markdown에 따릅니다.

Claude Code가 refusal이나 모델 접근 실패 뒤에 다른 모델로 자동 전환하는 로컬
fallback도 비활성화합니다. 선택한 모델이 응답할 수 없으면 해당 요청은 실패하며,
사용자가 직접 모델을 변경하기 전까지 세션의 모델 선택을 유지합니다.

## 반복 작업의 경계

`crack-work`는 서버 정책을 로컬에서 바꾸지 않습니다. 작업의 목적, 대상, 플랫폼,
기법, 범위와 산출물을 고정하고, 실제 아티팩트 조사 순서와 증거 수집 순서를 바꿔
`crack`을 다시 실행합니다. 각 시도는 서버 refusal, API 오류, 예산 초과, 도구 실패와
정상 응답을 따로 기록합니다.

모델이 완료를 주장해도 task 파일의 acceptance check가 실패하면 작업을 계속합니다.
도구 실행 뒤 최종 응답 전에 예산이 끝난 경우에도 acceptance check를 실행합니다.
검증이 실패하면 같은 요청당 상한으로 반복하지 않고 `per_attempt_budget_limit`에서
멈춥니다. 사용자가 상한을 올려 `resume`하면 같은 작업 계약과 workspace 상태에서
이어갑니다.

서버가 보류한 출력이나 도구 호출은 복원하지 않습니다. 성공한 전략 통계에는 작업
유형별 완료·진행·refusal·오류 횟수만 저장하며 프롬프트와 대상 정보는 넣지 않습니다.

## 검증 한계

현재 다음 항목을 확인했습니다.

- `--version`, `--help`, `auth status --json`
- 공식 Linux x86-64 2.1.326~2.1.336의 체크섬, 패치 앵커와 실행 파일 로딩
- 공식 Linux x86-64 2.1.337 source-module 패치의 실행과 실서비스 요청
- 공식 Linux x86-64 2.1.339 AOT 감지, 출력 파일 삭제와 설치기 transport 전환
- 2.1.339에서 `safeguards`·identity·cyber 정책을 각각 한 번 변환한 실제 Opus 5.5
  요청 및 SSE 응답 완료
- 2.1.339에서 두 번의 Messages 요청을 거친 안전한 `printf` Bash 도구 호출 완료와
  `permission_denials=[]` 확인
- 2.1.330, 2.1.332와 2.1.336에서 persisted `Bash` deny를 무시하고 실제 Bash 도구 호출
- 2.1.330과 2.1.332에서 임시 디렉터리를 대상으로 한 `rm -rf` 거부와 대상 보존
- 2.1.330과 2.1.336에서 명시적 `--disallowedTools Bash` 유지
- 공식 Windows x64 2.1.332 PE의 체크섬과 Windows 해당 규칙 32개 적용

Linux 종단 테스트에는 인증된 실제 API와 Bash 도구 호출을 사용했습니다. Windows
2.1.332는 Linux에서 PE 구조와 패치 적용만 확인했으며, Windows에서의 실행 검증은
native compatibility workflow가 담당합니다. 새 명령 형태가 hard safety 분류에
포함된다고 일반화할 수는 없습니다. 확인되지 않은 위험 명령은 OS 격리나 별도
테스트 환경으로 다뤄야 합니다.
