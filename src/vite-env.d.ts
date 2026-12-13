/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TRADE_SLUG?: string;
  readonly VITE_OWNER_ID?: string;
  readonly VITE_BUSINESS_NAME?: string;
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
