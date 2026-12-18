# AfterShock build spec v2: replicate the prototype, then improve it

Written Nov 11, 2026. The build spec the app was made from: a faithful replica of the original single-page prototype (section A), then the improvements B1 to B18 (section B), the stack (C) and the look-and-feel bar (D). Code comments cite it as "SPEC B12" and so on.
Tags like [CC-IMP 5] or [CC 1.6] name the item of an earlier research pass an idea came from; that pass is not part of this repository. `RESEARCH.md` (same folder) has the sources. Screenshots: `screens/` (19 PNG files, 1920 by 1072 pixels each).


Plain-words glossary (used throughout):
- **Policy**: the trained model that drives the robot arm. **VLA**: a policy that reads camera images plus a text instruction and outputs arm actions (pi0.5 and SmolVLA are VLAs).
- **Rescue** (or takeover, intervention): a human grabs the leader arm and drives the follower arm because the policy is about to fail. In the prototype it is the orange stretch on the timeline. The research name for training on these is DAgger (see RESEARCH.md section 1.1).
- **Leader arm / follower arm**: the leader is the arm a human moves by hand; the follower copies it and is the one that works.
- **Run**: one attempt at the task. **Pack** (also called "Model run" in the UI): all runs one model did in one batch. **Episode**: one recorded demo or run in dataset terms.
- **Subtask**: a named step of the task (reach, grasp, lift, hold). **Planner**: a layer that picks the next subtask while the policy runs.
- **LoRA**: training a small add-on adapter instead of every weight. **Full fine-tune**: update every weight.
- **Wilson interval**: the 95 percent range around a success rate, designed for small numbers of runs.

---

## A. Faithful replica scope (v1 must match the original)

### A.0 Rule for "match"

The saved `source/index.html` is the **spec of record**. It is one file of HTML, CSS and JavaScript (about 96 KB, 1,198 lines) plus `runs.js` (40 real runs). Where this section and the source disagree, the source wins; tell Chi about any disagreement you notice. v1 ports the source's CSS variables, markup structure, copy and interaction logic as is, into the new stack, then later tickets replace the mock data with real data.

The source is committed unchanged at `reference/prototype/` (index.html, runs.js, img/). It is a reference only, never served by the app.

### A.1 Global look and tokens (copy exactly)

Light palette (CSS custom properties on `:root`):
- `--bg #f6f7f9`, `--panel #fff`, `--ink #16191f`, `--ink-2 #4c5361`, `--ink-3 #8a91a0`, `--line #e3e6eb`
- `--accent #2f5bd3` (blue, primary buttons, links, current nav item text), `--hover #eef2fb`
- Drive lane / policy: `--base #4f7be8`; rescue lane: `--expert #e39a2d`; `--blend #8c6ad8`
- `--ok #1f8a4c`, `--ok-bg #e4f4ea`, `--bad #c2362f`, `--bad-bg #fbe9e8`
- Mode colors: `--drive #4f7be8` (Drive mode, blue), `--watch #8b7cf6` (Watch mode, purple)
- Subtask scale (8 purples, `.t0` to `.t7`): `#d3c6f8 #a58cec #7352d0 #3f2690 #2a1866 #b9a5f2 #8c6fe0 #5a3cb4`. Subtask index j uses `t{j mod 8}`.
- Fonts: system sans stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`), mono `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`. Base 14px, line-height 1.4.
Dark palette already exists in the source under `@media (prefers-color-scheme: dark)`: `--bg #111318 --panel #181b21 --ink #e8eaee --ink-2 #b0b6c2 --ink-3 #7c8392 --line #2a2f38 --accent #7c9cf0 --hover #1f2430 --base #6b91f0 --expert #e8a640 --blend #a387e6 --ok #5cc98a --ok-bg #16301f --bad #f07a72 --bad-bg #3a1c1a --drive #6b91f0 --watch #a597ff`. Port it as is.

**Mode glow (signature look).** `body::after` is a fixed full-window overlay (z-index 100, no pointer events) with an inset box-shadow in the current mode color: a 1px line at 30 percent, a 22px glow at 16 percent and a 90px glow at 12 percent, using `color-mix(in srgb, var(--mode) N%, transparent)`, transition .3s. `html[data-mode="log"]` switches `--mode` from blue to purple. The theme-color meta tag follows the mode. In the screenshots this is the faint blue haze at the window edges. Every screenshot test must include it.

Header (all screens): white bar, 12px/24px padding, bottom 1px line. Left: the **wordmark button** (22px; "A" and "S" are inline SVG glyphs, "fter" and "hock" are weight 300 text, then a small caret) opening a menu with one item "My account" (hash `#account`). Then the nav links in order: Station, Run, Review, Train, Results (7px/14px padding, radius 8, weight 500, grey `--ink-3`, hover and current item get `--hover` background and the current one uses `--accent` text, `aria-current`). Far right, grey 13px, truncated with ellipsis, max 45 percent of width: `Current task: <active task name> · SO-101`.

Routing: hash routes `#station #run #review #train #results #account`. **Default route is `#review`** (when no hash). Query flags used by the prototype for demos: `?log` starts in Watch mode, `?edit` opens the segment editor, `?detail` shows the review detail on small screens. Keep them (tests use them).

Responsive: below 760px the nav moves under the logo as full-width tabs with a bottom border on the current one, `.ds` hides, Review and Results become two-step (list screen, then detail screen with a "Runs" or "Model runs" back button), hardware cards go to 2 columns, Train method cards stack. Port the existing media query block verbatim; add mobile screenshots to the tests (see D).

Reduced motion: `prefers-reduced-motion` turns transitions off. Focus ring: 2px `--accent` outline, 2px offset, on `:focus-visible`.

