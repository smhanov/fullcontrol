const $ = (id) => document.getElementById(id);

function render(cfg) {
  const ok = !!cfg.connected;
  $("dot").classList.toggle("ok", ok);
  $("status").textContent = ok ? "Connected to relay" : "Disconnected";
  $("http").textContent = cfg.httpPort ? `http://0.0.0.0:${cfg.httpPort}` : "waiting…";
  $("err").textContent = cfg.lastError && !ok ? cfg.lastError : "";
}

// Fill the fields once. render() runs on every reconnect attempt and would
// wipe what the user is typing.
chrome.storage.local.get(null, (cfg) => {
  $("relay").value = cfg.relayUrl || "ws://127.0.0.1:18765/extension";
  $("token").value = cfg.token || "";
  render(cfg);
});
chrome.storage.onChanged.addListener(() => chrome.storage.local.get(null, render));

$("save").onclick = () => {
  chrome.storage.local.set({ relayUrl: $("relay").value.trim(), token: $("token").value.trim() });
};

$("copy").onclick = async () => {
  const { token } = await chrome.storage.local.get("token");
  if (token) await navigator.clipboard.writeText(token);
};
