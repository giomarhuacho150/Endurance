// Install the listener first so there is no gap between the initial IPC
// request and subsequent updates. Late replies cannot replace newer events.
export function listenWithSnapshot<T>(
  listen: (receive: (value: T) => void) => Promise<() => void>,
  read: () => Promise<T>,
  apply: (value: T, isEvent: boolean) => void,
) {
  let stopped = false;
  let received = false;
  let unsubscribe: (() => void) | undefined;
  void listen((value) => {
    if (stopped) return;
    received = true;
    apply(value, true);
  }).then(async (stop) => {
    if (stopped) return stop();
    unsubscribe = stop;
    if (received) return;
    const value = await read();
    if (!stopped && !received) apply(value, false);
  }).catch(() => {
    // Capture is optional and may be unavailable outside the desktop runtime.
  });
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}
