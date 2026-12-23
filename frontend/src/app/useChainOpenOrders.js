// [TR] Zincirden okunan açık emir listesi. Yalnız `enabled` (backend emir listesi alınamadı) VE `viewActive` iken
//      okur; en sık 30 sn'de bir, gizli sekmede hiç. Periyodik turda backend yeniden denenir; zincir yalnız önceki
//      okuma eksik/başarısızsa tekrar taranır (tarama 200 okumaya kadar çıkabilir).
// [EN] Chain-read open orders. Reads only while enabled and visible, never more often than every 30s. The timer
//      retries the backend; the chain is rescanned only if the previous scan was incomplete.
import React from 'react';
import { CHAIN_FALLBACK_REFRESH_MS, canRefreshChainFallback } from './chainFallback';
import { loadChainOpenOrders } from './chainOrders';

const isHidden = () => typeof document !== 'undefined' && Boolean(document.hidden);

export function useChainOpenOrders({
  enabled = false,
  viewActive = false,
  address = null,
  chainId = null,
  escrowAddress = null,
  readCounter = null,
  readOrder = null,
  supportedTokens = {},
  tokenDecimalsMap = {},
  onRetryBackend = null,
  refreshMs = CHAIN_FALLBACK_REFRESH_MS,
} = {}) {
  const [orders, setOrders] = React.useState([]);
  const [loading, setLoading] = React.useState(false);
  const [loadedAt, setLoadedAt] = React.useState(0);
  const [failedCount, setFailedCount] = React.useState(0);
  const [error, setError] = React.useState(false);
  const lastAtRef = React.useRef(0);
  const seqRef = React.useRef(0);
  const inFlightRef = React.useRef(false);
  const incompleteRef = React.useRef(true);
  const depsRef = React.useRef({});
  depsRef.current = { readCounter, readOrder, supportedTokens, tokenDecimalsMap, onRetryBackend };

  const scopeKey = `${chainId ?? ''}:${String(escrowAddress || '').toLowerCase()}:${String(address || '').toLowerCase()}`;
  React.useEffect(() => {
    seqRef.current += 1;
    lastAtRef.current = 0;
    inFlightRef.current = false;
    incompleteRef.current = true;
    setOrders([]);
    setLoadedAt(0);
    setFailedCount(0);
    setError(false);
    setLoading(false);
  }, [scopeKey]);

  const load = React.useCallback(async () => {
    if (inFlightRef.current) return;
    if (!canRefreshChainFallback({ lastAt: lastAtRef.current, now: Date.now(), hidden: isHidden(), minIntervalMs: refreshMs })) return;
    const seq = seqRef.current;
    inFlightRef.current = true;
    lastAtRef.current = Date.now();
    setLoading(true);
    try {
      const { readCounter: rc, readOrder: ro, supportedTokens: tokens, tokenDecimalsMap: decimals } = depsRef.current;
      const result = await loadChainOpenOrders({ viewer: address, readCounter: rc, readOrder: ro, supportedTokens: tokens, tokenDecimalsMap: decimals });
      if (seq !== seqRef.current) return;
      // [TR] Okunamayan id'ler için önceki başarılı satır korunur. [EN] Keep previous rows for unreadable ids.
      const failed = new Set(result.failedIds);
      setOrders((prev) => (failed.size
        ? [...result.orders, ...prev.filter((o) => failed.has(o.onchainId))].sort((a, b) => Number(b.onchainId) - Number(a.onchainId))
        : result.orders));
      incompleteRef.current = failed.size > 0;
      setFailedCount(failed.size);
      setError(false);
      setLoadedAt(Date.now());
    } catch {
      if (seq !== seqRef.current) return;
      incompleteRef.current = true;
      setError(true);
    } finally {
      if (seq === seqRef.current) {
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [address, refreshMs]);

  React.useEffect(() => {
    if (!enabled || !viewActive) return undefined;
    load();
    const timer = setInterval(() => {
      if (isHidden()) return;
      const retry = depsRef.current.onRetryBackend;
      if (typeof retry === 'function') retry();
      if (incompleteRef.current) load();
    }, refreshMs);
    return () => clearInterval(timer);
  }, [enabled, viewActive, load, refreshMs, scopeKey]);

  return { active: Boolean(enabled), orders, setOrders, loading, loadedAt, failedCount, error };
}

export default useChainOpenOrders;
