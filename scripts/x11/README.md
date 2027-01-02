# Isolated Linux video trials

This is a local Group C diagnostic for the [complex benchmark tracks](../../docs/complex-benchmarks.md). Keep the official DuplexCUA Web runner, its containers, data, judge and scores separate. The Linux desktop route uses visible Chromium and Mousepad on an Xorg console. It measures real input, tool use and task outcomes independently.

For the follow-up 10 Hz experiment on speech output versus native tool calls, see [channel analysis](channels.md) and the [per-trial comparison](channels.csv).

For a calibration of the video and pointer paths and the optional 51278 click review, see [visual grounding](grounding.md).

For optional single-image localization and the 1 vs 10 frame probe, see the [GUI-Owl experiment](owl/README.md). Its separately labeled results do not count toward unaided C.

## Offline checks

From the repository root, use the project Node dependencies and a Python environment with the Pillow version pinned in [the RTC requirements](../../FlagDive/rtc/requirements.txt). These tests use synthetic pixels and mocked windows. They require no live display, audio, SSH or model session.

```sh
node --test tests/x11.test.cjs tests/serial.test.cjs tests/pixels-recovery.test.cjs
python3 -B -m unittest discover -s tests -p 'test_x11.py'
```

## Fixture readiness

Install the current fixture on the guest before starting a batch. Each Mousepad launch gets a per-run data directory and in-memory settings. A PID match alone can select a recovery dialog. Before issuing the grant, the fixture checks for the trial document title and usable editor dimensions. Keep rejected setups separate from model attempts and compare initial screenshots when investigating a difference.

## Requirements

Use a disposable VM and account. X11 clients share a display and a malicious client can spoof window properties. Never use a personal desktop, real content, a browser profile with credentials or an untrusted page. Keep only the window manager and settings daemon on the test display. Run the fixture as a non-root, unprivileged user named fdtrial with a private home and Xauthority cookie. Use Xorg :0, depth 24, 1024×768 and the US keymap. The reference VM uses Debian 13 amd64, xfwm4 with compositing off, Chromium, Mousepad, fonts-noto-cjk, xdotool, python3-xlib, python3-av with libx264 and python3-pil with XCB. Copy fixture.py and surface.py to /home/fdtrial/bench. The VM must be idle between trials.

Use the normal FlagDive Node, Pi, RTC virtual environment, gateway and LAN MiniCPM-o configuration on the controller. Set FD_GUEST to an absolute path to your own pinned SSH launcher. It accepts a single remote command as one argument. The relay assumes the operator can run the two fixed guest commands as fdtrial. Do not grant the test account sudo. Prepare a 16 kHz mono PCM16 WAV per task. The Mandarin recordings here used macOS Tingting at 205 words per minute.

- pick — 请在当前页面单击选中杭州这一项，选中后就停。不要解释。
- copy — 请看浏览器的表格，把杭州对应的五位数字填入旁边的空白文本编辑器，按控制加 S 保存文件。只写数字，不要解释。

## One trial

On the reference seat with a private D-Bus session at /run/fdtrial/bus, the operator can use `scripts/x11/run.sh pick /private/path/pick.wav /private/path/fresh-trial`. This also requires permission to start and end the fixture and retrieve its four evidence files as fdtrial. Keep the operator launcher outside version control. A private, short-lived SSH control socket can reduce input latency without relaxing host checks. The wrapper prints the independent grade and calls cleanup on controller failure. Check the guest for an unfinished trial after any connection loss.

For manual setup, use the following steps instead.

On the guest as fdtrial inside the test session, run `python3 ~/bench/fixture.py start pick11 pick`. Choose a fresh run ID for every trial. For the second task use e.g. `copy11 copy`. The fixture shuffles five cities and generates fresh codes. It grants only the windows it just opened for 105 seconds. No scripted steps run during inference.

On the Mac, from the repository root, run:

```sh
node scripts/x11/trial.cjs "$PWD/scripts/x11/relay.sh" /private/path/pick.wav /private/path/pick11
```

