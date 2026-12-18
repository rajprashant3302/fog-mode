/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the trips API, from the ingest stack's TripsApiUrl output. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