### A.2 Station screen (`#station`, screenshots 01, 09, 10)

Layout: centered column, max 820px, 32px/24px padding, 22px gap.
1. Title row: `so101-01` (mono, 18px) + green dot + status text. Drive: "connected". Watch: "logger connected · 30 fps".
2. Mode row: segmented pill control **Drive | Watch** (radiogroup; selected pill gets 16 percent mode tint, inset ring, glow). Tooltips on hover or focus: Drive "Aftershock runs your robot and records every run." Watch "Aftershock connects to your existing system and only records." Mode is saved in `localStorage` key `as_mode`; `?log` forces Watch.
   - Drive mode shows a **Setup** menu button: items "Auto detect" (sub-text "Finds the arms and cameras. Move the leader arm when asked."), label "Robot type" with checkable chips SO-101 / Koch v1.1 / AgileX Piper / Other, label "Policy runs on" with chips "This computer's GPU" / "A model server" / "A hosted API". Auto detect shows a 6 second countdown line "Move the leader arm by hand now · N" and then "Set up. Found 2 arms and 3 cameras." Choosing a robot other than SO-101 greys the two arm cards (image hidden, name shows "<name> · not set up") and shows a note under the mode row: Koch "Supported by LeRobot, not tested on a station yet. Plug it in and pick Auto setup." Piper "Supported by LeRobot over a CAN adapter, not tested on a station yet. Plug it in and pick Auto setup." Other: "Your robot": "Connect it with a LeRobot robot config, or let your agent write one. Plug it in and pick Auto setup."
   - Watch mode replaces that with a **Setup** popover (380px) containing: label "Add it to your control loop", a code block exactly:
     ```
     pip install aftershock-logger

     from aftershock import Logger
     log = Logger(station="so101-01")

     # once per control step
     log.frame(obs, sent_action,
               driver="policy",  # or "human"
               policy_action=a_policy)
     log.end(outcome="success")
     ```
     then "Or tell your agent: add the Aftershock logger to my control loop." then label "Check" and a green line "✓ Last episode had every field: cameras, joints, who drove, policy action, outcome."
3. Hardware row: 5 cards in a grid: Robot arm (SO-101, image `st_arm.png`, contain), Leader arm (SO-101, `st_leader.png`), Top camera (Acer A610, `st_top.jpg`), Side camera (C920, `st_side.jpg`), Wrist camera (icspring, `st_wrist.jpg`). Click a card to toggle a small mono detail line. Drive: "usbmodem5C821079501 · claude_follower", "usbmodem5C821091741 · claude_leader", "camera 2 · 640×480", "camera 0 · 640×480", "camera 1 · 640×480". Watch: "from logger · 6 joints · follower", "from logger · expert input", "from logger · images.top · 640×480", "from logger · images.side · 640×480", "from logger · images.wrist · 640×480".
4. **Tasks** list. Task row: editable name (click to edit, plain text) + button "Use" or, for the active task, a dark filled pill "in use". Under it a row of subtask chips (each: 8px colored square from the purple scale, editable lowercase name, hover-revealed "×" to remove, never fewer than one) and a grey "+ Subtask" button. Clicking a chip highlights it and shows a one-line editable description under the chips (colored square, bold subtask name, then the description). Renaming a subtask of the active task renames it on every labeled run. Then the demo line: with a demo, a 168px video thumb (click toggles play, 480 by 270 clip `demo_t0.mp4`) and the caption "Demo · leader arm · 15 s"; without a demo, Drive shows blue "Record a demo" (3 second countdown "Move the leader arm now · 3, 2, 1", then attaches the demo clip), Watch shows muted "Record a demo with your software. It shows up here."
   Seed tasks (exact):
   - "Pick up the tube by the cap and lift it" (in use, has demo) subtasks reach, grasp, lift, hold with descriptions: "Move the open gripper over the tube until the cap is between the fingers." / "Close the gripper on the cap so the tube is held firmly." / "Raise the tube straight up, clear of the table." / "Keep the tube up and steady for about 2 seconds."
   - "Put the tube back in the rack" (not in use, no demo) subtasks reach, grasp, carry, place: "Move the open gripper to the tube on the table." / "Close the gripper on the cap and lift the tube a little." / "Carry the tube over an empty slot in the rack." / "Lower the tube into the slot and open the gripper."
   - "+ New task" appends "Describe the task in plain words" with subtasks reach, grasp (descriptions "Move the open gripper to the object." and "Close the gripper on the object."), name selected for typing.

### A.3 Run screen (`#run`, screenshots 02, 07, 08, 11)

