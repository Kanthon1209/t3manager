// Keep the public URL in sync without exporting queries, fragments or state.
(() => {
  const sync = () => parent.postMessage(
    {type: "tm-navigation", path: location.pathname}, "PUBLIC_ORIGIN");
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      sync();
      return result;
    };
  }
  addEventListener("popstate", sync);
  addEventListener("pageshow", sync);
  sync();
})();
