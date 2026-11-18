# claude-reviewless

Claude Code의 클라이언트 자동 검토 경로만 비활성화하고, 기존 사용자
승인·권한 규칙·샌드박스로 되돌리는 재현 가능한 로컬 패치입니다.

이 프로젝트는 `insane-codex`와 같은 좁은 원칙을 따릅니다. 자동 검토기가
허용이나 거절을 결정하지 않으며, 승인이 필요한 도구 호출은 Claude Code의
원래 `ask` 흐름이 처리합니다. `--dangerously-skip-permissions`를 자동으로
추가하지 않습니다.

## 무엇이 달라지나요?

- Auto 모드의 자동 `classify` 판정을 `ask`로 전환합니다.
- 클라이언트 자동 검토 활성 여부를 항상 비활성으로 처리합니다.
- API 요청에 자동 분류기 판단 메타데이터를 첨부하지 않습니다.
- 일반 도구와 Chrome 관련 자동 분류기 floor 진입점을 비활성화합니다.

## 그대로 유지되는 기능

- 사용자가 선택한 permission mode
- user/project/local/CLI/managed allow·ask·deny 규칙
- 샌드박스와 restricted mode
- workspace trust, bypass 동의와 root 정책
- 위험한 삭제 및 민감 경로 확인
- 사용자가 지정한 명령행 옵션과 설정

기본 실행은 `mode=default`를 유지하며, `--permission-mode auto`로 시작해도
`mode=auto` 자체는 유지됩니다. 단, 자동 검토가 필요한 작업은 사용자 승인으로
돌아갑니다.

## 범위 밖

이 패치는 Anthropic 서버의 CVP, 계정 접근 등급, 모델 카탈로그, 서버 측 정책
집행이나 원격 모델이 생성한 거절을 변경하지 않습니다. Claude Code 2.1.326의
Linux x86-64 ELF 바이너리에만 대응합니다.

## 설치

요구 사항:

- 공식 Claude Code 2.1.326 설치
- Linux x86-64
- Node.js 18 이상

Claude Code가 아직 없다면 버전을 고정해 설치합니다. `sudo`는 사용하지
마세요.

```bash
npm install -g @anthropic-ai/claude-code@2.1.326
claude --version
```

`2.1.326 (Claude Code)`가 출력되는지 확인한 다음 아래 패처를 실행합니다.

설치 스크립트는 공식 로컬 바이너리를 찾아 별도 패치본을 만듭니다.

```bash
curl -fsSL https://raw.githubusercontent.com/V4nity-dydx/claude-reviewless/main/scripts/install.sh | bash
```

또는 저장소를 받은 뒤 실행합니다.

```bash
git clone https://github.com/V4nity-dydx/claude-reviewless.git
cd claude-reviewless
./scripts/install.sh
claude-reviewless --version
claude-reviewless
```

공식 바이너리는 수정하지 않습니다. 결과물은 기본적으로 다음 위치에 별도로
설치됩니다.

```text
~/.local/libexec/claude-reviewless-v2.1.326/claude-reviewless
~/.local/bin/claude-reviewless
```

원본 위치를 자동으로 찾지 못하면 지정할 수 있습니다.

```bash
CLAUDE_REVIEWLESS_SOURCE=/path/to/official/claude ./scripts/install.sh
```

## 직접 빌드

```bash
./scripts/build.sh /path/to/official/claude
./dist/claude-reviewless-v2.1.326-linux-x86_64 --version
```

## 제거

```bash
./scripts/uninstall.sh
```

## 배포 방식

저장소와 릴리스에는 패처·설치 스크립트·문서만 포함합니다. Anthropic의 원본
또는 패치된 Claude Code 실행 파일은 재배포하지 않습니다. 사용자의 공식 로컬
설치본에서 별도 실행 파일을 생성합니다.

세부 변경점과 검증 기준은 [패치 상세](docs/patch-details.md)와
[보안 경계](docs/security-boundary.md)를 참고하세요.

## 주의

비공식 프로젝트이며 Anthropic과 관련이 없습니다. 새 Claude Code 버전에서는
내부 모듈과 앵커가 달라질 수 있으므로 패처가 의도적으로 실패합니다. 버전 검증을
우회하지 마세요.
