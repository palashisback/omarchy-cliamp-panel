// Pure helpers for the Cliamp panel. No QML imports, so this file is testable with Deno.

var MAX_ERROR_CHARS = 140
var SECONDS_PER_MINUTE = 60
var MINUTES_PER_HOUR = 60
// Rates within this many Hz are the same rate, covering integer rounding in the graph.
var RATE_MATCH_TOLERANCE_HZ = 1

function defaultStatus() {
  return {
    ok: false,
    state: "stopped",
    title: "",
    path: "",
    isStream: false,
    durationSec: 0,
    positionSec: 0,
    artist: "",
    album: "",
    volumeDb: 0,
    total: 0,
    index: -1,
    shuffle: false,
    repeat: "Off",
    visualizer: "",
    seekable: false,
    artUrl: "",
    eqFlat: true,
    lastError: ""
  }
}

// Sample input, one line from the cliamp 3 socket, either a reply or an event:
// {"version":3,"id":"status:4","ok":true,"result":{...}}
// {"version":3,"id":"lyrics:9","ok":false,"error":{"code":"not_found","message":"no lyrics found"}}
// {"version":3,"event":"state","seq":118,"data":{...}}
// The id is "<tag>:<sequence>", so a reply names the request it answers.
function parseFrame(raw) {
  var out = { kind: "none", event: "", tag: "", seq: 0, ok: false, body: {}, errorCode: "", error: "" }
  var data = null
  try {
    data = JSON.parse(trim(raw))
  } catch (e) {
    return out
  }
  if (!data || typeof data !== "object") return out
  if (data.event !== undefined) {
    out.kind = "event"
    out.event = String(data.event)
    out.ok = true
    out.body = data.data && typeof data.data === "object" ? data.data : {}
    return out
  }
  if (data.ok === undefined) return out
  out.kind = "reply"
  var id = String(data.id === undefined || data.id === null ? "" : data.id).split(":")
  out.tag = id[0]
  out.seq = id.length > 1 ? numberOr(id[1], 0) : 0
  out.ok = data.ok === true
  if (out.ok) {
    out.body = data.result && typeof data.result === "object" ? data.result : {}
    return out
  }
  var error = data.error && typeof data.error === "object" ? data.error : {}
  out.errorCode = String(error.code || "")
  out.error = elideError(String(error.message || "cliamp refused the request"))
  return out
}

// cliamp 3 writes the repeat mode in lower case. The panel shows it capitalised.
var REPEAT_LABELS = { off: "Off", all: "All", one: "One" }

// Sample input, the cliamp 3 state object from state.get, an event or result.state:
// {"revision":42,"player":{"state":"playing","position":42.5,"duration":183,"seekable":true},
//  "track":{"path":"/music/song.flac","title":"Song","artist":"Artist","album_art_url":"https://.."},
//  "queue":{"index":3,"length":12,"shuffle":false,"repeat":"off"},
//  "settings":{"volume":-6,"eq":{"preset":"Flat","bands":[0,..]},"visualizer":"Bars"}}
// track is null once playback has stopped.
function parseState(state) {
  var out = defaultStatus()
  if (!state || typeof state !== "object" || !state.player) {
    out.lastError = "cliamp returned no state"
    return out
  }
  var player = state.player
  var queue = state.queue || {}
  var settings = state.settings || {}

  out.ok = true
  out.state = String(player.state || "stopped")
  out.positionSec = numberOr(player.position, 0)
  out.durationSec = numberOr(player.duration, 0)
  out.seekable = player.seekable === true
  out.total = numberOr(queue.length, 0)
  out.index = numberOr(queue.index, -1)
  out.shuffle = queue.shuffle === true
  out.repeat = REPEAT_LABELS[String(queue.repeat || "off")] || "Off"
  out.volumeDb = numberOr(settings.volume, 0)
  out.visualizer = String(settings.visualizer || "")
  out.eqFlat = bandsAreFlat(settings.eq ? settings.eq.bands : null)

  var track = state.track
  if (track && typeof track === "object") {
    out.title = String(track.title || "")
    out.path = String(track.path || "")
    out.artist = String(track.artist || "")
    out.album = String(track.album || "")
    out.artUrl = String(track.album_art_url || "")
    out.isStream = track.stream === true
    if (out.durationSec <= 0) out.durationSec = numberOr(track.duration, 0)
  }
  return out
}