Use a fresh output directory. Touch its `stop` file to cancel. Always end the matching trial on the guest after the controller exits, including on failure. Run `python3 ~/bench/fixture.py end pick11` to revoke input, take a final screenshot, score and close only the launched process groups. Preserve before.png, after.png, grade.json and material.json privately with the corresponding controller log.

## Boundaries

The guest checks client identity, foreground, geometry and stacking around capture. X11 BGR pixels become H.264 over the pinned SSH relay to the Mac, then WebRTC to the gateway at 10 Hz. Each model unit accepts up to ten frames. Frames can be held and a stall can abort a trial. The controller sees opaque stamps. No control tree, OCR, DOM, task transcript, clipboard, app API, model fallback or retry audio enters the decision loop. The model receives video, recorded audio and low-level tool receipts. Pi dispatches only native tool calls. XTest posts clicks, Alt+Tab and a limited set of keys. Text and save require focus on the granted editor. A default click receipt confirms dispatch. Optional review also checks for a change near the pointer or a window transition. The judge checks selected color on the final screen or exact bytes on disk, allowing a final LF. Neither audio output nor finish establishes success.

## 2026-12-31 console results

[Per-trial evidence](results.csv) covers two serial batches. IDs 11–15 use [29aa164](https://github.com/flagos-ai/FlagDive/commit/29aa164). IDs 21–25 switch from Python Xlib image reads to Pillow's native XCB capture on Debian, reuse a private SSH connection, and clarify the tool descriptions, including coordinate units and the need to check the result. Both batches start with Chromium in front. The same two WAVs are reused with fresh random data. There are no model reconnects, human interventions, audio replays, planner requests or M4 counter increments. Two setup errors before the first batch (missing single-window stacking metadata and an unsupported schema enum) preceded task audio and are excluded. An independent capture probe and an input calibration do not count as trials.

| Batch | Pick | Copy and save | Trials with native calls | Trials with physical input | Gateway decode | Held slots | P95 capture | P95 slot age |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 11–15 | 0/5 | 0/5 | 2/10 | 1/10 | 9.95 fps | 41/1718 | 52 ms | 116 ms |
| 21–25 | 1/5 | 0/5 | 1/10 | 1/10 | 9.99 fps | 10/2067 | 38 ms | 78 ms |

The service acknowledged 1,717/1,723 and 2,066/2,067 submitted frames respectively. No masked slots were observed. Two first-batch RTC failures include a trial that stopped before the full request arrived. In the second batch seven trials stalled with function markup in the audio transcript and two returned invalid_function_call. Only one received native calls. Three second-batch copy transcripts contained the correct random number. None of those trials issued a native input. No attempt saved a file.

The CSV uses one-based rows. An empty field denotes no applicable measurement. Time offsets start at the end of injected speech. First post means a confirmed input, first change is the first different raw capture received by the controller after a post (any pixel, including a caret), and end is termination of the loop. The stop label is independent of the grade. FC counts native tool events including finish. Acknowledgments include refusals and finish. Markup flags literal function or param tags in the returned audio transcript. A transcript code match means a five-digit token matched the held-out row, including inside tags. No transcript is executed or used to score a saved file.

Decode rate uses the sum of gateway frame count differences divided by summed first-to-last decode intervals. Held slots re-use a capture. The capture measurement covers a request from the Mac through receipt of a compressed frame. Slot age runs from Mac receipt until the slot report, excluding guest capture and model processing. These times cannot be read as model decision latency. The service acknowledges image receipt, without exposing raw internal generation. In a separate moving-bar probe, 53/53 consecutive raw capture pairs changed, 51 slot reports had 44 distinct JPEG lengths and 50 frames were acknowledged before manual stop. This probe tests delivery only.

In pick13 a click missed all options, followed by finish. In pick22 an early call was rejected while speech was still arriving. After speech the model clicked a gap at normalized (500,425), then clicked (500,265) on a new decision. The selected row first changed 4.726 s after speech. The model described its first click as selecting a different city, which the capture did not corroborate. In copy22 the correct random number occurred inside a type tag in the audio transcript. There was no native call and the file stayed empty. These examples motivate separate diagnostics for invalid calls, transcript leakage, action accuracy and false completion. This sample cannot isolate the effect of any individual change or establish a general success rate.

## Paired X11 trials on two Realtime profiles

The default `legacy` profile still uses the existing gateway on loopback port 51277 and requires explicit item acknowledgments. For `omni`, make the separate native service available on gateway loopback port 51278. Install the checked-out [receiver](../../FlagDive/rtc/peer.py) next to the normal receiver under a distinct name. Use the existing RTC dependencies. For example, from the repository root on the Mac, with the standard gateway directory:

```sh
scp -o StrictHostKeyChecking=yes FlagDive/rtc/peer.py "$FLAGDIVE_GATEWAY":.local/share/flagdive-rtc/peer-omni-v4.py
```

Use the existing skycpm-rtc directory instead on older installations. Update both guest Python files before pairing. Start from an idle disposable seat, with no desktop panels or other windows. The profile accepts no arbitrary endpoint. A missing receiver or a failed 10 FPS negotiation stops the attempt.

Keep v3 for rollback with the previous client. The v4 Omni receiver accepts one fixed focus reminder independently of the ordinary receipt reminder. A posted click or app switch must have changed the observed window, with a matching consumed receipt. The client waits two completed units at the 1000 ms setting, checks the current view and pending calls, and requests a new decision only if idle. An intervening window change, cancellation, newer proposal or expired receipt retires the request. No reminder supplies an action, task text or expected result. Look for `receipt.remind` with `focus: true` in the local event log.

The v4 receiver also accepts one fixed `rtc.retry` marker per Omni session. After a negative receipt is consumed, a fresh view and an idle unit can trigger a new decision. Early proposals refused during speech first wait for the speech boundary marker and three quiet media seconds. See `receipt.retry`. The client never resends the old arguments. A newer proposal, cancellation or change of scope supersedes the pending check.

During return-channel backpressure, pending inputs are retired, new actions are refused and capture continues. At nine outstanding slots the recorded Omni sender can hold PCM and slot requests for up to one second while old confirmations drain. It resumes at the current image without an audio burst. Only a recent, unmasked, non-repeated slot can re-enable input. Inspect `rtc.backpressure`, `rtc.pacing_resumed` and `rtc.caught_up` independently. A stalled return, unverified write or incomplete drain still fails the trial.

```sh
scripts/x11/run.sh copy "$wav" "$out/control"
FD_PAIR_FROM="$(cat "$out/control/trial-id")" FLAGDIVE_X11_PROFILE=omni \
  scripts/x11/run.sh copy "$wav" "$out/candidate"
cmp "$out/control/material.json" "$out/candidate/material.json"
```

Choose a fresh directory per arm. Reverse the order on subsequent pairs by setting the profile on the first command instead. The guest reuses only the shuffled cities and numbers, validates them and creates a fresh browser profile, editor file, window grant and judge. No previous session, model output or input action is replayed. Use the same task and recording for both arms. Do not publish raw evidence directories.

The Omni profile keeps the X11 video-only Pi policy. Deploy the v2 receiver above before using either native clock. A logged `speech.reconsider` requests a new model decision after speech, without releasing an earlier action. The gateway adds event IDs and audio sample positions on the original PCM clock. The client derives the post-audio schema from the same allowed tools and asks the model to wait for results. The original native endpoint left tool outputs unconfirmed. With the [51278 receipt patch](receipts.md), the client negotiates explicit acceptance and consumption events. A local submission alone cannot prove consumption. The next independent tool proposal still needs the normal speech, input, window, freshness and post-action checks. At drain, at most one zero-duration terminal unit at the exact end of the stream is allowed. It advances neither the sample clock nor the decision count. Score file bytes and final pixels separately from calls and finish events. This compares complete profiles, including prompts and backend behavior.

See the [paired native Omni comparison](paired.md) for real-desktop results and limitations.

## Scheduling and grading native Omni trials

The Omni profile now keeps the original WAV and uses its length to place the end of the recorded command away from a one-second media boundary. When the fractional duration is below 150 ms or above 750 ms, it adds 500 ms of silent PCM after the one-second warmup. This is a recorded-input experiment. The controller logs the actual prefix in `speech.timing`. For a control on the original clock, set `FLAGDIVE_X11_CLOCK=original`. Do not add a separate prefix to the input WAV. No command recognized while the user is still speaking can be posted later.

The [serial dispatcher](../../FlagDive/plugins/computer/serial.cjs) allows one Pi execution plus at most three pending proposals for up to 2.2 seconds each. It rechecks the observed window and epoch after each action. Queued coordinates, an extra switch after a focus change and a save with no prior edit are refused. A mask, cancellation or failed predecessor retires dependent calls. The existing X11 authorization and post-action observation still apply. The media stream has no execution barrier.

On Omni, the model can request verification. A visible change is only a reason to check. A local finish reply never asserts task success. After revocation, the wrapper runs [verify.cjs](verify.cjs) against the independent guest grade and action log. Inspect `verification.json` for the following outcomes.

- `exact` scores the final screen or saved bytes even if the transport failed.
- `verified` also requires the matching physical action, observation, complete frame acceptance and clean controller close.
- `done` additionally requires a model finish that reached verification. An idle close with a correct file can be verified without being marked done.

For older profiles use their independent grade files. Do not count raw tool calls or an accepted request for verification as success. The validator runs outside the decision loop and never sends the answer back to the model.

See the [serial execution and timing results](serial.md) for the matched 51278 runs.

## Native tool receipts on 51276

Use `FLAGDIVE_X11_PROFILE=native76` for a native service on gateway loopback port 51276. This opt-in X11 profile uses the same serial dispatcher, 10 Hz video, aligned recording clock, five function definitions and external verifier as the Omni trials above. It requires explicit consumption events for every submitted tool result. The tested service rejected both `session.instructions` and `session.sglang.post_audio_instructions` during setup. This profile omits both and uses the original audio packet format. No speech or transcript is treated as an action.

Provide your own authorized route to the model on the gateway. Install the matching receiver under a separate filename in the same directory as the default receiver. For example, with the standard directory and the guest launcher configured as above:

```sh
scp -o StrictHostKeyChecking=yes FlagDive/rtc/peer.py "$FLAGDIVE_GATEWAY":.local/share/flagdive-rtc/peer-native76-v1.py
FLAGDIVE_X11_PROFILE=native76 FD_PAIR_FROM="$(cat "$out/candidate/trial-id")" \
  scripts/x11/run.sh copy "$wav" "$out/native76"
cmp "$out/candidate/material.json" "$out/native76/material.json"
```

A missing receiver, unavailable service or incompatible session fails the attempt. The client never falls back to an alternate port. Distinguish setup failures before audio input from failures after speech starts. Real-time image acceptance is independent of tool result consumption and final task verification.

See the [paired 51276 and 51278 trial results](native76.md) for capability and timing differences.

See [explicit FC receipts on 51278](receipts.md) for the negotiated update, matched measurements and remaining stalls.

## Isolate click review on 51278

Use the same guest and controller revision for both trials below. Set `wav` to the recorded command and `out` to a private parent directory with unused trial names. Both arms use the same input timing, tool schema and popup guard for keyboard input. Only the second enables pointer readback, local pixel comparison and feedback for corrections.

```sh
FLAGDIVE_X11_PROFILE=omni FLAGDIVE_X11_GROUNDING=0 \
  scripts/x11/run.sh pick "$wav" "$out/baseline"
FD_PAIR_FROM="$(cat "$out/baseline/trial-id")" \
  FLAGDIVE_X11_PROFILE=omni FLAGDIVE_X11_GROUNDING=1 \
  scripts/x11/run.sh pick "$wav" "$out/review"
cmp "$out/baseline/material.json" "$out/review/material.json"
cat "$out/baseline/verification.json" "$out/review/verification.json"
```

Repeat with `copy`, its own WAV and fresh output paths. Compare `exact` (final selection or file), `verified` (also matched actions and clean transport) and `done` (also a model finish request) separately. This isolates the flag on the current build. The [historical comparison](grounding.md) used different commits for the three arms.

For the optional 10 FPS short-unit comparison, see the [isolated service and gateway instructions](../../deploy/sglang-omni/README.md#isolated-native-unit-experiment). The X11 control keeps its one-second clock by default.

[Native cadence measurements](cadence.md) compare 1000, 500, 200 and 100 ms processing windows on the same 10 FPS tasks, with a separate randomized receipt test.

## Execution and teardown on the Omni path

Install the current `surface.py` on the disposable seat before starting. After an observed foreground transition a click can return `focused` when its pixels do not visibly change. The click must land inside the active write grant and mapped keyboard focus must belong to that client before the click and at both follow-up samples. Only a model-proposed edit can resume directly from that queue. The guest checks keyboard focus again before the edit. No selection, file write or task completion is inferred from focus. A true miss or an obstruction still retires dependent actions.

Five outstanding frame confirmations suspend input and invalidate old proposals. The sender keeps its 10 Hz clock with at most nine outstanding slots. Delayed confirmations are marked retired until a recent unmasked frame arrives with at most one other slot pending. The normal frame age, guest freshness and local skew checks for input still apply. Inspect `rtc.backpressure`, `rtc.caught_up` and the frame's `retired` flag separately from decoded FPS.

The save response reports only that the shortcut was sent. The independent judge still checks the final file. After the service consumes a model-requested verification, one additional empty `finish` with a new ID during drain can be logged as `finish.retired`. It never reaches Pi or receives a synthetic acknowledgment. A late mutation, repeated ID, nonempty arguments or another call still fails closed.

## Optional document keyboard on the live link

The isolated X11 runner also supports an opt-in native focus check for an
editor with a single writable document. Install `python3-gi`,
`gir1.2-atspi-2.0`, `at-spi2-core` and the GTK accessibility bridge in
the guest. Start the applications and the writer on the same private
session bus. Update the guest copies of `surface.py` and
`document_focus.py` together. Keep the default profile as a separate
control. Select this profile only on a dedicated editor seat.

```sh
FLAGDIVE_X11_PROFILE=omni FLAGDIVE_X11_KEYBOARD=1 \
  scripts/x11/run.sh copy /private/path/copy.wav /private/path/fresh-keyboard-run
```

This profile advertises switch, literal typing, restricted editing keys
and finish. It disables pointer actions, other decision models and
grounding. It uses 10 Hz video, the 1000 ms Omni unit, Pi and one writer
process for the lifetime of the input grant. The model still has to
issue each action. A fresh check before XTest requires the granted editor
to own keyboard focus, a single visible, enabled, editable multiline text
receiver in its active frame, and a valid window stamp. A window switch
can originate in the read-only window. No control names, text values or
application labels are requested. An unavailable accessibility service
does not grant write access.

After opening `--document-input isolated`, the operator replies `ready`.
The controller sends one JSON line with an incrementing serial and a
command. Each response has that serial and one of `sent`, `denied` or
`obstructed`. Disconnects, invalid receipts and timeouts end the writer.
There is no automatic resubmission. The separate file judge still runs
after revocation. The keyboard authorization check cannot prove the
requested file contents or make a multi-key XTest operation atomic.
The display must stay dedicated to the test.

For the separate stepwise screenshots and text instructions see
[document control](../../benchmarks/document-control.md).

For a separate action-only experiment set `FLAGDIVE_X11_ACTION_ONLY=1`
in addition to the document keyboard and Omni options. The negotiated
session continues accepting audio and video, with spoken generation
suppressed for the bounded run. A missing grant aborts the session.
The normal voice setting is unchanged.
