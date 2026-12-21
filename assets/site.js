/* Teleion Labs shared showcase behaviors (no dependencies, no network, no storage). */
(function () {
  "use strict";
  var TL = (window.TL = window.TL || {});

  // Mark the current section in the primary nav.
  function markCurrentNav() {
    var path = location.pathname.replace(/index\.html$/, "");
    var best = null, bestLen = 0;
    document.querySelectorAll(".site-nav a[href^='/']").forEach(function (a) {
      var href = a.getAttribute("href");
      if (href !== "/" && path.indexOf(href) === 0 && href.length > bestLen) { best = a; bestLen = href.length; }
    });
    if (best) best.setAttribute("aria-current", "page");
  }

  // Toast announcements (also read by screen readers through aria-live).
  var toastTimer = null;
  TL.toast = function (message) {
    var region = document.getElementById("toast-region");
    if (!region) {
      region = document.createElement("div");
      region.id = "toast-region";
      region.className = "toast-region";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      document.body.appendChild(region);
    }
    region.innerHTML = "";
    var el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    region.appendChild(el);
    requestAnimationFrame(function () { el.classList.add("is-visible"); });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("is-visible"); }, 2400);
  };

  // Copy-to-clipboard for any [data-copy-target="#id"] button.
  TL.copyText = function (text, label) {
    var done = function () { TL.toast((label || "Text") + " copied to clipboard"); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { TL.toast("Copy failed. Select the text and press Ctrl+C."); });
    } else {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) { TL.toast("Copy failed. Select the text and press Ctrl+C."); }
      document.body.removeChild(ta);
    }
  };
  document.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-copy-target]");
    if (!btn) return;
    var src = document.querySelector(btn.getAttribute("data-copy-target"));
    if (src) TL.copyText(src.value !== undefined && src.tagName !== "PRE" ? src.value : src.textContent, btn.getAttribute("data-copy-label"));
  });

  // Download helper.
  TL.download = function (filename, text, mime) {
    var blob = new Blob([text], { type: mime || "text/plain" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    TL.toast("Downloaded " + filename);
  };

  // URL query-state helpers (shareable filter and preset state).
  TL.state = {
    get: function (key) { return new URLSearchParams(location.search).get(key) || ""; },
    set: function (obj) {
      var p = new URLSearchParams(location.search);
      Object.keys(obj).forEach(function (k) { if (obj[k]) p.set(k, obj[k]); else p.delete(k); });
      var qs = p.toString();
      history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
    }
  };

  // Debounce helper for per-keystroke analysis.
  TL.debounce = function (fn, ms) {
    var t = null;
    return function () { var args = arguments, ctx = this; clearTimeout(t); t = setTimeout(function () { fn.apply(ctx, args); }, ms); };
  };

  TL.prefersReducedMotion = function () {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  };

  TL.hasWebGL2 = function () {
    try { var c = document.createElement("canvas"); return !!c.getContext("webgl2"); } catch (e) { return false; }
  };

  // "/" focuses the page search box (skipped while typing in a field).
  document.addEventListener("keydown", function (e) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    var tag = (document.activeElement && document.activeElement.tagName) || "";
    if (/INPUT|TEXTAREA|SELECT/.test(tag) || (document.activeElement && document.activeElement.isContentEditable)) return;
    var s = document.querySelector("[data-search]");
    if (s) { e.preventDefault(); s.focus(); s.select(); }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", markCurrentNav);
  else markCurrentNav();
})();
