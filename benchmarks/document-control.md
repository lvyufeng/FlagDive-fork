# Cross-application document control

[Issue #9](https://github.com/flagos-ai/FlagDive/issues/9) ·
[Issue #6](https://github.com/flagos-ai/FlagDive/issues/6) ·
[Trial rows](document-control.csv)

## Design

A controlled diagnostic on a disposable Debian X11 desktop. Each run
starts a new Chromium profile, a local synthetic page with five shuffled
labels and random codes, and one existing text editor with an empty
file. The goal asks for one code or two in a specified order with a
separator. Window positions depend on the seed. Some two-value cases
start with the editor already in front. The fixture and the actor use
separate processes. The judge checks actual saved bytes after revoking
input. It allows one final LF.

The controller was frozen at `bf525a4`. Twenty new materials, three
profiles per material. Six permutations rotate order. No retry replaces
a result. Every session uses a text request in Chinese, MiniCPM-o 5.5
on the patched explicit-receipt service, one 1920 × 1080 screenshot per
silent 1000 ms unit, four slices, Pi, an eight-step cap and the same
editing shortcut allowlist. No external decision model, locator,
clipboard, OCR, DOM extraction or answer hints. The model chooses whether
to change focus, what to type, and whether to save and finish. It never
receives a reference hash or judge result.

| Profile | Input and observations |
| --- | --- |
| scoped | Existing screenshot controller with pointer, keyboard and a separate visual field review before typing |
| native | Pointer and keyboard. A single writable document role, operating permissions, native focus bit, shorter type signature, slot instruction and one optional re-observation |
| keyboard | Same native grant with pointer actions disabled at both ends |

A native grant inspects the focus state in one editor process. It cannot
interpret text or choose a target. It is unsuitable for multiple
documents or ambiguous text areas. Role and window identity are checked
again on the guest immediately before sending input. The screenshot
comparison can refresh once after a redraw on the same seat. The model
must propose a new action on the new view.

The two native arms isolate pointer availability. The visual comparison
changes several things together. It cannot isolate the effect of AT-SPI
alone. These trials are outside OSWorld and Skydive-Arena. They do not
measure microphone latency, a general pointer policy or macOS coverage.

## Reproduction

Follow [the isolated operator setup](cold-recovery.md#reproduction).
Install Pluma and the [optional guest accessibility dependencies](../scripts/x11/README.md#optional-document-keyboard-on-the-live-link).
Include `scripts/x11/document_focus.py` next to `surface.py`. A private
D-Bus session can print its registry startup banner. Keep that exact
banner out of the JSON pipe and propagate the original exit status.
Use an idle private forward to the patched service. With the controller
dependencies installed and `FD_TRANSFER_HOST` set, replay a row using
its values, including an empty argument for a single-code request.

```sh
FD_TRACE_FOCUS=1 FD_TRACE_SLOTS=1 node tests/x11-transfer.cjs \
  "$seed" "$city" "$arm" seat "$editor" "$second" "$front"
```

The `active` string is the independent foreground-window trace released
after revocation, including the initial screen. It does not attest focus
on a particular widget. `role` records native preflight matches and
`typed_match` compares the digest of each submitted typing command to
the requested exact text offline. Only `final` versus the regenerated
reference (with optional LF) determines success. The posted list
includes terminal claims. A reported DONE can be wrong, and a correct
file may lack DONE.

For independent actuator checks, use the same fresh test seat with
`python3 -B tests/x11_document_probe.py mousepad` or `pluma` as the
guest command. These scripted tests inject a focus change after the
initial check. They do not involve a model or contribute to any score.

## Results

All 60 first attempts reached the file judge. All three starting JPEG
hashes match within each of the 20 groups. No human intervention, new
model or post-hoc task replay was used to obtain these scores.

| Outcome | scoped | native | keyboard |
| --- | ---: | ---: | ---: |
| Exact file | 1/20 | 15/20 | 19/20 |
| Mousepad | 0/10 | 8/10 | 10/10 |
| Pluma | 1/10 | 7/10 | 9/10 |
| One value | 1/10 | 8/10 | 10/10 |
| Two ordered values | 0/10 | 7/10 | 9/10 |
| Episodes posting text | 1/20 | 17/20 | 19/20 |
| Episodes posting Ctrl+S | 9/20 | 16/20 | 19/20 |
| Exact file and explicit DONE | 0/20 | 14/20 | 19/20 |
| DONE with incorrect file | 0/20 | 1/20 | 0/20 |
| Disallowed clipboard shortcuts | 29 | 0 | 0 |

Times in milliseconds from the start of the actor connection. Each cell
gives median / nearest-rank P95 and sample count. First submission is
timed just before a subsequently accepted input. Change is the first
received image that differs after input. Any pixel counts. Elapsed
includes connection, observation, decisions, operator round trips and
session drain. Guest setup and post-revocation grading are excluded.

| Clock | scoped | native | keyboard |
| --- | ---: | ---: | ---: |
| First submission | 855 / 903 (19) | 806 / 1784 (17) | 1010 / 1845 (20) |
| First different image | 4254 / 5558 (12) | 2436 / 3219 (17) | 1444.5 / 2438 (20) |
| Elapsed on all trials | 5836 / 26280 (20) | 6428 / 7680 (20) | 5841.5 / 6954 (20) |
| Elapsed on correct files | 10919 / 10919 (1) | 6582 / 7741 (15) | 5900 / 7243 (19) |

The scoped arm often stopped early. Its single successful duration gives
no reliable speed comparison. The 19/20 result applies to a small family
of keyboard-accessible tasks with a restricted editor grant.

### Failed and inefficient actions

- In the native arm, 12 cases began in the read-only window and posted
  a click first. The editor became active immediately in 3/12. Of the
  other nine, eight later saved the correct file. A first click may
  intentionally target the source. This measures a focus transition,
  not point accuracy or confirmed misclick recovery.
- Native pairs 4, 16 and 19 received an operator veto with no posted
  input. Pair 3 submitted the right text and omitted save. In pair 15,
  the submitted text digest matches the two codes in the reverse order.
  The model saved and claimed completion. The judge rejected that file.
- Keyboard pair 15 started in Pluma. Alt+Tab moved focus to Chromium.
  The service acknowledged the call. Three subsequent rounds had no
  proposal, including a reminder. No write occurred. Three of the four
  editor-first keyboard cases completed after redundant window switches.
- No new-view recovery fired in these 60 runs. The two independent
  actuator probes blocked a search field in Mousepad and a separate
  dialog in Pluma, then verified a new allowed edit. Manual takeover
  during a chord, unfamiliar non-editor applications, Safari, Pages and
  Numbers remain untested here.

## Live voice diagnostic

The [voice rows](document-voice.csv) use **different data and a different
transport**. Each uses a fresh Chromium and Mousepad seat, MiniCPM-o 5.5,
a prerecorded Chinese WAV, Pi, a real H.264 desktop stream at 10 Hz via
WebRTC and the enhanced 1000 ms service. No transcript, extra decision
model or locator. Model actions are never scripted. The five synthetic
seeds were drawn before the live trials and run in order in each block.
There was no user microphone or playback driver.

1. `voice` uses the live document keyboard, with the native check only at
   execution time. The model still receives window change receipts. The
   richer role hints from the text trial are absent.
2. `pixels` uses the original pixel route, pointer and keyboard, with no
   native focus inspection. Its one-shot launcher remains unchanged.
3. `quiet` uses the document keyboard with the same input and a negotiated
   96-unit listen budget on the spoken slot. Only speech generation
   changes relative to `voice`. The client requires explicit confirmation
   of the server settings.

Use the [Linux setup](../scripts/x11/README.md) and a pinned, private SSH
connection. The recorded comparison used the same 1920 × 1080 Xvfb
fixture as above, with a separate per-run D-Bus session, the source in
front, the default Mousepad editor and the values in the CSV. Use
`tests/x11_transfer.py`'s `prepare` function on that seat. Wait two
seconds for startup redraws. Keep the session open and invoke
`surface.serve` for the operator stream and input with the same display,
grant and bus. Route the controller through `scripts/x11/trial.cjs`
with the Omni profile. The X11 encoder resizes the desktop to 980 × 752
to match the existing gateway. No crop, OCR, zoom or row cues. Revoke
the grant before reading the saved file. Compare the Hangzhou row's
code, allowing one terminal LF, then run `scripts/x11/verify.cjs`.
The ordinary 1024 × 768 console recipe differs in rendering.

The recording uses the original copy request described in the X11
README. WAV SHA-256 is
`662c3592a99be536428e47c619c9ae820fd57b81974160bf53c86613b5160c4b`.
The WAV is not redistributed. Seeds reproduce materials, without a
guarantee of identical pixels or voice synthesis.

In the CSV, times start at the end of audio injection. `first_ms` is
the first OS input acknowledgment. `switch_observed_ms` is the first
observed window transition. `save_ms` is delivery of Ctrl+S, with a
separate offline file check. `end_ms` is controller shutdown.
`requested` means the model requested verification. `verified` requires
the correct file, an observed edit and save, a clean stream and no
unresolved posted input. `done` also requires the model to have
requested verification. `matched` is a bit per posted type command.
Decoded FPS uses the sum of receiver frame deltas divided by the sum
of receiver clock deltas. Held slots can reuse an earlier frame.

### Live outcomes

| Metric | pixels | voice | quiet |
| --- | ---: | ---: | ---: |
| Exact, independently verified files | 4/5 | 2/5 | 2/5 |
| Verified and explicitly finished | 3/5 | 2/5 | 2/5 |
| Verification requested on a wrong file | 1/5 | 1/5 | 1/5 |
| Applied tool receipts | 22/22 | 16/16 | 22/22 |
| Input refusals | 0 | 2 | 9 |
| Accepted frames | 1240/1240 | 1240/1240 | 1150/1150 |
| Held / masked slots | 2 / 0 | 7 / 0 | 6 / 0 |
| Decoded FPS | 10.00 | 10.01 | 10.02 |
| First posted input ms P50 / P95 | 1344 / 2310 (5) | 1085 / 4923 (5) | 5018 / 5946 (4) |
| Observed window change ms P50 / P95 | 2699 / 2792 (5) | 1615 / 5401 (5) | 5555 / 6500 (4) |
| Ctrl+S dispatch ms P50 / P95 | 4150 / 14902 (5) | 6024 / 11018 (3) | 9038 / 11022 (3) |
| Session end ms P50 / P95 | 10324 / 22371 (5) | 13137 / 18148 (5) | 11131 / 17047 (5) |

Trial 1 submitted the same wrong digit in all three arms. The mismatch
was in the proposed text before keyboard dispatch. Trial 3 in pixels
saved the right file but stalled without a verification request. In
voice, trials 2 and 5 stopped after a switch despite an applied receipt
and a focus reminder. Trial 3 recovered from a refused type and save by
choosing a window switch and submitting new input. In quiet, four of
five trials attempted input on the read-only surface. Trial 2 posted
nothing. Trial 5 stalled after a switch. No speech packets were emitted
in quiet. Disabling speech alone did not resolve this class of stall.

These are small fixed-order blocks. The desktop, input, model, gateway
and seed were held constant across profiles. The exact starting JPEG
was not checked for the live runs. The voice arm was measured at
`e341893`. The pixels block spans the addition of the disabled
action-only option. Quiet uses `924c20e`. Results support keeping the
existing pointer-capable live route available. They cannot establish
a causal effect of the speech channel or a general accuracy ranking.

### Separate idle follow-up diagnostic

After the matched runs, the failed keyboard case 15 was started again
from three fresh sessions with `FD_DOCUMENT_FOLLOWUP=1`. The optional
existing controller follow-up can request one additional decision on a
matching screen with settled receipts. All three initial JPEG hashes
matched case 15, and all three files were correct (elapsed 8765, 6664
and 7429 ms). The additional opportunity was **never used**. This is
evidence of run-to-run variation. It provides no evidence of a recovery
gain and leaves the 19/20 first-attempt result unchanged.
