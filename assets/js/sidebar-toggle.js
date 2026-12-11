(function () {
  "use strict";

  var root = document.documentElement;
  var storageKey = "technical-babbling-sidebar-collapsed";
  var collapsed = false;

  try {
    collapsed = window.localStorage.getItem(storageKey) === "true";
  } catch (error) {
    console.warn("Sidebar preference could not be read.", error);
  }

  root.classList.toggle("sidebar-collapsed", collapsed);

  document.addEventListener("DOMContentLoaded", function () {
    var sidebar = document.querySelector(".side-bar");
    if (!sidebar) {
      root.classList.remove("sidebar-collapsed");
      return;
    }

    var breakpoint = getComputedStyle(root).getPropertyValue("--sidebar-breakpoint").trim();
    var desktop = window.matchMedia("(min-width: " + breakpoint + ")");
    var button = document.createElement("button");
    button.type = "button";
    button.className = "sidebar-toggle";
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg>';
    sidebar.id = sidebar.id || "sidebar-panel";
    button.setAttribute("aria-controls", sidebar.id);
    document.body.appendChild(button);

    function updateButton() {
      var label = collapsed ? "Show sidebar" : "Hide sidebar";
      button.setAttribute("aria-label", label);
      button.setAttribute("title", label);
      button.setAttribute("aria-expanded", String(!desktop.matches || !collapsed));

      if (desktop.matches && collapsed && sidebar.contains(document.activeElement)) {
        button.focus();
      }
    }

    button.addEventListener("click", function () {
      collapsed = !collapsed;
      root.classList.toggle("sidebar-collapsed", collapsed);
      updateButton();

      try {
        window.localStorage.setItem(storageKey, String(collapsed));
      } catch (error) {
        console.warn("Sidebar preference could not be saved.", error);
      }
    });

    desktop.addEventListener("change", updateButton);
    updateButton();
  });
})();
