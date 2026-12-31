export function ServerVersion({ version }: { version?: string }) {
  if (!version) return null
  return <small className="build-version">{version}</small>
}

export function KinoMark() {
  return (
    <>
      <path
        fillRule="evenodd"
        d="M5 3H20Q24 3 24 7V33Q24 37 20 37H5Q1 37 1 33V7Q1 3 5 3ZM9 14.7V25.3Q9 27.1 10.6 26.1L19 21.1Q20.8 20 19 18.9L10.6 13.9Q9 12.9 9 14.7Z"
      />
      <rect x="27" y="3" width="12" height="14" rx="3.5" />
      <rect x="27" y="20" width="12" height="17" rx="3.5" />
    </>
  )
}

export function Brand() {
  return (
    <a className="brand" href="#home" aria-label="Kino home">
      <svg width="1.06em" height="1.06em" viewBox="0 0 40 40" fill="var(--accent)" aria-hidden>
        <KinoMark />
      </svg>
      Kino
    </a>
  )
}
