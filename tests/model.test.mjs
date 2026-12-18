// Run with: node tests/model.test.mjs
// Model.js has no exports, so it is evaluated here rather than imported.
import { readFileSync } from "node:fs"

const source = readFileSync(new URL("../Model.js", import.meta.url), "utf8")
const Model = new Function(
  source + "; return { defaultStatus, parseState, parseFrame, rateFromNodeProps, sinkRateFromPactl, parseSinkAvailability, playlistRows, albumRows, songRows, matchRows, asBool, parseLyrics, activeLyricIndex, latencyMs, parseBands, coverArtUrlFromStreamPath, transcodedFromPath, bluetoothCodecLabel, verdict, formatTime, elideError, MAX_ERROR_CHARS }"
)()

let failures = 0

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) {
    failures++
    console.log("FAIL " + name + "\n  expected " + JSON.stringify(expected) + "\n  got      " + JSON.stringify(actual))
  }
}

// From a running cliamp 3.0.2 playing a Navidrome track, with the server, ids and tokens replaced.
const navState = {"revision":175,"player":{"state":"playing","position":262.97,"duration":331.12,"seekable":true,"buffering":false,"detached":false},"track":{"path":"https://music.example.com/rest/stream?c=cliamp&f=json&id=rrH30XR3&s=SALT&t=TOKEN&u=USER&v=1.0.0","title":"Billie","artist":"Fred again..","album":"Actual Life 2","year":2021,"duration":331,"album_art_url":"https://music.example.com/rest/getCoverArt?id=mf-1","index":554,"stream":true,"provider_meta":{"navidrome.id":"rrH30XR3"}},"queue":{"revision":87,"index":554,"length":731,"play_next":0,"shuffle":true,"repeat":"all"},"settings":{"volume":-6.5,"muted":false,"speed":1,"mono":false,"eq":{"preset":"Custom","bands":[0,0,0,0,0,0,0,0,0,0]},"visualizer":"Bars"}}
const reply = JSON.stringify({ version: 3, id: "status:4", ok: true, result: navState })

const f = Model.parseFrame(reply)
check("a reply is a reply", f.kind, "reply")
check("a reply names its request", [f.tag, f.seq], ["status", 4])

const n = Model.parseState(f.body)
check("state parses", n.ok, true)
check("state title, artist and album", [n.title, n.artist, n.album], ["Billie", "Fred again..", "Actual Life 2"])
check("state position and duration", [n.positionSec, n.durationSec], [262.97, 331.12])
check("a navidrome track is a stream and can still seek", [n.isStream, n.seekable], [true, true])
check("state cover", n.artUrl, "https://music.example.com/rest/getCoverArt?id=mf-1")
check("queue length and place", [n.total, n.index], [731, 554])
check("shuffle and repeat", [n.shuffle, n.repeat], [true, "All"])
check("repeat one is capitalised for the panel", Model.parseState({ player: {}, queue: { repeat: "one" } }).repeat, "One")
check("volume in dB", n.volumeDb, -6.5)
check("an untouched EQ is flat", n.eqFlat, true)
check("a raised band is not flat", Model.parseState({ player: {}, settings: { eq: { bands: [0, 3] } } }).eqFlat, false)

// After a stop, track is null.
const stopped = Model.parseState({ player: { state: "stopped" }, track: null })
check("stopped parses with no track", [stopped.ok, stopped.title, stopped.index], [true, "", -1])
check("no state is not ok", Model.parseState({}).ok, false)
check("null state does not throw", Model.parseState(null).ok, false)
check("a failure keeps the full shape", Object.keys(Model.parseState(null)).sort(), Object.keys(Model.defaultStatus()).sort())

const event = Model.parseFrame(JSON.stringify({ version: 3, event: "state", seq: 118, data: navState }))
check("an event is an event", [event.kind, event.event], ["event", "state"])
check("an event carries the state", Model.parseState(event.body).title, "Billie")
const refused = Model.parseFrame('{"version":3,"id":"lyrics:9","ok":false,"error":{"code":"not_found","message":"no lyrics found"}}')
check("a refusal keeps its code and message", [refused.ok, refused.tag, refused.seq, refused.errorCode, refused.error], [false, "lyrics", 9, "not_found", "no lyrics found"])
check("a reply with no id still parses", Model.parseFrame('{"version":3,"ok":false,"error":{"code":"invalid_version","message":"x"}}').tag, "")
check("garbage is no frame", Model.parseFrame("not json").kind, "none")
check("an empty line is no frame", Model.parseFrame("").kind, "none")

