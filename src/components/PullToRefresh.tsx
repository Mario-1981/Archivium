import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, RefreshCw } from 'lucide-react';

export const PULL_REFRESH_EVENT = 'archivium:pull-refresh';

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  disabled?: boolean;
  respectTopSafeArea?: boolean;
  className?: string;
  children: React.ReactNode;
}

const ACTIVATION_DEADZONE_PX = 8;
const TRIGGER_THRESHOLD_PX = 62;
const HOLD_HEIGHT_PX = 54;
const MAX_PULL_PX = 108;
const MIN_REFRESH_VISUAL_MS = 450;
const MAX_REFRESH_TIMEOUT_MS = 12000;

function getWindowScrollTop(): number {
  if (typeof window === 'undefined') return 0;
  return Math.max(
    window.scrollY || 0,
    document.documentElement?.scrollTop || 0,
    document.body?.scrollTop || 0
  );
}

function isTargetBlocked(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[role="dialog"], [aria-modal="true"], [data-no-pull-refresh], select, textarea, canvas, input[type="range"]'
    )
  ) {
    return true;
  }
  return false;
}

function hasScrolledAncestor(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  if (!(target instanceof Element)) return false;
  let el: Element | null = target;
  while (el && el !== boundary && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      el.scrollHeight > el.clientHeight + 1 &&
      el.scrollTop > 1
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function PullToRefresh({
  onRefresh,
  disabled = false,
  respectTopSafeArea = false,
  className = '',
  children,
}: PullToRefreshProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [dragging, setDragging] = useState(false);

  const stateRef = useRef<{
    tracking: boolean;
    pulling: boolean;
    lockedOut: boolean;
    startX: number;
    startY: number;
    pullDistance: number;
    refreshing: boolean;
    thresholdCrossed: boolean;
  }>({
    tracking: false,
    pulling: false,
    lockedOut: false,
    startX: 0,
    startY: 0,
    pullDistance: 0,
    refreshing: false,
    thresholdCrossed: false,
  });

  const triggerRefresh = useCallback(async () => {
    if (stateRef.current.refreshing) return;
    stateRef.current.refreshing = true;
    stateRef.current.pullDistance = HOLD_HEIGHT_PX;
    setRefreshing(true);
    setDragging(false);
    setPullDistance(HOLD_HEIGHT_PX);

    const startedAt = Date.now();
    try {
      window.dispatchEvent(new CustomEvent(PULL_REFRESH_EVENT));
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistration()
          .then((reg) => reg?.update())
          .catch(() => {
            // ignore SW update check errors offline
          });
      }
      await Promise.race([
        Promise.resolve(onRefreshRef.current()),
        new Promise<void>((resolve) => window.setTimeout(resolve, MAX_REFRESH_TIMEOUT_MS)),
      ]);
    } catch {
      // Errors are handled by callers / existing error banners
    } finally {
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_REFRESH_VISUAL_MS) {
        await new Promise<void>((resolve) =>
          window.setTimeout(resolve, MIN_REFRESH_VISUAL_MS - elapsed)
        );
      }
      stateRef.current.refreshing = false;
      stateRef.current.pullDistance = 0;
      setRefreshing(false);
      setPullDistance(0);
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || disabled) {
      stateRef.current.tracking = false;
      stateRef.current.pulling = false;
      stateRef.current.lockedOut = false;
      if (!stateRef.current.refreshing) {
        stateRef.current.pullDistance = 0;
        setPullDistance(0);
        setDragging(false);
      }
      return;
    }

    const handleTouchStart = (e: TouchEvent) => {
      if (stateRef.current.refreshing) return;
      if (e.touches.length !== 1) {
        stateRef.current.tracking = false;
        stateRef.current.pulling = false;
        return;
      }
      if (getWindowScrollTop() > 1) return;
      if (isTargetBlocked(e.target)) return;
      if (hasScrolledAncestor(e.target, el)) return;

      const touch = e.touches[0];
      stateRef.current.tracking = true;
      stateRef.current.pulling = false;
      stateRef.current.lockedOut = false;
      stateRef.current.thresholdCrossed = false;
      stateRef.current.startX = touch.clientX;
      stateRef.current.startY = touch.clientY;
    };

    const handleTouchMove = (e: TouchEvent) => {
      const st = stateRef.current;
      if (!st.tracking || st.lockedOut || st.refreshing) return;

      if (e.touches.length !== 1) {
        st.tracking = false;
        st.pulling = false;
        st.pullDistance = 0;
        setDragging(false);
        setPullDistance(0);
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - st.startX;
      const dy = touch.clientY - st.startY;

      if (!st.pulling) {
        // If user scrolls up or page is no longer at top, abort gesture
        if (dy < -4 || getWindowScrollTop() > 1) {
          st.lockedOut = true;
          st.tracking = false;
          return;
        }
        // Wait until deadzone is passed before deciding axis
        if (Math.abs(dx) < ACTIVATION_DEADZONE_PX && Math.abs(dy) < ACTIVATION_DEADZONE_PX) {
          return;
        }
        // Horizontal swipe (e.g. wide table / carousel) — never hijack
        if (Math.abs(dx) > Math.abs(dy) * 0.9) {
          st.lockedOut = true;
          st.tracking = false;
          return;
        }
        if (dy < ACTIVATION_DEADZONE_PX) {
          return;
        }
        st.pulling = true;
        setDragging(true);
      }

      if (dy <= 0) {
        st.pullDistance = 0;
        setPullDistance(0);
        return;
      }

      // Prevent iOS Safari elastic bounce from fighting the pull indicator
      if (e.cancelable) {
        e.preventDefault();
      }

      const effectiveDy = Math.max(0, dy - ACTIVATION_DEADZONE_PX);
      const damped = Math.round(MAX_PULL_PX * (1 - Math.exp(-effectiveDy / 145)));
      st.pullDistance = damped;
      setPullDistance(damped);

      const nowCrossed = damped >= TRIGGER_THRESHOLD_PX;
      if (nowCrossed && !st.thresholdCrossed) {
        st.thresholdCrossed = true;
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(12);
          }
        } catch {
          // ignore vibrate errors
        }
      } else if (!nowCrossed && st.thresholdCrossed) {
        st.thresholdCrossed = false;
      }
    };

    const handleTouchEndOrCancel = () => {
      const st = stateRef.current;
      if (!st.tracking && !st.pulling) return;

      const shouldRefresh = st.pulling && st.pullDistance >= TRIGGER_THRESHOLD_PX;
      st.tracking = false;
      st.pulling = false;
      st.lockedOut = false;
      st.thresholdCrossed = false;
      setDragging(false);

      if (shouldRefresh) {
        void triggerRefresh();
      } else if (!st.refreshing) {
        st.pullDistance = 0;
        setPullDistance(0);
      }
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEndOrCancel, { passive: true });
    el.addEventListener('touchcancel', handleTouchEndOrCancel, { passive: true });

    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEndOrCancel);
      el.removeEventListener('touchcancel', handleTouchEndOrCancel);
    };
  }, [disabled, triggerRefresh]);

  const activeOffset = refreshing ? HOLD_HEIGHT_PX : pullDistance;
  const isVisible = activeOffset > 2 || refreshing;
  const isReady = !refreshing && pullDistance >= TRIGGER_THRESHOLD_PX;
  const progress = Math.min(1, pullDistance / TRIGGER_THRESHOLD_PX);

  return (
    <div ref={containerRef} className={`relative flex-1 flex flex-col min-w-0 ${className}`}>
      {/* Native-feeling Pull-to-Refresh indicator positioned at the top edge */}
      <div
        aria-live="polite"
        aria-hidden={!isVisible}
        className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-center overflow-hidden ${
          respectTopSafeArea ? 'pt-safe' : ''
        }`}
        style={{
          height: respectTopSafeArea && activeOffset > 0
            ? `calc(${activeOffset}px + env(safe-area-inset-top, 0px))`
            : `${activeOffset}px`,
          transition: dragging ? 'none' : 'height 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <div
          className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium border shadow-xs backdrop-blur-sm ${
            refreshing || isReady
              ? 'bg-teal-50/95 dark:bg-teal-950/90 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200'
              : 'bg-white/95 dark:bg-slate-900/95 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
          }`}
          style={{
            opacity: refreshing ? 1 : Math.min(1, progress * 1.15),
            transform: `scale(${refreshing ? 1 : 0.88 + progress * 0.12})`,
            transition: dragging
              ? 'none'
              : 'opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {refreshing ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-teal-700 dark:text-teal-300 shrink-0" />
          ) : (
            <ArrowDown
              className="w-3.5 h-3.5 shrink-0"
              style={{
                transform: `rotate(${isReady ? 180 : Math.round(progress * 180)}deg)`,
                transition: dragging ? 'transform 120ms ease-out' : 'transform 200ms ease',
              }}
            />
          )}
          <span className="whitespace-nowrap">
            {refreshing
              ? 'Wird aktualisiert…'
              : isReady
                ? 'Loslassen zum Aktualisieren'
                : 'Zum Aktualisieren ziehen'}
          </span>
        </div>
      </div>

      {/* Content wrapper shifts smoothly downward only while pulling/refreshing */}
      <div
        className="flex-1 flex flex-col min-w-0"
        style={
          activeOffset > 0
            ? {
                transform: `translate3d(0, ${activeOffset}px, 0)`,
                transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: 'transform',
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
}
