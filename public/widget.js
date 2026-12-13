(function () {
  var script = document.currentScript;
  if (!script) return;
  var slug = script.getAttribute('data-business') || '';
  var origin = new URL(script.src, location.href).origin;
  var host = document.createElement('div');
  script.parentNode.insertBefore(host, script.nextSibling);
  var shadow = host.attachShadow({ mode: 'open' });
  function post(path, body) {
    fetch(origin + path, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).catch(function () {});
  }
  post('/api/public/tenants/' + encodeURIComponent(slug) + '/widget-ping', { t: Date.now() });
  fetch(origin + '/api/public/tenants/' + encodeURIComponent(slug) + '/widget-config', { mode: 'cors' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (cfg) { if (cfg) draw(cfg); })
    .catch(function () {});

  function draw(cfg) {
    var page = origin + '/b/' + encodeURIComponent(cfg.slug || slug);
    var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    var nested = window.self !== window.top;
    var closed = cfg.withinHours === false;
    var label = cfg.spanishEnabled ? (cfg.spanishLabel || 'Iniciar cotización en video') : (cfg.label || 'Start Live Video Quote');
    if (closed) label = 'Closed — call ' + (cfg.phone || 'us');
    var side = cfg.position === 'left' ? 'left:16px' : 'right:16px';
    var style = document.createElement('style');
    style.textContent = ':host{all:initial}button{font:800 13px/1.2 Outfit,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#161616;background:linear-gradient(180deg,#f3f3f1,#9d9d99);border:1px solid rgba(255,255,255,.62);border-radius:999px;padding:14px 18px;box-shadow:inset 0 1px 0 rgba(255,255,255,.8),0 12px 40px rgba(0,0,0,.35);cursor:pointer}button i{display:inline-block;width:8px;height:8px;border-radius:99px;background:#2a2a28;margin-right:8px}.drawer{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.72)}.drawer iframe{position:absolute;inset:12px;width:calc(100% - 24px);height:calc(100% - 24px);border:0;border-radius:16px;background:#000}.x{position:absolute;top:20px;right:20px;z-index:2;background:#111;color:#fff;border-radius:999px;padding:8px 12px}';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('part', 'launcher');
    btn.style.cssText = 'position:fixed;bottom:16px;z-index:2147483647;' + side;
    btn.innerHTML = '<i></i>' + label;
    btn.addEventListener('click', function () {
      post('/api/public/tenants/' + encodeURIComponent(slug) + '/widget-event', { type: 'open' });
      if (closed) {
        if (cfg.phone) location.href = 'tel:' + cfg.phone.replace(/[^\d+]/g, '');
        else window.open(page, '_blank', 'noopener');
        return;
      }
      if (mobile || nested) {
        post('/api/public/tenants/' + encodeURIComponent(slug) + '/widget-event', { type: 'start' });
        window.open(page, '_blank', 'noopener');
        return;
      }
      if (shadow.querySelector('.drawer')) return;
      var drawer = document.createElement('div');
      drawer.className = 'drawer';
      drawer.innerHTML = '<button class="x" type="button">Close</button><iframe title="Live video quote" allow="camera; microphone; autoplay; display-capture; fullscreen" allowfullscreen src="' + page + '"></iframe>';
      drawer.querySelector('.x').addEventListener('click', function () { drawer.remove(); });
      shadow.appendChild(drawer);
      post('/api/public/tenants/' + encodeURIComponent(slug) + '/widget-event', { type: 'start' });
    });
    shadow.appendChild(style);
    shadow.appendChild(btn);
  }
})();
