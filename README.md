# P&ID 라인넘버 · 태그 추출기

P&ID 도면 DWG(또는 DXF)를 올리면 라인 넘버(예: `200A-EXG-1005-AK2`)와 계기 태그(예: `LIC1001`)를 찾아 엑셀로 내보내는 웹페이지입니다.
모든 처리는 브라우저 안에서 이루어지고, 도면 파일은 어디에도 업로드되지 않습니다.

## 엑셀 구성
- **Line Numbers** 시트: `Line No. | Size | Service | No. | Spec | 개수`
- **Tags** 시트: `Tag No. | 기능 문자 | 번호 | 개수`

## 동작 방식
DWG 안의 글자는 TEXT / MTEXT / 블록 속성(ATTRIB)으로 정확한 문자열과 좌표를 가지고 있어서 OCR이 필요 없습니다.
1. [LibreDWG](https://github.com/mlightcad/libredwg-web)(WebAssembly)로 DWG를 열어 모든 글자를 좌표와 함께 모읍니다. 블록 안의 글자도 포함합니다.
2. 라인 넘버는 `사이즈-서비스-번호-스펙` 형태의 글자를 찾습니다.
3. 계기 태그는 버블 안의 "기능 문자" 글자와 바로 아래 "번호" 글자를 위치로 짝지어 만듭니다.
   버블 안에 문자만 있고 번호가 없는 항목은 노란색으로 표시됩니다.

DWG를 열지 못하면 AutoCAD에서 더 오래된 버전(예: 2013 DWG)이나 DXF로 저장해 다시 시도하세요.

## GitHub Pages로 배포
1. GitHub에 새 저장소를 만들고 `index.html`, `pid-extract.js`, `.gitignore`, `README.md`를 올립니다.
   (`.gitignore`에 `*.dwg`, `*.pdf`가 들어 있어 git으로 올리면 도면은 제외됩니다. 웹 화면에서 "Upload files"로 올릴 때는
   `.gitignore`가 적용되지 않으니 도면 파일을 같이 끌어다 놓지 않도록 주의하세요.)
2. 저장소 **Settings → Pages → Build and deployment**에서 Source를 `Deploy from a branch`, Branch를 `main` / `/ (root)`로 지정합니다.
3. 1~2분 뒤 `https://<계정>.github.io/<저장소>/`에서 열립니다.

로컬에서 열 때는 `index.html`을 더블클릭하면 안 되고(ES 모듈 제한), 간단한 웹서버로 열어야 합니다.
