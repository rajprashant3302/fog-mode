/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the trips API: the Terraform output trips_api_url. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