// A ten band EQ with anything but zeros is DSP, so the samples are no longer the
// ones the file holds. The preset name is not consulted: cliamp reports "Custom"
// for an untouched EQ, so only the numbers are trustworthy.
function bandsAreFlat(bands) {
  if (!bands || bands.length === undefined) return true
  for (var i = 0; i < bands.length; i++) {
    if (numberOr(bands[i], 0) !== 0) return false
  }
  return true
}

function numberOr(value, fallback) {
  var n = Number(value)
  return isFinite(n) ? n : fallback
}

// Sample input: PipeWire node properties carrying node.rate as a period, "1/44100".
function rateFromNodeProps(props) {
  if (!props) return 0
  var raw = String(props["node.rate"] || "")
  var parts = raw.split("/")
  if (parts.length !== 2) return 0
  var rate = parseInt(parts[1], 10)
  return isFinite(rate) && rate > 0 ? rate : 0
}

// Sample input, one line of `pactl list short sinks`, tab separated:
// 55\talsa_output.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 44100Hz\tRUNNING
function sinkRateFromPactl(raw) {
  var line = String(raw || "")
  var fields = line.split("\t")
  if (fields.length < 4) return 0
  var pieces = fields[3].split(" ")
  for (var i = 0; i < pieces.length; i++) {
    var piece = pieces[i]
    if (piece.slice(-2) !== "Hz") continue
    var rate = parseInt(piece.slice(0, -2), 10)
    if (isFinite(rate) && rate > 0) return rate
  }
  return 0
}

// Sample input, one line per sink from `omarchy-audio-sink-availability`:
// alsa_output.pci-0000_00_1f.3.analog-stereo\t1
// Same contract the stock audio panel parses, so an unplugged output is filtered
// out of the device list here exactly as it is there.
function parseSinkAvailability(raw) {
  var next = {}
  var lines = String(raw || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    if (!line) continue
    var parts = line.split("\t")
    if (parts.length >= 2) next[parts[0]] = parts[1] !== "0"
  }
  return next
}

// Sample input, the path cliamp reports for a Navidrome track:
// https://host/rest/stream?c=cliamp&f=json&format=raw&id=XXX&s=SALT&t=TOKEN&u=USER&v=1.0.0
// The same salted token already authorises cover art, so the panel can show artwork
// without ever being told a password. cliamp publishes no art of its own.
function coverArtUrlFromStreamPath(path, size) {
  var text = String(path || "")
  var cut = text.indexOf("?")
  if (cut < 0) return ""
  var base = text.slice(0, cut)
  if (base.indexOf("https://") !== 0) return ""
  var marker = "/rest/stream"
  if (base.slice(-marker.length) !== marker) return ""

  var keep = ["id", "u", "t", "s", "c", "v"]
  var parts = text.slice(cut + 1).split("&")
  var out = []
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf("=")
    if (eq < 0) continue
    var key = parts[i].slice(0, eq)
    for (var j = 0; j < keep.length; j++) {
      if (key === keep[j]) { out.push(parts[i]); break }
    }
  }
  if (out.length === 0) return ""
  out.push("size=" + (size > 0 ? size : 300))
  return base.slice(0, base.length - marker.length) + "/rest/getCoverArt?" + out.join("&")
}

// cliamp 3 names a format only when its config asks for one. Without it Navidrome sends
// the original file unless a player there is set to transcode, which cannot be seen from
// here, so that case is null: neither a transcode nor proof that there was none.
function transcodedFromPath(path) {
  var text = String(path || "")
  if (text.indexOf("/rest/stream") < 0) return false
  if (text.indexOf("format=raw") >= 0) return false
  return text.indexOf("&format=") >= 0 || text.indexOf("?format=") >= 0 ? true : null
}

// Sample input, PipeWire props on a bluez sink:
// api.bluez5.codec = "sbc_xq", api.bluez5.profile = "a2dp-sink"
// Returns a display name only for a lossy A2DP link, and "" for anything wired.
function bluetoothCodecLabel(props) {
  if (!props) return ""
  var codec = String(props["api.bluez5.codec"] || "")
  if (codec.length === 0) return ""
  var names = {
    sbc: "SBC",
    sbc_xq: "SBC-XQ",
    aac: "AAC",
    aptx: "aptX",
    aptx_hd: "aptX HD",
    ldac: "LDAC",
    opus_05: "Opus"
  }
  return names[codec] || codec.toUpperCase()
}

