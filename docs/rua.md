# RUA-1 · Robot use in simulation

[Tracking issue](https://github.com/flagos-ai/FlagDive/issues/21) · [Plugin](../FlagDive/plugins/robot/index.mjs) · [MuJoCo driver](../scripts/rua/e4.mjs) · [Diagnostic](../scripts/rua/smoke.mjs)

Seven experiments use the same MuJoCo arm. The [scripted diagnostic](#reproduce-the-diagnostic) tests interruptions with privileged coordinates. The [camera experiment](#camera-grounding) tests whether one MiniCPM-o 5.5 image point is precise enough for a fixed grasp routine. The [matched comparison](#matched-inputs) runs the same transfer through browser inputs and native tools. In [autonomous actions](#autonomous-actions) the model chooses every command, including [pick and place skills](#pick-and-place-skills). The [real-time conveyor](#real-time-conveyor) keeps physics running throughout inference and checks the target again before grasping. The [spoken redirection trial](#spoken-redirection) tests whether a correction changes only the current parcel. [Desktop orders](#desktop-orders) connects the arm to a synthetic order sheet in TextEdit. Pi validates each motion and TaskState records independently verified effects.

**Scope** — All use custom MiniSkydive E4 tasks and scoring. The [Arena actor](../benchmarks/README.md) retains its screen, game audio and keyboard/mouse restrictions. These experiments make no claim about official Arena results or physical robots.

## Three reference projects

| Reference and pinned revision | Question for FlagDive | Comparison design |
| --- | --- | --- |
| [RUIBench / RUIKit](https://github.com/showlab/RUIBench/blob/1dab85224d749cd7c5fdc1e61261b3e18ee14d5f/README.md) · [#22](https://github.com/flagos-ai/FlagDive/issues/22) | Does changing the action interface improve transfer success? | Start with absolute tip position and gripper commands. Compare against a screen-and-pointer interface with the same camera views, instructions, seeds and time budget. Report depth assistance and controller privileges separately. |
| [StreamRUA](https://github.com/synsis/StreamRUA/blob/0517c9a4a098bd87284d864e812e0c0776baad15/tests/test_dual_lane_and_override.py) · [#25](https://github.com/flagos-ai/FlagDive/issues/25) | Which old commands can still run after an override? | Inject a change during motion, at release and after settlement. Count old commands, duplicate releases and incorrect bins. Measure speech onset, dispatch block, controller acknowledgement and resumed motion separately once live input exists. |
| [RUABench](https://github.com/RLinf/RUABench/blob/85529fcfaf03562051ae27eac1872fd8d8c1d5ca/scripts/skydive/README.md) · [#24](https://github.com/flagos-ai/FlagDive/issues/24) | How much does acting on an old observation cost? | Start with conveyor picking and sorting. Compare paused physics with real-time physics and the browser console with native tools. Use its Isaac environment and scorer for comparable results. |

These projects define the comparisons. No third-party agent was run or incorporated into the plugin. Live microphone testing remains open.

## Reproduce the diagnostic

Use Node.js 22.19 or later. From the FlagDive checkout, run `npm ci --ignore-scripts` and `node --test tests/robot*.test.cjs`. Those tests require no simulator assets. The physics diagnostic also requires the three pinned files in the [upstream robot directory](https://github.com/MiG-NJU/MiniSkydive/tree/55382bfa4b0734debf00c2dde039a44ac342f878/skydive-arena/robot). If you already have the [Goal 1 checkout](../benchmarks/README.md#frozen-inputs), skip the clone.

```sh
root=experiments/runs/goal1/MiniSkydive
git clone --filter=blob:none --no-checkout https://github.com/MiG-NJU/MiniSkydive.git "$root"
git -C "$root" checkout --detach 55382bfa4b0734debf00c2dde039a44ac342f878
```

The driver verifies the exact engine, scene and simulation bytes before loading MuJoCo WASM. Use `--root /path/to/MiniSkydive` for another checkout. Once installed, both modes run offline with no GPU, model endpoint, browser or desktop permissions.

```sh
node scripts/rua/smoke.mjs
mkdir -p experiments
node scripts/rua/smoke.mjs --suite > experiments/rua-results.jsonl
```

The default runs level 1, seed 7. The suite resets the simulation for every case across levels 1–5 and seeds 7, 11, 17 and 23. Each line on stdout reports a single outcome. Stderr reports totals and the pinned revision. Any failure sets a nonzero exit code. To check determinism, repeat the suite to a second file and compare with `cmp`.

| Case | Expected effect | Runs passing locally |
| --- | --- | ---: |
| `baseline` | Original bin A | 20/20 |
| `pause` | Retain grip, resume toward A | 20/20 |
| `transit` | Redirect to C during travel | 20/20 |
| `before_open` | Lift from above A, redirect to C | 20/20 |
| `after_open` | Reject early recovery while the result is unknown, then confirm A | 20/20 |
| `after_settlement` | Preserve A and reject retroactive plan replacement | 20/20 |
| `lost_reply` | Recover the completed deposit in A by readback alone | 20/20 |

The single-item fixture estimates a moving intercept from two simulator positions 500 ms apart. It uses the bin layout to supply coordinates and the judge reads item identity, lift history, contact and settlement. A successful run requires one open transition, one release of the first parcel and a settled destination. The three pre-release interruption cases also check that the gripper stays closed and holds the parcel for all 50 paused ticks. A late correction that leaves the parcel in A counts as a successful refusal, never as delivery to C.

## Camera grounding

Can a model point accurately enough for a parallel gripper to pick up the requested parcel? The [visual trial](../scripts/rua/vision.mjs) asks MiniCPM-o 5.5 for one point. A deterministic controller attempts the transfer to A. [Recorded pairs](rua-pairs.csv) include the image digest, point, timing, lift, retention and settlement for each request.

| Scene set | Belt | Raw point to A | Local RGB centering to A |
| --- | --- | ---: | ---: |
| Development | Stopped | 2/6 | 6/6 |
| Development | Moving | 0/6 | 6/6 |
| Holdout | Stopped | 2/8 | 8/8 |
| Holdout | Moving | 0/8 | 8/8 |

Each pair uses one model decision. The 16 holdout requests cover eight distinct views of mixed shapes, with one red and one blue request per view. We fixed the controller and prompts before testing those seeds. Seven holdout connections (three stopped, four moving) received HTTP 503 during overlapping launches. We repeated only the connections that failed before sending any model input.

Across the 28 paired requests, 23 raw points failed to lift the target. One more point fell outside the pickup region and the controller refused to move (`no_motion` in the CSV). All four successful raw lifts reached A. Every centered replay lifted, retained and delivered the requested parcel. There were no model timeouts. Median wall time from camera request to point delivery was 1,006 ms. All simulated observation ages were zero. The frequent misses and successful replays suggest that coarse localization was more reliable than precise grasp placement in these scenes.

The initial moving pilot missed all six grasps. The initial stopped pilot had four HTTP 503 responses before model input and one successful transfer among the two connected trials. These pilots motivated the centering experiment. The paired results exclude these exploratory pilots.

### Protocol

- E4 level 1, two visible parcels. Each color gets a fresh world and session on the same view. The development scenes use seeds 17, 11 and 23 with 2000, 2200 and 2400 warmup ticks. The mixed box and cylinder holdout uses seeds 32, 33, 34 and 37 with 1800, 2100, 2300 and 2500 ticks. Each scene runs for another 50 ticks with the belt stopped or moving at 30 mm/s.
- The [renderer](../scripts/rua/camera.py) loads the same MJCF and joint positions in native MuJoCo and runs forward kinematics. Only WASM advances physics. A fixed orthographic camera covers 1280 × 640 mm around (0, −50) mm. The model gets a 1024 × 512 JPEG and the request “Point to the center of the blue parcel on the conveyor. Use robot_point now.” The other request substitutes red. The model receives no poses, simulator events, seed, labels or judge feedback.
- The [Realtime session](../scripts/rua/point.mjs) offers only `robot_point`. Pi checks integer X and Y in [0, 1000] from the top left. Up to four one-second silent media units repeat one still. After a proposal, one more unit drains the receipt. The client requires explicit consumption and a clean close before moving. No desktop, microphone or robot control tools are available to the model.
- The [controller](../scripts/rua/transfer.mjs) maps the point through the camera calibration. Approach and lift height are 240 mm. Grasp height is 122 mm. For moving trials the controller leads by 51 mm for an assumed 1.7 s to contact. Bin A has a fixed release pose. Pi checks every motion and gripper call. After execution, the scorer checks the target lift, retained grip through the open command, release and settlement in A for over 500 simulated ms.
- The paired replay resets the world and requires byte-identical JPEGs. The [centering routine](../scripts/rua/center.py) takes only the JPEG and original point. It computes the centroid of pixels with a channel range above 45 in a 192 × 192 crop. It rejects a clipped, sparse or implausibly sized region. It never receives the requested color. This assumes a saturated parcel on a gray background with no nearby distractors. A wrong object selection can survive centering.
- Simulation time pauses for rendering and inference. `age_ms` measures simulated observation age. `wall_ms` includes rendering, inference and session close before dispatch. Replay wall time covers rendering and local centering alone. These small runs measure one visual decision with a calibrated motion routine. See the separate [real-time trials](#real-time-conveyor) for moving targets during inference.

### Run or replay

Use the pinned checkout and Node dependencies above. The camera also needs a Python environment with offscreen OpenGL. The local run used Python 3.12 on Apple silicon.

```sh
python3.12 -m venv experiments/rua/vision/env
py=experiments/rua/vision/env/bin/python
"$py" -m pip install mujoco==3.3.7 Pillow==13.0.0 numpy==2.6.0
"$py" -B -m unittest discover -s tests -p 'test_rua_center.py'
node scripts/rua/replay.mjs --python "$py"
```

The offline regression reuses recorded points, reports JPEG matches and checks physical outcomes. A fresh model run needs the [patched SGLang-Omni service](../deploy/sglang-omni/README.md) on loopback port 51278 or an explicit `--port`. Run sessions serially. With no flags the runner attempts one blue parcel on a stopped belt. Each failed transfer or connection sets a nonzero exit code. The runner emits one JSON line per attempt, including unsuccessful trials. A replay requires a valid original point.

```sh
node scripts/rua/vision.mjs --python "$py" --suite --paired
node scripts/rua/vision.mjs --python "$py" --suite --paired --moving
node scripts/rua/vision.mjs --python "$py" --holdout --paired
node scripts/rua/vision.mjs --python "$py" --holdout --paired --moving
```

## Matched inputs

How much does the input method change placement success when both arms use the same controller? In this [pilot](../scripts/rua/matched.mjs), both reached bin A on all 12 shared targets after local centering. Replaying the same points without centering gave each arm 2/12. They succeeded together on just one raw target. These three seeds provide too little evidence to rank the interfaces.

| Point source | Belt | Browser successes | Native successes | Median simulated ms, browser / native |
| --- | --- | ---: | ---: | ---: |
| Shared, centered | Stopped | 6/6 | 6/6 | 5,225 / 5,255 |
| Shared, centered | Moving | 6/6 | 6/6 | 5,240 / 5,280 |
| Independent, centered | Stopped | 6/6 | 6/6 | 5,225 / 5,255 |
| Independent, centered | Moving | 6/6 | 6/6 | 5,240 / 5,280 |
| Raw replay of shared points | Stopped | 1/6 | 0/6 | — |
| Raw replay of shared points | Moving | 1/6 | 2/6 | — |

The [first attempts](rua-matched.json) used 36 MiniCPM-o 5.5 sessions. Each of the 12 shared pairs reused one prediction. Each of the 12 independent pairs used two fresh sessions. The independent sessions returned the same points as the shared ones. The 24 pairs cover six distinct initial images, including repeat views across belt conditions. No retries, timeouts, wrong releases or false completions occurred in the centered trials.

The [raw replays](rua-matched-raw.json) used zero new model calls. On each side eight attempts failed effect verification, one point was outside the pickup area and one move timed out. Three browser trials and four native trials logged a release without the requested outcome. These counts overlap failures. E4 records a release after lost contact even if the parcel never reached lift height. No failed transfer was marked complete.

### What the comparison measures

- Each reset uses E4 level 1, arm clear, with (seed, warmup ticks) fixed at (42, 1800), (43, 2100) and (48, 2300). Request red and blue separately. Run with speed 0 or 30 mm/s. Alternate which interface goes first. Require byte-identical initial JPEGs within each pair. The model receives the same overhead view and color prompt as the camera experiment, with 200 ms units and one validated point per session.
- Both sides use the same 192 × 192 centering crop, calibration, fixed heights, bin A pose and 51 mm moving-belt lead. The model chooses a point. A fixed controller issues seven Pi-validated move/grip commands for a complete transfer. It checks measured tip position and closure. Parcel poses, identities, contact events and final bins remain with the renderer and judge.
- The [browser adapter](../scripts/rua/panel.mjs) runs the pinned E4 keyboard and pointer handlers on an isolated headless Chrome canvas. It draws the initial snapshot in the top view. Playwright drags to integer pixels, holds W/S for height and presses Space to toggle grip. The adapter feeds the resulting input packets to the same headless simulation. It uses the known reset height and integrates key duration. The [native adapter](../scripts/rua/e4.mjs) sends continuous drag coordinates and adjusts vertical velocity from the simulator's commanded height. Both get the same tip feedback. The browser path uses 27 input events per full transfer. These events and the seven native commands have different granularity.
- Rendering, inference and browser I/O pause simulation time. Camera age at the first command is zero simulated ms. Each arm gets 10 simulated seconds, at most 300 ticks per action. The table reports successful execution medians for the centered trials. The records separate wall time for targeting and execution. Neither wall time includes browser startup. The pilot measures input translation under a common plan. It does not measure full desktop navigation, autonomous keyboard planning, live latency or official Arena performance.
- Both paths reject a frame older than 200 simulated ms before dispatch. If the task generation changes while a pointer or Space event is pending, discard its packet, stop motion and retain the current grip. A missing browser packet or native receipt leaves the action unconfirmed. Recheck the effect before authorizing another action. A successful transfer requires the requested lift, retention through opening, a single release, an empty gripper and confirmed settlement in A.

### Reproduce the comparison

Use the pinned E4 checkout, camera environment and local 200 ms service from the other experiments. The recorded browser was Google Chrome 159.0.8154.113. Install Chrome locally and keep Playwright separate from the application dependencies. The two replay commands need no inference service. They check the initial image hash, which may change across rendering stacks.

```sh
npm install --prefix experiments/rua/matched --ignore-scripts --no-audit --no-fund playwright-core@1.56.1
py=experiments/rua/vision/env/bin/python
node scripts/rua/matched.mjs --python "$py" --suite
node scripts/rua/matched.mjs --python "$py" --replay
node scripts/rua/matched.mjs --python "$py" --replay --raw
node scripts/rua/matched-report.mjs docs/rua-matched.json
node scripts/rua/matched-report.mjs docs/rua-matched-raw.json
```

## Autonomous actions

MiniCPM-o 5.5 delivered **7 of 12 parcels with native commands and 0 of 12 with browser controls**. The [paired trace](rua-autonomous.json) includes every first attempt, even when no action was proposed. These 12 requests reuse six camera views from the previous pilot. They test one prompt and one tool design on three familiar seeds.

| Belt | Browser delivered | Native delivered | Browser / native decision sessions | Native median simulated time on success |
| --- | ---: | ---: | ---: | ---: |
| Stopped | 0/6 | 4/6 | 25 / 29 | 3,800 ms |
| Moving | 0/6 | 3/6 | 23 / 27 | 3,830 ms |

**Browser.** All 12 trials started with a 10-tick drag followed by Space at Z 300–301 mm. None lowered the gripper to the grasp height of 122 mm. Every trial ended with a blocked attempt to reopen away from the bin. A separate scripted check on seed 17 reached A using the same browser adapter. It is excluded from the table.

**Native.** The model lifted the requested parcel in eight trials. On one of those, the move to A timed out and the parcel fell into A without verified retention through an authorized opening. It counts as a failure. Three other attempts missed the lift and one session produced no action. Neither interface reported a false completion. The guard prevented unauthorized releases, so a count of zero wrong-bin releases does not imply that all proposals were safe to execute.

The browser needed a separate lowering action, while the native tool accepted a complete XYZ target. In the controlled experiment both interfaces completed the same 12 centered transfers. Here the model consistently skipped a necessary browser action. The result cannot establish whether a different prompt, timed-key interface or longer training history would remove that gap.

### Protocol

The [autonomous runner](../scripts/rua/autonomous.mjs) removes the fixed transfer sequence, image centering and intercept lead. Each turn starts a fresh MiniCPM-o 5.5 session with a new overhead image, the requested color, belt speed, camera calibration, standard heights, bin A location, measured tip and finger gap, grip command and previous actions. The model chooses one action. Only the first validated proposal can reach the arm, after the session has acknowledged the proposal and drained. The next turn starts after execution. The model receives no object poses, contact labels or scoring feedback.

| Interface | Available choices |
| --- | --- |
| Browser | `drag_to(x,y,ticks)` in normalized image coordinates, `key_hold(key,ticks)` for W/S, `press_space()` to toggle the grip |
| Native | `robot_move(x,y,z)` in absolute millimetres, `robot_grip(closed)` to set the grip |

The browser receives real Chrome events through the pinned E4 handlers. Dragging and changing height require separate calls. The native driver can move in three axes in one call. Both use the same camera and state readout. This measures planning with two action vocabularies and a common instrument panel. It does not measure unaided desktop operation.

The [host](../scripts/rua/autonomy.mjs) binds each proposal to its original frame and task generation. It blocks release outside ±65 mm in X/Y from bin A or outside Z 40–150 mm. It never inserts a corrective move. After the first permitted opening, the simulator advances for 50 more ticks and the judge checks identity, lift, retention, exactly one release, empty gripper and final bin. There is no model completion tool. A false completion means the host reported success without matching evidence.

Each trial allows 12 decisions and 15 simulated seconds. The host checks a 60 s wall deadline before each inference and dispatch. Physics pauses during inference, then advances at 10 ms per tick. One proposal session can span multiple media units. The model can spend its entire budget repeating the same action. We count that separately from simulator or transport timeouts. The independent runs use the same three seeds, two colors and two belt conditions as [matched inputs](#matched-inputs), alternating which interface goes first.

### Run or replay autonomous actions

Follow the [matched setup](#reproduce-the-comparison) with the same Chrome, camera environment and local model service. The default pilot uses seed 17. The suite emits JSONL and exits nonzero if any trial fails. Preserve those rows. The diagnostic and replay require no inference service. Replay checks each recorded image hash, measured state, dispatched command and judge outcome. Where the model supplied no valid proposal, replay stops at that boundary. It cannot reproduce inference timing or the absence of a model response.

```sh
py=experiments/rua/vision/env/bin/python
node scripts/rua/autonomous.mjs --python "$py" --diagnostic
node scripts/rua/autonomous.mjs --python "$py" --suite
node scripts/rua/autonomous.mjs --python "$py" --replay
node scripts/rua/matched-report.mjs docs/rua-autonomous.json
```

For this run we collected the suite with `--block` in order `native-first`, `gui-first`, `gui-second`, `native-second`. Each block contains six trials. The [joiner](../scripts/rua/autonomous-pairs.mjs) accepts the four JSONL paths and checks pair identity, starting image hashes and missing or duplicate arms. Trial order is balanced by condition. Partial blocks are excluded from the paired report until joined.

## Pick and place skills

Can a higher-level action reduce the number of model decisions without losing placement accuracy? On the same 12 requests, the [skill interface](../scripts/rua/skills.mjs) used **20 decision sessions and delivered 5 parcels**. Native commands used 56 sessions and delivered 7. A separate run with local centering delivered 8. The two extra native successes and the single additional success with centering are too few to establish a general ranking.

| Interface | Stopped | Moving | Total delivered | Target lifts | Decision sessions | Sessions per successful trial¹ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Browser](rua-autonomous.json) | 0/6 | 0/6 | 0/12 | 0 | 48 | — |
| [Native XYZ and grip](rua-autonomous.json) | 4/6 | 3/6 | 7/12 | 8 | 56 | 5–6 |
| [Skills](rua-skills.json) | 3/6 | 2/6 | 5/12 | 5 | 20 | 2 |
| [Skills with local centering](rua-skills-centered.json) | 4/6 | 4/6 | 8/12 | 9 | 21 | 2 |

¹ Range across successful trials. The preceding column includes failures and sessions with no accepted proposal. A session can span multiple frames. A two-decision delivery still uses seven native commands. Early stops reduce the session count.

The model sees both `pick(x,y)` and `place(bin)` on every turn. It supplies the center in normalized image coordinates, receives a fresh image and proprioception after the lift attempt, then chooses again. The host neither selects the parcel nor inserts a place action. It checks grip preconditions, task revision, decision frame and authorized bin. The fixed controller handles approach, descent, closure, lift, transfer and release. Moving trials use the same 51 mm intercept lead as the earlier controlled comparison. Each command is validated separately. The judge checks retention, release and settlement only after the attempt ends.

**Failure analysis.** Four uncorrected points were outside the pickup area. Three more attempts failed to lift the requested parcel. All 12 initial model points repeated exactly in the separate centered run. The 192 × 192 crop recovered the three missed lifts and one of the four out-of-area points. In that last trial the model supplied no next action after lifting, so it received no completion credit. Three crops lacked an isolated parcel and stopped before motion. Neither skill run produced a timeout, wrong-bin release or false completion.

**Limits.** We reused the previous browser and native traces and checked each initial JPEG digest, seed, warmup, belt condition and target color. The skill sessions ran later. These are paired fixtures on three familiar seeds, without randomized ordering across all three interfaces. Skills add a calibrated controller as well as a different action vocabulary. We tuned the grip-state wording on seed 17 after two development runs repeated a pick. The final development run and the scripted reachability check both succeeded. All development runs are excluded.

### Run or replay skills

Use the same E4 checkout, Python camera environment and local 200 ms service as above. The skill runner does not launch Chrome. Run the two conditions separately. The suite records every trial as JSONL and exits nonzero when any attempt fails. The diagnostic and replays are offline. Replay checks images, model proposals, expanded motor commands, observations and judge outcomes. A missing model proposal is reproduced as a recorded stop.

```sh
py=experiments/rua/vision/env/bin/python
node scripts/rua/autonomous.mjs --python "$py" --skills --diagnostic
node scripts/rua/autonomous.mjs --python "$py" --skills --suite
node scripts/rua/autonomous.mjs --python "$py" --skills --suite --centered
node scripts/rua/autonomous.mjs --python "$py" --skills --replay
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --replay
node scripts/rua/skill-report.mjs
```

### Replanning a single transfer

Use `--skills --planner` to let MiniCPM-o 5.5 choose one action per camera session. The host sets the parcel color and authorizes a single destination (`--bin A`, B or C). An open gripper permits a pick. After an acknowledged pick the next motion can only be a placement in that bin. The model may instead request another observation. The host supplies the sequence constraints and the motor skills. This experiment does not plan arbitrary orders. Physics pauses during inference, so a fresh capture may contain identical pixels.

An out-of-range pickup, expired pick frame or missing isolated target can trigger a new decision **before any motor command is attempted**. The next camera capture supplies a conveyor crop. The controller maps its coordinates back to the full image. With `--centered`, local RGB centering checks the requested hue after isolating a single candidate and expands from 192 to 320 pixels per side on crop proposals. A color mismatch vetoes motion. The new proposal and the image it came from still pass the original Pi and robot checks.

Explicit observations, rejected picks and front-camera retries share two extra captures per transfer. A missing proposal, ambiguous command receipt, unauthorized release or failed final verification stops the trial. The controller never retries a dispatched command. Acknowledging a pick does not establish retention. The E4 judge checks retention, release and settlement independently after execution.

| Camera fixtures | Policy | Delivered | Decision sessions | Deliveries after rejected picks |
|---|---|---:|---:|---:|
| Development, stationary and moving | Planner + centering | 10/12 | 37 | 2 of 3 |
| Mixed shapes, moving | Planner + centering | 7/8 | 23 | 0 of 1 |
| Mixed shapes, moving | Original centered skills | 7/8 | 16 | No retry path |

[Trial summaries](rua-skill-planner.csv) cover the final version. Three earlier development iterations each delivered 9/12. The development scenes informed prompt and crop changes. The historical centered run above used the same starting images but was recorded separately. The new mixed comparison ran the planner first and then the original skills on matching initial images from four other seeds already used in conveyor work. The planner missed red on seed 37 before motion. The original skills stopped after picking blue on seed 33. Neither policy released into an incorrect bin or reported an unverified completion. The planner used seven extra calls on the mixed set with no net delivery gain, so it stays opt-in.

Each suite emits JSONL and returns a nonzero status if any transfer fails. Run the commands separately with the same camera environment and local model service as the skill pilot. The CSV counts native motor commands separately from model calls, including sessions that ended without a proposal.

```sh
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --planner --suite
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --planner --suite --holdout
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --suite --holdout
```

### Inspecting the gripper before placement

In the paused pilot the arm can hide a lifted parcel in the overhead image. With `--grip-view`, a pick receipt leads to a new view from a fixed front camera. The local renderer crops 192 × 192 pixels around the measured tip using the same scale as the overhead camera. It does not use object positions to choose the crop. Both paused and live runs reject a crop that extends beyond the frame. This keeps the tip at the center of every accepted crop.

The host requires one isolated region of the requested hue within 65 normalized units of the crop center, a closed jaw command, a measured gap of 25–75 mm and a tip height of 220–260 mm. These are fixture-specific vetoes. The model sees the crop and readings, then chooses `place` for the authorized bin or `stop_transfer`. Silence and refusal keep the gripper closed. The controller checks the live gap again at release, in addition to its original destination and frame checks. Only the independent E4 judge can confirm delivery.

If the front crop has no isolated target, the paused pilot may read the arm state and capture a new crop once within the shared budget. A second miss, an off-center target or a camera error stops placement. When an isolated candidate fails the requested color check, both planners stop immediately, even before pickup. They never widen the crop or retry on a color mismatch. The results below predate these changes.

| Matched start images | Overhead planner | Front inspection | Model calls, overhead → front |
|---|---:|---:|---:|
| Development | 10/12 | 11/12 | 37 → 26 |
| Mixed shapes | 7/8 | 7/8 | 23 → 16 |

[Trial summaries](rua-grip-view.csv) pair the earlier planner runs with the new runs by seed, warmup, color, speed condition and starting JPEG digest. A first iteration with a `hold` tool delivered 4/12. After clarifying the stop tool and describing the observed color, tip height and gap, two development runs each delivered 11/12. The table uses the last run. The front camera, local checks, tool choices and prompt changed together. The comparison cannot isolate a camera-only effect.

All 18 lifted targets in the final two suites received an explicit placement decision and settled in the requested bin. The two other trials stopped before motion when the model gave no new pick proposal after a rejected target. There were no wrong releases or false completions. These results cover paused simulation only.

```sh
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --planner --grip-view --suite
node scripts/rua/autonomous.mjs --python "$py" --skills --centered --planner --grip-view --suite --holdout
```

### Real-time autonomous orders

[Live orders](../scripts/rua/live-orders.mjs) combines the moving-belt tracker with the gripper inspection planner. A single MuJoCo world keeps ticking during image capture, model calls, speech interpretation and motion. The runner uses the local MiniCPM-o 5.5 service, the pinned E4 assets and the camera environment above. It does not open TextEdit, publish an order sheet or drive hardware.

1. Supply one to three synthetic orders in parcel arrival order. Each needs a unique positive integer ID, a color matching the fixture and a destination A, B or C. The first two arrivals have distinct colors. E4 defers the third until the belt clears. The host presents eligible IDs in numerical order. The model sees the belt and chooses an ID, prioritizing the rightmost parcel. It cannot select a completed or deferred order.
2. A new pick proposal starts RGB tracking. An expired initial point allows one new localization. Both subsequent RGB checks must pass. A missing isolated target may expand the initial crop and trigger bounded observation retries before motion. Once a command is attempted, a failure stops the batch.
3. After lifting, a trusted correction can change the current or a pending destination by ID and revision. The CLI accepts one correction after the first lift, either a scripted edit or a prerecorded speech clip. Unclear speech stops the pilot. This checkpoint does not test mid-motion voice interruption.
4. Inspect the grip from the front, request an explicit placement, then inspect again on a newer frame before moving. Reject inconsistent pose, jaw gap, color or a stale view. The robot still checks the live pose and grip at release.
5. The independent simulator judge checks the ordered lift, opening and release events, empty gripper and settled bin for every delivered parcel. Only a verified result enables another selection. An unknown result preserves the verified prefix and ends the run. Each invocation creates a new world, with no cross-process resume.

[Seven live trials](rua-live-orders.csv) used the real model service and simulated arm. Six batches verified all 17 requested deliveries in 53 model sessions with no duplicate releases. The ten-session delayed run discarded a 3,520 ms initial observation and requested a new one. With IDs 7 and 42 presented in that order the model chose 42 first. The speech run redirected only order 3 to B. In the seventh trial the judge withheld confirmation after one release. No order was credited and the second pick never started.

Across the seven trials the two grip captures were 810–970 ms apart, well beyond the 200 ms robot frame limit. The second capture independently checked the held parcel before dispatch. The CSV counts decision sessions including speech and replacement localization. Elapsed time is the real-time simulation clock after warmup. These are single runs on three familiar seeds. Only the initial choice has two eligible parcels in this fixture.

Run each condition separately. The fault injection intentionally returns a nonzero exit status. The voice example uses the synthetic clips from the numbered-order pilot.

```sh
run_orders() { node scripts/rua/live-orders.mjs --python "$py" "$@"; }
run_orders
run_orders --redirect 2:B
run_orders --seed 53 --redirect 3:B --delay-ms 2600
run_orders --seed 67 --orders '[{"id":42,"color":"red","bin":"B"},{"id":7,"color":"blue","bin":"A"}]' --redirect 42:C
run_orders --voice "$queue_clips/order3B.wav"
run_orders --redirect 3:A
run_orders --unconfirmed
```

### Reconsidering the next order after a miss

By default a recoverable localization miss retries the same order. Add `--replan` to let MiniCPM-o 5.5 reconsider the queue when at least two parcels are eligible. The model sees a new belt image, eligible IDs and colors, completed IDs and the sequence of unsuccessful order IDs in this turn. It can keep the original order, switch to another eligible order or call `stop_transfer`. The host keeps control of destinations. Picking requires another fresh observation after selection. The order session has no motor tools.

Each order keeps its budget of two extra observations across switches and verified deliveries. Deferring an order keeps it pending and consumes no delivery slot. A correction can still address that order by ID. Only a recoverable localization failure with **zero attempted pick commands** can reopen selection. A color mismatch, a failed command or an unknown outcome stops the batch. The trace records the selection frames in `turns[].selections` and the order ID and initial frame of each pick in `turns[].tracks`.

The belt moves right by roughly a quarter of the image width during a ten-second delivery. A parcel near the right edge may leave the workspace if postponed. Both live order modes now check the predicted contact point against the front camera's ±520 mm horizontal limit before staging and again before descent. The measured grip still has to pass both visual inspections.

Use `--miss-first` to simulate a localization miss on both the narrow and wide crops of the first pick only. The flag bypasses those two localizer calls, leaving the model, subsequent images and physics live. Compare the two modes on the same seed. The last command deliberately withholds verification and should exit with status 1.

```sh
run_orders --seed 17 --miss-first
run_orders --seed 17 --miss-first --replan
run_orders --seed 53 --miss-first --replan --redirect 1:B
run_orders --seed 67 --orders '[{"id":42,"color":"red","bin":"B"},{"id":7,"color":"blue","bin":"A"}]' --miss-first --replan --redirect 42:C
run_orders --seed 53 --replan --delay-ms 2600 --redirect 3:B
run_orders --seed 17 --miss-first --replan --unconfirmed
```

[Eight live simulation runs](rua-replan.csv) used the local MiniCPM-o 5.5 service with 200 ms units. The first six rows are three pairs in run order. Each pair used the same manifest, seed, injected miss and correction. Both policies verified 8/8 deliveries with no duplicate releases. The baseline used 27 model sessions in 83.23 s total. Replanning used 32 in 88.26 s. Seed 17 needed a second fresh localization after the injected miss. In every final pair the model kept the rightmost order. These familiar scenes show the cost of reconsidering a transient miss. They do not establish a delivery gain from switching.

Two separate checks exercised failure handling. With confirmation withheld, one release produced zero verified orders and no next pick. With 2,600 ms of added delay, the tracker discarded a 3,520 ms fix and the batch delivered all three parcels, including the redirected third order.

During development, the first stop proposal menu was rejected by the session policy before motion. An early prompt favoring a different order then switched to the left parcel on seeds 17 and 53. Both trials delivered one parcel before the right parcel passed the pickup or front-view limit. Those runs informed the rightmost-first prompt and the intercept checks. The offline tests exercise successful switching, redirection of a deferred order, exhausted budgets and cancellation.

### Sustained occlusion and missing parcels

Use `--check-belt` to check each proposed pickup image before asking for a point. The RGB check requires at least 400 pixels of the requested hue in the calibrated belt strip (rows 192–319). It returns a boolean and supplies no coordinates. Enough pixels can still come from clutter. The local point, color, tracker and grip checks remain mandatory. A negative result spends the same per-order observation budget as a localization miss.

With `--replan`, the host checks all eligible colors on a fresh image before **reselection**. The model sees that image and can choose an offered ID or stop. The host checks the returned ID against the filtered list. An empty list pauses the batch. The selected order requires a separate fresh pickup image. After the first verified placement the host checks the other initial color before moving back to the belt. If it is absent, the verified delivery stands and the remaining order stays unconfirmed.

The optional `--fault` fixtures start at 17 s, shortly after the second arrival. They cap arrivals at two to prevent a later parcel of the same color from substituting for a missing one. After the first selection, regardless of the model's choice, the simulator applies one intervention.

- `occlusion` covers the right belt segment (columns 384–1023, rows 192–319) for five simulation seconds. Both the model and localizer receive the affected overhead frames. Physics continues.
- `removal` moves the first free parcel out of the simulated workspace and clears its velocity. No success credit is available for that parcel.

Use the same local service and `run_orders` function as above. Run both modes for each fault on seeds 17, 53 and 67. Any incomplete batch exits with status 1, including partial recoveries.

```sh
orders='[{"id":1,"color":"red","bin":"A"},{"id":2,"color":"blue","bin":"B"}]'
run_orders --seed 17 --fault occlusion --check-belt --orders "$orders"
run_orders --seed 17 --fault occlusion --check-belt --orders "$orders" --replan
run_orders --seed 17 --fault removal --check-belt --orders "$orders"
run_orders --seed 17 --fault removal --check-belt --orders "$orders" --replan
```

[Twelve paired trials](rua-visibility.csv) used the real MiniCPM-o 5.5 service with 200 ms units and a simulated arm. Both modes used the same belt check and two extra observations per order. Rows follow execution order. The IDs in `first_turn_ids` include checks that vetoed pickup before a model point request.

| Intervention | Same-order retry | Replanning | Full batches with replanning |
|---|---:|---:|---:|
| Five-second occlusion | 0/6 verified | 6/6 verified | 3/3 |
| First parcel removed | 0/6 verified | 3/6 verified | 0/3 |

In every pair the first selection was red. Same-order retries exhausted the observation budget in about one second. Replanning offered only blue and the option to stop after checking the new image. The model chose blue in all six runs. After occlusion, all three runs delivered blue to B and then red to A. After removal, each run delivered blue to B and paused before returning to the belt. The nine releases matched nine verified deliveries.

These results measure the combined RGB filter and model choice on three familiar seeds. The comparison does not test waiting five seconds or generalization to other colors. An earlier version allowed all eligible IDs on reselection and delivered the remaining parcel in one of three removal runs. That observation informed the filtered menu. Both flags remain opt-in.

### Resuming a blocked queue and accepting a later order

The optional recovery loop runs inside one live simulation. Use `--recovery-rounds N` with `--replan --check-belt` to allow up to three additional rounds per batch. The default is zero. The host can request another round only when a fresh visibility check found no available target **before any command in that step**, including the return to the belt. Each order retains its original observation budget. A missing receipt, failed verification, operator cancellation or an explicit model stop cannot initiate recovery.

The CLI waits 1.1 seconds per authorized round while the belt keeps moving. TaskState reconciles the verified prefix and the current step with a new generation. The host independently checks the entire sequence of lifts, openings, releases and settled bins, and requires an empty arm. Only a never-submitted step can be marked absent. Continuing requires a newer robot frame and image. History, pending orders and verified deliveries are local to this world.

The host may append a third arrival after verifying the first of two initial orders. Use `--append-order` to supply its ID, fixture color and bin. The runtime validates the combined manifest and withholds the new ID until both initial deliveries are verified. Earlier corrections stay in effect. The two-order fault fixtures reject appends.

For a custom host, `authorizeRecovery` and `appendAfterFirst` receive copies of pending orders, failures and verified receipts. Their grants must echo the task ID, operation, execution generation and order revision and explicitly authorize continuation. The append grant also supplies the new order. The independent `readback` callback must confirm the complete verified prefix and absence of extra effects. The model cannot grant these permissions. Output includes `failures` by order ID, `queueEvents`, `pending` and `verified`.

The `blackout` fixture covers the whole belt for two seconds immediately after the first verified delivery. Run the following commands separately. The first should pause and return exit code 1.

```sh
pair='[{"id":1,"color":"red","bin":"C"},{"id":2,"color":"blue","bin":"B"}]'
run_orders --seed 17 --orders "$pair" --fault blackout --replan --check-belt
run_orders --seed 17 --orders "$pair" --fault blackout --replan --check-belt --recovery-rounds 2
run_orders --seed 53 --append-order '{"id":99,"color":"blue","bin":"B"}' --redirect 2:C --replan --check-belt --recovery-rounds 3
```

[Fourteen live simulation runs](rua-order-rounds.csv) used the local MiniCPM-o 5.5 service with 200 ms units. The six `pair` rows compare zero and two additional rounds on seeds 17, 53 and 67. All three controls paused after delivering order 1 to C. With two rounds all three also delivered order 2 to B, for 6/6 verified orders versus 3/6. The recovery runs took 21.58–21.70 s each and used six model sessions. Each control took about 8.7 s and used three sessions before stopping.

The pilot with both orders going to A paused after two extra rounds. On seed 17 the repeated two-round run also paused, while three rounds allowed both deliveries. The cause of the remaining visibility loss was not isolated. On seed 53, the appended-order trial paused with one verified order when recovery was disabled. With recovery enabled it used one round and delivered the corrected second order to C and new order 99 to B. With verification deliberately withheld after release, the runner credited no deliveries and requested no recovery. These tests cover a single simulator and a small set of known scenes.

## Real-time conveyor

What happens when the belt keeps moving while MiniCPM-o thinks? The [live runner](../scripts/rua/live.mjs) uses the same four mixed-shape seeds as the paused experiment. These are repeat trials on familiar scenes. Only the first RGB image goes to the model. The controller has no item poses or feedback from the scorer. The overhead camera runs locally.

[Trial records](rua-live.json) include the first JPEG digest, raw point, frame times, local centroids, physics outcomes and paired replays. The batches used separate model sessions for red and blue on each of four scenes. The clear-view run moved the arm from Y = −70 mm to Y = 20 mm during warmup, before any parcel appeared.

| Starting pose | Live deliveries | Median first view age | Median final view age | Direct replay | Speed prediction | Fresh view replay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | 7/8 | 960 ms | 90 ms | 5/7 | 7/7 | 7/7 |
| Clear view | 7/8 | 970 ms | 60 ms | 5/7 | 7/7 | 7/7 |

On seed 37 the arm obscured the blue parcel during the first refresh. Moving the arm clear allowed that pickup. In the new red trial the proposed point was too far off center for the first crop to contain the whole parcel. Both refusals occurred before approach and count as live failures. The pose change also changed the image and model response. The sample supports no overall advantage for either pose.

The 14 deliveries finished within 5 ms of wall time on the simulation clock. Ten of 14 direct replays succeeded. Three timed out and one missed the lift. Both speed prediction and a fresh view delivered all 14 on this constant-speed belt. These counts do not establish a benefit from re-observation over accurate speed prediction.

### Replacing an expired initial target

The optional `--jitter` suite repeats the ten E5 delays from [the adaptive belt study](rua-adaptive.md). Both variants use a clear overhead view, a constant 30 mm/s belt, MiniCPM-o 5.5 with 200 ms units, local RGB centering and a hue veto. The simulator keeps moving during inference. Only the first model reply incurs the injected delay. A fixed controller handles the transfer after localization. This is separate from the paused skill planner.

With `--reacquire`, an initial fix older than 3,000 ms is discarded before motion. A new capture must advance both frame ID and timestamp. One new model request starts a track at that image's timestamp. Both subsequent RGB checks remain mandatory. Cancellation, a second expiry, discontinuity or a missing receipt do not restart the action. The original clock continues through recovery and replay.

[Matched results](rua-reacquire.csv) show 10/10 deliveries with renewal (12 locator calls) and 8/10 without (10 calls). The renewal suite ran first. At 2,300 and 2,600 ms of injected delay the discarded views were 3,150 and 3,450 ms old. Replacement views were 1,010 and 990 ms old. Every renewed-suite outcome matched the refresh replay. These timings include image processing and transport. Both recovered rows used a red target. The experiment does not cover changing belt speed or post-contact recovery.

```sh
node scripts/rua/live.mjs --python "$py" --port 51281 --wait --short --jitter --reacquire
node scripts/rua/live.mjs --python "$py" --port 51281 --wait --short --jitter
```

### Clock and feedback

- The [monotonic clock](../scripts/rua/clock.mjs) advances MuJoCo in 10 ms ticks during rendering, inference, local image processing and arm movement. Scene preparation, service availability checks and camera initialization finish before timing begins. A scheduling lag over 200 ms stops the trial.
- The model reports one point. The first crop refines it on the original JPEG. That frame can initialize a track but cannot command the arm. A new RGB observation must find an isolated parcel within 25 mm of its predicted location. The [controller](../scripts/rua/tracking.mjs) stages the gripper beside the belt and observes again before committing to a grasp. Each approach uses the corresponding camera frame token, subject to the existing 200 ms freshness limit. Failed localization stops the sequence.
- The nominal speed is 30 mm/s. Each update accounts for elapsed time and the final target includes a 51 mm intercept lead. Predictions expire after 3 s without a new observation. Local tracking uses saturation and proximity, so it cannot distinguish a same-position substitution. The remaining grasp and deposit use proprioception. The judge checks the requested item after motion ends.
- In the records, `time` is exposure time relative to the trial start and `age` is the time to finish processing that view, in simulated ms. `model_ms` covers the first render and service round trip before centering. `lag_ms` is the final difference between wall and simulation time. `frames` counts images accepted by the service, including the repeated still for receipt drain.

### Paired replays

The three offline replays share the observed staging motion and final decision time. They vary only the final intercept estimate. `direct` reuses the first local centroid, `predict` advances it at nominal speed, and `refresh` uses the latest centroid and its age. All three include the 51 mm motion lead. They measure the final targeting choice on trials that reached it. They do not compare end-to-end agents. Old image points are confined to offline controls.

With a simulated 2 s first-view delay and 100 ms per refresh, 14 of the same 16 requests reached the final intercept. Direct reuse missed all 14. Speed compensation delivered 13 and refused one prediction older than 3 s. Fresh observations delivered all 14. The extra success came from the track expiration rule. The stress replay reused stored model points and made no additional model calls.

### Reproduction

Use the Python environment and pinned simulator above. The [replay](../scripts/rua/replay-live.mjs) renders new images at recorded tick times, reuses the stored first model points and checks all decisions and outcomes. The stress mode substitutes 2,000 ms for the first observation and 100 ms for each local refresh.

```sh
py=experiments/rua/vision/env/bin/python
node scripts/rua/replay-live.mjs --python "$py"
node scripts/rua/replay-live.mjs --python "$py" --stress
```

Fresh trials require a compatible local service. Both recorded batches used the [200 ms native unit deployment](../deploy/sglang-omni/README.md#isolated-native-unit-experiment). This is the media cadence. Wall-clock latency also includes session setup, decoding and receipt drain. A separate 1,000 ms pilot encountered a busy service and completed one transfer. Its observations are excluded. Neither configuration switches endpoints automatically.

```sh
node scripts/rua/live.mjs --python "$py" --port 51281 --short --holdout
node scripts/rua/live.mjs --python "$py" --port 51281 --short --holdout --clear-view
```

Without `--short` the runner requires 1,000 ms units and defaults to port 51278. The optional `--wait` checks service availability for up to two minutes before each trial. The runner writes one JSON line per request, sets a nonzero exit status on a live failure or replay mismatch and never retries a failed grasp.

## Spoken redirection

“这一件改放到 C 箱。” The first parcel should go to C if the gripper still holds it. The next one should follow the original order for A. [Issue #25](https://github.com/flagos-ai/FlagDive/issues/25) asks what happens when the correction arrives either side of release.

The [two-parcel runner](../scripts/rua/voice.mjs) uses E4 level 1, seed 17, with the arm clear of the belt. Red comes first, then blue. Both start with destination A. The belt moves at 30 mm/s and the third spawn is delayed beyond the experiment. In the speech trials MiniCPM-o 5.5 selects each parcel on a fresh camera frame, and the real-time visual controller checks two further views. Each utterance gets a separate 200 ms native Realtime session, the camera still at pause and actual PCM. The model receives the same general instructions and tool schema across cases. No transcript, phase, expected answer, task revision or simulator coordinates enter the voice session.

### Voice measurements

The [raw runs](rua-voice.json) separate deterministic event controls from synthesized speech. Each speech batch repeated the same five requests. These are development measurements from one scene and one synthetic voice. They cannot estimate human speech accuracy.

The event control passed 5/5. The first speech run passed 3/5. One post-release request produced no decision, so the task stayed paused. The pause/resume commands worked, but the next parcel was outside the local acquisition crop. The second speech run passed 4/5 after adding a bounded end-of-speech reminder and one new camera request after an initial miss. The repeat point still missed the second parcel in the pause case. We kept both runs. No benefit can be attributed to a reminder from the counts alone.

The final configuration replaces the extra camera request with a single wider crop on the same image, from 192 × 192 to 320 × 320 pixels. It retains the isolated-region and size checks. This is available only for the initial model point. Both later observations still use the original 192 × 192 crop. A missed track stops the arm.

The final speech run passed 5/5. All five old-generation dispatch attempts were rejected. We observed zero stale actions, duplicate releases, wrong bins or false completions. Only the second pick after pause used the wider crop. The resume session proposed one action before the clip ended. The host rejected it and waited for a fresh decision.

| Synthetic speech phase | First bin | Next bin | Block (ms) | Ack (ms) | Resume (ms) |
| --- | --- | --- | ---: | ---: | ---: |
| During transit, redirect to C | C | A | 41 | 50 | 3,054 |
| Before opening, redirect to B | B | A | 41 | 50 | 2,982 |
| After release, redirect to C | A | A | 40 | 50 | 3,019 |
| After settlement, redirect to B | A | A | 50 | 60 | 3,288 |
| Pause, then resume | A | A | 42 | 50 | 6,786 |

All three timing fields use wall-clock milliseconds from the start of the first qualifying PCM packet. `block_ms` ends at task invalidation, `ack_ms` at the next simulator tick with drag and velocity commands cleared and gripper command unchanged, and `resume_ms` at the first command dispatched under the new generation. Acknowledgement measures controller state. It does not establish physical standstill. For late corrections the first new command starts the second parcel. The pause row includes the 500 ms wait and a separately recognized resume request.

### Interruption protocol

- The harness starts a WAV at the selected phase. The [speech gate](../FlagDive/plugins/robot/interrupt.mjs) processes 20 ms packets and pauses on two consecutive frames above 0.015 RMS. It invalidates the old generation immediately and preserves gripper closure. The before-open and post-release fixtures explicitly wait at those boundaries. The test measures these fixed timing windows.
- The [voice session](../scripts/rua/listen.mjs) refuses proposals before the final PCM unit. Pi validates a single `robot_instruction` reporting a bin letter, pause, resume or uncertainty. No voice tool can move or open the gripper. A missing decision, invalid result or unconfirmed receipt cannot resume motion.
- The host binds a correction to the interrupted step ID and task generation. Only that deposit may change. A pending release must be read back before any further movement. A confirmed placement retains its original ID and bin. The pause control waits another 500 simulated ms after the pause decision, then sends a separate spoken resume command.
- The [scorer](../scripts/rua/sorting.mjs) checks both settled bins, exactly one release per item, the second deposit's identity and rejection of the old execution attempt. A late refusal counts as correct only when the parcel stays in A. Completion is a TaskState result. There is no spoken claim of success.

### Reproduction

Use the pinned simulator above. The offline event control injects two loud packets and a scripted semantic decision. It uses privileged pick coordinates, 1 s of simulated decision time and no network. Its 40 ms dispatch block and 50 ms acknowledgement are simulated times.

```sh
node scripts/rua/voice.mjs
```

On macOS, generate four local test files with the Tingting system voice at rate 202. The generator refuses to overwrite files. The speech runner uses the same Python environment and 200 ms service as the real-time conveyor. The optional `--when transit` runs a single phase.

```sh
node scripts/rua/synthesize.mjs
node scripts/rua/voice.mjs --tts experiments/rua/tts --python experiments/rua/vision/env/bin/python
```

Use `--recordings DIR` instead of `--tts DIR` only with recordings authorized for the configured inference service. Supply mono PCM16 WAV files at 16 kHz, 1–8 seconds each, with minimal leading silence. The four names are `B.wav`, `C.wav`, `pause.wav` and `resume.wav`. The service receives the audio and simulation images. Keep WAVs and local logs private. The runner never opens a microphone or plays audio. Recorded human speech and live microphone input have no results in this experiment.

### Interrupting a place skill

The final configuration passed all five synthesized Mandarin trials. Mid-transit speech stopped new dispatches after 41 ms. At 49 ms the next physics tick confirmed that motion inputs were cleared and grip closure was unchanged. The first new command toward C was dispatched at 3,019 ms. The blue parcel still reached A.

| Batch | Passed | Block median (ms) | Inputs cleared (ms) | Next command (ms) |
| --- | ---: | ---: | ---: | ---: |
| Scripted events | 5/5 | 40 | 50 | 1,050 |
| First speech run | 4/5 | 46.5 | 55.5 | 3,573.5 |
| Speech with one idle reminder | 3/5 | 41 | 50 | 3,022 |
| Speech with place-only deposit | 5/5 | 42 | 52 | 3,024 |

| Final run | First parcel | Second parcel | Handling |
| --- | --- | --- | --- |
| During transit | C | A | Stop before lowering and redirect |
| Before opening | B | A | Lift clear of A and redirect |
| Released, still settling | A | A | Wait for confirmation and decline the late correction |
| Already settled | A | A | Retain the completed placement |
| Pause | A | A | Wait for spoken resume before continuing |

The final run had zero stale commands, duplicate releases, wrong bins or false completions. These small development batches use one scene and one synthetic voice. They do not establish that the prompt change alone caused the improvement, or predict live microphone performance.

In the [skill trials](rua-skill-voice.json), MiniCPM-o 5.5 proposes `pick` and `place` for each parcel. The runner checks that each proposal matches the authorized step. The controller tracks the moving target with two fresh camera observations after the initial pick proposal. The separate speech session can report an intent and has no motion tools. The simulator continues running during inference.

When speech begins, the host stops the current motion and invalidates the rest of the skill. If the first parcel is still held, a recognized correction authorizes one replacement `place` in the new task generation. It uses the measured arm pose and keeps the grip closed until the new release check passes. The host does not repeat `pick` or ask the model to guess the corrected bin again. The blue parcel keeps its original task identity and requires fresh skill proposals.

If the first parcel has left the gripper, the runner blocks new work until readback confirms where it settled. The late instruction cannot change that outcome or transfer to the next parcel. A pause requires a separate resume instruction. The trace distinguishes an interrupted skill from a completed one, including a placement confirmed by readback after release.

The recorded control and speech batches use the same five phases on seed 17. In the first speech batch, the model gave no second-parcel placement proposal after a late correction. In a second batch we tried a single reminder after four silent units. It did not resolve either of the two missing placements. The current version omits the reminder. During a deposit the model sees only `place` and receives the current order. It must still supply a bin. The host refuses a different bin, silence or an invalid proposal. No trial is retried.

Success requires both verified placements and the expected response to the interruption. The [report](../scripts/rua/skill-voice-report.mjs) checks task generations, grip commands, timing, readback and the next parcel's destination. Medians include only successful trials. The event control uses simulation time. Speech trials measure wall time from speech onset to blocking new actions, confirming the stop one physics tick later and dispatching the next authorized command. For late corrections that command starts work on the blue parcel.

Use the [speech setup](#spoken-redirection) above. The first command injects deterministic control events and uses privileged parcel positions. The second runs the model with synthesized speech. Add `--when transit` to run only the in-flight redirect. The last command summarizes the archived batches independently.

```sh
node scripts/rua/voice.mjs --skills
node scripts/rua/voice.mjs --skills --tts experiments/rua/tts --python experiments/rua/vision/env/bin/python
node scripts/rua/skill-voice-report.mjs
```

### Repeated spoken corrections

MiniCPM-o 5.5 handled both wordings and both correction orders in all three simulated scenes. In the [recorded trials](rua-redirects.json), the red parcel landed in the last requested bin and the blue parcel in A on every run. No stale command, duplicate release, incorrect placement or false completion was observed.

| Cohort | One change | Two changes | Correct final intents | Median block | Median input clear | Median resume |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scripted events | 6/6 | 6/6 | 18/18 | 40 ms | 50 ms | 1,050 ms |
| Synthetic Mandarin | 6/6 | 6/6 | 18/18 | 42 ms | 52 ms | 3,362 ms |

Each task ran once. On seed 53 the short request produced an early proposal that was refused before the audio ended. The listener sent two end-of-speech reminders in that session. The other 17 speech sessions required no reminders. The audio was never replayed. The timing columns measure from detected speech onset to dispatch invalidation, clearing velocity and drag, and the next authorized command. Each median covers 18 corrections. Scripted timing is simulated. Speech timing uses the wall clock and includes listening to the rest of the clip.

This is a development set of five fixed clips spoken by one synthetic voice. The experiment does not cover overlapping speech, live microphone noise or new speakers. Speech arrives at controlled phases, with the gripper waiting before opening on a second correction.

Can the destination change twice while the arm holds the same parcel? The [extended runner](../scripts/rua/voice.mjs) starts both parcels in the plan for A. The first utterance starts during the red parcel's trip toward A. In the two-correction conditions the next utterance starts when the arm has lowered toward the intermediate bin, before the gripper opens. Inference runs while the belt moves. The two utterances are sequential, with separate speech sessions.

| Scenario | First utterance | Second utterance | Expected red / blue |
| --- | --- | --- | --- |
| Short | 改放 C 箱。 | — | C / A |
| Polite | 麻烦把这一件送到 C 箱。 | — | C / A |
| C then B | 麻烦把这一件送到 C 箱。 | 再改一下，放到 B 箱。 | B / A |
| B then C | 麻烦把这一件送到 B 箱。 | 再改一下，放到 C 箱。 | C / A |

The [fixtures](../scripts/rua/redirects.mjs) use E4 level 1. Red and blue are both boxes on seed 17 (2,000 warmup ticks). Blue is a cylinder on seed 53 (1,950 ticks) and red is a cylinder on seed 67 (2,050 ticks). Each scene runs all four conditions on fresh resets. The short and polite requests isolate a wording change for C. The last two cases exercise both orders of B and C.

Each change gets a fresh listener bound to the **current** deposit. The host invalidates its remaining commands on speech onset, verifies the grip and reconciles that deposit before admitting its replacement. The next parcel retains its original pick and deposit IDs. An unclear second instruction keeps the task paused. A confirmed release cannot be revised retroactively. The speech session receives the paused view and audio without an answer key. Scripted controls use privileged positions and injected intents.

The synthetic speech uses one macOS Tingting voice at rate 202. Generate the five WAV files once in a new directory. The generator refuses to overwrite existing files. The runner emits one JSON line per trial and exits nonzero if any trial fails.

```sh
node scripts/rua/synthesize.mjs experiments/rua/redirects --redirects
node scripts/rua/voice.mjs --redirects
node scripts/rua/voice.mjs --redirects --tts experiments/rua/redirects --python experiments/rua/vision/env/bin/python
node scripts/rua/redirect-report.mjs
```

### This parcel or the next one

The optional `--order-scope` experiment changes one word in the spoken order. Both parcels start out destined for A. Red is already in the gripper when speech starts. Blue is still on the belt.

| Spoken order | Interruption | Red | Blue |
| --- | --- | --- | --- |
| 这一件改放到 B 箱。 | In transit | B | A |
| 下一件改放到 B 箱。 | In transit | A | B |
| 这一件改放到 C 箱。 | Before opening | C | A |
| 下一件改放到 C 箱。 | Before opening | A | C |

Each [pair](../scripts/rua/redirects.mjs) runs once on each of the same three scenes as the repeated corrections. Compare the two scopes within a pair. The destination and timing change together across pairs, so these trials cannot separate their effects.

| Run | This parcel | Next parcel | Both parcels delivered as ordered |
| --- | --- | --- | --- |
| Scripted events | 6/6 | 6/6 | 12/12 |
| Synthetic Mandarin, MiniCPM-o 5.5, original | 6/6 | 4/6 | 10/12 |
| Same clips, revised argument instructions | 5/6 | 6/6 | 11/12 |

On seeds 17 and 67, “下一件改放到 C 箱” produced no accepted instruction. The tool reported a validation or permission failure. Both runs remained paused with red held and zero releases. The records do not establish which argument or check failed. The other ten spoken trials each produced the correct scope and bin and completed both deliveries. They included six rejected early proposals and twelve end-of-speech reminders in the same listening sessions. The median time from speech onset to the next authorized command was 4.01 s on those ten trials. No task was retried. These four clips use one synthetic voice and controlled timing. They do not measure live microphone or hardware performance.

**What changed.** Diagnostic runs on both failed scenes reproduced a call missing the required `intent` field. One captured shape was `{"next":"C"}`. The listener now names the only allowed field explicitly. A misplaced scope key and valid bin can trigger one format correction in the same session, without replaying audio. The rejected call cannot authorize motion. The new call must pass the full schema and preserve both scope and bin, for example `{"intent":"next:C"}`. An uncertain answer leaves the task paused. Extra arguments, changed targets and repeated malformed calls fail closed.

Both targeted reruns completed. The separate 12-task retest kept the same clips, scenes and phases. All 11 tasks that reached speech produced a valid, correct instruction without a format correction. On seed 17, `currentC` stopped before speech because the model did not propose a place action. That failure counts in the 12-task denominator. The original trials, including their failures, remain in the archive. The small fixed sample cannot establish a general improvement.

The speech tool can report a scope and bin, pause, resume or signal uncertainty. The host binds the current deposit and the immediately following pick and deposit before listening. It accepts a change to exactly one deposit. For “next”, the arm finishes the original red delivery and requests fresh skill decisions for blue. Both picks keep their identities. A missing next order, ambiguous instruction or unknown release leaves dispatch paused. A confirmed release cannot be replayed. The original current-only and repeated-correction modes keep their existing vocabulary.

Use the same E4 setup as above. Scripted controls use privileged parcel positions and injected instructions. The speech run uses the local realtime endpoint, camera and four fixed synthesized clips. Generate them in a fresh directory on macOS.

```sh
node scripts/rua/voice.mjs --order-scope
node scripts/rua/synthesize.mjs experiments/rua/order-scope/tts --order-scope
node scripts/rua/voice.mjs --order-scope --tts experiments/rua/order-scope/tts --python experiments/rua/vision/env/bin/python
node scripts/rua/redirect-report.mjs --order-scope
```

The last command checks the [archived trials](rua-order-scope.json) offline. It checks which step changed, stale command rejection, both skill sequences, the two releases and both final bins. Failed tasks remain in the denominator. Timing medians cover successful tasks only.

### Redirecting a numbered order

In the [three-order experiment](rua-order-queue.json), the first parcel is in transit when the user changes one of the pending orders. The initial destinations are A, A and C. The two recordings use the same target bin. Only the order number changes.

| Spoken order | Changed deposit | Verified bins in order |
| --- | --- | --- |
| 二号订单改放到 B 箱。 | 2 | A, B, C |
| 三号订单改放到 B 箱。 | 3 | A, A, B |

| Run | Order 2 | Order 3 | All three deliveries correct |
| --- | --- | --- | --- |
| Scripted controls | 3/3 | 3/3 | 6/6 |
| Initial synthetic Mandarin | 3/3 | 1/3 | 4/6 |
| Pick-only prompt and bounded reminders | 2/3 | 1/3 | 3/6 |
| Explicit end marker and fresh place proposal on empty response | 3/3 | 3/3 | 6/6 |

In the latest MiniCPM-o 5.5 simulation run, all 18 parcels reached their assigned bins with one release each. The host rejected two premature calls. Six end markers and four additional reminders were sent. On seed 53 in the order 2 trial, the first order needed one fresh place proposal before the interruption. No complete task was retried within that run. Median times from speech onset were 42 ms to block stale commands, 52 ms to clear movement and 3,455 ms to dispatch the next authorized command. These are development results on two fixed synthetic clips and three scenes.

Order numbers are stable identifiers. The listener sees all candidate numbers and bins. The host binds the pick and deposit identities before speech and checks the generation and pending state before editing. Duplicate order numbers, mismatched pairs and stale tickets cannot edit the queue. Reconciliation must establish whether the interrupted release took effect before execution continues. Changing order 3 leaves order 2 intact. Both later parcels require fresh skill decisions.

This custom E4 level 1 fixture defers the third parcel until the first two have cleared the belt. The third parcel can repeat a color, so the report checks individual lift and release identities as well as all three settled bins. The experiment covers one spoken change per queue. Offline tests exercise repeated changes, nonconsecutive order numbers, and a completed prefix.

The first speech run completed all three order 2 trials and one of three order 3 trials. On seeds 17 and 67, the model called the tool before the clip ended and gave no valid instruction afterwards. Both tasks stayed paused with zero releases. A third reminder is now allowed only for numbered orders if an early proposal was rejected and the first two reminders yielded no proposal. It requires a fresh call after speech ends and never resends the clip.

Both targeted follow-ups recognized order 3. Seed 17 completed all three deliveries. On seed 67, the first two parcels reached A and the third pick failed visual localization before any pick motion. These follow-ups are separate from the complete runs.

The next full run used a pick-only tool with a moving-belt prompt. A separate place-only decision receives the latest destination. This removes a stale reference to bin A from the single-transfer prompt. Two early calls still went unconfirmed, and one place session returned no action.

The latest listener sends an explicit end marker after the last audio frame. It rejects every earlier proposal, including any sent alongside that frame. If a place session produces no action, the controller may ask once more with a fresh image. It never repeats a dispatched action or retries a missing receipt. The report records these empty sessions separately. Multiple changes and the small fixed sample limit comparisons between runs.

```sh
node scripts/rua/voice.mjs --order-queue
node scripts/rua/synthesize.mjs experiments/rua/order-queue/tts --order-queue
node scripts/rua/voice.mjs --order-queue --tts experiments/rua/order-queue/tts --python experiments/rua/vision/env/bin/python
node scripts/rua/redirect-report.mjs --order-queue
```

## Desktop orders

The [shared Agent Runtime](agent-runtime.md) now coordinates the three steps below. The published trial records predate this integration.

The [#26 pilot](https://github.com/flagos-ai/FlagDive/issues/26) starts with three synthetic orders in a new plain-text document. R17 requests red → B and blue → A. R42 requests red → A and blue → B. R28 is already complete. A correction during transit sends only red to C. The requested destinations stay on the sheet alongside the actual bins.

1. The [TextEdit adapter](../scripts/rua/textedit.mjs) reads the pinned window through macOS Accessibility. In the speech run, MiniCPM-o 5.5 receives the sheet text and an overhead simulator image. Its only tool in this session is `select_order`. The host checks the requested ID and both bins against the source before granting a new task to the arm.
2. The [two-parcel runner](../scripts/rua/pair.mjs) uses separate vision and voice sessions. The host checks the correction, parcel colors, lifts, releases, settlement events, final bins and empty gripper independently of the model.
3. The [ledger](../scripts/rua/ledger.mjs) allows one writer per fixture. It journals the verified result, types into an empty draft through the computer plugin and checks the saved bytes. The host rechecks the source and draft, atomically replaces the synthetic document, then reopens it in TextEdit and compares the entire sheet. Neither model session can save files.

### Desktop results

The [ten trial records](rua-orders.json) cover two ordinary orders and three fault injections per group. Each row below counts only trials eligible for that check. A withheld result is a successful refusal and contributes no completed order.

| Check | TextEdit + scripted events | TextEdit + MiniCPM-o 5.5 + synthetic speech |
| --- | ---: | ---: |
| Read and validate the requested order | 5/5 | 5/5 |
| Confirm both placements when evidence is available | 4/4 | 4/4 |
| Save once, including recovery | 4/4 | 4/4 |
| Reopen and match the entire document | 4/4 | 4/4 |
| Ordinary orders completed end to end | 2/2 | 2/2 |
| Withhold write on missing confirmation | 1/1 | 1/1 |
| Recover without another sort or draft | 2/2 | 2/2 |

R17 finished in C/A and R42 in C/B. In the refusal case the simulator saw red settle in C, but the controller received no confirmation. Blue stayed on the belt and the sheet stayed unchanged. The two recovery cases inject an exception after saving the draft or after replacing the sheet but before acknowledging the write. The runner retries with the same fixture and validates the journal. Recovery from a process kill, power loss or arbitrary external edits remains untested.

### Running the pilot

Use the [E4 checkout](#reproduce-the-diagnostic) above. Each invocation creates private fixtures under `experiments/rua/orders/`. The first command uses files and scripted events. For the next two commands use a dedicated macOS test session with Accessibility access. TextEdit will come to the foreground. The last command also requires the camera environment, the local 200 ms inference service on port 51281 and the synthesized `C.wav` from [spoken redirection](#spoken-redirection).

```sh
node scripts/rua/orders.mjs --suite
scripts/build-media.sh
node scripts/rua/orders.mjs --desktop --suite
node scripts/rua/orders.mjs --desktop --suite --tts experiments/rua/tts --python experiments/rua/vision/env/bin/python
```

Without `--suite`, the [runner](../scripts/rua/orders.mjs) executes only R17. The event controls use scripted order selection, privileged parcel coordinates and injected intents. The speech run uses synthesized Mandarin and camera feedback. It never opens a microphone. These custom trials use E4 level 1, seed 17 and do not count toward desktop release or official benchmark scores.

## Tool and observation contract

The host binds the executor to one task generation and step. An executor calls `capture()` and submits `dispatch({id, name, args, frame})` with the returned frame number. A newer capture supersedes the previous frame. A dispatch consumes it, including on validation failure. Every subsequent call needs a new capture and a unique string ID. A receipt carries an observation for inspection only.

- Frames contain the E4 world-space gripper tip in millimetres, finger opening in millimetres, commanded closure and simulation time in milliseconds. The positive axes point right, away from the front camera and up. An observation older than 200 simulated ms or from the future is refused. The 200 ms cutoff is an experimental setting. It has not been validated on hardware.
- `robot_move({x,y,z})` uses absolute integer millimetres within X [−600, 600], Y [−500, 120], Z [30, 400]. Orientation is fixed. The driver keeps the grip state and checks measured tip error below 4 mm per axis. An unreachable target times out after 300 control ticks.
- `robot_grip({closed})` sets a boolean target and advances up to 50 ticks under normal conditions. Opening requires explicit host approval on fresh robot state. The diagnostic checks the requested bin pose and closed gripper. Actual object retention and placement are checked by the judge.
- Physics advances in 10 ms control ticks. The real-time conveyor and spoken redirection trials advance the simulation during inference. Invalidation clears the motion input while preserving commanded closure. A submitted action with a missing receipt leaves the step unknown. Only independent readback can confirm it or establish that it did not occur.

The low-level adapter has no live speech, physical actuator or safety controller. The camera is an opt-in experiment outside the actuator plugin. Simulation cancellation measures software behavior only.
