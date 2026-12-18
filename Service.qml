import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Mpris
import Quickshell.Services.Pipewire
import "Model.js" as Model

Item {
  id: root

  property var settings: ({})
  // The panel writes this so nothing polls while the popup is shut.
  property bool panelOpen: false

  property var status: Model.defaultStatus()
  property string lastError: ""

  readonly property string cliampPath: String(setting("cliampPath", "") || "cliamp")
  readonly property int statusIntervalMs: intSetting("statusIntervalSec", 2, 1, 10) * 1000

  // Bound by cliamp's own bus name, never to whichever player happens to be active,
  // because Chromium and others register MPRIS too and would otherwise drive this panel.
  // Re-resolved on every player list change. A function call binding does not reliably
  // re-evaluate when the daemon restarts, which strands the panel on a dead object.
  property var player: null

  function refreshPlayer() { player = findCliampPlayer() }

  Connections {
    target: Mpris.players
    ignoreUnknownSignals: true
    function onValuesChanged() { root.refreshPlayer() }
  }

  Component.onCompleted: {
    refreshPlayer()
    rebuildNodes()
  }

  // cliamp's own status is the truth. MPRIS only fills gaps and provides seeking, so a
  // stale or missing player object can no longer freeze the panel.
  readonly property bool running: status.ok === true || player !== null
  readonly property bool hasTrack: running && (title.length > 0 || artist.length > 0)
  readonly property bool isPlaying: status.ok === true
    ? status.state === "playing"
    : (player !== null && player.isPlaying === true)
  readonly property string title: String(status.title || (player ? player.trackTitle : "") || "")
  readonly property string artist: String(status.artist || (player ? player.trackArtist : "") || "")
  readonly property string album: String(status.album || (player ? player.trackAlbum : "") || "")

  // cliamp 3 names the cover in its state. MPRIS and the Subsonic stream URL are the
  // fallbacks for a track that arrives without one.
  // Held rather than recomputed to empty. The cover is derived from the stream path, so
  // any moment without a status, between tracks or while the socket changes owner,
  // would otherwise blank the artwork and flash the placeholder.
  property string artUrl: ""
  property int artSizePx: 300

  readonly property string resolvedArtUrl: {
    if (!running) return ""
    var fromState = safeArtUrl(status.artUrl)
    if (fromState.length > 0) return fromState
    var fromMpris = player ? safeArtUrl(player.trackArtUrl) : ""
    if (fromMpris.length > 0) return fromMpris
    return safeArtUrl(Model.coverArtUrlFromStreamPath(status.path, artSizePx))
  }

  // Held only across the gap where cliamp is unreachable, which is the socket dropping
  // on a daemon restart. While it is running an empty value is the honest answer, so
  // radio and local files clear the cover instead of showing the last album played.
  onResolvedArtUrlChanged: if (running) artUrl = resolvedArtUrl

  readonly property real lengthSec: {
    if (status.durationSec > 0) return status.durationSec
    if (player && player.lengthSupported) return Number(player.length || 0)
    return 0
  }

  readonly property bool hasProgress: running && lengthSec > 0
  // cliamp 3 can seek most Navidrome tracks and says so for each one.
  readonly property bool canSeek: hasProgress && status.seekable === true

  readonly property bool shuffle: status.shuffle === true
  readonly property string repeat: String(status.repeat || "Off")
  readonly property int total: Number(status.total || 0)
  readonly property real volumeDb: Number(status.volumeDb || 0)
  readonly property bool isStream: status.isStream === true

  // Ticked locally between MPRIS updates, because polling Position over D-Bus four
  // times a second is traffic for something the panel can count on its own.
  property real positionSec: 0
  property bool _askedAtEnd: false

  function setting(name, fallback) {
    var value = settings ? settings[name] : undefined
    return value === undefined || value === null ? fallback : value
  }

  // `omarchy bar set` stores a bare value as a string unless it is given --json, so the
  // documented way to flip one of these settings would otherwise be silently ignored.
  function boolSetting(name, fallback) {
    return Model.asBool(setting(name, fallback), fallback)
  }

  // Re-clamped on read so a hand-edited shell.json cannot poison the timer.
  function intSetting(name, fallback, min, max) {
    var value = parseInt(setting(name, fallback), 10)
    if (!isFinite(value)) value = fallback
    return Math.max(min, Math.min(max, value))
  }

  function findCliampPlayer() {
    var list = Mpris.players ? Mpris.players.values : []
    for (var i = 0; i < list.length; i++) {
      var p = list[i]
      if (!p) continue
      if (String(p.dbusName || "").indexOf("org.mpris.MediaPlayer2.cliamp") === 0) return p
    }
    return null
  }

  // Album art can be any string a tag supplies, so only these two schemes reach an Image.
  function safeArtUrl(raw) {
    var url = String(raw || "")
    if (url.indexOf("file://") === 0) return url
    if (url.indexOf("https://") === 0) return url
    return ""
  }

  // Held optimistically so the button flips on press instead of waiting for the poll,
  // then released as soon as cliamp reports the same thing.
  property int pendingPlaying: -1
  readonly property bool showPlaying: pendingPlaying === -1 ? isPlaying : pendingPlaying === 1

  function playPause() {
    pendingPlaying = isPlaying ? 0 : 1
    playHold.restart()
    if (call("act", "player.toggle")) { settleTimer.restart(); return }
    if (player) player.togglePlaying()
  }

  // Never let an optimistic flip stick if cliamp disagrees.
  Timer {
    id: playHold
    interval: 2500
    repeat: false
    onTriggered: root.pendingPlaying = -1
  }

  function next() {
    if (call("act", "player.next")) { settleTimer.restart(); return }
    if (player) player.next()
  }

  function previous() {
    if (call("act", "player.prev")) { settleTimer.restart(); return }
    if (player) player.previous()
  }

  function seekTo(targetSec) {
    if (!canSeek) return
    var target = Math.max(0, Math.min(lengthSec, Number(targetSec) || 0))
    positionSec = target
    if (call("act", "player.seek", { position: target })) { settleTimer.restart(); return }
    if (player) player.seek(target - Number(player.position || 0))
  }

  function seekBy(deltaSec) { seekTo(positionSec + Number(deltaSec || 0)) }

  // cliamp 3 speaks newline delimited JSON on its own socket. One connection carries
  // every request, and a subscription pushes each change of the state, so a shut panel
  // polls nothing and still knows what is playing.
  readonly property string socketPath: (Quickshell.env("CLIAMP_CONFIG_DIR")
    || (Quickshell.env("HOME") || "") + "/.config/cliamp") + "/cliamp.sock"
  property int _seq: 0

  // Returns the sequence number of the request, or 0 when it could not be sent.
  function call(tag, method, params) {
    if (!ipcConnected) return 0
    _seq += 1
    var request = { version: 3, id: tag + ":" + _seq, method: method }
    if (params) request.params = params
    ipcLoader.item.write(JSON.stringify(request) + "\n")
    ipcLoader.item.flush()
    return _seq
  }

  function refreshStatus() { call("status", "state.get") }

  function acceptState(state) {
    var parsed = Model.parseState(state)
    if (!parsed.ok) return
    status = parsed
    positionSec = parsed.positionSec
  }

  function acceptFrame(raw) {
    var frame = Model.parseFrame(raw)
    if (frame.kind === "event") {
      if (frame.event === "state") acceptState(frame.body)
      // cliamp drops a subscriber that reads too slowly and asks it to come back.
      else if (frame.event === "events.overflow") subscribe()
      return
    }
    if (frame.kind !== "reply") return
    if (frame.tag === "lyrics") { acceptLyrics(frame); return }
    if (frame.tag === "songs" || frame.tag === "albums" || frame.tag === "lists" || frame.tag === "saved") {
      acceptLibrary(frame)
      return
    }
    lastError = frame.error
    if (!frame.ok) return
    if (frame.tag === "status") acceptState(frame.body)
    else if (frame.body.state) acceptState(frame.body.state)
  }

  function subscribe() { call("sub", "events.subscribe", { topics: ["state"] }) }

  // cliamp resolves lyrics itself, from embedded tags and then online, and serves them
  // on the same socket. The lookup can take seconds, so it only runs with the panel open.
  property var lyrics: []
  property string lyricsTrackPath: ""

  readonly property bool hasLyrics: lyrics.length > 0
  // cliamp reports the position it has decoded to. Over A2DP the ears are about a
  // sixth of a second behind that, which is plainly visible against lyrics, so the
  // line is chosen from the position that has actually reached the sink.
  property int outputLatencyMs: 0
  readonly property int lyricTrimMs: intSetting("lyricTrimMs", 0, -1000, 1000)
  readonly property string latencyHelper: String(Qt.resolvedUrl("cliamp-output-latency")).replace("file://", "")

  function readOutputLatency() {
    if (latencyProcess.running) return
    latencyProcess.command = [latencyHelper]
    latencyProcess.running = true
  }

  Process {
    id: latencyProcess
    command: []
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.outputLatencyMs = Model.latencyMs(text)
    }
  }

  readonly property int activeLyricIndex: Model.activeLyricIndex(lyrics, positionSec - (outputLatencyMs + lyricTrimMs) / 1000)
  readonly property string activeLyric: activeLyricIndex >= 0
    ? String(lyrics[activeLyricIndex].text || "")
    : ""

  // The reply carries the sequence number of its request, so one that arrives after the
  // track changed is recognised and dropped.
  property int _lyricsSeq: 0

  function refreshLyrics() {
    var path = String(status.path || "")
    if (path === lyricsTrackPath) return
    lyrics = []
    _lyricsSeq = path.length > 0 ? call("lyrics", "lyrics.get") : 0
    // Marked fetched only once the request is out, or one dropped write suppresses
    // every retry for the rest of the track.
    lyricsTrackPath = _lyricsSeq > 0 ? path : ""
  }

  function acceptLyrics(frame) {
    if (frame.seq !== _lyricsSeq) return
    _lyricsSeq = 0
    lyrics = frame.ok ? Model.parseLyrics(frame.body) : []
  }

  function syncPosition() {
    if (status.ok === true) positionSec = Number(status.positionSec || 0)
    else if (player && player.positionSupported) positionSec = Number(player.position || 0)
    if (panelOpen) refreshStatus()
  }

  // The socket changes owner whenever the daemon relaunches or hands over to an
  // interactive session. Measured on Quickshell 0.3.0: one connect against a missing
  // path (ServerNotFoundError) bricks a Socket for good, and no later write to
  // connected or path ever tries again, so every retry has to be a brand new Socket.
  readonly property bool ipcConnected: !!(ipcLoader.item && ipcLoader.item.connected)

  // Watched here and not inside the Socket, which can report a connection before the
  // Loader has handed it over, and a request sent then is lost. The subscription answers
  // with the current state at once.
  onIpcConnectedChanged: {
    if (ipcConnected) {
      subscribe()
      if (panelOpen) readLibrary()
      return
    }
    // A lyrics request lost with the connection is worth asking for again.
    if (_lyricsSeq > 0) { _lyricsSeq = 0; lyricsTrackPath = "" }
  }

  Loader {
    id: ipcLoader
    active: true
    sourceComponent: Socket {
      path: root.socketPath
      connected: true

      parser: SplitParser {
        splitMarker: "\n"
        onRead: function (line) { root.acceptFrame(String(line || "")) }
      }
    }
  }

  Timer {
    id: reconnectTimer
    interval: 700
    repeat: true
    // No assignment to running anywhere: the binding is the only thing that can stop
    // this, so a later disconnect can always start it again.
    running: !root.ipcConnected
    onTriggered: {
      if (root.ipcConnected) return
      ipcLoader.active = false
      ipcLoader.active = true
    }
    onRunningChanged: {
      if (running) goneTimer.restart()
      else goneTimer.stop()
    }
  }

  // The socket drops briefly whenever the daemon restarts. Blanking the artwork and
  // title for that window is worse than briefly showing the last known track, so the
  // state is only cleared once cliamp has genuinely stayed away.
  Timer {
    id: goneTimer
    interval: 6000
    repeat: false
    onTriggered: {
      if (root.ipcConnected) return
      root.status = Model.defaultStatus()
      root.artUrl = ""
    }
  }

  // cliamp's own 10 band spectrum, the same feed its first-party widget draws. visstream
  // holds one IPC connection open and emits a frame per tick, which the docs give as the
  // way to consume it from a UI toolkit. It runs only while the popup is open and
  // playing, so a shut panel costs nothing.
  property var bands: []

  Process {
    id: visProcess
    command: [root.cliampPath, "visstream", "--fps", "20"]
    running: root.panelOpen && root.isPlaying
    stdout: SplitParser {
      splitMarker: "\n"
      onRead: function (line) {
        var frame = Model.parseBands(line)
        if (frame.length > 0) root.bands = frame
      }
    }
    onRunningChanged: if (!running) root.bands = []
  }

  // Events say nothing about the position alone, so an open panel still asks for it.
  Timer {
    id: statusTimer
    interval: root.statusIntervalMs
    repeat: true
    running: root.panelOpen && root.ipcConnected
    triggeredOnStart: true
    onTriggered: root.refreshStatus()
  }

  Timer {
    id: positionTimer
    interval: 250
    repeat: true
    running: root.panelOpen && root.isPlaying
    onTriggered: {
      var next = root.positionSec + interval / 1000
      // A repeat restarts the track without MPRIS reporting a track change, so the
      // position is asked for at the end rather than clamped and left stale. Asked
      // once, because a duration shorter than the audio would poll four times a
      // second for the rest of the track.
      if (root.lengthSec > 0 && next >= root.lengthSec) {
        if (!root._askedAtEnd) { root._askedAtEnd = true; root.refreshStatus() }
        return
      }
      root._askedAtEnd = false
      root.positionSec = next
    }
  }

  Connections {
    target: root.player
    ignoreUnknownSignals: true
    function onTrackChanged() { root.syncPosition() }
    function onPlaybackStateChanged() { root.syncPosition() }
    function onSeek() { root.syncPosition() }
  }

  onPanelOpenChanged: {
    if (!panelOpen) return
    syncPosition()
    readSinkRate()
    readOutputLatency()
    readSinkAvailability()
    readSourceRate()
    refreshLyrics()
    readLibrary()
  }

  // ---- PipeWire routing and the signal verdict ----

  // Rebuilt from an explicit signal rather than left as a binding on values: a list
  // mutating in place does not re-evaluate the binding, so a device connected after
  // the panel loaded never appeared. Same hazard as the MPRIS player lookup.
  property var nodes: []

  function rebuildNodes() {
    nodes = Pipewire.nodes ? (Pipewire.nodes.values || []) : []
    readSinkAvailability()
  }

  Connections {
    target: Pipewire.nodes
    ignoreUnknownSignals: true
    function onValuesChanged() { root.rebuildNodes() }
  }

  property var sinkAvailability: ({})

  // Filtered through the stock helper the first-party audio panel uses, so an output
  // with nothing plugged into it is never offered as somewhere to send music.
  readonly property var sinks: {
    // Depends on nodes, which is now replaced wholesale on every change.
    var list = []
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      if (!n || !n.isSink || n.isStream) continue
      var known = sinkAvailability[String(n.name || "")]
      if (known === false) continue
      list.push(n)
    }
    return list
  }

  function readSinkAvailability() {
    if (availabilityProcess.running) return
    availabilityProcess.running = true
  }

  Process {
    id: availabilityProcess
    command: ["omarchy-audio-sink-availability"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.sinkAvailability = Model.parseSinkAvailability(text)
    }
  }

  // cliamp reaches PipeWire through the ALSA compatibility layer, as "alsa_playback.cliamp".
  // Matched by name, because the properties of a node stay empty until it is tracked.
  readonly property var streamNode: {
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      if (n && n.isStream && String(n.name || "").indexOf("cliamp") >= 0) return n
    }
    return null
  }

  readonly property var peakNode: streamNode

  // Read from the global link list rather than a PwNodeLinkTracker, which reports no
  // groups at all for this stream. Taken live rather than cached, so a sink that
  // disappears cannot leave a dead device name sitting in the panel.
  readonly property var currentSink: {
    if (!streamNode) return null
    var groups = Pipewire.linkGroups ? (Pipewire.linkGroups.values || []) : []
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i]
      if (!g || !g.source || !g.target) continue
      if (g.source.id !== streamNode.id) continue
      // cliamp is also linked to quickshell itself for the peak meter, and that
      // tap is not a sink, so the isSink test is what keeps the route honest.
      if (g.target.isSink) return g.target
    }
    return null
  }


  readonly property string currentSinkLabel: currentSink
    ? String(currentSink.description || currentSink.nickname || currentSink.name || "")
    : ""

  readonly property int streamRate: streamNode ? Model.rateFromNodeProps(streamNode.properties) : 0
  property int sinkRate: 0

  readonly property string codec: codecFromPath(status.path)
  // A Subsonic URL is judged by the format cliamp asked for, null when unknown. A local file is
  // judged by its container, since nothing re-encoded it on the way in.
  readonly property var transcoded: status.path.indexOf("/rest/stream") >= 0
    ? Model.transcodedFromPath(status.path)
    : (codec === "MP3" || codec === "OGG" || codec === "OPUS")
  // Any attenuation alters samples, so only an exact 0 dB counts. Setting volume over
  // MPRIS lands on -0.02 dB, which really is not unity and must not pass.
  readonly property bool playerUnity: Math.abs(volumeDb) < 0.001
  readonly property bool unityGain: playerUnity
    && (!hasStreamVolume || (!streamMuted && Math.abs(streamVolume - 1) < 0.001))
  readonly property bool eqFlat: status.eqFlat !== false

  // Empty for anything wired, so the lossy-link branch only fires on real Bluetooth.
  readonly property string lossyLink: currentSink
    ? Model.bluetoothCodecLabel(currentSink.properties)
    : ""

  readonly property var signalVerdict: Model.verdict({
    streamRate: streamRate,
    sinkRate: sinkRate,
    unityGain: unityGain,
    playerUnity: playerUnity,
    eqFlat: eqFlat,
    transcoded: transcoded,
    codec: codec,
    requestedRate: forcedRate,
    sourceRate: sourceRate,
    lossyLink: lossyLink
  })

  function codecFromPath(path) {
    var text = String(path || "")
    var cut = text.indexOf("?")
    if (cut >= 0) text = text.slice(0, cut)
    var dot = text.lastIndexOf(".")
    if (dot < 0) return ""
    var ext = text.slice(dot + 1).toUpperCase()
    if (ext === "MP3" || ext === "FLAC" || ext === "WAV" || ext === "ALAC"
      || ext === "OGG" || ext === "OPUS") return ext
    return ""
  }

  PwObjectTracker { objects: root.sinks }
  PwObjectTracker { objects: root.streamNode ? [root.streamNode] : [] }

  // The verdict is only ever derived from what the sink actually adopted, never from
  // the rate that was requested, because an unsupported rate silently lands on the
  // nearest one the DAC does support. No PipeWire property reports this.
  function readSinkRate() {
    if (sinkRateProcess.running) return
    sinkRateProcess.command = ["pactl", "list", "short", "sinks"]
    sinkRateProcess.running = true
  }

  Process {
    id: sinkRateProcess
    command: []
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var wanted = root.currentSink ? String(root.currentSink.name || "") : ""
        var lines = String(text || "").split("\n")
        for (var i = 0; i < lines.length; i++) {
          if (wanted.length > 0 && lines[i].indexOf(wanted) < 0) continue
          var rate = Model.sinkRateFromPactl(lines[i])
          if (rate > 0) { root.sinkRate = rate; return }
        }
        root.sinkRate = 0
      }
    }
  }

  // The graph takes a moment to settle after a forced rate, so the readback waits.
  Timer {
    id: rateSettleTimer
    interval: 2000
    repeat: false
    onTriggered: { root.readSinkRate(); root.readOutputLatency() }
  }

  // ---- rate following ----

  readonly property bool followSourceRate: boolSetting("followSourceRate", false)
  property int forcedRate: 0

  function matchRate() {
    if (streamRate <= 0 || rateProcess.running) return
    if (forcedRate === streamRate) return
    rateProcess.command = ["pw-metadata", "-n", "settings", "0", "clock.force-rate", String(streamRate)]
    rateProcess.running = true
    forcedRate = streamRate
    rateSettleTimer.restart()
  }

  function releaseRate() {
    if (forcedRate === 0 || rateProcess.running) return
    rateProcess.command = ["pw-metadata", "-n", "settings", "0", "clock.force-rate", "0"]
    rateProcess.running = true
    forcedRate = 0
    rateSettleTimer.restart()
  }

  Process { id: rateProcess; command: [] }

  // Following is deliberately scoped to actual playback: a forced rate reaches every
  // application on the box, so it is released the moment the music stops.
  // One handler only: QML rejects a second onIsPlayingChanged and the whole component
  // then fails to load, which takes the widget out of the bar entirely.
  onIsPlayingChanged: {
    if (pendingPlaying !== -1 && isPlaying === (pendingPlaying === 1)) pendingPlaying = -1
    if (!followSourceRate) return
    if (isPlaying) matchRate()
    else releaseRate()
  }

  // A sink change means the old rate reading describes a device no longer in the path,
  // and the switch can happen outside this panel, so the readback is not tied to a click.
  onCurrentSinkChanged: {
    if (followSourceRate && isPlaying) matchRate()
    rateSettleTimer.restart()
  }

  onStreamRateChanged: {
    if (followSourceRate && isPlaying) matchRate()
    else rateSettleTimer.restart()
  }

  Component.onDestruction: releaseRate()

  // ---- actions ----

  // cliamp 3 serves the whole library over the socket: playlists, albums and song search.
  // Playlists and albums are listed once and filtered here. Songs are searched by the
  // server, because a library can hold far more of them than a list should load.
  readonly property string libraryProvider: "navidrome"
  readonly property int albumPageSize: 500
  readonly property int songLimit: 50

  property var results: []
  property string libraryQuery: ""
  property var _savedRows: []
  property var _listRows: []
  property var _albumRows: []
  property var _albumPages: []
  property var _songRows: []
  property int _songSeq: 0
  property int _albumSeq: 0

  function _recomputeResults() {
    results = Model.matchRows(_listRows.concat(_savedRows), libraryQuery)
      .concat(_songRows)
      .concat(Model.matchRows(_albumRows, libraryQuery))
  }

  function readLibrary() {
    call("lists", "provider.playlists", { provider: libraryProvider })
    call("saved", "provider.playlists", { provider: "local" })
    _albumPages = []
    _readAlbums(0)
  }

  function _readAlbums(offset) {
    _albumSeq = call("albums", "provider.albums",
      { provider: libraryProvider, offset: offset, limit: albumPageSize })
  }

  function search(query) {
    libraryQuery = String(query || "").trim()
    _songRows = []
    _songSeq = libraryQuery.length > 0
      ? call("songs", "provider.search", { provider: libraryProvider, query: libraryQuery, limit: songLimit })
      : 0
    _recomputeResults()
  }

  function acceptLibrary(frame) {
    var items = frame.ok ? frame.body.items : []
    if (frame.tag === "lists") _listRows = Model.playlistRows(items, libraryProvider)
    else if (frame.tag === "saved") _savedRows = Model.playlistRows(items, "local")
    else if (frame.tag === "songs") {
      // An answer to an earlier keystroke.
      if (frame.seq !== _songSeq) return
      _songRows = Model.songRows(items, libraryProvider)
    } else {
      if (frame.seq !== _albumSeq) return
      _albumPages = _albumPages.concat(Model.albumRows(items, libraryProvider))
      if (frame.ok && frame.body.next_offset > 0) { _readAlbums(frame.body.next_offset); return }
      _albumRows = _albumPages
    }
    _recomputeResults()
  }

  // A playlist or an album replaces the queue. A song is added to the queue and starts
  // at once, so picking one does not throw away what was lined up.
  function playResult(item) {
    if (!item) return
    if (item.kind === "playlist") call("act", "queue.load", { provider: item.provider, playlist: item.id })
    else if (item.kind === "album") call("act", "queue.load", { provider: item.provider, album: item.id })
    else call("act", "queue.add", { tracks: [item.track], play: true })
    settleTimer.restart()
  }

  // Volume is cliamp's PipeWire stream volume, moved exactly the way the stock audio
  // panel moves a sink: a property on a tracked node, pushed both ways, so a drag has
  // no subprocess and no poll behind it to fight. cliamp's own gain stays at unity.
  readonly property real streamVolume: streamNode && streamNode.audio ? streamNode.audio.volume : 0
  readonly property bool streamMuted: !!(streamNode && streamNode.audio && streamNode.audio.muted)
  readonly property bool hasStreamVolume: !!(streamNode && streamNode.audio)

  // A level the operator sets is one they expect to hear, so setting one clears mute.
  function setStreamVolume(value) {
    if (!streamNode || !streamNode.audio) return
    streamNode.audio.muted = false
    streamNode.audio.volume = Math.max(0, Math.min(1, Number(value) || 0))
  }

  function setDevice(name) {
    if (name && call("act", "device.set", { name: String(name) })) settleTimer.restart()
  }

  function toggleShuffle() { call("act", "queue.shuffle") }

  function cycleRepeat() { call("act", "queue.repeat") }

  property int sourceRate: 0

  readonly property string sourceRateHelper: String(Qt.resolvedUrl("cliamp-source-rate")).replace("file://", "")

  // Resolved per track, because cliamp exposes no source rate of its own.
  property string sourceRateTrackPath: ""

  function readSourceRate() {
    if (sourceRateProcess.running) return
    var path = String(status.path || "")
    if (path.length === 0) { sourceRate = 0; sourceRateTrackPath = ""; return }
    // Status is reassigned on every poll, so without this the helper queried the
    // server every couple of seconds for a rate that only changes with the track.
    if (path === sourceRateTrackPath) return
    sourceRateTrackPath = path
    sourceRateProcess.command = [sourceRateHelper, path]
    sourceRateProcess.running = true
  }

  Process {
    id: sourceRateProcess
    command: []
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var value = parseInt(String(text || "").trim(), 10)
        root.sourceRate = isFinite(value) && value > 0 ? value : 0
      }
    }
  }

  // One handler only. A second onStatusChanged in this object is "Property value set
  // multiple times", which fails the whole Service and removes the widget from the bar.
  onStatusChanged: {
    // Events arrive with the panel shut too, and nobody reads lyrics or the signal line then.
    if (!panelOpen) return
    readSourceRate()
    refreshLyrics()
  }

  // cliamp allows one instance per user, so this is only offered when none is running.
  function openPlayer() {
    if (running) return
    Quickshell.execDetached(["uwsm-app", "--", "foot", "--title=cliamp", cliampPath])
  }

  Timer {
    id: settleTimer
    interval: 400
    repeat: false
    onTriggered: {
      root.refreshStatus()
      root.readSinkRate()
    }
  }
}