const rawPath = "https://music.example.com/rest/stream?c=cliamp&f=json&format=raw&id=rrH30XR3&s=SALT&t=TOKEN&u=USER&v=1.0.0"
check("cover art is derived from the stream url",
  Model.coverArtUrlFromStreamPath(rawPath, 300),
  "https://music.example.com/rest/getCoverArt?c=cliamp&id=rrH30XR3&s=SALT&t=TOKEN&u=USER&v=1.0.0&size=300")
check("cover art refuses plaintext", Model.coverArtUrlFromStreamPath("http://music.example.com/rest/stream?id=1&u=a&t=b&s=c", 300), "")
check("cover art of a local file", Model.coverArtUrlFromStreamPath("/tmp/x.flac", 300), "")
check("cover art of nothing", Model.coverArtUrlFromStreamPath("", 300), "")

check("format=raw is not transcoded", Model.transcodedFromPath(rawPath), false)
check("another format is transcoded", Model.transcodedFromPath("https://music.example.com/rest/stream?id=1&format=mp3"), true)
check("no format is unknown, not a transcode", Model.transcodedFromPath(n.path), null)
check("a local file is not transcoded", Model.transcodedFromPath("/tmp/x.flac"), false)

// PipeWire publishes the stream rate as a period, so 1/44100 means 44100 Hz.
check("node.rate parses", Model.rateFromNodeProps({ "node.rate": "1/44100" }), 44100)
check("node.rate 96k", Model.rateFromNodeProps({ "node.rate": "1/96000" }), 96000)
check("missing node.rate is zero", Model.rateFromNodeProps({}), 0)
check("malformed node.rate is zero", Model.rateFromNodeProps({ "node.rate": "44100" }), 0)
check("null props is zero", Model.rateFromNodeProps(null), 0)

// pactl list short sinks, tab separated: id, name, driver, format, state
check("pactl rate parses", Model.sinkRateFromPactl("55\talsa_output.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 44100Hz\tRUNNING"), 44100)
check("pactl rate 48k", Model.sinkRateFromPactl("55\tx\tPipeWire\ts32le 2ch 48000Hz\tIDLE"), 48000)
check("pactl garbage is zero", Model.sinkRateFromPactl("nonsense"), 0)
check("pactl empty is zero", Model.sinkRateFromPactl(""), 0)

// omarchy-audio-sink-availability, one sink per line, name then a 0 or 1.
check("availability marks a live sink", Model.parseSinkAvailability("alsa_output.x\t1"), { "alsa_output.x": true })
check("availability marks a dead sink", Model.parseSinkAvailability("hdmi.y\t0"), { "hdmi.y": false })
check("availability handles both", Model.parseSinkAvailability("a\t1\nb\t0"), { a: true, b: false })
check("availability ignores junk", Model.parseSinkAvailability("nonsense\n\n"), {})
check("availability of nothing", Model.parseSinkAvailability(""), {})

// One NDJSON frame from `cliamp visstream`.
check("bands parse", Model.parseBands('{"visualizer":"Bars","bands":[0.93,0.81,0.62]}'), [0.93, 0.81, 0.62])
check("bands clamp above one", Model.parseBands('{"bands":[1.4,-0.2]}'), [1, 0])
check("a frame without bands yields nothing", Model.parseBands('{"ok":false,"error":"x"}'), [])
check("garbage yields nothing", Model.parseBands("not json"), [])
check("empty yields nothing", Model.parseBands(""), [])

