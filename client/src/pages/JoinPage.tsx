// Where an emailed invitation lands: uses it, then opens the notebook.
import { useEffect, useRef, useState } from "react";
import { messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Logo } from "../components/Logo";
import { linkClick, listPath, navigate, notebookPath } from "../lib/route";

/** The invitation code from the link (query, or fragment for links copied by hand). */
export function inviteCode(url: URL): string {
  return url.searchParams.get("code") ?? new URLSearchParams(url.hash.replace(/^#/u, "")).get("code") ?? "";
}

export function JoinPage() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    document.title = "Joining a notebook · CAIL Notebook";
    const code = inviteCode(new URL(location.href));
    // Take the secret out of the address bar and history straight away.
    history.replaceState(null, "", listPath().replace(/\/$/u, "") + "/join");
    if (!code) {
      setError("This link is missing its invitation code. Open it again from the email, or ask for the invitation to be sent again.");
      return;
    }
    endpoints.redeemInvite(code).then(
      ({ notebook }) => {
        history.replaceState(null, "", listPath());
        navigate(notebookPath(notebook.id));
      },
      (e) => setError(messageOf(e)),
    );
  }, []);

  return (
    <div className="page page-centred">
      <Logo vertical />
      <h1>Joining a shared notebook</h1>
      {error ? (
        <>
          <p className="error-banner" role="alert">
            {error}
          </p>
          <p>
            <a href={listPath()} onClick={linkClick(listPath())}>
              Go to your notebooks
            </a>
          </p>
        </>
      ) : (
        <p className="loading" role="status">
          Opening the notebook…
        </p>
      )}
    </div>
  );
}
