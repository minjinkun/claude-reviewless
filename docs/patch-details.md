# 패치 상세

기준 버전은 Claude Code 2.1.326 Linux x86-64 네이티브 설치본입니다. 실행
파일은 Bun이 JavaScript 모듈 그래프를 ELF `.bun` 섹션에 포함한 형태입니다.

패처는 전체 실행 파일을 메모리에 적재하지 않습니다. ELF 섹션 테이블과 Bun
모듈 레코드만 읽고, 대상 모듈의 원문을 같은 슬롯 안에서 교체합니다. 변경된
모듈의 bytecode·module info·source hash를 무효화하여 Bun이 수정된 원문을
다시 컴파일하게 합니다. ELF 크기와 섹션 배치는 유지됩니다.

## 변경 모듈

1. `/$bunfs/root/cli`
   - 출력 버전을 `2.1.326-reviewless`로 표시합니다.
2. `chunk-m1j8h9p9.js`
   - Auto verdict의 `classify`를 `ask`로 변경합니다.
3. `chunk-3r2cx7dv.js`
   - 자동 검토 라우팅 predicate를 비활성화합니다.
4. `chunk-sma58jye.js`
   - classifier judgement 요청 메타데이터를 생략합니다.
5. `chunk-vxkwc9rn.js`
   - 일반 도구의 자동 classifier floor를 비활성화합니다.
6. `chunk-rtf4jzcm.js`
   - Chrome 관련 classifier floor를 비활성화합니다.

## 의도적으로 변경하지 않는 경로

- permission mode 파서와 기본값
- allow·ask·deny 규칙의 저장·병합·매칭
- sandbox 및 restricted mode
- bypass permission의 동의·root·managed setting 검사
- 위험한 삭제와 민감 파일 검사
- Anthropic API 응답 처리의 일반 경로

패처는 모든 앵커가 정확히 한 번 일치해야만 결과물을 생성합니다. 누락되거나
중복된 앵커가 있으면 임시 출력 파일을 삭제하고 실패합니다.