const lists = Model.playlistRows([{ id: "5xC", name: "All songs", provider: "navidrome", track_count: 731 }, { name: "no id" }], "navidrome")
check("a playlist row", lists, [{ kind: "playlist", provider: "navidrome", id: "5xC", name: "All songs", artist: "", track: null }])
const albums = Model.albumRows([{ id: "7LI", name: "Discovery", artist: "Daft Punk" }, { id: "8MI", name: "Homework", artist: "Daft Punk" }], "navidrome")
check("an album row", albums[0], { kind: "album", provider: "navidrome", id: "7LI", name: "Discovery", artist: "Daft Punk", track: null })
const song = { path: "https://x/rest/stream?id=1", title: "One More Time", artist: "Daft Punk", provider_meta: { "navidrome.id": "1" } }
check("a song row keeps the whole track", Model.songRows([song, { title: "no path" }], "navidrome"),
  [{ kind: "song", provider: "navidrome", id: "", name: "One More Time", artist: "Daft Punk", track: song }])
check("no items is no rows", [Model.playlistRows(undefined, "x"), Model.albumRows(null, "x"), Model.songRows([], "x")], [[], [], []])
check("an empty query keeps everything", Model.matchRows(albums, "  ").length, 2)
check("words match across name and artist", Model.matchRows(albums, "PUNK disc").map(function (r) { return r.name }), ["Discovery"])
check("no match is empty", Model.matchRows(albums, "zzz"), [])

// `omarchy bar set <id> <key> true` stores the string, not the boolean, without --json.
check("the string the bar CLI writes counts as true", Model.asBool("true", false), true)
check("and its opposite counts as false", Model.asBool("false", true), false)
check("a real boolean is passed through", Model.asBool(true, false), true)
check("an unset setting takes the fallback", Model.asBool(undefined, true), true)
check("anything else takes the fallback", Model.asBool("yes", false), false)

check("the latency helper output parses", Model.latencyMs("167\n"), 167)
check("an unknown latency is zero, which compensates nothing", Model.latencyMs("0"), 0)
check("garbage latency is zero", Model.latencyMs("what"), 0)
check("a negative latency is refused", Model.latencyMs("-40"), 0)

const lyricsResult = { synced: true, lines: [{ start: 30.23, text: "One more time" }, { start: 33.5, text: "Celebrate" }, { start: 37, text: "and dance so free" }] }
const lines = Model.parseLyrics(lyricsResult)
check("lyrics parse", lines.length, 3)
check("a lyric keeps its timestamp", lines[0], { start: 30.23, text: "One more time" })
check("lyrics without timing are not used", Model.parseLyrics({ synced: false, lines: [{ start: 0, text: "x" }] }), [])
check("an empty line is dropped", Model.parseLyrics({ synced: true, lines: [{ start: 1, text: "" }] }), [])
check("a refusal yields no lyrics", Model.parseLyrics({}), [])
check("nothing yields no lyrics", Model.parseLyrics(null), [])

check("before the first line nothing is active", Model.activeLyricIndex(lines, 10), -1)
check("the first line activates on its timestamp", Model.activeLyricIndex(lines, 30.23), 0)
check("the line being sung is the last one started", Model.activeLyricIndex(lines, 35), 1)
check("the final line stays active to the end", Model.activeLyricIndex(lines, 900), 2)
check("no lyrics means no active line", Model.activeLyricIndex([], 5), -1)
check("a missing list is not an error", Model.activeLyricIndex(null, 5), -1)

check("bit-perfect needs the source rate to agree",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: true, text: "FLAC 44.1 kHz · bit-perfect" })

