import { useEffect, useId, useState, type ReactNode } from "react";
import { onSignInRequired } from "../api/client";
import type { QuotaSnapshot } from "../api/endpoints";
import { useApp } from "../lib/appContext";
import { formatQuota } from "../lib/format";
import { linkClick, listPath } from "../lib/route";
import { CommandPalette } from "./CommandPalette";
import { Logo } from "./Logo";

export function QuotaChip({ quota, failed }: { quota: QuotaSnapshot | null; failed: boolean }) {
  if (failed) return <p className="quota-chip quota-unknown">Allowance unavailable</p>;
  if (!quota) return <p className="quota-chip quota-loading">Checking allowance…</p>;
  const low = quota.limit > 0 && quota.estimated_remaining / quota.limit < 0.1;
  return (
    <p className={`quota-chip${low ? " quota-low" : ""}`} title="An estimate from the CUNY AI Lab Gateway; it can lag a few minutes behind.">
      <span className="sr-only">Your model allowance:</span>{" "}
      {formatQuota(quota)}
    </p>
  );
}

export function ModelPicker() {
  const { model, models, defaultModel, setModel } = useApp();
  const id = useId();
  const defaultName = models.find((m) => m.id === defaultModel)?.name;
  return (
    <div className="model-picker">
      <label htmlFor={id}>Model</label>
      <select id={id} value={model} onChange={(event) => setModel(event.target.value)} disabled={!models.length}>
        <option value="">{defaultName ? `Recommended (${defaultName})` : "Recommended"}</option>
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.recommended ? " ★" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Header({ quota, quotaFailed }: { quota: QuotaSnapshot | null; quotaFailed: boolean }) {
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
          <ModelPicker />
        </div>
      </div>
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
