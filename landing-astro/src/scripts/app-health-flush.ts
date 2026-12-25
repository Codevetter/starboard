type AppHealthTracker = {
  flush?: () => Promise<void>;
};

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const action = event.target.closest('[data-log]');
  if (!action) return;

  const appHealth = (window as Window & { appHealth?: AppHealthTracker }).appHealth;
  if (!appHealth?.flush) return;

  // app-health-log.js already tracks the click in the capture phase.
  queueMicrotask(() => {
    void appHealth.flush?.().catch(() => {});
  });
});