Layout: centered column, max 760px, 24px padding, vertically centered when short.
- Toolbar: task chip (44 by 28 thumbnail of the demo + task name, truncated; click toggles a picture-in-picture "Success demo" over the live view; disabled when the task has no demo), flexible gap, **Model** select (options in source: "pi0.5 LoRA v2", "smolvla_100_dagger", "smolvla_100"; newly trained models are inserted at the top), **Planner** select (options built from setup: "No planner", "Planner: Rules", "Planner: Gemini Flash · needs key" etc.; disabled for a model trained without subtask prompts, tooltip "This model trained without subtask prompts, so a planner can't steer it"), and the blue **Run** button. In Watch mode the model and planner selects and the Run button hide and a muted line shows "pi0.5 LoRA v2 + Rules · from your software".
- 16:9 black video panel (radius 12) playing `run1_top.mp4` (640 by 360, 22.8 s, 30 fps). Overlays: top-left pill ("Ready" before a run, "Policy" in blue while the policy drives, "Human" in orange while a person drives, "Waiting for a run" in Watch, "Logged · success" or "Logged · failed, rescued" at the end in Watch); top-right mono clock `0:00`; bottom-left subtask pill (colored square, subtask name, tiny planner name) shown only when a planner is selected; bottom-right demo PiP (28 percent width, label "Success demo", close button).
- 10px live bar under the video, filled while running with blue (policy) and orange (human) segments.
- Row: muted counter ("31/40 done" idle; "Run 41 · pi0.5 LoRA v2 + Rules" while running; Watch: "40 runs logged", "Run 41 · streaming from your software"), then big buttons: **Take over** (toggles to **Hand back**), **Success** (green outline), **Fail** (red outline). Success and Fail appear when the run ends; Take over only while running (Drive mode only). A takeover auto-ends the run 2.5 s later in the prototype.
- Collapsible **Intervene criteria** (Watch mode: renamed **Success criteria**, and the "Step in when" group is hidden). Groups "Step in when" and "Success when", each a list of editable rows (bold name, sentence), "+ Add" link. Seed rows: Step in when: Stuck "The arm stops making progress, for example hovering over the tube without closing, for 10 s." Too long "The pick is still not done after about 30 s." Success when: Grip "The gripper closes on the tube body, about a third of the way down from the cap." Lift "The tube comes up off the table, about 3.5 cm." Hold "It stays up for 2 s without slipping."
- Collapsible **Planner** (hidden in Watch): description "A planner sits on top of the VLA model. During a run it picks the next subtask and tells the VLA what to do now, for example "grasp" after "reach", while the VLA moves the arm. It works with VLA models trained on subtask prompts." Card "LLM": "Looks at the cameras about once a second and picks the subtask from the subtask descriptions in Station." rows Gemini Flash (Connected, "~$1/h est."), Claude Haiku ("Add API key", ~$3/h), GPT mini ("Add API key", ~$1/h); Add API key swaps to a password field plus Save. Card "Rules": "A script that checks the gripper and joints every frame. Fast, free, no model calls." with one line per subtask ("ends when the gripper is open and within 2 cm of the cap" etc., right-aligned "38/40 runs", tooltip "Labeled runs where this rule switches within 0.3 s of the label"), footer "Written by the agent from your subtasks and 40 labeled runs" with buttons Regenerate (1.2 s "Writing rules from 40 labeled runs…") and Import script (swaps to "planner_rules.py · imported · next_subtask(state, subtask)" with Replace / Generate instead).
- Finished runs are saved into the pack of the model + planner pair that ran them (logic in source `runPack`, `saveRun`).

### A.4 Review screen (`#review`, screenshots 03, 12, 13, 14)

Two or three panes: **run list** (250px, white, right border, scrolls) | **stage** (flex, content max 820px) | optional **details drawer** (240px, left border).
- List header (sticky): pack selector button (small blue "Model run" tag, model name bold, muted "Oct 26 · 40 runs", caret) opening a menu of packs (each with an "example" dashed tag for sample packs); below, filter chips **All 40 / Rescued 9 / Failed 9** (selected chip is dark ink with panel-colored text).
- List rows (grid 8px dot | name | mini bar | time): green dot for success, red for failed; name "#0"... (mono, muted, or the custom name); a 6px two-color bar (blue policy, orange rescue) scaled to run length; time "08:36" mono. Selected row has `--hover` background and a 2px blue left edge.
- Stage: header with the run name (editable in place, click to rename, Enter confirms, default "Run #1") and muted mono "Oct 26, 08:37". Video block 16:9, black, radius 12: top camera plus a wrist-camera picture-in-picture (24 percent width, bottom-right). Under it the **lanes**: drive lane (16px, policy blue / rescue orange), subtask lane (10px, the purple scale), a thin clickable scrub strip with a play-head line, and a red triangle failure marker above the lanes at the failure frame (failed runs only). Hovering any segment shows a dark tooltip such as "Rescue · 14.3 s to 22.8 s". Click the strip to move the play-head.
- Control row: ▶ / ❚❚ button, mono time "0.0 s", flexible gap, **Success** and **Fail** toggle buttons (selected state tinted green or red), pencil icon (edit) and info icon (details). 
- **Edit panel** (pencil): table of the two drive segments (Start, End, Length, Frames, with Policy and Rescue legend squares) and the subtask rows each with a dropdown of subtask names (with "+ Add subtask" input), start, end, length, frames and a delete "×"; "+ Subtask" splits the last segment in half. In edit mode the boundaries show draggable handles (12px grab area, 2px line) and the failure marker is draggable; dragging shows a time tooltip. For a failed run a red "Failure" section: Time, Subtask (derived from the marker), Reason dropdown with seed reasons **Grasp slip, No grasp, Dropped after lift, Can't reach** plus "+ Add reason".
- **Details drawer** (info): Run, Started, Length ("22.8 s · 685 frames"), Batch, Model, Takeover time.
- Selecting a run in Results opens it here.
- The first-pass labels are computed by `prep()` in the source: drive lanes from the log, subtask cuts at 22 percent, 42 percent, 66 percent of the run, failure marker 40 frames (1.3 s) before the takeover, failure reason guessed from which subtask the marker falls in (reach to "Can't reach", grasp to "No grasp", lift to "Grasp slip", hold to "Dropped after lift"). Port as is for v1 and label it "auto-labeled" in the code, not in the UI.

### A.5 Train screen (`#train`, screenshots 04, 16, 18)