// Sample input, what `omarchy bar set` stores without --json: the string "true", not a boolean.
function asBool(value, fallback) {
  if (value === true || value === false) return value
  if (value === "true") return true
  if (value === "false") return false
  return fallback
}

// Sample input, the result of lyrics.get:
// {"synced":true,"lines":[{"start":30.23,"text":"One more time"}]}
// Lines without timing cannot follow the song, so only synced lyrics are used.
function parseLyrics(result) {
  var out = []
  if (!result || result.synced !== true || !result.lines) return out
  for (var i = 0; i < result.lines.length; i++) {
    var line = result.lines[i]
    if (!line) continue
    var body = String(line.text || "")
    if (body.length === 0) continue
    out.push({ start: numberOr(line.start, 0), text: body })
  }
  return out
}

// Sample input, one integer of milliseconds from cliamp-output-latency: 167, or 0.
function latencyMs(raw) {
  var value = parseInt(String(raw || "").trim(), 10)
  return isFinite(value) && value > 0 ? value : 0
}

// The last line whose start has passed, scanned in order because the list is short.
function activeLyricIndex(lines, positionSec) {
  if (!lines || lines.length === undefined) return -1
  var at = numberOr(positionSec, 0)
  var found = -1
  for (var i = 0; i < lines.length; i++) {
    if (numberOr(lines[i].start, 0) > at) break
    found = i
  }
  return found
}

// Sample input, one NDJSON frame from `cliamp visstream`:
// {"visualizer":"Bars","bands":[0.93,0.81,...]}
function parseBands(raw) {
  var out = []
  var text = String(raw || "").trim()
  if (text.length === 0) return out
  var data = null
  try {
    data = JSON.parse(text)
  } catch (e) {
    return out
  }
  if (!data || !data.bands || data.bands.length === undefined) return out
  for (var i = 0; i < data.bands.length; i++) {
    var v = numberOr(data.bands[i], 0)
    out.push(v < 0 ? 0 : (v > 1 ? 1 : v))
  }
  return out
}

// The rows below all share one shape, so a single list can mix all three kinds.
function row(kind, provider, id, name, artist, track) {
  return { kind: kind, provider: provider, id: id, name: name, artist: artist, track: track }
}

// Sample input, items of provider.playlists:
// [{"id":"5xC..","name":"All songs","provider":"navidrome","track_count":731}]
function playlistRows(items, provider) {
  var out = []
  for (var i = 0; items && i < items.length; i++) {
    var p = items[i]
    if (!p || !p.id) continue
    out.push(row("playlist", provider, String(p.id), String(p.name || p.id), "", null))
  }
  return out
}

// Sample input, items of provider.albums:
// [{"id":"7LI..","name":"Discovery","artist":"Daft Punk","year":2001,"track_count":14}]
function albumRows(items, provider) {
  var out = []
  for (var i = 0; items && i < items.length; i++) {
    var a = items[i]
    if (!a || !a.id) continue
    out.push(row("album", provider, String(a.id), String(a.name || ""), String(a.artist || ""), null))
  }
  return out
}

// Sample input, items of provider.search, which are whole tracks:
// [{"path":"https://..","title":"One More Time","artist":"Daft Punk","album":"Discovery"}]
// The track is kept as cliamp sent it, because queue.add wants it back unchanged.
function songRows(items, provider) {
  var out = []
  for (var i = 0; items && i < items.length; i++) {
    var s = items[i]
    if (!s || !s.path) continue
    out.push(row("song", provider, "", String(s.title || ""), String(s.artist || ""), s))
  }
  return out
}

// Every word has to appear somewhere in the name or the artist.
function matchRows(rows, query) {
  var words = trim(query).toLowerCase().split(/\s+/)
  var out = []
  for (var i = 0; rows && i < rows.length; i++) {
    var text = (rows[i].name + " " + rows[i].artist).toLowerCase()
    var hit = true
    for (var j = 0; j < words.length; j++) {
      if (text.indexOf(words[j]) < 0) { hit = false; break }
    }
    if (hit) out.push(rows[i])
  }
  return out
}

function trim(text) {
  return String(text || "").replace(/^\s+/, "").replace(/\s+$/, "")
}

function endsWith(text, suffix) {
  return text.length >= suffix.length && text.slice(text.length - suffix.length) === suffix
}

