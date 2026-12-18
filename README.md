# Omarchy Cliamp Panel

**Originally created by [GM (@thisisgm)](https://github.com/thisisgm) as
[omarchy-cliampui](https://github.com/thisisgm/omarchy-cliampui).** This is a fork that
makes it work with cliamp 3. The idea, the design, the screenshots and most of the code
are GM's. If you like it, star the original and [support GM](#support).

## What changed from the original

The original was written for cliamp 1. cliamp 3 replaced the way other programs talk to
it and refuses the old requests, so play, pause, skip and lyrics stopped working. This
fork was tested with cliamp 3.0.2 and Navidrome. It does not support cliamp 1 or 2.

| | Original | This fork |
| --- | --- | --- |
| cliamp version | 1 | 3 |
| Track changes | asks cliamp every few seconds while open | cliamp sends each change |
| Library | a helper script calls the server with cliamp's login token | cliamp does the searching |
| Playlists | those saved in cliamp | those saved in cliamp and in Navidrome |
| Playing from the library | writes a playlist file that holds the token | writes no file |
| Picking a song | replaces the queue | adds it to the queue and plays it |
| Seeking in Navidrome tracks | not possible | works |
| Cover art | worked out from the stream address | given by cliamp, with the old way as a fallback |
| Rate following | on by default | off by default, because it affects every application |

**Removed:** relaunching cliamp at a track's native sample rate, and the scripts behind it.

**Not tested yet with cliamp 3:** the optional background daemon, switching the output and
the volume slider.

**Plugin id:** `io.github.palashisback.cliampui`, so it installs separately from the
original. Enable only one of them.


[cliamp](https://www.cliamp.stream/) in the Omarchy bar: what is playing, where it is
routed, and whether the audio reaching your DAC is bit-perfect.

![Cliamp panel](docs/panel-playing.png)

The last one is the reason this exists. Nothing else on the machine can tell you that
a 44.1 kHz track is being quietly resampled to 48 kHz before it reaches the speakers,
which is what PipeWire does by default to everything.

## Features

- **Now playing** with album art, artist and album, straight from cliamp's MPRIS
  interface, so it costs nothing while the panel is shut.
- **A live level meter** driven by PipeWire's own peak data, not by a second process.
- **Transport**: play, pause, next, previous, shuffle and repeat, plus a scrubber that
  hides itself for live radio, which cannot be seeked.
- **Output routing** per application. Switching here moves cliamp's own stream and
  leaves the system default alone, so your notifications keep going where they were.
- **A signal verdict** that only says "bit-perfect" when it really is, and otherwise
  names the specific thing in the way.
- **Rate following**, off by default: the audio graph is retuned to the track's sample
  rate while cliamp plays, and released the moment it stops.
- **The line being sung**, one line under the analyzer, resolved by cliamp and read off
  the same socket. It is offset by the real output latency, so it lines up with what
  you hear rather than with what has been decoded.

## The signal line

Three conditions must all hold before the words "bit-perfect" appear:

1. The server sent the original file. Set `format = "raw"` under `[navidrome]` in
   `~/.config/cliamp/config.toml` to ask for it. Without that the panel cannot tell, and
   says `no resampling after cliamp` instead of `bit-perfect`.
2. The sink rate equals the stream rate, read back from the sink after any change,
   never assumed from the rate that was requested.
3. Gain is unity. cliamp must be at 0 dB, because any attenuation alters samples.
4. The EQ is flat. All ten bands must be zero, since any lift or cut is DSP. cliamp
   labels an untouched EQ "Custom", so the panel reads the band values and ignores the
   preset name. Set it with `cliamp eq Flat`.

| What you see | What it means |
| --- | --- |
| `FLAC 44.1 kHz · bit-perfect` | samples reach the DAC untouched |
| `44.1 → 48 kHz · resampled` | the graph is at a different rate |
| `88.2 → 96 kHz · output has no 88.2` | the rate was requested and the hardware substituted another |
| `44.1 kHz · SBC-XQ · lossy` | a Bluetooth sink, which re-encodes and can never be bit-perfect |
| `FLAC 44.1 kHz · EQ applied` | a band is lifted or cut, so the samples are processed |
| `FLAC 44.1 kHz · volume applied` | rates line up but a gain is being applied |
| `MP3 · transcoded by server` | the file was re-encoded before it ever arrived |

That third row matters more than it looks. Asking PipeWire for a rate the DAC does not
have lands on the nearest one it does, silently. The verdict is therefore always read
back from the sink, so the panel cannot claim a route it did not get.

## Keyboard

| Key | Action |
| --- | --- |
| `space` / `enter` | play or pause, or pick a device when the output list is open |
| `n` / `b` | next and back |
| `j` / `k` / `up` / `down` | move the cursor when a list is open |
| `h` / `l` / `left` / `right` | seek 5 seconds. Inert on live radio |
| `o` | open and close the output list |
| `s` | shuffle |
| `r` | repeat |
| `p` | toggle rate following |
| `/` | open the library, which puts the keyboard in the search field |
| `f` | start cliamp in a terminal, only when nothing is running |
| `esc` | close |

Opening the library hands the keyboard to its search field, and while that field has
focus the panel stops watching keys at all: every key in the table above goes to the
field instead, so typing a name with a space or an `s` in it searches rather than
pausing and shuffling. The field answers four keys itself: `up` and `down` move the
cursor, enter plays the highlighted row, and `esc` hands the keyboard back to the
panel, where a second `esc` closes it.

Left click opens the panel, right click plays or pauses without opening it.

## Requirements

- `cliamp` on `PATH`
- PipeWire, with `pw-metadata` and `pactl` available, both of which ship with it
- `omarchy-audio-sink-availability`, part of Omarchy, used to hide outputs with
  nothing plugged into them
- `foot`, used only to start cliamp when nothing is running

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| Seconds between status refreshes | 2 | polls only while the panel is open |
| Match the audio graph rate to the track | off | see the warning below |
| Lyric timing trim in milliseconds | 0 | added on top of the measured output latency |
| Hide the icon when cliamp is not running | on | |
| Path to cliamp | empty | empty means find it on `PATH` |

## Notes worth reading once

**It can run headless.** The optional `cliamp-daemon.service` keeps a daemon alive across logins, so
closing a terminal never stops the music. Pick a saved playlist from the panel's
Library section and it plays with nothing else open.

**The unit is sandboxed.** `cliamp-daemon.service` runs under `UMask=0077` with a
read-only system and home, writable only in `~/.config/cliamp`, and all of
`$XDG_RUNTIME_DIR`. What keeps the log,
the history file and the saved playlists private is the mode of `~/.config/cliamp`
itself: nothing inside a directory nobody else can enter is reachable whatever its own
mode says. The `chmod` at the end of Install is what puts it there, since `cliamp setup`
creates the directory before the unit ever starts and systemd leaves the mode of a
configuration directory it did not create alone. The umask is the second layer, and it
covers what the daemon creates rather than what a cliamp TUI creates in a terminal under
your login umask.

**The library is browsed through cliamp.** The panel asks cliamp for the playlists,
albums and songs over its socket, so it never contacts the server for them and never
handles your password. The stream and cover addresses cliamp reports do carry a salted
Subsonic token. The panel uses them to load the cover and to read the track's sample
rate, and writes them nowhere.

**One field searches songs, albums and playlists.** Rows are tagged with what they are.
Songs are searched by the server. Playlists and albums are matched by name and artist. A
playlist or an album replaces the queue. A song is added to the queue and plays at once.

**cliamp is only launched when nothing is running.** It allows one instance per user,
so starting it while the daemon holds the socket would create a second, IPC-less copy
this panel cannot see. The Start row therefore appears only when the socket is free.

**Lyrics are cliamp's, not this plugin's.** cliamp resolves them from embedded tags,
then LRCLIB, then NetEase, and answers `lyrics.get` on its socket with a list of
timestamped lines. The panel only draws them, so nothing here reaches the network and
a track with no lyrics shows no line at all.

**Lyrics are shifted to match the sound, not the decoder.** cliamp reports the position
it has decoded to, and PipeWire reports how far behind that the sink is: about 167 ms
over A2DP on this machine, against roughly nothing on the built-in output. That much is
subtracted automatically and re-read whenever the output changes. A headset also buffers
on the far side of the radio, where no host can measure it, so if the words still run
ahead of what you hear, add the difference with the lyric timing trim in settings.

**Live radio cannot be scrubbed.** cliamp says for each track whether it can seek, and
the progress bar and the seek keys follow that.

**The volume slider moves cliamp's PipeWire stream, not cliamp's own gain.** It is the
same thing the stock audio panel moves for `PipeWire ALSA [cliamp]`, so it changes only
this application and leaves the system volume alone. cliamp itself stays at 0 dB. Any
attenuation alters samples wherever it is applied, so anything under 100 percent costs
the bit-perfect verdict and the signal line says `volume applied`. Right click the
slider to return to unity.

![The output list open on the two devices, with the one in use ticked](docs/panel-output.png)

**Rate following affects every application, not just cliamp.** The sample rate belongs
to the whole audio graph. While your music plays at 44.1 kHz, a browser playing 48 kHz
audio is the thing being resampled instead. It is released as soon as playback stops,
so the effect lasts exactly as long as the music. It is off unless you turn it on in
settings.

**Bluetooth can never be bit-perfect, and that is not a Linux limitation.** A2DP
carries SBC, AAC and similar, all lossy. AirPods offer only SBC, SBC-XQ and AAC, so
there is no lossless path to them from any operating system. Apple does not send
lossless over Bluetooth either; only AirPods Max on a wired USB-C connection carries
it. The panel names the codec in use so you can pick the least-bad one with the
Bluetooth settings, but none of them will earn a bit-perfect verdict.

**Enable this or the stock Media widget, not both.** They will both show the same track.

**A hard shell crash can leave the graph rate forced.** The panel releases it on a
clean shutdown, and the setting is session scoped, so restarting PipeWire clears it:

```bash
systemctl --user restart pipewire
```

## Install

```bash
omarchy plugin add https://github.com/palashisback/omarchy-cliamp-panel --enable
omarchy bar put io.github.palashisback.cliampui --section right
```

`omarchy plugin add` is what keeps `omarchy plugin update` able to manage the copy
afterwards. A hand cloned folder works but is invisible to that command.

Then, once, point cliamp at your library:

```bash
cliamp setup
```

That is all you need if you play music from the cliamp window. To keep music playing with
no window open, run the daemon instead. Only one cliamp can run at a time, so close the
window first. This unit is carried over from the original and has not been tested with
cliamp 3 yet.

```bash
install -Dm644 ~/.config/omarchy/plugins/io.github.palashisback.cliampui/cliamp-daemon.service ~/.local/share/systemd/user/cliamp-daemon.service
systemctl --user daemon-reload
systemctl --user enable --now cliamp-daemon.service
chmod -R go= ~/.config/cliamp
```

The `chmod` sweeps what the unit does not: `cliamp setup` and the TUI both run under
your login umask, and systemd sets the directory mode only when it creates the directory
itself, so an install that predates the sandbox keeps its old modes. Run it again after a
long TUI session if you want the files themselves owner-only rather than only unreachable.

`cliamp setup` is what writes your Navidrome server into `~/.config/cliamp/config.toml`.
Without it the provider does not appear in cliamp at all, and the daemon has nothing to
play.

## Removal

```bash
systemctl --user disable --now cliamp-daemon.service
rm -f ~/.local/share/systemd/user/cliamp-daemon.service
omarchy plugin remove io.github.palashisback.cliampui
```

## Development

`Model.js` is pure JavaScript with no QML imports, so it is covered by tests:

```bash
node tests/model.test.mjs
```

The fixtures are lines a running cliamp actually printed, including the 88.2 kHz
substitution this machine performs.

## Support

This plugin is GM's work. If it saved you an afternoon, you can
[sponsor GM on GitHub](https://github.com/sponsors/thisisgm) or
[buy GM a coffee](https://buymeacoffee.com/thisisgm).

## License

MIT, copyright 2026 GM. See [LICENSE](LICENSE). The changes in this fork are under the
same license.
