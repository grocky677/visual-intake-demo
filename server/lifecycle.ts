let inflight = 0;

export function trackRequest(): () => void {
  inflight += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    inflight = Math.max(0, inflight - 1);
  };
}

export function inflightRequests(): number {
  return inflight;
}

export async function waitForDrain(timeoutMs: number, current = inflightRequests): Promise<boolean> {
  const start = Date.now();
  while (current() > 0 && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return current() === 0;
}
