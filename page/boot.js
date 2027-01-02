// 带路页：沙箱 iframe（CSP connect-src 'none'）不能 fetch，故导航到本地服务 page/ui.html，
// 之后页面直接同源 fetch 本地 API，不再走 options.set，宿主和核心都不再重启。
(async () => {
  const DEFAULT_PORT = 3488;
  let port = DEFAULT_PORT;
  let service = "";

  try { await window.magpie?.ready; } catch {}
  try {
    const o = await window.magpie?.options?.get?.();
    if (o && Number.isFinite(Number(o.port)) && Number(o.port) > 0) port = Number(o.port);
  } catch {}
  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && /^https?:\/\//.test(s)) service = s;
  } catch {}

  function armTimeout(p) {
    setTimeout(function () {
      var said = document.getElementById("said");
      if (!said) return;
      said.textContent = "本地代理服务没有在运行（127.0.0.1:" + p + "）";
    }, 5000);
  }

  // magpie web 会给出 service（它在自己地址上的转发），远程也能用。
  if (service) { armTimeout(port); location.replace(service); return; }

  let target = "http://127.0.0.1:" + port + "/";
  // 本机服务只听 127.0.0.1；若页面本身来自非回环地址（远程浏览器），说明没法直连。
  const h = String(location.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback = h === "" || h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h);
  if (!isLoopback) {
    const said = document.getElementById("said");
    if (said) said.textContent = "本地代理服务只在运行 Magpie 的这台电脑上监听（127.0.0.1:" + port + "）。请把 magpie 的地址转发到本机后再打开：" + target;
    return;
  }
  armTimeout(port);

  // 先用 <script> 探测 ping.js 避免直接跳到「拒绝连接」错误页；被 CSP 拦截时直接跳。
  var probeBlocked = false;
  try {
    document.addEventListener("securitypolicyviolation", function (e) {
      var dir = String(e.violatedDirective || e.effectiveDirective || "");
      if (dir.indexOf("script-src") === 0 || String(e.blockedURI || "").indexOf("127.0.0.1:" + port) >= 0) probeBlocked = true;
    });
  } catch (e) {}

  function probeService() {
    return new Promise(function (resolve) {
      var s = document.createElement("script");
      var done = false;
      function finish(ok) {
        if (done) return; done = true;
        try { s.remove(); } catch (e) {}
        resolve(ok);
      }
      s.onload = function () { finish(true); };
      s.onerror = function () { finish(false); };
      setTimeout(function () { finish(false); }, 600);
      s.src = target + "ping.js?" + Date.now();
      try { (document.head || document.documentElement).appendChild(s); } catch (e) { finish(false); }
    });
  }

  var deadline = Date.now() + 8000;
  while (!probeBlocked && Date.now() < deadline) {
    var ok = await probeService();
    if (ok || probeBlocked) break;
    await new Promise(function (r) { setTimeout(r, 300); });
  }
  location.replace(target);
})();
