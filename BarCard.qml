import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// What is nearby, in the card under the bar icon. The local service writes the lines; this only draws them.
Column {
  id: card

  property var lines: []
  // "window", "background", "running" (one of the two) or "off": who is watching.
  property string watchMode: "off"
  property color foreground: Commons.Color.popups.text
  property color urgentColor: Commons.Color.urgent
  property string fontFamily: Style.font.family
  readonly property color quiet: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.68)
  readonly property var glyphs: ({
    place: "󰍎", lightning: "󱐋", storm: "󰙾", rain: "󰖗", warning: "󰀦",
    flood: "󰞍", earthquake: "󰐰", clear: "󰗡", failed: "󰘥"
  })

  signal openRequested()
  signal stopRequested()

  spacing: Style.space(10)

  Column {
    width: parent.width
    spacing: Style.space(1)

    Text {
      width: parent.width
      textFormat: Text.PlainText
      text: "Stormtrace"
      color: card.foreground
      font.family: card.fontFamily
      font.pixelSize: Style.font.subtitle
      font.bold: true
    }
    Text {
      width: parent.width
      textFormat: Text.PlainText
      text: card.watchMode === "background" ? "Watching in the background" : card.watchMode === "window" ? "Window open" : card.watchMode === "running" ? "Stormtrace is running" : "Not watching"
      color: card.quiet
      font.family: card.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  PanelSeparator { foreground: card.foreground }

  Text {
    visible: card.lines.length === 0
    width: parent.width
    wrapMode: Text.WordWrap
    textFormat: Text.PlainText
    text: "Open Stormtrace to see what is nearby."
    color: card.quiet
    font.family: card.fontFamily
    font.pixelSize: Style.font.body
  }

  Repeater {
    model: card.lines

    Row {
      id: line
      required property var modelData
      width: card.width
      spacing: Style.space(10)

      Text {
        id: mark
        width: Style.space(20)
        horizontalAlignment: Text.AlignHCenter
        textFormat: Text.PlainText
        text: card.glyphs[line.modelData.id] || "󰖓"
        color: line.modelData.urgent ? card.urgentColor : card.foreground
        font.family: card.fontFamily
        font.pixelSize: Style.font.icon
      }
      Column {
        width: line.width - mark.width - line.spacing
        spacing: Style.space(1)

        Text {
          width: parent.width
          wrapMode: Text.WordWrap
          textFormat: Text.PlainText
          text: line.modelData.title
          color: line.modelData.urgent ? card.urgentColor : card.foreground
          font.family: card.fontFamily
          font.pixelSize: Style.font.body
          font.bold: line.modelData.urgent
        }
        Text {
          visible: text !== ""
          width: parent.width
          wrapMode: Text.WordWrap
          textFormat: Text.PlainText
          text: line.modelData.detail
          color: card.quiet
          font.family: card.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }
    }
  }

  PanelSeparator { foreground: card.foreground }

  Row {
    spacing: Style.space(8)

    Button {
      text: "Open Stormtrace"
      bordered: true
      focusable: true
      foreground: card.foreground
      fontFamily: card.fontFamily
      onClicked: card.openRequested()
    }
    // While the window is open, its own Exit button stops everything.
    Button {
      visible: card.watchMode === "background"
      text: "Stop watching"
      focusable: true
      foreground: card.foreground
      fontFamily: card.fontFamily
      onClicked: card.stopRequested()
    }
  }
}
