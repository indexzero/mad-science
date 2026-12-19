---
project: curtain
stage: 1
status: "built, stage 1 (owner verification pending)"
---

# curtain

## Escape hatch

**For local development**, run this from the package directory:

```sh
swift run -c debug curtain
```

After five seconds of inactivity, the debug build covers each display,
including the menu bar and Dock, and hides the pointer. Its windows sit
one level above screen-saver-level overlays such as Wispr Flow's panel.
Press **Escape** or **Command-Q** while a curtain window is focused to quit
the process. To test the regular dismissal behavior, hold Control-Option-Command-U
for two seconds. That drops the curtain and keeps the process running.

**If the app stops responding**, press **Option-Command-Escape**, select
**curtain**, and click **Force Quit**. You can also use **Command-Tab**
to switch to the launching terminal and press **Control-C**. When you
switch away, the debug curtain yields the display and pointer to the
other app. The debug build uses local window events.

If the release LaunchAgent is loaded on the same Mac, unload it once before
starting the debug build:

```sh
launchctl bootout "gui/$(id -u)/family.curtain"
```

This stops the agent for the current login. Its installed plist can load it
again at the next login. To remove the login installation, use
`bash scripts/uninstall-agent.sh`.

**For the production kiosk**, the release build blocks system input while the
curtain is up and disables Force Quit. Keep SSH available for a production
test. From a session logged in as the account running the agent, the same
`launchctl bootout` command stops the app and its automatic restart.

## What it does

curtain is one resident macOS app for a family Mac with kid accounts.
The release build waits five minutes without input, then raises a black window on every
display and swallows every input event. The curtain drops only when
Control-Option-Command-U is held for two seconds. During awake hours,
07:00 to 19:30, it holds a display assertion so the panel stays lit. At
bedtime it releases the assertion and puts the display to sleep. A
`pmset repeat` schedule set once by the owner wakes the Mac at 07:00.

## Build

You need a Swift 6.2 toolchain or newer and macOS 26 or newer.

```sh
swift build -c release
swift test
bash check.sh
```

`check.sh` runs the release build, the Swift tests, and the install and
permission script tests. It exits 0 when all checks pass.

The release binary is at `.build/release/curtain`. Do not run it on a
machine you cannot reach over SSH.

## The Accessibility grant

The input tap needs the Accessibility grant. Without it
`CGEvent.tapCreate` returns nil, the tap is not installed, and the log
says:

```
tap unavailable: grant Accessibility (and Input Monitoring) to curtain
```

The curtain stays up without the tap. The chord still drops it through
the key window. The tap is tried again on every tick, so the grant takes
effect within one tick.

The debug build runs with ordinary window input and needs no Accessibility
or Input Monitoring grant. The following setup is for the release kiosk.

Run `./scripts/permissions.sh --grant installed` in the account that will run
the LaunchAgent. On a fresh account this builds the release executable and
copies it to `~/Library/Application Support/family.curtain/bin/`. Later runs
check that same copy. Run `bash scripts/install-agent.sh` when you are ready
to start Curtain at login.
Confirm `tap installed at HID` or `tap installed at session` in the agent's
error log when the curtain rises. The terminal and LaunchAgent can have
different permission contexts. If the log still says `tap unavailable`,
run `./scripts/permissions.sh --grant installed --input-monitoring`.
Use `./scripts/permissions.sh --verify installed` to check Accessibility from the terminal.

curtain asks for the grant with the system prompt once per process. The
prompt appears at launch, before the curtain rises. The prompt does not
change what the tap does. The grant is bound to the binary. After a
rebuild, check the log line. If the tap is unavailable again, remove the
old entry and add the binary again.

When the tap is installed the log says `tap installed at HID` or
`tap installed at session`. When the tap drops it says `tap uninstalled`.
When the curtain is down and the tap is still installed, for example
after a screen change that left no screen, the next tick uninstalls it
and the log also says `tap uninstalled: curtain is down`.

## The pmset lines

The wake schedule is a system setting. The app never writes it. Set it
once as an administrator. It applies to the whole Mac, not to one
account.

```sh
sudo pmset repeat wakeorpoweron MTWRFSU 07:00:00
```

The time matches the `wake` key, 07:00 by default. If you change `wake`,
run the line again with the new time. The schedule lives in
`/Library/Preferences/SystemConfiguration/com.apple.AutoWake.plist`.

Show the schedule:

