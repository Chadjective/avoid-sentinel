// AVOID.NET family theme switch: saved choice, else the OS preference, else dark.
// Load in <head> without defer so the theme is set before first paint.
// Any element with [data-theme-toggle] becomes a light/dark switch.
(function () {
  var KEY = "avoid-theme";
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function apply(t) { document.documentElement.setAttribute("data-theme", t); }
  var t = saved();
  if (t !== "light" && t !== "dark") t = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  apply(t);
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-theme-toggle]");
    if (!b) return;
    var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    apply(next);
    try { localStorage.setItem(KEY, next); } catch (err) { /* storage blocked */ }
  });
})();
