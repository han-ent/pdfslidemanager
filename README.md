# PDF 슬라이드 나누기

강의나 학회 유인물 PDF를 브라우저 안에서 슬라이드별 PDF로 나눕니다. 파일은 사용자의 브라우저 밖으로 나가지 않습니다. 서버 업로드, 계정, 분석 수집이 없습니다.

**앱: [https://han-ent.github.io/pdfslidemanager/](https://han-ent.github.io/pdfslidemanager/)**

> Browser-only PDF slide splitter. Files stay on the user's device. [Open the app](https://han-ent.github.io/pdfslidemanager/).

오른쪽 위의 **한/EN**으로 언어를 바꿉니다. 처음 열면 한국어입니다. 선택한 언어만 이 브라우저에 기억되고, PDF와 자르기 정보는 저장하지 않습니다. 주소에 `?lang=en` 또는 `?lang=ko`를 붙이면 그 주소에서는 저장된 선택보다 그 언어가 우선합니다.

## 주요 기능

- PDF를 끌어다 놓거나 파일 선택으로 엽니다. 읽기와 변환은 이 브라우저 메모리에서만 합니다.
- 쪽마다 `1×1`, `1×2`, `2×1`, `2×2`, `2×3`, `3×2` 레이아웃을 제안합니다. 자동 인식은 참고용이며, 내려받기 전에 확인할 수 있습니다.
- 한 쪽만 바꾸거나, 같은 모양의 쪽 전부, 또는 `2-8` 같은 범위에 같은 자르기를 적용합니다.
- 현재 자르기를 이 PDF를 보는 동안 `레이아웃 1` 같은 이름으로 저장해 다시 씁니다. 저장 항목은 `localStorage`나 서버에 남지 않습니다.
- 미리보기에서 자르기 영역을 옮기거나 크기를 조절합니다. 출력 카드를 끌어 순서를 바꾸거나 삭제할 수 있습니다.
- 각 슬라이드를 A4 가로 페이지로 내려받습니다. 원본 파일은 바꾸지 않습니다.
- 100MB보다 큰 파일, 200쪽이 넘는 PDF, 출력이 1000쪽을 넘을 때는 안내만 하고 작업을 막지 않습니다. 확인이 필요한 쪽은 레이아웃을 고르기 전에는 내려받을 수 없습니다.

## 사용 방법

1. PDF를 끌어다 놓거나 **PDF 선택**으로 엽니다.
2. 왼쪽 쪽 번호에서 확인할 쪽을 고릅니다. 스크롤한 위치는 쪽을 눌러도 유지됩니다.
3. **현재 쪽**에서 레이아웃을 고릅니다.
4. 미리보기에서 자르기 영역을 조정합니다. 아래 카드는 내보낼 페이지와 같습니다.
5. **적용 범위**에서 이 쪽만, 같은 모양 쪽 전부, 또는 범위를 고른 뒤 **적용**을 누릅니다.
6. 같은 자르기를 다시 쓰려면 **현재 자르기 저장**을 누릅니다. 고르면 현재 범위에 적용되고, `⋯`에서 이름 변경, 업데이트, 삭제를 합니다.
7. **PDF 내려받기**로 새 파일을 저장합니다.

## 의견과 기여

버그 제보와 기능 제안은 [GitHub Issues](https://github.com/han-ent/pdfslidemanager/issues)로 남겨 주세요. 수정은 [Pull Request](https://github.com/han-ent/pdfslidemanager/pulls)로 받습니다.

- 버그: 이슈를 만들 때 **버그 제보** 템플릿을 사용해 주세요.
- 기능 제안: **기능 제안** 템플릿을 사용해 주세요.
- 같은 내용의 이슈가 이미 있으면 새 이슈 대신 그 이슈에 덧붙여 주세요.
- Pull Request에는 무엇을 왜 바꿨는지, 어떤 명령으로 확인했는지를 적어 주세요.
- 강의 PDF나 개인 정보가 담긴 파일은 이슈와 PR에 첨부하지 마세요. 재현이 필요하면 쪽 수와 레이아웃만 적어 주세요.

이 앱은 브라우저 안에서만 동작합니다. 업로드, 계정, 서버 저장을 전제로 한 변경은 받지 않습니다.

## 원작자

- 원작자: [han-ent](https://github.com/han-ent)
- 저장소: [han-ent/pdfslidemanager](https://github.com/han-ent/pdfslidemanager)

공식 블로그(네이버) 주소는 아직 없습니다. 깨진 링크가 보이지 않도록 지금은 연결하지 않았습니다. 주소가 정해지면 아래 코드 블록의 `NAVER_BLOG_URL`만 실제 주소로 바꾼 뒤, 그 한 줄을 위 목록에 넣으세요.

```markdown
- 공식 블로그: [han-ent 블로그](NAVER_BLOG_URL)
```

## 로컬 개발

```bash
npm install
npm run dev
```

터미널에 나온 주소로 연 뒤 PDF를 올려 확인합니다.

확인 명령:

```bash
npm run typecheck
npm run lint
npm run test
npm run build
npm run test:e2e
```

빌드 결과를 로컬에서 보려면:

```bash
npm run build
npm run preview
```

`npm run test`는 Vitest 단위·통합 테스트입니다. `npm run test:e2e`는 Playwright로 브라우저 동작을 확인합니다. 화면을 바꿨다면 e2e까지 실행해 주세요.

커밋하지 않는 것: `node_modules/`, `dist/`, coverage, Playwright 보고서, `tests/fixtures/generated/`, `.omx/`, `test sample/` 안의 개인 PDF.

## 라이선스

[MIT License](LICENSE)입니다.

Copyright (c) 2026 Youngseok Hahn
