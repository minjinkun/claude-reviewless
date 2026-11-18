# 보안 경계

이 프로젝트는 클라이언트 자동 검토가 도구 호출을 별도로 판정하지 않게 만듭니다.
Auto 경로에서는 classifier를 호출하거나 사용자에게 다시 묻지 않고 `allow`로
계속 진행합니다. Claude Code가 별도 system block으로 덧붙이던 하드코딩 사이버
정책은 사용자가 제어하는 `agent-policy.md`로 교체하고, refusal 뒤의 로컬 정책
지시는 제거합니다. workflow agent의 spawn 전 분류와 서브에이전트 handoff
분류도 적용하지 않습니다. 서버 정책, 모델 동작, 운영체제 경계까지 변경하는
패치는 아닙니다.

## 바이너리에 남아 있는 보호 계층

- Claude Code의 사용자 승인 UI
- 명시적 allow·ask·deny 규칙
- 파일 및 명령 샌드박스
- restricted mode와 managed settings
- workspace trust와 민감 작업 확인
- Anthropic 서버 정책과 모델 자체 정렬

이 항목들은 작업의 주제를 판단해 모델 답변을 제한하는 계층이 아니라, 명령·파일
변경의 권한과 피해 범위를 통제하거나 관리자가 정한 실행 경계를 적용하는 계층이라
유지합니다. 기본 YOLO가 일반 permission 질문을 우회해도 삭제·격리·신뢰·관리
설정처럼 bypass-immune인 보호는 그대로 남을 수 있습니다.

`crack` 런처는 기본적으로 `--dangerously-skip-permissions`를 전달하므로 첫 네
항목 중 로컬 permission 검사와 승인 UI는 기본 실행에서 우회됩니다. 구현 자체는
제거하지 않았으며 `crack --no-crack-yolo`, `CRACK_YOLO=0 crack` 또는 명시적인
`--permission-mode`로 다시 사용할 수 있습니다. 단, 명시적으로 Auto mode를
선택하면 YOLO 설정과 무관하게 자동 검토 없이 `allow`로 처리됩니다.

## 변경할 수 없는 계층

CVP 또는 접근 프로그램 자격, 서버 측 요청 분류, 사용 가능한 모델, API 차단 및
원격 모델의 거절은 서버에서 결정됩니다. 로컬 바이너리 패치로 변경되지 않습니다.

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

## 검증 한계

개발 당시 다음 항목을 확인했습니다.

- `--version`, `--help`, `auth status --json`
- 기본 초기화의 `mode=default`
- 명시적 Auto 초기화의 `mode=auto`
- deny-rule 자체를 바이너리에서 제거하는 패치가 없음을 정적 확인

Windows x64 PE 2.1.326과 Linux x86-64 ELF 2.1.326·2.1.327 공식 바이너리에서
패치, `--version`, `--help`를 검증했습니다. Windows 결과는 `NotSigned`로
확인했습니다.
인증이 필요한 실제 API 도구 호출부터 승인 대화상자까지의 종단 테스트는 포함하지
않습니다.
