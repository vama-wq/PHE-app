// Change several ?name=value filters in ONE address-bar update. (Calling several setters from
// useQueryParam one after another in the same click would keep only the last change.)
//   const setParams = useSetParams();  setParams({ view: 'keywords', kw: 'up', kq: '' });
// An empty value ('' / null / undefined) removes that name from the address.
import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

export function useSetParams() {
  const [, setSearchParams] = useSearchParams();
  return useCallback((changes) => {
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      Object.entries(changes || {}).forEach(([k, v]) => {
        if (v === undefined || v === null || v === '') p.delete(k);
        else p.set(k, String(v));
      });
      return p;
    }, { replace: true });
  }, [setSearchParams]);
}
