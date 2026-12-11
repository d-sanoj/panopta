// Panopta's Pinokio launcher (pinokio.computer): one-click install, start, update and repair.
// The menu follows MIT-licensed prior work (THIRD_PARTY_NOTICES.md); the scripts call scripts/pinokio.py.
module.exports = {
  version: "3.6",
  title: "Panopta",
  description: "A live 3D globe of aircraft, ships, satellites, weather, hazards, cameras and news. Works without keys.",
  menu: async (kernel, info) => {
    const installed = await kernel.exists(__dirname, ".installed");
    const busy = ["install.js", "update.js", "reset.js"].find((script) => info.running(script));
    if (busy) {
      const text = { "install.js": "Installing", "update.js": "Updating", "reset.js": "Repairing" }[busy];
      return [{ default: true, icon: "fa-solid fa-terminal", text, href: busy }];
    }
    if (!installed) return [{ default: true, icon: "fa-solid fa-download", text: "Install", href: "install.js" }];
    if (info.running("start.js")) {
      const local = info.local("start.js");
      if (local?.url) {
        return [
          // Opens in the system browser: the globe needs WebGL and a full window.
          { default: true, icon: "fa-solid fa-earth-americas", text: "Open Panopta", href: local.url, popout: true },
          { icon: "fa-solid fa-terminal", text: "Server log", href: "start.js" },
        ];
      }
      return [{ default: true, icon: "fa-solid fa-terminal", text: "Starting", href: "start.js" }];
    }
    return [
      { default: true, icon: "fa-solid fa-power-off", text: "Start", href: "start.js" },
      { icon: "fa-solid fa-arrows-rotate", text: "Update", href: "update.js" },
      { icon: "fa-solid fa-broom", text: "Repair installation", href: "reset.js" },
    ];
  },
};
