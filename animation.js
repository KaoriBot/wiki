(function () {
  'use strict';

  if (window.__kaoriTocDestroy) {
    try { window.__kaoriTocDestroy(); } catch (e) {}
  }

  // ---------- Configuração ----------
  var BASE_X = 1.5;          // posição horizontal da linha
  var JOG = 14;              // deslocamento dos itens aninhados
  var OFFSET = 130;          // distância do topo para considerar o título "atual"
  var TRACK_WIDTH = 1.5;
  var ACTIVE_WIDTH = 3;
  var TRACK_COLOR = 'rgba(148,163,184,0.22)';
  var ACTIVE_COLOR = '#5DADE2';
  var ACTIVE_LIGHT = '#AED6F1';
  var DURATION = '0.45s';
  var EASING = 'cubic-bezier(.22,1,.36,1)';
  var MAX_RETRIES = 5;
  var SAFETY_INTERVAL = 3000; // verificação leve de segurança

  var NS = 'http://www.w3.org/2000/svg';

  // ---------- Estado ----------
  var svg = null, trackPath = null, activePath = null, gradient = null;
  var container = null, ro = null;
  var items = [], segs = [], total = 0, current = -1, geoSig = '';
  var raf = 0, timer = 0, interval = 0, retries = 0;
  var pendingForce = false, instantNext = false, destroyed = false;
  var listeners = [];
  var touched = []; // bordas nativas alteradas (para restaurar)

  // ---------- CSS ----------
  var oldStyle = document.getElementById('kaori-toc-style');
  if (oldStyle) oldStyle.remove();
  var style = document.createElement('style');
  style.id = 'kaori-toc-style';
  style.textContent =
    '.kaori-toc-svg{position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:1}' +
    '.kaori-toc-animate{transition:stroke-dasharray ' + DURATION + ' ' + EASING + ',' +
    'stroke-dashoffset ' + DURATION + ' ' + EASING + '}' +
    '.kaori-toc-link{transition:color .25s ease}' +
    '.kaori-toc-current{color:' + ACTIVE_COLOR + ' !important}' +
    '@media (prefers-reduced-motion: reduce){.kaori-toc-animate,.kaori-toc-link{transition:none !important}}';
  document.head.appendChild(style);

  // ---------- Utilidades ----------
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
    try { return decodeURIComponent(link.hash.slice(1)); }
    catch (e) { return link.hash.slice(1); }
  }

  // Busca o título sempre "ao vivo": referências guardadas ficam velhas em re-renders.
  function headingRect(item) {
    var el = document.getElementById(item.id);
    if (!el || !el.isConnected) return null;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return r;
  }

  // Uma única leitura de layout por vez (evita layout thrashing).
  function measure(links, parent) {
    var c = parent.getBoundingClientRect();
    if (c.width === 0 && c.height === 0) return null;
    var st = parent.scrollTop;
    var rows = [];
    var minLeft = Infinity;
    var sig = Math.round(c.width) + '|';

    for (var i = 0; i < links.length; i++) {
      var r = links[i].getBoundingClientRect();
      if (r.height <= 0) return null; // TOC oculto ou ainda sem layout
      rows.push({
        link: links[i],
        id: idFor(links[i]),
        top: r.top - c.top + st,
        bottom: r.bottom - c.top + st,
        left: r.left,
        x: 0
      });
      if (r.left < minLeft) minLeft = r.left;
      sig += Math.round(r.top - c.top + st) + '/' +
             Math.round(r.bottom - c.top + st) + '/' +
             Math.round(r.left - c.left) + ';';
    }
    rows.forEach(function (row) {
      row.x = BASE_X + (row.left - minLeft > 6 ? JOG : 0);
    });
    return { rows: rows, sig: sig };
  }

  function sameLinks(rows) {
    if (rows.length !== items.length) return false;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].link !== items[i].link || !rows[i].link.isConnected) return false;
      if (rows[i].id !== items[i].id) return false;
    }
    return true;
  }

  // ---------- Borda nativa ----------
  function restoreNativeLine() {
    touched.forEach(function (t) {
      try {
        if (t[1]) t[0].style.setProperty('border-left-color', t[1], t[2]);
        else t[0].style.removeProperty('border-left-color');
      } catch (e) {}
    });
    touched = [];
  }

  function hideNativeLine(links) {
    var toc = getToc();
    var seen = [];
    links.forEach(function (link) {
      var el = link;
      while (el) {
        if (seen.indexOf(el) === -1) {
          seen.push(el);
          if (parseFloat(getComputedStyle(el).borderLeftWidth) > 0) {
            if (!touched.some(function (t) { return t[0] === el; })) {
              touched.push([
                el,
                el.style.getPropertyValue('border-left-color'),
                el.style.getPropertyPriority('border-left-color')
              ]);
            }
            el.style.setProperty('border-left-color', 'transparent', 'important');
          }
        }
        if (el === toc) break;
        el = el.parentElement;
      }
    });
  }

  // ---------- SVG ----------
  function styleStroke(p, width) {
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke-width', String(width));
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
  }

  function createSvg(parent) {
    removeSvg();
    container = parent;
    if (getComputedStyle(parent).position === 'static') {
      parent.style.position = 'relative';
    }

    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'kaori-toc-svg');
    svg.setAttribute('aria-hidden', 'true');

    var defs = document.createElementNS(NS, 'defs');
    gradient = document.createElementNS(NS, 'linearGradient');
    gradient.setAttribute('id', 'kaori-toc-grad');
    gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
    gradient.setAttribute('x1', '0');
    gradient.setAttribute('x2', '0');
    [[0, ACTIVE_LIGHT], [1, ACTIVE_COLOR]].forEach(function (s) {
      var stop = document.createElementNS(NS, 'stop');
      stop.setAttribute('offset', String(s[0]));
      stop.setAttribute('stop-color', s[1]);
      gradient.appendChild(stop);
    });
    defs.appendChild(gradient);

    trackPath = document.createElementNS(NS, 'path');
    activePath = document.createElementNS(NS, 'path');
    styleStroke(trackPath, TRACK_WIDTH);
    styleStroke(activePath, ACTIVE_WIDTH);
    trackPath.setAttribute('stroke', TRACK_COLOR);
    activePath.setAttribute('stroke', 'url(#kaori-toc-grad)');
    activePath.setAttribute('class', 'kaori-toc-animate');

    svg.appendChild(defs);
    svg.appendChild(trackPath);
    svg.appendChild(activePath);
    parent.appendChild(svg);

    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () { schedule(false, 60); });
      ro.observe(parent);
    }
  }

  function removeSvg() {
    items.forEach(function (it) {
      if (it.link) it.link.classList.remove('kaori-toc-current');
    });
    if (ro) { ro.disconnect(); ro = null; }
    if (svg) svg.remove();
    restoreNativeLine();
    svg = trackPath = activePath = gradient = null;
    items = []; segs = []; total = 0; current = -1; geoSig = '';
  }

  function teardown() {
    removeSvg();
    container = null;
  }

  // Recalcula o caminho SEM destruir o SVG (evita piscar ao re-renderizar).
  function layout(m) {
    items = m.rows;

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
      return fail();
    }

    total = lens[lens.length - 1];
    if (!(total > 0) || lens.some(function (n) { return !isFinite(n); })) {
      return fail();
    }
    retries = 0;

    trackPath.setAttribute('d', d);
    activePath.setAttribute('d', d);
    gradient.setAttribute('y1', String(items[0].top));
    gradient.setAttribute('y2', String(items[items.length - 1].bottom));

    // Tamanho explícito para não gerar barras de rolagem fantasmas
    svg.setAttribute('width', String(BASE_X * 2 + JOG + ACTIVE_WIDTH));
    svg.setAttribute('height', String(items[items.length - 1].bottom + 4));

    segs = lens.map(function (end, i) {
      return { from: i === 0 ? 0 : lens[i - 1], to: end };
    });

    items.forEach(function (it) { it.link.classList.add('kaori-toc-link'); });
    hideNativeLine(items.map(function (it) { return it.link; }));

    geoSig = m.sig;
    current = -1;
    instantNext = true; // redesenha sem animar
    update();
  }

  function fail() {
    // Mantém o SVG atual; só tenta de novo em breve.
    geoSig = '';
    if (retries++ < MAX_RETRIES) schedule(true, 300);
  }

  function setActive(i, instant) {
    if (!segs[i] || !activePath) return;
    if (i === current && !instant) return;

    var prev = current;
    current = i;
    var seg = segs[i];

    if (instant) activePath.style.transition = 'none';
    activePath.style.strokeDasharray = (seg.to - seg.from) + ' ' + (total + 1);
    activePath.style.strokeDashoffset = String(-seg.from);
    if (instant) {
      activePath.getBoundingClientRect(); // força o reflow
      activePath.style.transition = '';
    }

    if (prev !== -1 && items[prev]) items[prev].link.classList.remove('kaori-toc-current');
    items[i].link.classList.add('kaori-toc-current');
  }

  function update() {
    raf = 0;
    if (destroyed || !items.length || !activePath) return;

    var idx = -1;
    for (var i = 0; i < items.length; i++) {
      var r = headingRect(items[i]);
      if (!r) continue;
      if (r.top - OFFSET <= 0) idx = i;
      else break; // títulos vêm em ordem: o resto está abaixo
    }
    if (idx === -1) idx = 0;

    // Fim da página: ativa o último título visível
    var doc = document.documentElement;
    if (doc.scrollHeight - window.innerHeight > 40 && window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
      var last = headingRect(items[items.length - 1]);
      if (last && last.top < window.innerHeight) idx = items.length - 1;
    }

    var instant = instantNext;
    instantNext = false;
    setActive(idx, instant);
  }

  function requestUpdate() {
    if (!raf && !destroyed) raf = requestAnimationFrame(update);
  }

  function ensure(force) {
    if (destroyed) return;
    try {
      var links = getLinks();
      if (!links.length) { if (svg || container) teardown(); return; }

      var parent = commonAncestor(links);
      if (!parent) return;

      var m = measure(links, parent);
      if (!m) return; // sem layout ainda; o observer/intervalo tenta de novo

      var fresh = !svg || !svg.isConnected || parent !== container;
      if (fresh) createSvg(parent);

      if (fresh || force || m.sig !== geoSig || !sameLinks(m.rows)) {
        layout(m);
      } else {
        requestUpdate();
      }
    } catch (e) {
      teardown();
      if (retries++ < MAX_RETRIES) schedule(true, 300);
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

  // ---------- Eventos ----------
  // capture: pega a rolagem de qualquer elemento, não só da janela
  on(window, 'scroll', requestUpdate, { passive: true, capture: true });
  on(window, 'resize', function () { schedule(true); });
  on(window, 'load', function () { schedule(true); });
  on(window, 'pageshow', function () { schedule(true); });
  on(window, 'popstate', function () { schedule(true); });
  on(window, 'hashchange', function () { requestUpdate(); schedule(false); });
  on(document, 'visibilitychange', function () {
    if (document.visibilityState === 'visible') schedule(false);
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { schedule(true); });
  }

  // Navegação entre páginas (o site troca o conteúdo sem recarregar).
  // Ignora as mutações causadas pelo próprio SVG.
  var mo = new MutationObserver(function (records) {
    var relevant = records.some(function (rec) {
      var nodes = Array.prototype.slice.call(rec.addedNodes)
        .concat(Array.prototype.slice.call(rec.removedNodes));
      return nodes.some(function (n) { return n !== svg; });
    });
    if (relevant) schedule(false, 150);
  });
  mo.observe(document.body, { childList: true, subtree: true });

  interval = setInterval(function () {
    if (document.visibilityState === 'visible') ensure(false);
  }, SAFETY_INTERVAL);

  window.__kaoriTocDestroy = function () {
    destroyed = true;
    clearTimeout(timer);
    clearInterval(interval);
    if (raf) cancelAnimationFrame(raf);
    mo.disconnect();
    listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
    listeners = [];
    teardown();
    style.remove();
    delete window.__kaoriTocDestroy;
  };

  schedule(true, 0);
})();