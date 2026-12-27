addEventListener("message", function start(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener("message", start);
  const port = event.ports[0];
  for (const name of [
    "RTCPeerConnection",
    "webkitRTCPeerConnection",
    "RTCDataChannel",
    "WebSocket",
    "WebTransport",
    "EventSource",
  ])
    delete globalThis[name];
  try {
    for (const script of event.data.scripts) new Function(script)();
    globalThis.__l8start(port, event.data.init);
  } catch (error) {
    port.postMessage({ type: "error", message: String(error), fatal: true });
  }
});