check("an unknown source rate stops short of the claim",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("cliamp resampling the file is named",
  Model.verdict({ sourceRate: 48000, streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "48 → 44.1 kHz · cliamp resampled" })

check("resampled names both rates",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "44.1 → 48 kHz · resampled" })

// The measured trap: a force was requested, this DAC has no 88.2, PipeWire silently
// lands on 96, and only the requested rate reveals that the DAC is what refused.
check("nearest-rate substitution is named",
  Model.verdict({ streamRate: 88200, sinkRate: 96000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 88200 }),
  { ok: false, text: "88.2 → 96 kHz · output has no 88.2" })

// Same rates, but nothing was forced, so the DAC is not the thing to blame.
check("an unforced mismatch does not blame the DAC",
  Model.verdict({ streamRate: 88200, sinkRate: 96000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 0 }),
  { ok: false, text: "88.2 → 96 kHz · resampled" })

check("bluez codec is named", Model.bluetoothCodecLabel({ "api.bluez5.codec": "sbc_xq" }), "SBC-XQ")
check("aac is named", Model.bluetoothCodecLabel({ "api.bluez5.codec": "aac" }), "AAC")
check("an unknown codec still shows", Model.bluetoothCodecLabel({ "api.bluez5.codec": "wibble" }), "WIBBLE")
check("a wired sink has no codec", Model.bluetoothCodecLabel({ "node.name": "alsa_output.x" }), "")
check("no props, no codec", Model.bluetoothCodecLabel(null), "")

// A2DP re-encodes, so matching the rate would still not make it bit-perfect.
check("a bluetooth link is called lossy, not merely resampled",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "", requestedRate: 44100, lossyLink: "SBC-XQ" }),
  { ok: false, text: "44.1 kHz · SBC-XQ · lossy" })

check("even matched rates over bluetooth are not bit-perfect",
  Model.verdict({ streamRate: 48000, sinkRate: 48000, unityGain: true, transcoded: false, codec: "FLAC", requestedRate: 0, lossyLink: "AAC" }),
  { ok: false, text: "48 kHz · AAC · lossy" })

// AirPods on SBC-XQ hold the link at 48 kHz, so a 44.1 track is refused the same way.
check("a wired output that refuses a rate is still named",
  Model.verdict({ streamRate: 44100, sinkRate: 48000, unityGain: true, transcoded: false, codec: "", requestedRate: 44100 }),
  { ok: false, text: "44.1 → 48 kHz · output has no 44.1" })

// A force that the sink honoured is not a substitution either.
check("an honoured force reports bit-perfect",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, eqFlat: true, transcoded: false, codec: "FLAC", requestedRate: 44100 }),
  { ok: true, text: "FLAC 44.1 kHz · bit-perfect" })

check("EQ breaks it even when rates and gain are right",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, eqFlat: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · EQ applied" })

check("an unmeasured stage is not named, it is just volume",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · volume applied" })

check("cliamp's own gain is named, because the panel slider cannot correct it",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, playerUnity: false, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · cliamp volume applied" })

check("a known player gain at unity blames the output stage",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: false, playerUnity: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · output volume applied" })

check("a moved player gain blocks the claim even if the caller says unity",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: false, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · cliamp volume applied" })

// The claim is only made when every condition was read, so an unread one stops short.
check("an unread gain stops short of the claim rather than naming a stage",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, eqFlat: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("an unread EQ stops short of the claim",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, transcoded: false, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("an unread transcode flag stops short of the claim",
  Model.verdict({ sourceRate: 44100, streamRate: 44100, sinkRate: 44100, unityGain: true, playerUnity: true, eqFlat: true, codec: "FLAC" }),
  { ok: false, text: "FLAC 44.1 kHz · no resampling after cliamp" })

check("a transcoded stream can never be bit-perfect",
  Model.verdict({ streamRate: 44100, sinkRate: 44100, unityGain: true, transcoded: true, codec: "MP3" }),
  { ok: false, text: "MP3 · transcoded by server" })

check("unknown rates say nothing",
  Model.verdict({ streamRate: 0, sinkRate: 0, unityGain: true, transcoded: false, codec: "" }),
  { ok: false, text: "" })

check("zero time", Model.formatTime(0), "0:00")
check("one minute 47", Model.formatTime(107), "1:47")
check("over an hour", Model.formatTime(3723), "1:02:03")
check("negative is clamped", Model.formatTime(-5), "0:00")
check("fractional seconds floor", Model.formatTime(107.9), "1:47")
check("non-numeric is zero", Model.formatTime("x"), "0:00")

check("error whitespace collapses", Model.elideError("a\n\n  b"), "a b")
check("long error is cut", Model.elideError("x".repeat(300)).length, Model.MAX_ERROR_CHARS)
check("empty error stays empty", Model.elideError(""), "")

console.log(failures === 0 ? "all model tests passed" : failures + " failing")
if (failures > 0) process.exit(1)
