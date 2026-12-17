import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelOption } from "../../shared/types";
import { endpoints, type QuotaSnapshot } from "./api/endpoints";
import { Layout } from "./components/Shell";
import { AppContext, type AppState } from "./lib/appContext";
import { storedModel, storeModel } from "./lib/models";
import { useRoute } from "./lib/route";
import { JoinPage } from "./pages/JoinPage";
import { NotebookList } from "./pages/NotebookList";
import { NotebookView } from "./pages/NotebookView";

export function App() {
  const route = useRoute();
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);
  const [quotaFailed, setQuotaFailed] = useState(false);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [model, setModelState] = useState(storedModel);

  const refreshQuota = useCallback(() => {
    endpoints.quota().then(
      (q) => {
        setQuota(q);
        setQuotaFailed(false);
      },
      () => setQuotaFailed(true),
    );
  }, []);

  useEffect(() => {
    refreshQuota();
    endpoints.models().then(
      (r) => {
        setModels(r.models);
        setDefaultModel(r.default);
        // A remembered model that left the catalog falls back to the default.
        setModelState((current) => (current && !r.models.some((m) => m.id === current) ? "" : current));
      },
      () => setModels([]),
    );
  }, [refreshQuota]);

  const setModel = useCallback((id: string) => {
    setModelState(id);
    storeModel(id);
  }, []);

  const state = useMemo<AppState>(() => ({ model, models, defaultModel, setModel, refreshQuota }), [model, models, defaultModel, setModel, refreshQuota]);

  return (
    <AppContext.Provider value={state}>
      <Layout quota={quota} quotaFailed={quotaFailed}>
        {route.name === "notebook" ? <NotebookView key={route.id} id={route.id} /> : route.name === "join" ? <JoinPage /> : <NotebookList />}
      </Layout>
    </AppContext.Provider>
  );
}
