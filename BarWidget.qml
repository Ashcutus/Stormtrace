import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "stormtrace.lightning"

  property bool serverReady: false
  // Alert from the open window or the background watch, through /api/health: "", "lightning",
  // "warning", "flood" or "earthquake". It expires on the server by itself.
  property string alertKind: ""
  property string alertTitle: ""
  // The card's lines, and who is watching: "window", "background", "running" (one of the two) or "off".
  property var glance: []
  property string watchMode: "off"
  property bool popupOpen: false
  property string canonicalSourceDir: ""
  property string appVersion: ""
  readonly property string sourceDir: {
    var url = Qt.resolvedUrl(".").toString().replace(/^file:\/\//, "").replace(/\/$/, "")
    return decodeURIComponent(url)
  }

  function close() { popupOpen = false }

  function launch(option) {
    popupOpen = false
    if (!root.bar || !root.sourceDir) return
    root.bar.run(Util.shellQuote(root.sourceDir + "/start-app.sh") + (option === "--stop" ? " --stop" : ""))
    launchRefresh.restart()
  }

  function refreshHealth() {
    if (!canonicalSourceDir || !appVersion) {
      serverReady = false
      popupOpen = false
      return
    }
    if (!healthProc.running) healthProc.running = true
  }

  function healthMatches(output) {
    try {
      var data = JSON.parse(output)
      return Boolean(canonicalSourceDir && appVersion)
        && data.ok === true && data.app === "stormtrace"
        // After an update the old version goes on watching until Stormtrace is opened again.
        && typeof data.version === "string" && data.version !== ""
        && typeof data.root === "string"
        && data.root.replace(/\/$/, "") === canonicalSourceDir
    } catch (_) {
      return false
    }
  }

  function alertFrom(output) {
    try {
      var alert = JSON.parse(output).alert
      var kinds = ["lightning", "warning", "flood", "earthquake"]
      if (!alert || kinds.indexOf(alert.kind) < 0) return { kind: "", title: "" }
      return { kind: alert.kind, title: typeof alert.title === "string" ? alert.title.slice(0, 140) : "" }
    } catch (_) {
      return { kind: "", title: "" }
    }
  }

  function glanceFrom(output) {
    try {
      var lines = JSON.parse(output).glance
      if (!Array.isArray(lines)) return []
      return lines.slice(0, 10).filter(function(line) { return line && typeof line.title === "string" && line.title !== "" })
        .map(function(line) {
          return { id: String(line.id), title: line.title.slice(0, 140), detail: typeof line.detail === "string" ? line.detail.slice(0, 280) : "", urgent: line.urgent === true }
        })
    } catch (_) {
      return []
    }
  }

  function watchFrom(output) {
    try {
      var watch = JSON.parse(output).watch, mode = watch.mode
      // Without Node.js the service cannot tell an open window from a hidden one.
      if (watch.supported === false) return "running"
      return mode === "window" || mode === "background" ? mode : "off"
    } catch (_) {
      return "off"
    }
  }

  onCanonicalSourceDirChanged: refreshHealth()
  onAppVersionChanged: refreshHealth()

  // Resolve symlinked plugin installations once, without spawning Python on polls.
  Process {
    running: true
    command: ["readlink", "-f", "--", root.sourceDir]
    stdout: StdioCollector { id: sourcePathOutput }
    onExited: function(exitCode) {
      root.canonicalSourceDir = exitCode === 0 ? sourcePathOutput.text.trim() : ""
    }
  }

  FileView {
    path: root.sourceDir + "/manifest.json"
    watchChanges: true
    onFileChanged: reload()
    onLoaded: {
      try {
        var manifest = JSON.parse(text())
        root.appVersion = typeof manifest.version === "string" ? manifest.version : ""
      } catch (_) {
        root.appVersion = ""
        root.serverReady = false
      }
    }
    onLoadFailed: { root.appVersion = ""; root.serverReady = false }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Timer {
    id: healthTimer
    interval: 10000
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: root.refreshHealth()
  }

  Timer {
    id: launchRefresh
    interval: 1200
    repeat: false
    onTriggered: root.refreshHealth()
  }

  Process {
    id: healthProc
    command: ["curl", "-fsS", "--max-time", "1", "http://127.0.0.1:4177/api/health"]
    stdout: StdioCollector { id: healthOutput }
    onExited: function(exitCode) {
      root.serverReady = exitCode === 0 && root.healthMatches(healthOutput.text)
      var alert = root.serverReady ? root.alertFrom(healthOutput.text) : { kind: "", title: "" }
      root.alertKind = alert.kind
      root.alertTitle = alert.title
      root.watchMode = root.serverReady ? root.watchFrom(healthOutput.text) : "off"
      var lines = root.serverReady ? root.glanceFrom(healthOutput.text) : []
      // The same lines again would only redraw the card.
      if (JSON.stringify(lines) !== JSON.stringify(root.glance)) root.glance = lines
      if (!root.serverReady) root.popupOpen = false
    }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    // Nerd Font Material Design glyphs, as used by Omarchy's own widgets:
    // storm cloud normally, a bolt for nearby lightning, an alert for hazards.
    text: root.alertKind === "lightning" ? "󱐋" : root.alertKind !== "" ? "󰀦" : "󰖓"
    // The urgent colour is kept for real alerts; a stopped service is dimmed.
    active: root.serverReady && root.alertKind !== ""
    dimmed: !root.serverReady
    tooltipText: !root.serverReady ? "Start Stormtrace weather and hazard monitor"
      : root.alertTitle !== "" ? "Stormtrace · " + root.alertTitle
      : root.watchMode === "background" ? "Stormtrace · watching in the background"
      : "Stormtrace · local service ready"
    // Left opens the card, once there is something to show; any other button goes straight to the window.
    onPressed: function(mouseButton) {
      if (mouseButton !== Qt.LeftButton || !root.serverReady) { root.launch(); return }
      root.popupOpen = !root.popupOpen
      if (root.popupOpen) root.refreshHealth()
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(340))
    contentHeight: popup.fittedContentHeight(card.implicitHeight)

    BarCard {
      id: card
      width: parent.width
      lines: root.glance
      watchMode: root.watchMode
      onOpenRequested: root.launch()
      onStopRequested: root.launch("--stop")
    }
  }
}
