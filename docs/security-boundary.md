# 보안 경계

이 프로젝트의 목적은 모든 보호 장치를 제거하는 것이 아닙니다. 클라이언트 자동
검토가 결정을 대신하지 않도록 하고, 기존 사용자 승인과 명시적 권한 규칙으로
결정을 돌려보내는 것이 목적입니다.

## 바이너리에 남아 있는 보호 계층

- Claude Code의 사용자 승인 UI
- 명시적 allow·ask·deny 규칙
- 파일 및 명령 샌드박스
- restricted mode와 managed settings
- workspace trust와 민감 작업 확인
- Anthropic 서버 정책과 모델 자체 정렬

`crack` 런처는 기본적으로 `--dangerously-skip-permissions`를 전달하므로 첫 네
항목 중 로컬 permission 검사와 승인 UI는 기본 실행에서 우회됩니다. 구현 자체는
제거하지 않았으며 `crack --no-crack-yolo`, `CRACK_YOLO=0 crack` 또는 명시적인
`--permission-mode`로 다시 사용할 수 있습니다.

## 변경할 수 없는 계층

CVP 또는 접근 프로그램 자격, 서버 측 요청 분류, 사용 가능한 모델, API 차단 및
원격 모델의 거절은 서버에서 결정됩니다. 로컬 바이너리 패치로 변경되지 않습니다.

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
