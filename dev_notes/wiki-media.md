# 위키 이미지 크기 관리

`src/lib/wiki/media.ts`는 `public/wiki/screenshots/`의 WebP와 `public/wiki/diagrams/`의 SVG 원본 크기를 기록한다. `WikiFigure`는 미리보기 이미지의 `width`와 `height` 속성에 이 값을 사용한다. 실제 표시 크기와 확대 창은 기존 CSS가 제어한다.

이미지를 추가하거나 같은 경로의 파일을 교체하면 저장된 파일의 크기를 확인하고 해당 항목을 갱신한다. 저장소 루트에서 다음 명령으로 확인할 수 있다.

```powershell
node -e "require('sharp')('public/wiki/screenshots/profile-save.webp').metadata().then(({width,height}) => console.log({width,height}))"
```

키는 공개 URL인 `/wiki/screenshots/파일명.webp` 또는 `/wiki/diagrams/파일명.svg`를 사용한다. 크기는 표시용 축소 값이 아니라 실제 파일의 픽셀 크기이며, SVG는 `sharp`가 읽은 원본 크기를 사용한다.

등록되지 않은 이미지는 `width`와 `height` 속성 없이 계속 표시된다. 다만 로딩 전 공간을 확보하려면 새 이미지도 목록에 등록해야 한다.
