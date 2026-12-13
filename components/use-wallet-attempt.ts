'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Progress = (message: string, finalizing?: boolean) => void;
type Operation = (progress: Progress, signal: AbortSignal) => Promise<void>;

export class WalletNotice extends Error {}

function noticeFor(error: unknown) {
  if (error instanceof WalletNotice) return error.message;
  if ((error as {code?: number})?.code === 4001 || (error instanceof Error && /reject|cancel|declin/i.test(error.message))) {
    return 'Wallet request cancelled. Choose a wallet to try again.';
  }
  return 'Could not complete the wallet request. Check the selected account and try again.';
}

// Closing a prompt invalidates all outstanding work, including extension callbacks
// that can't be aborted. Once verification is sent, wait for its bounded response.
export function useWalletAttempt() {
  const current = useRef<AbortController | null>(null);
  const finishing = useRef(false);
  const [status, setStatus] = useState({ progress: '', error: '', locked: false });
  useEffect(() => () => { current.current?.abort(); }, []);
  const cancel = useCallback(() => {
    if (finishing.current) return false;
    current.current?.abort();
    current.current = null;
    setStatus({ progress: '', error: '', locked: false });
    return true;
  }, []);
  const run = useCallback(async (message: string, operation: Operation) => {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    const report: Progress = (progress, locked = false) => {
      signal.throwIfAborted();
      finishing.current = locked;
      setStatus({ progress, error: '', locked });
    };
    report(message);
    let error = '';
    try { await operation(report, signal); }
    catch (cause) { if (!signal.aborted) error = noticeFor(cause); }
    finally {
      if (current.current === controller) {
        current.current = null;
        finishing.current = false;
        setStatus({ progress: '', error, locked: false });
      }
    }
  }, []);
  return { ...status, run, cancel };
}