```sh
pmset -g sched
```

Show the power assertions. During awake hours, with the curtain up, one
line names `curtain` and the reason `curtain awake hours`. Outside awake
hours no curtain line is present:

```sh
pmset -g assertions
```

Remove the schedule:

```sh
sudo pmset repeat cancel
```

## Install and uninstall

Install in each kid account. Log in as the account and run these commands
from the package directory.

See what the script would write, without writing anything:

```sh
bash scripts/install-agent.sh --print
```

`--print` renders the LaunchAgent plist to stdout with the paths for the
current `$HOME`. It writes no file and runs no `launchctl`.

Install:

```sh
./scripts/permissions.sh --grant installed
bash scripts/install-agent.sh
```

The script copies `.build/release/curtain` to
`~/Library/Application Support/family.curtain/bin/curtain`, writes
`~/Library/LaunchAgents/family.curtain.plist`, unloads an old agent if
one is loaded, loads the new one with `launchctl bootstrap`, and prints
the escape hatch reminder. Run the installer and permission check again
after a rebuild.

To install a binary from another path, pass it as the argument:

```sh
bash scripts/install-agent.sh /path/to/curtain
```

The agent has `RunAtLoad` and `KeepAlive`. It starts at login and
restarts curtain when the process exits. The logs are:

```
~/Library/Logs/family.curtain/curtain.out.log
~/Library/Logs/family.curtain/curtain.err.log
```

The app logs one line per state change to `curtain.err.log`.

Uninstall:

```sh
bash scripts/uninstall-agent.sh
```

The script unloads the agent, removes the plist, and removes the binary
directory. It keeps the logs and the defaults and prints the commands
that remove them (`defaults delete family.curtain`). It does not change
the pmset schedule.

Test the install script without installing anything:

```sh
bash scripts/install-agent.test.sh
```

The test runs `--print` under a temporary `HOME`, compares the output
with the template, and checks that nothing was written. `check.sh` runs
it. Set `CURTAIN_TEST_HOME` to use a directory of your choice.

## Owner checklist

In the kid account on the family Mac, run `./scripts/permissions.sh --grant installed`,
start the agent with `bash scripts/install-agent.sh`, then set the pmset
wake schedule. Keep an SSH session open from another machine for these checks.

- [ ] Bump the mouse and the curtain stays.
- [ ] Hold the chord two seconds and it drops.
- [ ] `pmset -g assertions` shows the assertion only during awake hours.
- [ ] At bedtime the display goes dark within a minute.
- [ ] A scheduled wake lights the panel.

For the last item, set `pmset repeat` to a time a few minutes ahead, let
the display sleep, and watch the panel light up at that time. Then set
the schedule back to 07:00.

## Configuration keys

The app reads the `family.curtain` defaults domain on every tick. A
change takes effect within one tick. A malformed value falls back to the
default for that key and is logged once.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `bedtime` | string `"HH:MM"` | `"19:30"` | the end of awake hours |
| `wake` | string `"HH:MM"` | `"07:00"` | the start of awake hours |
| `idleThresholdSeconds` | float | debug `5`, release `300` | seconds without input before the curtain rises |
| `chordKeyCode` | integer | `32` | the virtual key code of the chord letter (32 is U) |
| `chordModifiers` | array of string | `control`, `option`, `command` | the modifiers of the chord, an exact match |
| `chordHoldSeconds` | float | `2.0` | how long the chord is held |
| `tickSeconds` | float | `1.0` | the poll interval, clamped to 0.2 to 60 |

One example per key:

```sh
defaults write family.curtain bedtime -string "20:30"
defaults write family.curtain wake -string "06:30"
defaults write family.curtain idleThresholdSeconds -float 600
defaults write family.curtain chordKeyCode -int 32
defaults write family.curtain chordModifiers -array control option command shift
defaults write family.curtain chordHoldSeconds -float 3
defaults write family.curtain tickSeconds -float 0.5
```

The modifier names are `control`, `option`, `command`, and `shift`. If
`bedtime` equals `wake`, bedtime is disabled and the assertion is held
whenever the curtain is up. Set a key per kid account: the domain is per
user.

Show the current values, or remove them all:

```sh
defaults read family.curtain
defaults delete family.curtain
```

## Note

`workstation/` in robbinshinds.family is paused. Nothing lands there
until the owner asks. This package is complete on its own: the scripts
above install it, without nix-darwin.
