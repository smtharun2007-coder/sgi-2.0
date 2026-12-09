import * as React from "react";

export interface PortalQueryResult<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

/**
 * Lightweight async data hook prepared to wrap Supabase queries later while supporting
 * immediate mock loads plus brief skeleton preview / error-recovery states.
 */
export function usePortalQuery<T>(
  fetcher: () => Promise<T>,
  deps: React.DependencyList = []
): PortalQueryResult<T> {
  const [data, setData] = React.useState<T | null>(null);
  const [loading, setLoading] = React.useState<boolean>(true);
  const [error, setError] = React.useState<string | null>(null);
  const [trigger, setTrigger] = React.useState(0);

  const reload = React.useCallback(() => setTrigger((c) => c + 1), []);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetcher()
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Failed to load portal data."
          );
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, trigger]);

  return { data, loading, error, reload, setData };
}
