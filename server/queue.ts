import { logError } from './log';
import { deliverWebhookJob } from './hooks';
import { dueQuoteJobs, markQuoteJob } from './store';

let timer: ReturnType<typeof setInterval> | null = null;

export function startQuoteWorker(): () => void {
  if (timer) return () => stopQuoteWorker();
  timer = setInterval(() => {
    void processQuoteQueue().catch((error) => {
      logError(error instanceof Error ? error.message : 'quote queue failed');
    });
  }, 15_000);
  timer.unref();
  return () => stopQuoteWorker();
}

export function stopQuoteWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function processQuoteQueue(now = Date.now()): Promise<number> {
  const due = await dueQuoteJobs(now);
  if (!due.length) return 0;
  const { retryOpenAiQuote } = await import('./jobs');
  let done = 0;
  for (const job of due) {
    let ok = false;
    let error = '';
    try {
      if (job.kind === 'webhook') ok = await deliverWebhookJob(job.tenantId, job.payload);
      else ok = await retryOpenAiQuote(job.briefId, job.tenantId);
    } catch (err) {
      error = err instanceof Error ? err.message : 'retry failed';
    }
    const attempts = job.attempts + 1;
    if (ok) await markQuoteJob(job.id, 'done', attempts, '', now, job.tenantId);
    else if (attempts >= 4) await markQuoteJob(job.id, 'failed', attempts, error || 'retry failed', now, job.tenantId);
    else await markQuoteJob(job.id, 'pending', attempts, error || 'retry', now + Math.min(300_000, 10_000 * 2 ** attempts), job.tenantId);
    done += 1;
  }
  return done;
}
