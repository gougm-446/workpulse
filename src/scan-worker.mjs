import { parentPort, workerData } from 'node:worker_threads';
import { discover, scanWorkspace } from './scanner.mjs';

try {
  const { op, config } = workerData;
  const result = op === 'discover' ? discover(config) : scanWorkspace(config);
  parentPort.postMessage({ ok: true, result });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error?.message || String(error) });
}
