// The person's model choice, remembered in localStorage. An empty choice means the Gateway default.
const KEY = "cail-notebook-model";

export function storedModel(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function storeModel(id: string): void {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    // Private browsing without storage: the choice lasts for this page only.
  }
}