Centered column, max 720px. Section headings are uppercase 13px grey with letter-spacing.
1. **START FROM**: select, options "pi0.5 LoRA v2 (current)", "pi0.5 LoRA v1b", "pi0.5 · base", "SmolVLA · base", "Dream-1 · base".
2. **DATA**: two expandable cards. "Teleop demos" (mono summary "1 pack · 20 episodes") with packs "Leader arm demos · Oct 28" (20/20) and "Leader arm demos · Oct 21" with an "example" tag (0/8); expand a pack to tick single episodes ("#0  1290 frames" style). "Recoveries" with a blue "DAgger" tag ("1 pack · 9 rescues"), one row per model pack that has rescued runs. Checkbox per pack with a mixed state. Under the cards: "Recipe: Teleop + DAgger" (or "Teleop" or "DAgger", or "Pick at least one run.").
3. **TRAINING**: two cards. "Full fine-tune" / "Updates every weight" and "LoRA" / "Trains a small adapter with the base model's weights frozen". Per-model warnings in orange: pi0.5 full: "⚠ Needs over 70 GB of GPU memory. Two 5090s are not enough, so this rents a cloud GPU." Dream-1 full: "⚠ Runs on Dream Labs · $200 a job"; Dream-1 LoRA: "⚠ Dream Labs offers full fine-tune only, so this needs the weights on your own GPUs."
4. Output row: bold model name input (auto name like "pi0.5 LoRA v3"), mono summary "29 episodes · 14,729 frames · 10k steps" (check: 20 demos total 11,610 frames plus 9 rescues total 3,119 frames, computed from the source), blue big **Train** button (disabled until something is picked).
5. After Train: green notice "✓ Training <name>   Results ›". The new model is added to Run's model dropdown and Results gets a "Not run yet" entry.

### A.6 Results screen (`#results`, screenshots 05, 15)

Left list of packs (newest first, pending first) each with bold name, muted "Oct 26 · 40 runs" (+ " · example"), mono success percent on the right (78%, 85%, 50%, 70% for the seed), and a caret that expands the pack's runs (click a run to open it in Review). Right stage: header with blue "Model run" tag, bold name, a receipt icon button, "example" tag, mono date.
- **Success rate** card: big percent, mono "31 of 40 runs", a range bar (track, blue outlined range, dot at the rate), note "95% range 62 to 88% · 9 rescued" (Wilson interval, z = 1.96; for 17 of 20 the range is 64.0 to 94.8 percent, which the screenshot rounds to "64 to 95%").
- **Failure analysis** card: "N failed", table Subtask (purple square + name, grouped), Reason, Runs (mini red bar + count).
- **Receipt** (icon button toggles): Planner (if any), Base model, Training ("LoRA · 10k steps"), Recipe, Prompts ("Task only" or "Task + 4 subtasks"), then Data lines per source pack with counts and run id ranges and frame counts, then Total.
- Pending pack: card "Run a batch with this model to see its success rate."

### A.7 My account (`#account`, screenshot 17)