function formatRate(hz) {
  var rounded = Math.round(hz / 1000 * 10) / 10
  return String(rounded) + " kHz"
}

// The three conditions from the spec. "bit-perfect" is only ever said when all hold.
function verdict(v) {
  var input = v || {}
  var codec = String(input.codec || "")
  var streamRate = numberOr(input.streamRate, 0)
  var sinkRate = numberOr(input.sinkRate, 0)

  if (input.transcoded === true) {
    return { ok: false, text: (codec ? codec + " · " : "") + "transcoded by server" }
  }

  // A2DP re-encodes with SBC or AAC, both lossy, so a Bluetooth sink can never be
  // bit-perfect at any sample rate. Saying only "resampled" here would let someone
  // match rates and believe they had got there.
  var link = String(input.lossyLink || "")
  if (link.length > 0) {
    var lead = streamRate > 0 ? formatRate(streamRate) + " · " : ""
    return { ok: false, text: lead + link + " · lossy" }
  }
  if (streamRate <= 0 || sinkRate <= 0) {
    return { ok: false, text: "" }
  }

  // cliamp always outputs one fixed rate and resamples anything else internally,
  // before PipeWire can see it, so the file's own rate is the only thing that proves
  // the decode stage was clean. Unknown means the claim cannot be made.
  var sourceRate = numberOr(input.sourceRate, 0)
  if (sourceRate > 0 && Math.abs(sourceRate - streamRate) > RATE_MATCH_TOLERANCE_HZ) {
    return {
      ok: false,
      text: formatRate(sourceRate).replace(" kHz", "") + " → " + formatRate(streamRate)
        + " · cliamp resampled"
    }
  }

  var prefix = (codec ? codec + " " : "") + formatRate(streamRate)
  if (Math.abs(streamRate - sinkRate) > RATE_MATCH_TOLERANCE_HZ) {
    // Written as an arrow so the whole verdict stays on one line in the panel.
    var text = formatRate(streamRate).replace(" kHz", "") + " → " + formatRate(sinkRate) + " · resampled"
    // A rate was forced and the sink took a different one: the 88.2 to 96 case on the
    // internal DAC, or AirPods on SBC-XQ which hold the link at 48 kHz. Only then is
    // the output the thing to blame, which the requested rate is what distinguishes
    // from an ordinary unforced mismatch.
    var requested = numberOr(input.requestedRate, 0)
    if (requested > 0 && Math.abs(requested - sinkRate) > RATE_MATCH_TOLERANCE_HZ) {
      text = formatRate(streamRate).replace(" kHz", "") + " → " + formatRate(sinkRate)
        + " · output has no " + formatRate(requested).replace(" kHz", "")
    }
    return { ok: false, text: text }
  }
  if (input.eqFlat === false) {
    return { ok: false, text: prefix + " · EQ applied" }
  }
  if (input.unityGain === false || input.playerUnity === false) {
    // Named only when it is known which gain moved, because the panel can correct one.
    var stage = input.playerUnity === false ? "cliamp volume"
      : input.playerUnity === true ? "output volume" : "volume"
    return { ok: false, text: prefix + " · " + stage + " applied" }
  }
  // The claim needs the source rate, the gain, the EQ and the transcode flag all read.
  if (sourceRate <= 0 || input.unityGain !== true || input.eqFlat !== true || input.transcoded !== false) {
    return { ok: false, text: prefix + " · no resampling after cliamp" }
  }
  return { ok: true, text: prefix + " · bit-perfect" }
}

// Quickshell reports MPRIS position and length as doubles in seconds, not microseconds.
function formatTime(seconds) {
  var value = Number(seconds)
  if (!isFinite(value) || value < 0) value = 0
  var total = Math.floor(value)
  var secs = total % SECONDS_PER_MINUTE
  var minutes = Math.floor(total / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR
  var hours = Math.floor(total / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR))
  var ss = secs < 10 ? "0" + secs : String(secs)
  if (hours > 0) {
    var mm = minutes < 10 ? "0" + minutes : String(minutes)
    return hours + ":" + mm + ":" + ss
  }
  return minutes + ":" + ss
}

function elideError(raw) {
  var text = String(raw || "").replace(/\s+/g, " ").trim()
  if (text.length <= MAX_ERROR_CHARS) return text
  return text.slice(0, MAX_ERROR_CHARS)
}
