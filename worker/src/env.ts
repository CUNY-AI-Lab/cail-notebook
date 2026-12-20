import type { AdmissionSharing } from "./sharing";
import type { NotebookStore } from "./store/NotebookStore";

export interface Env {
  ASSETS?: Fetcher;
  /** Service binding to the Gateway Worker (cail-model-api, entrypoint GatewayInternal). */
  GATEWAY?: Fetcher;
  /** Service binding to Admission (cail-tools-admission, entrypoint AdmissionSharing). Absent: email and class sharing are off. */
  ADMISSION_SHARING?: AdmissionSharing;
  DB: D1Database;
  FILES: R2Bucket;
  NOTEBOOKS: DurableObjectNamespace<NotebookStore>;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
  /** Worker secret: Doorway's public JWKS. */
  CAIL_IDENTITY_JWKS?: string;
  CAIL_IDENTITY_JWKS_NEXT?: string;
  CAIL_IDENTITY_ISSUER?: string;
  CAIL_LOG_ENV?: string;
  EMBEDDING_MODEL?: string;
  OCR_MODELS?: string;
  /** Chat models a person may pick: those that passed every chat gate of a release run (comma list; default the DeepSeek model). */
  CHAT_MODELS_VERIFIED?: string;
  /** Chat models whose last user message ends with the citing reminder (comma list; default gpt-oss-120b). */
  CITING_REMINDER_MODELS?: string;
  /** Speech-to-text models to try, in order (default whisper-large-v3-turbo). */
  TRANSCRIBE_MODELS?: string;
  MAX_NOTEBOOKS?: string;
  MAX_SOURCES?: string;
  /**
   * Lab admins' CAIL subjects, separated by commas or spaces (a secret). Notebooks they own hold
   * ADMIN_LIMITS. The identity token carries no role, so the Notebook keeps this list itself.
   */
  ADMIN_SUBJECTS?: string;
  MAX_PASSAGES?: string;
  MAX_STORED_BYTES?: string;
  MAX_SOURCE_CHARS?: string;
  MAX_JSON_BYTES?: string;
  MAX_OCR_BYTES?: string;
  RETENTION_DAYS?: string;
  RETENTION_WARN_DAYS?: string;
  /** "on" sends the deletion warning by email through Admission; anything else (the default "off") does not. */
  RETENTION_EMAIL?: string;
  WHOLE_CONTEXT_TOKENS?: string;
  WHOLE_CONTEXT_CAP?: string;
  STUDIO_WHOLE_TOKENS?: string;
  /** A contact address for Crossref's polite pool (an owner's decision). Unset: the public pool, no address sent. */
  CROSSREF_MAILTO?: string;
}
