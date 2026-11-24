// Release versions, compared: '0.10.1' is newer than '0.9.3'. A leading v
// and any pre-release suffix are ignored.
export function newer(a, b) {
  const parts = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// Whether a version just found gets a Mac notification: newer than this
// ClearDay, not dismissed with Later, and not announced before.
export function shouldAnnounce({ latest, current, skipped, announced }) {
  return !!latest && newer(latest, current) && latest !== skipped && latest !== announced;
}

// Something asked for often (an update check when the board opens, or after
// a wake from sleep), let through at most once per gap ms. ready() says
// whether it may run now, and counts it if so; stamp() counts a run that
// happened anyway (the hourly check). now is for the tests.
export function throttle(gap, now = () => Date.now()) {
  let last = -Infinity;
  return {
    stamp() { last = now(); },
    ready() {
      if (now() - last < gap) return false;
      last = now();
      return true;
    },
  };
}
