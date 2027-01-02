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
