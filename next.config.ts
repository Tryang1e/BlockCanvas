import type { NextConfig } from "next";

// Content-Security-Policy — DOMPurify 뒤의 방어심층(주입 스크립트/폼탈취/클릭재킹 완화).
//  • script-src: 'self' + 'unsafe-inline'(Next 인라인 부트스트랩). 외부 스크립트 주입(<script src=evil>)은 차단.
//    (nonce 기반 strict-dynamic 은 미들웨어 필요 — 후속 하드닝. 현재도 외부 스크립트 차단 효과는 있음)
//  • 폰트: next/font/google 이 빌드 시 self-호스팅 → 'self'. 임베드: sanitize-html ALLOWED_IFRAME_HOSTS 와 정렬.
//  • img/connect 는 아바타·링크프리뷰·외부 API 다양성 때문에 https: 를 넓게 허용(비파괴 우선, 후속 tighten 여지).
//  • dev(NODE_ENV!=='production')는 HMR 을 위해 'unsafe-eval' + ws: 를 추가로 허용한다.
const IS_DEV = process.env.NODE_ENV !== "production";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${IS_DEV ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https:${IS_DEV ? " ws: wss:" : ""}`,
  // ⚠ src/lib/sanitize-html.ts 의 ALLOWED_IFRAME_HOSTS 와 정확히 일치시킬 것 —
  //   DOMPurify 가 허용한 임베드를 CSP 가 막으면 크리에이터 임베드가 깨진다. 변경 시 양쪽 동시 갱신.
  "frame-src 'self' https://youtube.com https://www.youtube.com https://youtube-nocookie.com https://www.youtube-nocookie.com https://vimeo.com https://player.vimeo.com https://twitch.tv https://www.twitch.tv https://player.twitch.tv https://clips.twitch.tv https://open.spotify.com https://w.soundcloud.com",
  "media-src 'self' https: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// 자체 지도는 사이트 컴포넌트이므로 전 경로에 공통 보안 헤더를 적용한다.
const STRICT_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Content-Security-Policy", value: CSP },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), accelerometer=(), gyroscope=()",
  },
];

const nextConfig: NextConfig = {
  // 빌드 산출물 위치. 기본은 `.next`(=라이브 서버가 서빙하는 디렉터리)지만, NEXT_DIST_DIR 로 다른 슬롯에 빌드할 수 있다.
  //  ⚠ 이게 있는 이유: `next build` 는 시작할 때 대상 디렉터리를 갈아엎는다. 라이브 `.next` 에 바로 빌드하면
  //     프리렌더 레이스(#95545)로 빌드가 죽는 순간 `.next` 가 반쪽으로 남아(prerender-manifest.json 없음)
  //     `next start` 가 ENOENT 로 즉사하고 **멀쩡하던 사이트까지 같이 내려간다**(2026-07-31 하루 두 번 발생).
  //     `npm run build:safe` 가 이 변수로 `.next-build` 에 빌드하므로, 빌드가 몇 번을 실패하든 라이브는 무사하다.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // 빌드 속도: 타입체크를 빌드 핫패스에서 제외(가장 큰 비용)하고 `npm run check`(tsc --noEmit)로 따로 돌린다.
  //  ⚠ 이걸 켜면 `next build` 가 타입 에러를 더 이상 막지 않는다 — 배포 전 `npm run check` 필수.
  //  (ESLint 는 Next 16 에서 빌드와 분리됨 — 린트는 `npm run lint` 로 별도 실행)
  typescript: { ignoreBuildErrors: true },
  // Runtime-managed Minecraft worlds, archives and generated test servers are external storage,
  // not deployable web dependencies. Do not trace their potentially millions of files into a web build.
  outputFileTracingExcludes: {
    '/*': ['./MC_SER/**/*', './backups/**/*', './.blockcanvas-map-cache/**/*'],
  },
  outputFileTracingIncludes: {
    '/wiki/**': ['./docs/**/*.md'],
    '/api/map/**': ['./scripts/native-map-*.mjs', './src/lib/native-map/*.ts', './src/lib/flatPreset.ts'],
    '/api/map/tiles/**': ['./node_modules/sharp/**/*', './node_modules/@img/**/*', './node_modules/detect-libc/**/*', './node_modules/semver/**/*'],
    '/api/map/assets/**': ['./node_modules/sharp/**/*', './node_modules/@img/**/*', './node_modules/detect-libc/**/*', './node_modules/semver/**/*'],
  },
  turbopack: {
    // 런타임에 외부 리소스(번들 대상 아님)에 접근하는 모듈들 — NFT(파일 추적기)가 동적 경로/실행파일을
    // "matches N files in [project]" 로 과추적하는 경고는 우리 경우 오탐이다(매직코멘트 turbopackIgnore 는
    // fs/path.join/spawn 엔 적용 안 됨 — import/require 전용). 해당 파일 이슈만 좁게 억제한다.
    //  - schematics.ts      : MC 서버 디스크의 플레이어별 .schem/.bp 경로 직접 접근
    //  - schematicConvert.ts: SchemConvert jar 를 java 외부 프로세스로 spawn
    //  - blueprintGallery.ts: 갤러리 스토리지(MC_SER/Server/blueprint-gallery, 마크 서버 디스크 하위)에 원본 .bp/.schem
    //                         런타임 read/write. path.join(GALLERY_ROOT, <id>) 를 그 거대 디렉터리 전체로 과추적한다.
    //  - mcServerDir.ts     : 위 파일들의 공통 베이스 MC_SERVER_DIR = path.join(cwd, "MC_SER", "Server") 상수.
    //                         이 리터럴 경로를 폴딩해 MC_SER/Server 하위 전체(마크 월드 ~50만 파일)를 과추적한다(경로가
    //                         schematics/blueprintGallery 에서 이 파일로 중앙화되며 경고도 여기로 옮겨왔다).
    ignoreIssue: [
      { path: '**/src/lib/schematics.ts' },
      { path: '**/src/lib/schematicConvert.ts' },
      { path: '**/src/lib/blueprintGallery.ts' },
      { path: '**/src/lib/mcServerDir.ts' },
      // 위 과추적의 파생 — next.config.ts 가 NFT 목록에 들어갔다는 경고도 같은 오탐. title 로 좁게 억제(다른 config 이슈엔 영향 없음).
      { path: '**/next.config.ts', title: 'Encountered unexpected file in NFT list' },
    ],
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
    ],
  },
  allowedDevOrigins: ['localhost:3000', 'test.localhost:3000', 'craftopia.work', '*.craftopia.work'],
  experimental: {
    // build:safe에서만 페이지 데이터 수집/정적 생성 워커 수를 제한한다.
    ...(process.env.BLOCKCANVAS_SAFE_BUILD === '1' ? { cpus: 2 } : {}),
    webpackMemoryOptimizations: true,
    // ⚠ turbopackFileSystemCacheForBuild 는 이 환경에서 역효과라 제거함(2026-06-26):
    //   캐시(수 GB)가 매 빌드 무효화·재기록되며 디스크 I/O 만 늘어 오히려 빌드가 느려졌다.
    //   빌드 가속은 아래 typescript.ignoreBuildErrors(=빌드 중 tsc 스킵)만으로 충분(손해 없음).

    // ── 프리렌더 간헐 실패 재시도 (Next 자체 버그 회피) ────────────────────────
    //  증상: `Invariant: Expected workStore to be initialized` 로 /_not-found 프리렌더가 죽고
    //        "Export encountered an error on /_not-found/page, exiting the build." 로 빌드 즉사.
    //  원인: 우리 코드가 아니라 Next 내부 버그(vercel/next.js#95545). static export 의 abort 언와인드·
    //        스트림 backpressure 재개 경로가 workAsyncStorage.run() 스코프 바깥에서 실행돼,
    //        CPU 경합이 있으면 렌더의 첫 터치가 store 없는 상태로 들어간다(유휴 머신에선 재현 안 됨).
    //        우리는 라이브 사이트(next start)+마크 서버와 같은 머신에서 빌드 → 경합이 상시라 잘 터진다.
    //  대응: 기본값이 1(=재시도 없음, 한 번 삐끗하면 끝)이라 올린다. 지수백오프+지터로 재시도하며,
    //        레이스라 시도 횟수가 곧 통과 확률이다. 결정적 에러는 몇 번을 돌려도 동일하게 실패하므로 손해가 없다.
    //  ⚠ 2026-07-31: 3 으로도 5개 페이지가 3/3 전부 실패해 빌드가 죽었다(실패 빌드는 .next 를 반쪽으로 남겨
    //     next start 가 prerender-manifest.json 을 못 찾고 라이브 사이트까지 같이 내려간다) → 8 로 상향.
    //     같은 날 무수정 재빌드는 한 번에 통과 = 역시 레이스. 업스트림(#95545)은 여전히 open 이고 16.2.12
    //     체인지로그에도 관련 수정이 없어 Next 업그레이드로는 해결되지 않는다.
    //  ⚠ 근본 수정은 Next 쪽 몫 — 업스트림에서 고쳐지면 이 옵션은 제거해도 된다.
    staticGenerationRetryCount: 8,
    // 워커당 동시 프리렌더 수(기본 8). 위 레이스의 창을 좁히고 RAM 여유(빌드 중 34GB 중 ~4GB)를 덜 압박한다.
    // 생성 단계를 거치는 경로는 67개(대부분 루트 레이아웃의 cookies() 때문에 동적으로 판정되고, 최종 정적은 3개).
    //  4 → 1(2026-07-31): 레이스의 방아쇠가 CPU 경합이라 in-flight 를 11워커×4=44 → 11 로 직렬화해 창을 더 좁힌다.
    //  8→4 때 빌드 시간 차이가 없었으므로(5.8min → 6.0min = 컴파일 단계 변동폭) 1 도 체감 손해는 작을 것.
    staticGenerationMaxConcurrency: 1,
    // 새 워커를 띄우기 전 한 워커가 맡을 최소 페이지 수(기본 25). 워커 수를 줄여 동시 렌더를 없애려고 넣었다 —
    //  maxConcurrency:1 은 '워커당' 동시성이라 그것만으론 워커 수만큼 동시 렌더가 남기 때문(2026-07-31: 1 로 낮췄는데도 8/8 실패).
    //  ⚠ 그런데 1000 으로 올려도 빌드 로그는 여전히 `Generating static pages using 11 workers` 다 — **효과 미확인**.
    //     워커 풀은 이 값이 아니라 다른 경로(experimental.cpus 계열)로 정해지는 것으로 보인다. 더 조여야 한다면 그쪽을 볼 것.
    //     일단 해롭지 않아 남겨두지만, "이걸 넣었으니 직렬화됐다"고 믿지 말 것.
    staticGenerationMinPagesPerWorker: 1000,

    serverActions: {
      // 액션은 편집 문서/메타데이터만 전달한다. 파일은 별도 업로드 API에서 제한/스트리밍한다.
      bodySizeLimit: '4mb',
      allowedOrigins: [
        'http://craftopia.work',
        'https://craftopia.work',
        'http://*.craftopia.work',
        'https://*.craftopia.work',
        'http://sian17.craftopia.work',
        'https://sian17.craftopia.work',
        'http://tryangle.craftopia.work',
        'https://tryangle.craftopia.work',
        'http://owlhouse.craftopia.work',
        'https://owlhouse.craftopia.work',
        'http://localhost:3000',
        'http://*.localhost:3000'
      ],
    },
    // 액션의 4MB 검사보다 여유를 둔다(Proxy가 먼저 잘라 부분 요청을 액션에 전달하지 않도록).
    // 대용량 업로드는 proxy matcher에서 제외해 복제 버퍼 없이 라우트가 직접 읽는다.
    proxyClientMaxBodySize: '8mb',
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: STRICT_HEADERS,
      },
      {
        // Only the authenticated, same-origin Dynmap document may be embedded by our dashboards.
        source: '/dynmap-proxy/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'") },
        ],
      },
      {
        // Only the named, same-origin map worker can compile the pinned Rust module.
        // Document scripts retain the production prohibition on JavaScript eval.
        source: '/_next/static/chunks/map-mesh.:hash([0-9a-f]+).js',
        headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'" }],
      },
      {
        source: '/map-wasm/map-selector.:hash([0-9a-f]{64}).wasm',
        headers: [
          { key: 'Content-Type', value: 'application/wasm' },
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ]
  },
};

export default nextConfig;

// Forced restart for Prisma Client
