#!/usr/bin/env node
'use strict';

// Minimal Chrome DevTools Protocol evaluator used for Windows smoke tests.
// Usage: node scripts/cdp-eval.js "expression" [urlSubstring] [port]
// Requires the app to be started with --remote-debugging-port=<port>.

async function main() {
  const expression = process.argv[2];
  const urlSubstring = process.argv[3] || '';
  const port = Number(process.argv[4] || 9229);
  if (!expression) {
    console.error('usage: node scripts/cdp-eval.js <expression> [urlSubstring] [port]');
    process.exit(2);
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = targets.find((t) => t.type === 'page' && t.url.includes(urlSubstring));
  if (!target) {
    console.error(`no page target matching ${JSON.stringify(urlSubstring)}`);
    for (const t of targets) console.error(`  ${t.type} ${t.url.slice(0, 120)}`);
    process.exit(3);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const result = await new Promise((resolve, reject) => {
    const id = 1;
    const timer = setTimeout(() => reject(new Error('CDP evaluation timed out')), 20000);
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
      if (msg.id !== id) return;
      clearTimeout(timer);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
    ws.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise: true, userGesture: false },
    }));
  });
  ws.close();
  if (result.exceptionDetails) {
    console.error(result.exceptionDetails.text || 'evaluation failed');
    if (result.exceptionDetails.exception) {
      console.error(result.exceptionDetails.exception.description || '');
    }
    process.exit(4);
  }
  const value = result.result && result.result.value;
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});