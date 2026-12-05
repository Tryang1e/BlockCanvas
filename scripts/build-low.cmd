@echo off
REM ============================================================
REM  build-low.cmd — 라이브 사이트(next start)와 같은 머신에서 빌드할 때
REM  CPU/RAM 포화로 머신·사이트가 렉 걸리는 걸 줄이는 "저자원" 빌드.
REM
REM   /belownormal : 우선순위를 낮춰 라이브 사이트(Normal)에 CPU 를 양보 → 머신 응답성 유지
REM   /affinity 3  : 2개 논리 CPU만 사용. build:safe의 Webpack/워커 제한도 함께 적용.
REM
REM  사용: npm run build:low   (또는 이 파일을 직접 실행)
REM  ⚠ 빌드 자체는 코어를 덜 써서 다소 느려질 수 있으나, 그 대신 머신이 안 멈춘다.
REM
REM  산출물은 build:safe와 동일한 .next-build. 성공 후 build:swap으로 별도 적용한다.
REM ============================================================
start "blockcanvas-build" /belownormal /affinity 3 /b /wait cmd /c "npm run build:safe"
exit /b %errorlevel%
