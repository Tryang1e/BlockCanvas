export type LandingHubArtProps = {
  kind: "community" | "server" | "dashboard" | "explore";
  className?: string;
};

function Community() {
  return (
    <path
      fillRule="evenodd"
      d="M17 16 66 13q7 0 8 7l2 27q0 7-7 8l-29 2-17 14 1-15-9-1q-7-1-7-8l1-23q0-7 8-8Zm8 17v7h7v-7Zm15-1v7h7v-7Zm15-1v7h7v-7Zm25 8 5 1q5 1 5 7l-1 24q0 7-7 7h-5l1 13-16-13H48q-7 0-7-7v-7l29-2q14-1 13-15Z"
    />
  );
}

function Server() {
  return (
    <>
      <path
        fillRule="evenodd"
        d="m12 23 64-12q4-1 5 3l3 13q1 4-3 5L17 44q-4 1-5-3L9 28q-1-4 3-5Zm49-2 1 6 6-1-1-6Zm12-2 1 6 6-1-1-6Z"
      />
      <path
        fillRule="evenodd"
        d="m17 49 64-4q4 0 4 4l1 12q0 4-4 4l-64 4q-4 0-4-4l-1-12q0-4 4-4Zm6 6v6l6-1v-6Zm11-1v6l6-1v-6Z"
      />
      <path
        fillRule="evenodd"
        d="m19 74 61 1q4 0 4 4v10H72v-6H30v6H18V78q0-4 1-4Zm47 5v5h5v-5Zm9 0v5h5v-5Z"
      />
    </>
  );
}

function Dashboard() {
  return (
    <path d="M14 14h30v40H14Zm38 0h30v24H52ZM14 62h30v20H14Zm38-16h30v36H52Z" />
  );
}

function Explore() {
  return (
    <>
      <path
        fillRule="evenodd"
        d="M48 10a38 38 0 1 0 0 76 38 38 0 0 0 0-76Zm0 10a28 28 0 1 1 0 56 28 28 0 0 1 0-56Z"
      />
      <path
        fillRule="evenodd"
        d="m65 31-9 25-25 9 9-25Zm-18 12-4 4v6h6l4-4v-6Z"
      />
      <path d="M44 4h8v12h-8Zm0 76h8v12h-8ZM4 44h12v8H4Zm76 0h12v8H80Z" />
    </>
  );
}

export default function LandingHubArt({ kind, className }: LandingHubArtProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 96 96"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {kind === "community" && <Community />}
      {kind === "server" && <Server />}
      {kind === "dashboard" && <Dashboard />}
      {kind === "explore" && <Explore />}
    </svg>
  );
}