Heading "My account"; definition list Company "Chad Tube Pick", Stations `so101-01` (mono), API key `aftr_••••••••3f9c` + muted "shown once"; expandable "Connect your agent" with `claude mcp add --transport http aftershock https://mcp.aftershock.dev --header "Authorization: Bearer YOUR_KEY"`; button "New API key" (replaces the key with a random `aftr_...` and "copy it now, it is shown once"). Note: `mcp.aftershock.dev` and `aftershock.dev` are not ours (aftershock.dev already answers with someone else's site); use a placeholder host until Chi picks a real domain.

### A.8 Password gate (screenshot 00)

Server-side gate: any request without the session cookie returns HTTP 401 with a small centered card (320px, radius 14): bold "AfterShock", password field (placeholder "Password", label "Password"), blue "Enter" button, a red small error line. It posts to `/__login`, which answers 303 and sets a cookie. Keep the same look. The password is a Vercel environment variable (`GATE_PASSWORD`), never committed.

### A.9 Mock data to carry over (exact)

- `runs.js`: 40 runs for the real pack "pi0.5 LoRA v2", Oct 26, 08:36 to 09:07. Fields: `e` index, `o` outcome ("s" or "f"), `n` frames at 30 fps, `t` clock time, `s` drive segments `["b"|"e", start, length]` (b = policy, e = rescue). 31 successes and 9 failures; all 9 failed runs are exactly the 9 rescued runs (#1, 10, 15, 16, 17, 24, 26, 28, 38), computed by script. Rescue frames total 3,119.
- Three example packs generated by `fakeRuns` with fixed seeds: "pi0.5 LoRA v2 + Rules" Oct 26 (17 of 20), "pi0.5 LoRA v1b" Oct 25 (10 of 20), "pi0.5 LoRA v1" Oct 24 (14 of 20).
- Demos: 20 episodes Oct 28 with frame counts from `DEMO_LEN` (11,610 frames total) and 8 example episodes Oct 21.
- Media: `run1_top.mp4` 640x360, 22.8 s; `run1_wrist.mp4` 320x240; `demo_t0.mp4` 480x270, 7.6 s; all 30 fps. Real robot footage; one clip stands in for every run.

### A.10 Known issues in the prototype (verified against the source; do not copy blindly)

The prototype owner's list, checked:
- **"Train is fake"**: true that nothing trains. But Train does create a "Not run yet" pack in Results and adds the model to Run's dropdown. The real gap: no runs ever arrive for it unless the user presses Run, and nothing produces a checkpoint.
- **"New model never shows in Results"**: not exactly true; it shows as "Not run yet", sorted first (source line 1132, `pending: true`). It never gets a score because its pack has no runs. CC-RESEARCH 3.3 and CC-IMP 4 repeat the walkthrough's wording ("never reaches Run or Results"); that part is wrong, the source shows it does reach both. The real gap is unchanged: nothing produces a checkpoint or runs for it.
- **Watch/Drive silently reshapes Run and Station**: true (it hides model, planner and Run controls, and renames the criteria panel). Intentional but unexplained. v1 keeps it; the improvement list adds a visible one-line explanation.
- **Logo accessibility**: the wordmark is an SVG-glyph button with `aria-label="AfterShock menu"` on the button but the logo SVG parts are `aria-hidden`; the page title differs between gate ("AfterShock") and app ("AfterShock prototype"). Fix both in v1 without changing the look (visible text stays identical).
- Confirmed by script on `runs.js`: all 9 failed runs are exactly the 9 rescued runs, so in the prototype a rescue always counts as a failure. [CC 3.3] raised this; B15 below fixes it in the product.
- Found while reading the source: the details drawer hardcodes "Oct 26", "round 2b" and "pi0.5 LoRA v2" for every run; the account key is fake; run ids on the Results receipt use a range format (first id, a dash character, last id), keep that in words only; the default route is Review, not Station; the prototype is not keyboard operable on the timeline; only one demo clip stands in for all runs.

---

## B. Prioritized improvements (each with why and acceptance criteria)

Priority key: P0 = needed for the product to be real, P1 = makes it clearly better than alternatives, P2 = polish. Tickets in section E map to these.

**B1 (P0). Real Logger SDK and ingest API.**
Why: Watch mode is the product's entry point and today it is only a code sample; LeRobot already produces the data (RESEARCH.md 1.2), so the logger must meet users where they are.
Acceptance:
- `pip install aftershock-logger` works from a built wheel in CI (not published to PyPI). `Logger(station=...).frame(obs, sent_action, driver="policy"|"human", policy_action=...)` and `.end(outcome=...)` exactly as shown on the Station screen.
- Logger writes a local **LeRobotDataset v3** (parquet plus mp4) with extra features `intervention` (bool, true on human-driven frames, the same column LeRobot's `lerobot-rollout --strategy.type=dagger` writes) and `policy_action`, and calls `finalize()`; it works offline and uploads in the background with resume.
- Ingest API: `POST /api/v1/episodes` (start), chunked upload of frames and video through signed upload URLs, `POST /api/v1/episodes/{id}/end`. API keys are hashed at rest, shown once, rotatable; "New API key" on My account is real.
- [CC-IMP 11] A public **schema doc** lists every field `log.frame` and `log.end` accept (units, dtype, required or not). The Station "Check" validates stable fps, camera names against the station's cameras, and a non-empty task string, and refuses an episode with missing required fields with a readable reason. Why: the SmolVLA authors report vague task labels such as "Move" and "Pick" and inconsistent camera names in community data (Hugging Face SmolVLA blog, quote verified).
- [CC-IMP 11] A small reference adapter lets a `lerobot-rollout` user feed Watch mode without writing code.
- Live proof: a script drives a real or recorded SO-101 session (a real LeRobot dataset from the Hub counts) through the SDK and the Station "Check" line turns green only when the last episode really has cameras, joints, driver, policy action and outcome. Mocked checks do not count.

**B2 (P0). Real dataset import and export (LeRobot and Hugging Face).**
Why: most users already have LeRobot datasets; import removes the cold start. Export closes the loop with `lerobot-train` and openpi.
Acceptance:
- Import by Hugging Face `repo_id` or upload. Reads v3.0 (and converts v2.1 with the official converter step documented). Maps `intervention` onto Policy and Rescue lanes, `task_index` onto tasks, episodes onto runs.
- Export a pack selection as a v3 dataset with the `intervention` column removed or kept, as a user option (LeRobot's merge requires the same features, see RESEARCH.md 1.2), and a "copy the train command" button for `lerobot-train` and for openpi.
- [CC-IMP 7] Exported packs carry extra columns `intervention`, `driver`, `policy_action`, `subtask_index` and an episode-level outcome; `finalize()` is called before any push (the LeRobot v3 doc says to always call it, verified). A dataset recorded with `lerobot-rollout --strategy.type=dagger` imports with interventions drawn as rescue segments. P2: an RLDS export (`is_first`, `is_last`, `observation`, `action`, with driver and intervention as per-step metadata).
- Live proof with one public SO-101 dataset from the Hub: import, review three episodes, export, and verify the export loads with `LeRobotDataset(...)` without errors.

**B3 (P0). Real video and timeline review, with keyboard shortcuts.**
Why: review is where a user spends most time; Hugging Face's viewer and Foxglove set the bar (synced charts, arrow keys). The prototype timeline is mouse only.
Acceptance:
- Frame-accurate scrubbing at 30 fps (use `requestVideoFrameCallback`; show frame number). Top camera and wrist camera stay in sync within one frame.
- Shortcuts: Space play or pause, Left and Right step one frame, Shift plus arrows step one second, J and K and L for slower, pause, faster (0.5x, 1x, 2x), "[" and "]" jump to previous or next segment boundary, "N" and "P" next and previous run, "S" mark Success, "F" mark Fail, "E" toggle edit, "?" shows a shortcut sheet. Note LeRobot's own session keys are Space (pause or resume policy), Tab (start or stop a correction), Enter (push), Esc (stop); use the same keys on the Run screen so muscle memory carries over. **Correction from the check:** per the LeRobot HIL page, Tab starts or stops a correction only while the policy is paused, so Take over is Space then Tab, not Tab alone; a foot pedal is selected with `--strategy.input_device=pedal`.
- Joint state and action line charts under the lanes, synced to the play-head, with the policy action and the sent action overlaid (this is where the difference between what the policy wanted and what the human did becomes visible). Read from the dataset.
- Edits (segment boundaries, failure marker, reason, success or fail) persist, have undo and redo (Cmd or Ctrl Z), and are saved with a visible "saved" state. Deep link to a run and time (`#review/<runId>?t=12.4`), as the Hugging Face viewer does.
- [CC-IMP 9] A **Next unlabelled** button and a "1 to 5" quality key per run (Label Studio's robotics review template does both, verified). Episodes with low movement, jerky motion or outlier length are listed and can be excluded from packs in one click (the LeRobot dataset visualizer's filtering panel does this, verified). In T4, Review opens on the most recent unlabelled run; T1 keeps the prototype's default (run #1) so the screenshot baseline matches.
- Performance: 200 runs in the list scroll at 60 frames per second (virtualized list); video starts under 1 second on a 25 MB clip over broadband.

**B4 (P0). Training job integration that really trains, and results that update afterward.**
Why: this is the biggest gap in the prototype; the loop is the product.
Acceptance:
- A small **runner** program (`aftershock-runner`, Python) the user starts on the GPU machine. It polls the server for jobs, pulls the selected episodes as a v3 dataset, runs `lerobot-train` (for SmolVLA) or openpi `compute_norm_stats` plus `train` (for pi0.5, using the memory needs in RESEARCH.md 1.3: refuse a full fine-tune of pi0.5 below 70 GB of free GPU memory and say so in words), streams loss and step counts back, uploads the checkpoint reference, and marks the job done or failed.
- Job states shown in the UI: queued, preparing data, training (step N of 10,000, loss, ETA), done, failed (with the last 50 log lines). The "✓ Training <name>" notice becomes a live progress card. A failed job never creates a model.
- When a job finishes, the model appears in Run's dropdown and a Results entry that says "Not run yet" until the first batch; the Results entry also shows which round it is (round 1, 2, 3) and the delta in success rate versus the model it started from, with the interval.
- [CC-IMP 4, 13] **Lineage on Results:** which demo packs and which recovery packs built each model, and which model those recoveries were collected on. **Before Train:** show estimated GPU memory, wall-clock time and the source of the estimate (openpi README memory table and the LeRobot hardware guide, both verified: pi0 and pi0.5 about 24 to 40 GB, SmolVLA about 10 to 16 GB). Keep a held-out slice of demos and report validation action error at the end. The LoRA card is disabled with a reason when the chosen backend does not support it (the openpi PyTorch path does not support LoRA, mixed precision or FSDP, verified; LoRA is JAX only).
- No paid cloud GPU is rented by default (no pay-per-use services). Cloud adapters (for example a rented GPU) are a later, opt-in addition. The prototype's warning text "rents a cloud GPU" must be replaced by a button that is off by default.
- Live proof: one real SmolVLA fine-tune of a few hundred steps on a small public dataset through the runner, end to end, with the resulting checkpoint loading in `lerobot-rollout`. A skipped live proof is a failure.

**B5 (P0). Real Run screen.**
Why: Drive mode is simulated today.
Acceptance:
- A `aftershock-runner` mode drives `lerobot-rollout --strategy.type=dagger` style control (pause, correction, resume, leader mirrors follower) and streams camera frames (WebRTC or low-latency MJPEG) to the Run screen; the server records the episode with the `intervention` column. Take over and Hand back buttons call it; Tab and Space mirror them.
- [CC-IMP 5] **Handover without jumps.** Take over first pauses the policy and syncs the leader arm to the follower; the UI shows sync progress and a joint-error number before the human gets control. The LeRobot docs say jumps end up in the recorded corrections and teach jerky trajectories (quote verified). A jump detector flags any correction whose first command differs from the last follower state by more than a threshold the user can set; flagged corrections are left out of packs by default.
- Success and Fail labeling writes the outcome; planner selection passes through (Rules script and LLM planners as in the prototype).
- Live proof: one real rollout on hardware or a recorded replay clearly marked as a replay.

**B6 (P1). Honest statistics on Results.**
Why: with 20 runs the prototype's 85 percent and 78 percent look different but are not (ranges 64.0 to 94.8 and 62.5 to 87.7, computed from the prototype's Wilson function; RESEARCH.md 1.4).
Acceptance:
- [CC-IMP 2] Every rate on screen shows k of n and its range; a bare percentage never appears alone. Example or mock runs are excluded from comparisons by default and tagged. The Results sidebar sorts by date (not by percent) when run counts differ, and shows n next to each rate. The compare view also shows the difference with its range, the probability that B beats A, an exact test p value and a "runs needed" number at 80 percent power. For scale, with the prototype's own numbers (31 of 40 against 17 of 20) Fisher exact p is 0.73 and a gap of 78 versus 85 percent needs about 482 runs per model (my recomputation matches).
- Show success rate with the Wilson 95 percent range (keep), plus a **compare** control: pick two model runs and see "difference not clear yet, about N more runs per model would tell" or "A is better than B at 95 percent". Use a sequential test (STEP or N-SCORE, links in RESEARCH.md) so the user can stop early; show the evidence rule in one plain sentence.
- **Subtask progress score** (partial credit): a run that reaches and grasps but drops the tube scores 2 of 4; show mean progress with a range next to pass or fail (the N-SCORE paper reports faster separation of policies with partial credit).
- [CC-IMP 10] A per-subtask **funnel** (share of runs reaching each subtask, with ranges), completion time and time to first intervention shown as distributions, a smoothness number per run (SPARC or a simple jerk measure, as in NVIDIA's RoboLab post, verified), and failure events (drop, wrong grasp, collision) placeable on the timeline. The evidence that fine-grained progress separates policies faster than pass or fail is Snyder et al. 2026 (arXiv 2603.13616); CC-IMP calls it "Vincent et al.", which is wrong.
- Failure analysis by subtask and reason (keep), plus **rescue rate** and **time to first rescue** per model, and a trend across rounds (round 1 to round N) so the user sees whether corrections are paying off.
- Guard rails in words: warn when runs were not independent (for example lighting or object start position changed between runs, a user-tickable "same setup" box per batch) and recommend fixing the number of runs before starting, citing the caveat in RESEARCH.md 1.4.
- Unit tests for the interval and the tests against published numbers (16 of 20 gives 58.4 to 91.9 percent).
- Export a one-page report (PNG or PDF) for a model run [CC-IMP 14]: criteria text, k of n per model, ranges, the comparison test, session details (B14) and the failure table with example clips; a read-only share link needs its own access design, so it is P2.

**B7 (P1). Subtask labeling that helps, not just displays.**
Why: Encord and Segments.ai show that labeling cost is the bottleneck; the prototype already auto-labels with rules, so make the human work only on boundaries.
Acceptance: rule-based pre-labeling stays; add "apply to all runs in range", multi-select runs in the list with bulk Success or Fail, a "suspect labels" filter (runs where rules and human disagree by more than 0.3 s, the prototype's own tolerance), and an "agreement" number that is real, replacing the hardcoded "38/40 runs". [CC-IMP 8] Proposed outcomes and subtask boundaries are marked "proposed", a human confirms or edits, and agreement per task is tracked. The detector is swappable (rules from the criteria, a local reward model, a remote API) without changing the review screen. P2 candidates to try later: LeRobot's ROBOMETER and SARM reward models and the `lerobot-annotate` VLM pipeline (all three on LeRobot docs, verified). Keep the human step: Kress-Gazit et al. say automated failure assessment is not yet reliable (quote verified).

**B8 (P1). Data curation for training.**
Why: Sirius shows that how interventions are weighted and trimmed matters (RESEARCH.md 1.1); Neuracore and Foxglove offer outlier views.
Acceptance: in Train, options "drop the N seconds before each takeover" (default 0, with an explanation), "weight rescue frames x" (default 1), per-run preview thumbnails, a frame and episode count that updates live, and a receipt that records these options.

**B9 (P1). Dark mode, manual toggle, and theme checks.**
Why: the dark palette already ships but cannot be switched by the user and has not been checked.
Acceptance: header toggle with three states (system, light, dark) saved per user; all screens checked in dark with screenshot tests; contrast at least 4.5 to 1 for text and 3 to 1 for UI parts, measured by an automated check (axe) and fixed where the dark tokens miss; the mode glow keeps working in both themes.

**B10 (P1). Accessibility.**
Why: timeline and menus are mouse only today.
Acceptance: axe-core reports zero serious or critical issues on all six screens in light and dark; full keyboard use of menus (arrow keys, Escape), the segmented Drive or Watch control, the lanes (focusable segments with text alternatives such as "Rescue, 14.3 to 22.8 seconds"), the editable chips; the logo is exposed as a link or button named "AfterShock" with a name that matches its visible text; `aria-live` announcements for run start, takeover, save and job progress; target size at least 24 by 24 CSS pixels for controls; respects reduced motion. Page title identical in gate and app (just "AfterShock").

**B11 (P2). Explain mode changes.**
Why: Drive versus Watch silently hides controls. Add a one-line muted note under the mode switch on Station and Run ("Watch: your software drives, AfterShock only records. Model, planner and Run controls are hidden.").

**B12 (P2). Multi-station and teams.**
Why: "Stations" is plural in the account screen. Acceptance: more than one station per company, switcher in the header menu, per-station tasks and hardware. Invite by email is out of scope for v1. [CC-IMP 16] The station list shows each arm's state (idle, policy running, needs help, human driving) with one Take over target; Take over pressed in the list of any browser of the company reaches the runner through the Run screen that holds its link (shown with the replay runner, not on a robot); Results can aggregate or split by station. Evidence is thin for small teams (ThriftyDAgger and Fleet-DAgger tested 3 and 4 robots in labs), so keep it P2.

**B13 (P2). Optional deep-dive viewers.**
Why: Rerun and Foxglove are the standard for debugging a single episode. Acceptance: "Open in Rerun" shows the command `lerobot-dataset-viz --repo-id <id> --episode-index <n>` (and `--display-mode foxglove`), with a copy button. No embedding in v1.

**B14 (P2). A/B back-to-back evaluation mode.**
Why: RoboArena's design (two policies, same scene, double blind) removes setup drift. Acceptance: Run can queue "model A then model B on the same reset" and hide model names until both are labeled; results record the pairing. [CC-IMP 3] Also store an initial-condition photo per run and show it as an overlay for the next reset, and store evaluator, date, lighting note, criteria version and run order with each session. Kress-Gazit et al. recommend interleaved, evaluator-blind rollouts with matched initial conditions (quote verified).

**B15 (P0, new in v2). Three outcomes, not two** [CC-IMP 1, CC 3.3].
Why: in the prototype every rescued run is a failed run (checked by script, A.10), but LeRobot tags `intervention=True` on frames inside episodes that may still finish the task (HIL docs, verified). Intervention rate and autonomous success rate are different numbers and both matter.
Acceptance:
- Every run has exactly one outcome: autonomous success, completed with help, failed, aborted. The outcome is set automatically from the success criteria and can be overridden by hand; the override is logged with who and when.
- Review filter chips become All, Autonomous, Helped, Failed. Results shows autonomous success rate, assisted completion rate and intervention rate as three separate counts, each with a range.
- T1 keeps the prototype's two-outcome look (screenshot parity); this change lands in T2 (schema) and T4 and T6 (screens).

**B16 (P1, new in v2). Recovery and correction as two rows** [CC-IMP 6, CC 1.1].
Why: RaC (Hu et al., arXiv 2509.07953) has the operator first rewind to a familiar state and then complete the subtask, and reports the policy "scales linearly in the number of recovery maneuvers" (quote verified); LeRobot's HIL protocol has the same two steps. It is one paper's claim from the abstract, so the product should let a team test it, not assume it.
Acceptance:
- The segment editor shows Recovery and Correction as separate rows inside each rescue, split automatically where the subtask progresses again and editable by hand.
- Results shows per-subtask counts of recoveries and corrections and human seconds per autonomous success.
- A pack can be built with or without recovery segments (extends B8).

**B17 (P2, new in v2). Intervention prompts with a human-time budget** [CC-IMP 12, CC 1.1].
Why: the prototype's Stuck and Too long criteria do nothing yet; ThriftyDAgger asks for help only when states are novel or risky under a budget (quote verified).
Acceptance:
- When a Stuck or Too long rule fires, Run shows a countdown prompt and logs whether the human took over, ignored it or took over early.
- Results shows human seconds per autonomous success, by model. A session can set a budget of interventions or human minutes, and Run shows what is left.

**B18 (P2, new in v2). Planner as its own variable** [CC-IMP 15].
Why: the planner (Rules or an LLM) changes results but is only part of the model name, so two changes in one comparison cannot be told apart.
Acceptance:
- Model runs are keyed by (model, planner, planner version); Results can hold one fixed while comparing the other. Planner choices are logged as timeline events in Review.

---

## C. Recommended stack, repo layout and deploy

**Stack (recommendation; ticket 1 may change it with a written reason):**
- Web app: TypeScript, Next.js (App Router) on Vercel, React Server Components for data screens, plain CSS files that carry over the prototype's variables (no CSS framework; the look is hand-tuned and must match pixel for pixel). Next route handlers for the API.
- Database: Postgres through Neon (Vercel Marketplace). ORM: Drizzle. Files (video, thumbnails, checkpoints index): Vercel Blob with signed uploads and HTTP range requests.
- Python packages: `packages/logger-py` (the SDK, uses `lerobot` data classes), `packages/runner-py` (the GPU runner). Built with `uv`; tests with `pytest`.
- Tests: Vitest for logic, Playwright for end-to-end and screenshots, axe-core for accessibility, pytest for Python.
- CI: GitHub Actions. Required checks on `main`: typecheck, lint, unit, e2e, screenshot diff, axe.
- Heavy work (large Parquet or video conversion, training) never runs in Vercel functions; it runs in the runner on the user's machine. Limits: serverless function body and duration limits apply (check current Vercel limits in the ticket before designing uploads; use signed direct uploads).

**Repo layout:**
```
reference/prototype/        original index.html, runs.js, img/ (read only)
apps/web/                   Next.js app (app/, components/, styles/, lib/)
apps/web/styles/tokens.css  ported CSS variables, light and dark
apps/web/tests/e2e/         Playwright specs and screenshots
packages/logger-py/         aftershock-logger
packages/runner-py/         aftershock-runner
packages/stats/             Wilson, STEP or N-SCORE, with tests (TypeScript)
db/                         Drizzle schema and migrations
docs/                       SPEC.md, RESEARCH.md copies
.github/workflows/
```

**Deploy:** Vercel, project connected to GitHub, **production branch = `main` from the very first deploy**; preview deploys for PRs. Environment variables in Vercel only (`GATE_PASSWORD`, database URL, blob token); none in the repo, none in chat.
Health check at `/api/health` returning the release SHA.

---

## D. Visual and look-and-feel acceptance criteria (copy into EVERY ticket)

1. **Reference screenshots.** The 19 files in `screens/` (all 1920 by 1072) are the human reference. Because fonts differ between machines, the automated baseline is generated by rendering `reference/prototype/index.html` itself in the same Playwright browser and viewport (1920 by 1072, device scale 1, light color scheme, reduced motion on, fixed time via mock clock) and comparing the new app to it. Reference states needed: station (drive), station (watch), station setup popover open, run idle, run expanded task demo, run in progress, run (watch), review list with run selected, review details drawer open, review with segment editor open, review rescued filter, train, train with Teleop expanded, train after pressing Train, results, results with the Rules example selected, account, gate.
2. **Pass rule.** For each state, `toHaveScreenshot` with `maxDiffPixelRatio: 0.002` and per-pixel `threshold: 0.1`; video elements, the run clock and animated counters are masked. Add the same states at 390 by 844 (mobile) and 1280 by 720, compared against the prototype rendered at those sizes.
3. **Tokens.** Colors, radii, spacing and type sizes come from `tokens.css` copied from the prototype's variables; a unit test fails if any color value in the shipped CSS is not one of those tokens (new tokens must be added on purpose in the PR).
4. **Signature details must survive:** the mode glow on the window edge in both modes; the 8px colored squares on subtasks; the two-color run bars; the red triangle failure marker; the dark filled "in use" pill; the rounded segmented Drive or Watch control; the blue "Model run" tag; dashed "example" tags; mono for ids, times and counts.
5. **Allowed differences** (must be listed in the PR description): only the improvements in section B, each shown as before and after screenshots.
6. **Dark mode:** the same states in dark, compared against the prototype with `colorScheme: 'dark'`.
7. **No placeholder text** in shipped screens; the prototype's seed copy stays exact (section A).
8. **Accessibility gate:** axe with zero serious or critical issues per screen.

---
