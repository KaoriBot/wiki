(function () {
  if (window.__kaoriTocDestroy) {
    try { window.__kaoriTocDestroy(); } catch (e) {}
  }

  var DEBUG = false;
  var BASE_X = 1.5;
  var JOG = 14;
  var OFFSET = 130;
  var TRACK_WIDTH = 1.5;
  var ACTIVE_WIDTH = 3;
  var TRACK_COLOR = 'rgba(148,163,184,0.22)';
  var ACTIVE_COLOR = '#5DADE2';
  var ACTIVE_LIGHT = '#AED6F1';
  var GLOW = false;
  var GLOW_COLOR = 'rgba(93,173,226,0.65)';
  var DURATION = '0.55s';
  var EASING = 'cubic-bezier(.22,1,.36,1)';

  var NS = 'http://www.w3.org/2000/svg';
  var svg = null, trackPath = null, activePath = null, container = null, ro = null;
  var items = [], segs = [], total = 0, current = -1, geoSig = '';
  var raf = 0, timer = 0, pendingForce = false, retries = 0, interval = 0;
  var listeners = [];

  function log() {
    if (DEBUG && window.console) {
      console.log.apply(console, ['[kaori-toc]'].concat(Array.prototype.slice.call(arguments)));
    }
  }

  var old = document.getElementById('kaori-toc-style');
  if (old) old.remove();
  var style = document.createElement('style');
  style.id = 'kaori-toc-style';
  style.textContent =
    '.kaori-toc-svg{position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:1}' +
    '.kaori-toc-animate{transition:stroke-dasharray ' + DURATION + ' ' + EASING + ',' +
    'stroke-dashoffset ' + DURATION + ' ' + EASING + '}' +
    '.kaori-toc-glow{filter:drop-shadow(0 0 4px ' + GLOW_COLOR + ')}' +
    '.kaori-toc-link{transition:color .3s ease}' +
    '.kaori-toc-current{color:' + ACTIVE_COLOR + ' !important}' +
    '@media (prefers-reduced-motion: reduce){.kaori-toc-animate,.kaori-toc-link{transition:none !important}}';
  document.head.appendChild(style);

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    listeners.push([target, type, fn, opts]);
  }

  function getToc() {
    return document.getElementById('table-of-contents');
  }

  function getLinks() {
    var toc = getToc();
    if (!toc) return [];
    return Array.prototype.slice.call(toc.querySelectorAll('a')).filter(function (a) {
      return a.hash && a.pathname === window.location.pathname;
    });
  }

  function commonAncestor(links) {
    var node = links[0].parentElement;
    while (node && !links.every(function (l) { return node.contains(l); })) {
      node = node.parentElement;
    }
    return node;
  }

  function idFor(link) {
    try {
      return decodeURIComponent(link.hash.slice(1));
    } catch (e) {
      return link.hash.slice(1);
    }
  }

  // Sempre busca o título "ao vivo": referências guardadas podem ficar velhas
  // quando a página é re-renderizada, e títulos soltos do DOM contam como "já passados".
  function headingOf(item) {
    var el = document.getElementById(item.id);
    if (!el || !el.isConnected) return null;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return r;
  }

  function geometry(links, parent) {
    var c = parent.getBoundingClientRect();
    return Math.round(c.width) + '|' + links.map(function (l) {
      var r = l.getBoundingClientRect();
      return Math.round(r.top - c.top + parent.scrollTop) + '/' +
        Math.round(r.bottom - c.top + parent.scrollTop) + '/' +
        Math.round(r.left - c.left);
    }).join(';');
  }

  function hideNativeLine(links) {
    var toc = getToc();
    links.forEach(function (link) {
      var el = link;
      while (el) {
        if (parseFloat(getComputedStyle(el).borderLeftWidth) > 0) {
          el.style.setProperty('border-left-color', 'transparent', 'important');
        }
        if (el === toc) break;
        el = el.parentElement;
      }
    });
  }

  function styleStroke(p, width) {
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke-width', String(width));
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
  }

  function cleanupSvg() {
    items.forEach(function (it) {
      if (it.link) it.link.classList.remove('kaori-toc-current');
    });
    if (svg) svg.remove();
    svg = trackPath = activePath = null;
    items = []; segs = []; total = 0; current = -1; geoSig = '';
  }

  function cleanup() {
    cleanupSvg();
    if (ro) { ro.disconnect(); ro = null; }
    container = null;
  }

  function build(links, parent) {
    cleanupSvg();

    var cRect = parent.getBoundingClientRect();
    if (cRect.width === 0 && cRect.height === 0) return;

    container = parent;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }

    var lefts = links.map(function (l) { return l.getBoundingClientRect().left; });
    var minLeft = Math.min.apply(null, lefts);

    items = links.map(function (l, i) {
      var r = l.getBoundingClientRect();
      var nested = lefts[i] - minLeft > 6;
      return {
        link: l,
        id: idFor(l),
        top: r.top - cRect.top + parent.scrollTop,
        bottom: r.bottom - cRect.top + parent.scrollTop,
        x: BASE_X + (nested ? JOG : 0)
      };
    });

    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'kaori-toc-svg');
    svg.setAttribute('aria-hidden', 'true');

    var defs = document.createElementNS(NS, 'defs');
    var grad = document.createElementNS(NS, 'linearGradient');
    grad.setAttribute('id', 'kaori-toc-grad');
    grad.setAttribute('gradientUnits', 'userSpaceOnUse');
    grad.setAttribute('x1', '0');
    grad.setAttribute('x2', '0');
    grad.setAttribute('y1', String(items[0].top));
    grad.setAttribute('y2', String(items[items.length - 1].bottom));
    [[0, ACTIVE_LIGHT], [1, ACTIVE_COLOR]].forEach(function (s) {
      var stop = document.createElementNS(NS, 'stop');
      stop.setAttribute('offset', String(s[0]));
      stop.setAttribute('stop-color', s[1]);
      grad.appendChild(stop);
    });
    defs.appendChild(grad);

    trackPath = document.createElementNS(NS, 'path');
    activePath = document.createElementNS(NS, 'path');
    styleStroke(trackPath, TRACK_WIDTH);
    styleStroke(activePath, ACTIVE_WIDTH);
    trackPath.setAttribute('stroke', TRACK_COLOR);
    activePath.setAttribute('stroke', 'url(#kaori-toc-grad)');

    svg.appendChild(defs);
    svg.appendChild(trackPath);
    svg.appendChild(activePath);
    parent.appendChild(svg);

    var d = '';
    var prefixes = [];
    var prevEnd = null;
    items.forEach(function (it, i) {
      var h = it.bottom - it.top;
      var r = Math.min(JOG, h / 2.5);
      var jogIn = i > 0 && items[i - 1].x !== it.x;
      var jogOut = i < items.length - 1 && items[i + 1].x !== it.x;
      var yStart = it.top + (jogIn ? r : 0);
      var yEnd = it.bottom - (jogOut ? r : 0);

      if (i === 0) {
        d += 'M' + it.x + ' ' + it.top;
      } else if (jogIn) {
        var k = (yStart - prevEnd.y) / 2;
        d += ' C' + prevEnd.x + ' ' + (prevEnd.y + k) + ' ' +
          it.x + ' ' + (yStart - k) + ' ' + it.x + ' ' + yStart;
      } else {
        d += ' L' + it.x + ' ' + it.top;
      }
      d += ' L' + it.x + ' ' + yEnd;
      prevEnd = { x: it.x, y: yEnd };
      prefixes.push(d);
    });

    var lens;
    try {
      lens = prefixes.map(function (p) {
        trackPath.setAttribute('d', p);
        return trackPath.getTotalLength();
      });
    } catch (e) {
      log('falha ao medir o caminho', e);
      cleanupSvg();
      if (retries++ < 5) schedule(true, 300);
      return;
    }
    trackPath.setAttribute('d', d);
    activePath.setAttribute('d', d);
    total = lens[lens.length - 1];

    if (!(total > 0) || lens.some(function (n) { return !isFinite(n); })) {
      log('medida inválida, tentando de novo');
      cleanupSvg();
      if (retries++ < 5) schedule(true, 300);
      return;
    }
    retries = 0;

    segs = lens.map(function (end, i) {
      return { from: i === 0 ? 0 : lens[i - 1], to: end };
    });

    hideNativeLine(links);
    geoSig = geometry(links, parent);

    if (typeof ResizeObserver !== 'undefined') {
      if (ro) ro.disconnect();
      ro = new ResizeObserver(function () { schedule(false); });
      ro.observe(parent);
    }

    current = -1;
    activePath.removeAttribute('class');
    update();
    // Liga a animação só depois do primeiro desenho
    setTimeout(function () {
      if (!activePath) return;
      activePath.setAttribute('class', 'kaori-toc-animate' + (GLOW ? ' kaori-toc-glow' : ''));
    }, 60);

    log('construído com', items.length, 'itens');
  }

  function setActive(i) {
    if (i === current || !segs[i]) return;
    current = i;
    var seg = segs[i];
    activePath.style.strokeDasharray = (seg.to - seg.from) + ' ' + (total + 1);
    activePath.style.strokeDashoffset = String(-seg.from);
    items.forEach(function (it, idx) {
      it.link.classList.add('kaori-toc-link');
      it.link.classList.toggle('kaori-toc-current', idx === i);
    });
    log('ativo:', i, items[i].id);
  }

  function update() {
    raf = 0;
    if (!items.length || !activePath) return;

    var idx = -1;
    for (var i = 0; i < items.length; i++) {
      var r = headingOf(items[i]);
      if (!r) continue;
      if (r.top - OFFSET <= 0) idx = i;
    }
    if (idx === -1) idx = 0;

    var doc = document.documentElement;
    var scrollable = doc.scrollHeight - window.innerHeight > 40;
    if (scrollable && window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
      var last = headingOf(items[items.length - 1]);
      if (last && last.top < window.innerHeight) idx = items.length - 1;
    }

    setActive(idx);
  }

  function requestUpdate() {
    if (!raf) raf = requestAnimationFrame(update);
  }

  function needsRebuild(links, parent) {
    if (!svg || !svg.isConnected || parent !== container) return true;
    if (links.length !== items.length) return true;
    for (var i = 0; i < links.length; i++) {
      if (links[i] !== items[i].link || !links[i].isConnected) return true;
      if (idFor(links[i]) !== items[i].id) return true;
    }
    return geometry(links, parent) !== geoSig;
  }

  function ensure(force) {
    try {
      var links = getLinks();
      if (!links.length) { if (svg || container) cleanup(); return; }
      var parent = commonAncestor(links);
      if (!parent) return;
      if (force || needsRebuild(links, parent)) {
        build(links, parent);
      } else {
        requestUpdate();
      }
    } catch (e) {
      log('erro, reiniciando', e);
      cleanup();
      if (retries++ < 5) schedule(true, 300);
    }
  }

  function schedule(force, delay) {
    if (force) pendingForce = true;
    clearTimeout(timer);
    timer = setTimeout(function () {
      var f = pendingForce;
      pendingForce = false;
      ensure(f);
    }, delay == null ? 120 : delay);
  }

  // capture: true pega a rolagem de qualquer elemento, não só da janela
  on(window, 'scroll', requestUpdate, { passive: true, capture: true });
  on(window, 'resize', function () { schedule(true); });
  on(window, 'load', function () { schedule(true); });
  on(window, 'hashchange', function () { requestUpdate(); schedule(false); });
  on(window, 'popstate', function () { schedule(true); });
  on(document, 'visibilitychange', function () {
    if (document.visibilityState === 'visible') schedule(false);
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { schedule(true); });
  }

  // Navegação entre páginas (o site troca o conteúdo sem recarregar)
  var mo = new MutationObserver(function () { schedule(false); });
  mo.observe(document.body, { childList: true, subtree: true });

  interval = setInterval(function () {
    if (document.visibilityState === 'visible') ensure(false);
  }, 1500);

  window.__kaoriTocDestroy = function () {
    clearTimeout(timer);
    clearInterval(interval);
    if (raf) cancelAnimationFrame(raf);
    mo.disconnect();
    listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
    listeners = [];
    cleanup();
    style.remove();
  };

  schedule(true, 0);
})();
