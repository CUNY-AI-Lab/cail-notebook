import { useEffect, useId, useState, type ReactNode } from "react";
import { onSignInRequired } from "../api/client";
import type { QuotaSnapshot } from "../api/endpoints";
import { useApp } from "../lib/appContext";
import { formatQuota, formatQuotaShort } from "../lib/format";
import { useNarrow } from "../lib/useNarrow";
import { linkClick, listPath } from "../lib/route";
import { CommandPalette } from "./CommandPalette";
import { Icon } from "./Icon";
import { Logo } from "./Logo";

export function QuotaChip({ quota, failed }: { quota: QuotaSnapshot | null; failed: boolean }) {
  if (failed) return <p className="quota-chip quota-unknown">Allowance unavailable</p>;
  if (!quota) return <p className="quota-chip quota-loading">Checking allowance…</p>;
  const low = quota.limit > 0 && quota.estimated_remaining / quota.limit < 0.1;
  const full = formatQuota(quota);
  return (
    <p className={`quota-chip${low ? " quota-low" : ""}`} title={`${full}. An estimate from the CUNY AI Lab Gateway; it can lag a few minutes behind.`}>
      <span className="sr-only">Your model allowance: </span>
      <span className="sr-only">{full}</span>
      <span aria-hidden="true">{formatQuotaShort(quota)}</span>
    </p>
  );
}

export function ModelPicker() {
  const { model, models, setModel } = useApp();
  const id = useId();
  // Only models that passed the release measures are offered; with one there is nothing to pick.
  const only = models.length === 1 ? models[0] : undefined;
  if (only)
    return (
      <p className="model-picker">
        <span>Model</span> <span className="model-name">{only.name}</span>
      </p>
    );
  return (
    <div className="model-picker">
      <label htmlFor={id}>Model</label>
      <select id={id} value={model} onChange={(event) => setModel(event.target.value)} disabled={!models.length}>
        <option value="">Recommended</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.recommended ? " ★ recommended" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Header({ quota, quotaFailed }: { quota: QuotaSnapshot | null; quotaFailed: boolean }) {
  const narrow = useNarrow();
  const [more, setMore] = useState(false);
  const moreId = useId();
  return (
    <header className="site-header">
      <div className="header-inner">
        <a className="brand" href={listPath()} onClick={linkClick(listPath())}>
          <Logo />
          <span className="brand-name">
            CAIL Notebook <span className="beta-tag">Beta</span>
          </span>
        </a>
        <div className="header-tools">
          <CommandPalette />
          <QuotaChip quota={quota} failed={quotaFailed} />
          {narrow ? (
            <button type="button" className="model-toggle" aria-expanded={more} aria-controls={moreId} onClick={() => setMore((m) => !m)}>
              Model
              <Icon name="chevron" />
            </button>
          ) : (
            <ModelPicker />
          )}
        </div>
      </div>
      {/* On a phone the model choice folds under the bar, so nothing in it is cut short. */}
      {narrow ? (
        <div id={moreId} className="header-more" hidden={!more}>
          <ModelPicker />
        </div>
      ) : null}
    </header>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <span>© 2026 CUNY AI Lab</span>
        <span aria-hidden="true">·</span>
        <a href="https://ailab.gc.cuny.edu/" target="_blank" rel="noopener noreferrer">
          About the Lab
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://github.com/CUNY-AI-Lab/cail-notebook" target="_blank" rel="noopener noreferrer">
          GNU AGPL v3
        </a>
        <span aria-hidden="true">·</span>
        <a href="https://tools.ailab.gc.cuny.edu/help/projects/support/issues/new?topic=other" target="_blank" rel="noopener noreferrer">
          Report a problem
        </a>
      </div>
    </footer>
  );
}

/** Shown when sign-in has ended and an automatic restart would loop. */
export function SignInBanner() {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => onSignInRequired(setUrl), []);
  if (!url) return null;
  return (
    <div className="signin-banner" role="alert">
      Your CUNY sign-in has ended. <a href={url}>Sign in again</a> to keep working; your notebooks are saved.
    </div>
  );
}

export function Layout({ children, quota, quotaFailed }: { children: ReactNode; quota: QuotaSnapshot | null; quotaFailed: boolean }) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header quota={quota} quotaFailed={quotaFailed} />
      <SignInBanner />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <Footer />
    </>
  );
}
