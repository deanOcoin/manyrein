// Parallel branches only read or experiment in disposable copies. A single
// conversation owns the patch and the final handoff, including blocked paths.
import { recipe, model, reader } from "./steps.mjs";

const report = (prompt) => model(prompt, { files: "read" });
const trial = (prompt) =>
  model(
    prompt +
      " Work in this disposable copy with local fixtures. Skip commands that access live services, shared data or the user’s home directory. Record commands, outcomes and any checks you could not run.",
    { talk: "new", files: "copy" },
  );
const decide = (prompt, ...answers) => ({ kind: "decide", prompt, answers });
const ask = (prompt, ...answers) => ({ kind: "ask", prompt, answers: [...answers, "Stop"] });
const reviewCases = (cases, prompt) => ({
  kind: "each",
  over: "lines",
  lines: cases.join("\n"),
  files: "read",
  together: 3,
  prompt,
});

export const coding = [
  recipe(
    "code-feature",
    "Build",
    "Feature from a brief",
    "Turn a request into one tested user journey.",
    {
      "User journey": reader(
        "Trace the closest existing journey from first action to saved result. Sketch the proposed happy path, empty state and a recoverable error in user terms.",
      ),
      "Reuse map": reader(
        "Find the existing components, service boundaries and fixtures this addition can reuse. Cite paths and identify anything that would require a new dependency or persistent format.",
      ),
      "Acceptance plan": report(
        "Choose the smallest useful end-to-end slice. Number the acceptance examples with input, action and observable result. Name deferred work, affected files and open product decisions.",
      ),
      "Choose scope": ask("Build this slice, or tell me how to narrow it?", "Build", "Revise"),
      "Refine scope": report(
        "Revise the acceptance examples to address the feedback. Call out changes to effort or scope and carry forward any unresolved question.",
      ),
      "Scope handoff": report(
        "Return the latest plan, requested adjustments and the remaining question. Leave the implementation untouched.",
      ),
      "Build the slice": model(
        "Implement only the approved examples using existing patterns. Add focused behavior tests and exercise the real entry point locally where possible. Record the agreed scope, files and verification result per example.",
      ),
      "Check the journey": trial(
        "Use the latest scope described in the build report. Try the approved examples with fresh state. Check that a failure can be corrected without losing input. Distinguish what you observed from what the code suggests.",
      ),
      "Check the boundary": reader(
        "Trace the changed public interfaces into existing callers. Report unintended changes to old behavior or unrelated edits with file references.\n{{changes}}",
      ),
      "Close gaps": model(
        "Resolve confirmed issues within the approved slice and rerun affected checks. Give the user a short walkthrough, an evidence line per acceptance example and a list of remaining gaps.",
      ),
    },
    [
      "Request > User journey > Acceptance plan",
      "Request > Reuse map > Acceptance plan > Choose scope",
      "Choose scope:Revise > Refine scope x2 > Choose scope",
      "Choose scope:Revise > Scope handoff",
      "Choose scope:Build > Build the slice > Check the journey > Close gaps",
      "Build the slice > Check the boundary > Close gaps",
    ],
    {
      tip: "Describe who needs the feature and what should happen. Review a small plan before edits, then follow the result through the interface, stored state and tests.",
      example:
        "Let readers pin one article for offline reading. Show what happens when storage is full and let them retry.",
    },
  ),
  recipe(
    "code-api",
    "Build",
    "API compatibility",
    "Change an interface while keeping old callers working.",
    {
      "Public contract": reader(
        "Locate the actual published interface, types, examples and error format. Write one representative old call with the exact observable result. Mark any assumptions about external users.",
      ),
      "Call sites": reader(
        "Group consumers by how they call this interface. Include indirect uses through adapters, libraries and generated code. Identify the smallest compatibility test for each group.",
      ),
      "Compatibility plan": report(
        "Make an old/new caller matrix including missing fields and errors. Propose an additive change and the minimum compatibility layer. Flag any behavior impossible to preserve.",
      ),
      "Can both work?": decide(
        "Can every documented old call and the requested behavior coexist without a breaking change? Explain any conflict and treat missing contract evidence as uncertain.",
        "Compatible",
        "Conflict",
      ),
      "Choose a contract": ask(
        "Use a separate version, or finish with a migration proposal?",
        "Version it",
        "Plan only",
      ),
      "Migration note": report(
        "Return a migration proposal only. Show a before and after call, consumers affected, order of adoption and a condition for retiring the old interface.",
      ),
      "Add new contract": model(
        "Keep the old entry point working. If a conflict was identified, introduce a separate version. Add contract fixtures for both call shapes and the documented errors. Update examples and run focused tests.",
      ),
      "Review callers": reviewCases(
        [
          "An unchanged legacy consumer",
          "A new consumer using the full feature",
          "A consumer handling a documented error",
        ],
        "Follow {{item}} through the updated public entry point. Compare to {{Compatibility plan}} and give one specific input and output or a concrete gap with a file reference.",
      ),
      "Prove coexistence": model(
        "Resolve demonstrated regressions, rerun both sets of fixtures and report old/new behavior in a compact table. Give a migration example and identify what remains untested.",
      ),
    },
    [
      "Request > Public contract > Compatibility plan",
      "Request > Call sites > Compatibility plan > Can both work?",
      "Can both work?:Compatible > Add new contract",
      "Can both work?:Conflict > Choose a contract",
      "Choose a contract:Plan only > Migration note",
      "Choose a contract:Version it > Add new contract > Review callers > Prove coexistence",
    ],
    {
      tip: "Name the public function or endpoint and the change you need. The workflow checks real callers and pauses for a versioning decision when their contracts conflict.",
      example:
        "Add cursor pagination to listOrders. Preserve the response shape for callers that omit the cursor.",
    },
  ),
  recipe(
    "code-schema",
    "Build",
    "Schema migration",
    "Rehearse a staged data change on synthetic records.",
    {
      "Stored data": reader(
        "Identify the schema, migration framework, constraints and old versions still supported. Describe the data invariants and cases needing a backfill from source definitions alone. Do not open live records.",
      ),
      "Readers and writers": reader(
        "Map where old and new versions would read and write each affected field, including background jobs and imports. Find a deployment order that tolerates mixed versions.",
      ),
      "Rollout plan": report(
        "Design an additive migration with a separate backfill, validation queries and rollback points. Identify locks, restart behavior, uncertain field mappings and any irreversible cleanup to defer.",
      ),
      "Approve files": ask(
        "Prepare migration and test files only? No existing database will be migrated.",
        "Prepare files",
        "Keep plan",
      ),
      "Plan handoff": report(
        "Give the plan, unresolved decisions and test prerequisites. Leave the project untouched.",
      ),
      "Write migration": model(
        "Create the additive migration, a restartable backfill if necessary, compatibility code and synthetic fixtures. Preserve old fields. Do not connect to a configured database, run deployments or remove data. Explain how to select an isolated test database.",
      ),
      "Rehearse upgrade": trial(
        "Use only an in-memory or newly created temporary database confirmed to contain synthetic fixtures. Try an upgrade, interrupted backfill, resume and rerun. Check counts, null handling and uniqueness. If isolation is uncertain, skip execution.",
      ),
      "Rehearse fallback": reader(
        "Trace how the previous code would behave after each stage and what happens to records written during rollback. Flag destructive operations or incomplete downgrade instructions.\n{{changes}}",
      ),
      "Ready to stage?": decide(
        "Is there direct evidence the synthetic migration completed twice with invariants intact and a credible fallback? Explain remaining blockers.",
        "Ready",
        "Blocked",
      ),
      "Deployment notes": report(
        "Give ordered rollout and rollback instructions, preflight conditions, synthetic results and a clear stop point before cleanup. State that no live rollout occurred.",
      ),
      "Hold migration": report(
        "Mark the migration unverified. List the failed or unavailable rehearsal, affected files, risk to data and the smallest safe next test. Keep deployment on hold.",
      ),
    },
    [
      "Request > Stored data > Rollout plan",
      "Request > Readers and writers > Rollout plan > Approve files",
      "Approve files:Keep plan > Plan handoff",
      "Approve files:Prepare files > Write migration > Rehearse upgrade > Ready to stage?",
      "Write migration > Rehearse fallback > Ready to stage?",
      "Ready to stage?:Ready > Deployment notes",
      "Ready to stage?:Blocked > Hold migration",
    ],
    {
      tip: "Describe the old and new fields. Approve the plan before files change. A disposable rehearsal checks restart behavior and data preservation without touching your database.",
      example:
        "Split display_name into given_name and family_name for profiles. Keep ambiguous names intact for manual review.",
    },
  ),
  recipe(
    "code-extract",
    "Build",
    "Extract a module",
    "Separate a responsibility and prove behavior stays put.",
    {
      "Map dependencies": reader(
        "Find the responsibility to extract, imports in both directions, hidden state, lifetimes and initialization order. Propose a small interface and a direction that introduces no cycle.",
      ),
      "Map behavior": reader(
        "Trace real inputs, outputs, side effects and failure behavior for the requested area. Identify quirks callers rely on and propose representative boundary fixtures.",
      ),
      "Capture behavior": model(
        "Add characterization tests only. Capture current outputs and observable side effects, including one failure case. Run against the untouched implementation. Include the proposed seam and actual results.",
      ),
      "Stable baseline?": decide(
        "Do the tests pass against the original implementation, cover the important side effects and give a credible baseline for this extraction?",
        "Stable",
        "Unclear",
      ),
      "Defer the move": report(
        "Leave production code untouched. Explain the test files created, the unstable behavior or missing fixture, and the decision required to proceed.",
      ),
      "Move responsibility": model(
        "Move the responsibility behind the proposed interface in the smallest coherent patch. Keep old callers working and preserve the characterization tests. Run them unchanged and show the import direction.",
      ),
      "Trace ownership": reader(
        "Check that only one module owns the moved logic, old imports remain valid, and the dependency graph stays acyclic. Cite specific leftover call sites.\n{{changes}}",
      ),
      "Check equivalence": trial(
        "Run the captured examples plus existing integration tests around the old entry point. Compare behavior to the recorded baseline, including side effects.\n{{Capture behavior}}",
      ),
      "Finish extraction": model(
        "Correct verified differences without rewriting the baseline to fit them. Rerun focused checks. Show the new module boundary, old entry point and any equivalence gaps.",
      ),
    },
    [
      "Request > Map dependencies > Capture behavior",
      "Request > Map behavior > Capture behavior > Stable baseline?",
      "Stable baseline?:Unclear > Defer the move",
      "Stable baseline?:Stable > Move responsibility > Trace ownership > Finish extraction",
      "Move responsibility > Check equivalence > Finish extraction",
    ],
    {
      tip: "Name the module and responsibility to move. Tests capture current behavior before extraction. If that baseline cannot be confirmed, the workflow stops before moving code.",
      example:
        "Extract cart total calculations from CheckoutController while preserving current rounding and refund behavior.",
    },
  ),
  recipe(
    "code-flake",
    "Build",
    "Flaky test lab",
    "Isolate timing and order effects before changing a test.",
    {
      "Failure signature": reader(
        "Read the reported failure, test setup and teardown. Identify the exact failing assertion, shared state, scheduler assumptions and smallest safe invocation. Exclude unrelated setup errors.",
      ),
      "Repeat alone": trial(
        "Use a fixed seed and isolated state to run the smallest target up to five times within a short local budget. Stop if the test requires external services. Record counts, timing and the signature of each failure.",
      ),
      "Change the order": trial(
        "Compare the target alone with a run after its nearest stateful neighbor. Vary one factor such as order or seed, record it and replay the failing combination once. Limit this to five runs.",
      ),
      "Cause isolated?": decide(
        "Do the controls show a reproducible trigger for the same failure, with a credible explanation in the code? A passing rerun alone is inconclusive.",
        "Isolated",
        "Inconclusive",
      ),
      "Reproduction notes": report(
        "Give a reproduction table, observed failure rate and next discriminating experiment. State what the samples cannot establish and leave files unchanged.",
      ),
      "Remove the cause": model(
        "Correct the actual isolation, clock, ordering or concurrency problem. Keep the original assertion meaningful. Avoid sleeps, retry wrappers and wider timeouts. Add a deterministic regression case.",
      ),
      "Replay controls": trial(
        "Replay the previous passing and failing conditions in this fresh copy, then run the new deterministic case. Compare like with like.\n{{Repeat alone}}\n{{Change the order}}",
      ),
      "Reliability report": report(
        "Report exact before and after counts, the change responsible and what remains unproven. If the failure persists, give the next experiment and mark the fix incomplete.",
      ),
    },
    [
      "Request > Failure signature > Repeat alone > Cause isolated?",
      "Failure signature > Change the order > Cause isolated?",
      "Cause isolated?:Inconclusive > Reproduction notes",
      "Cause isolated?:Isolated > Remove the cause > Replay controls > Reliability report",
    ],
    {
      tip: "Paste a failure and identify the test. Two isolated experiments compare repetition with execution order. Only a demonstrated trigger leads to a fix.",
      example:
        "The autosave test occasionally expects one write but receives two. Compare it alone and after the retry tests.",
    },
  ),
  recipe(
    "code-profile",
    "Build",
    "Performance budget",
    "Measure a bottleneck and check the gain against a target.",
    {
      "Benchmark plan": reader(
        "Select a representative input, primary metric, target if supplied, warmup, repeat count and correctness oracle. Find a short local benchmark and controls for caching and noise.",
      ),
      "Measure baseline": trial(
        "Use the proposed setup with bounded inputs and a consistent warmup. If no representative input is available, say so and skip timing. Record environment, command, samples, median, spread and output equivalence check. Supply any small harness as reproducible text.",
      ),
      "Follow the hot path": reader(
        "Trace work from entry point to the suspected bottleneck. Identify redundant work, asymptotic cost and a case where an optimization could change the answer. Rank two specific options.",
      ),
      "Enough evidence?": decide(
        "Is a repeatable bottleneck visible above measurement noise and worth changing for the goal? Give the numbers, or explain what prevents a comparison.",
        "Tune",
        "Hold",
      ),
      "Measurement notes": report(
        "Describe measured behavior, the confidence limits and the cheapest next observation. Leave the implementation alone.",
      ),
      "Tune one variable": model(
        "Apply only the best-supported local optimization. Preserve behavior with a regression test, keep the benchmark workload fixed and summarize the tradeoff for small and large inputs.",
      ),
      "Measure again": trial(
        "Repeat exactly this baseline procedure on the new code. Include raw samples and compare output. If the environment differs materially, mark the comparison invalid.\n{{Measure baseline}}",
      ),
      "Review tradeoffs": reader(
        "Look for changed ordering, stale caches, increased peak memory and small-input regressions introduced by the patch. Cite code and a concrete example where relevant.\n{{changes}}",
      ),
      Verdict: report(
        "Tabulate baseline and candidate medians, sample sizes, variability, absolute and percentage change and the requested target. Report correctness separately. If gains are uncertain or correctness fails, withhold a recommendation to keep the patch.",
      ),
    },
    [
      "Request > Benchmark plan > Measure baseline > Enough evidence?",
      "Benchmark plan > Follow the hot path > Enough evidence?",
      "Enough evidence?:Hold > Measurement notes",
      "Enough evidence?:Tune > Tune one variable > Measure again > Verdict",
      "Tune one variable > Review tradeoffs > Verdict",
    ],
    {
      tip: "Give a slow operation, a representative input and a target. The workflow measures before and after under matching conditions and flags noise or incorrect output.",
      example:
        "Reduce median import time for the bundled 10,000-row CSV by 20% without changing row order or totals.",
    },
  ),
  recipe(
    "code-dependency",
    "Build",
    "Dependency upgrade",
    "Plan one version jump and contain lockfile churn.",
    {
      "Find all uses": reader(
        "Map imports, wrappers, build scripts, peer constraints and generated clients that depend on the named package. Distinguish direct from transitive use and cite manifests.",
      ),
      "Version evidence": reader(
        "Compare the pinned version to the requested one using supplied release notes, available declarations and local documentation. List breaking changes with sources. Do not invent unavailable release details.",
      ),
      "Upgrade proposal": report(
        "Name the exact version, affected workspaces, behavior changes, lockfile strategy, test commands and independent rollback steps. Highlight missing evidence and any dependency installation that would require separate approval.",
      ),
      "Approve scope": ask(
        "Prepare the local upgrade for this version, or return the plan only?",
        "Upgrade",
        "Plan only",
      ),
      "Upgrade checklist": report(
        "Return the proposed version, migration order, verification commands and rollback procedure as a plan only. No package changes were authorized.",
      ),
      Implementation: model(
        "Prepare only the agreed version change using normal project tooling. Avoid unrelated upgrades, global changes, lifecycle scripts and publishing. If the requested version is unavailable or cannot be resolved safely, stop editing and explain. Update only necessary call sites and tests.",
      ),
      "Lockfile review": reader(
        "Compare manifest and lockfile changes with the approved version. Trace unrelated version shifts or new peer conflicts to their parents and flag anything unresolved.\n{{Upgrade proposal}}\n{{changes}}",
      ),
      "Consumer smoke test": trial(
        "Check the resolved version actually in use, then exercise representative consumers and targeted type or build checks using installed dependencies. Report missing dependencies rather than fetching them.\n{{Find all uses}}",
      ),
      "Upgrade status": report(
        "State whether the requested version is installed, resolved only, or still blocked. Give consumer results, remaining conflicts and rollback guidance.",
      ),
    },
    [
      "Request > Find all uses > Upgrade proposal",
      "Request > Version evidence > Upgrade proposal > Approve scope",
      "Approve scope:Plan only > Upgrade checklist",
      "Approve scope:Upgrade > Implementation > Lockfile review > Upgrade status",
      "Implementation > Consumer smoke test > Upgrade status",
    ],
    {
      tip: "Supply one package, target version and any migration notes. Review affected workspaces before approving edits. A second pass checks resolution and consumer behavior separately.",
      example:
        "Move the date library in the dashboard to the version pinned by the calendar workspace. Preserve existing date parsing.",
    },
  ),
  recipe(
    "code-ci",
    "Build",
    "Bring CI back to green",
    "Repair a failing check with a two-attempt limit.",
    {
      "Run the check": { kind: "check" },
      "Already passing": report(
        "Show the successful local command and compare it with the reported CI environment. Identify meaningful differences and the next log to collect. No edits are needed on this evidence.",
      ),
      "Read the log": reader(
        "Locate the first actionable error in the failing command output. Separate cascading messages, expected failures and pre-existing warnings. Trace that error to the smallest source location.",
      ),
      "Check the runner": reader(
        "Compare the local command to the repository's CI definition, runtime versions, working directory, fixtures and environment requirements. Identify an environmental explanation if supported.",
      ),
      "Locally fixable?": decide(
        "Is there a clear repository defect that a small local patch can fix while keeping the command and assertions intact? Missing external credentials or unavailable infrastructure are blockers.\n{{check}}",
        "Repair",
        "Blocked",
      ),
      "Repair failure": model(
        "Fix only the first demonstrated cause, preserving the check, test strength and supported CI versions. On a retry use the new failure to refine the diagnosis. Explain what changed and why.\n{{check}}",
      ),
      Recheck: { kind: "check" },
      "Inspect patch": reader(
        "Verify the check still exercises the original behavior. Flag disabled coverage, changed scripts or unrelated edits with line references and summarize what the passing run proves.\n{{changes}}",
      ),
      "Passing result": report(
        "Summarize the initial error and the repair. Show the latest output and any review concerns. Distinguish this local result from a hosted CI run.\n{{check}}",
      ),
      "Failure handoff": report(
        "State clearly that the check still fails. Include its command, earliest remaining error, attempted changes and the next diagnostic action. Separate local defects from missing infrastructure.\n{{check}}",
      ),
    },
    [
      "Request > Run the check",
      "Run the check:passed > Already passing",
      "Run the check:failed > Read the log > Locally fixable?",
      "Run the check:failed > Check the runner > Locally fixable?",
      "Locally fixable?:Repair > Repair failure > Recheck",
      "Locally fixable?:Blocked > Failure handoff",
      "Recheck:failed > Repair failure x1",
      "Recheck:failed > Failure handoff",
      "Recheck:passed > Inspect patch > Passing result",
    ],
    {
      tip: "Set Done when this passes to a safe local check and paste the CI error. The workflow distinguishes runner problems from code defects, then retries the same check after at most two patches.",
      example:
        "The Linux build fails in the CSV importer while the Mac job passes. Find the first failing assertion and fix the portability issue.",
    },
  ),
  recipe(
    "code-async",
    "Build",
    "Async ordering",
    "Reproduce stale updates with a controlled scheduler.",
    {
      "Follow ownership": reader(
        "Trace which task owns each mutable value from creation through cancellation, reuse and teardown. Identify the last point at which an obsolete completion can change visible state.",
      ),
      "Write timelines": reader(
        "Write minimal ordered timelines for success, late completion and cancellation. Include expected visible state after each event. Identify the test hooks that can control order without sleeps.",
      ),
      "Deterministic repro": trial(
        "Use deferred promises, fake clocks or barriers to force the suspect interleaving and its passing control. Record events and assertion output. Include enough fixture code to repeat the experiment.",
      ),
      "Ordering confirmed?": decide(
        "Did controlled ordering reproduce the reported incorrect state, with a passing control and no real-time sleeps?",
        "Confirmed",
        "Unclear",
      ),
      "Need a trace": report(
        "Show the shortest timeline tested, expected and actual states, missing controls and the exact observation needed next. Leave files untouched.",
      ),
      "Fix ownership": model(
        "Add the failing timeline to the real tests. Fix ordering at the owner with the project's cancellation or sequencing primitives. Preserve valid simultaneous work. Run both event orders.",
      ),
      "Explore interleavings": reviewCases(
        [
          "An old success arrives after a newer failure",
          "A task completes after its owner is disposed",
          "Two independent owners complete in reverse order",
        ],
        "Trace {{item}} against the updated code. State what should be committed or ignored, whether it happens, and an exact missing assertion.\n{{changes}}",
      ),
      "Verify event order": model(
        "Add the most informative missing case, address demonstrated flaws and rerun the deterministic tests. Show the previously failing event sequence and the new final state. Name schedules still untested.",
      ),
    },
    [
      "Request > Follow ownership > Deterministic repro",
      "Request > Write timelines > Deterministic repro > Ordering confirmed?",
      "Ordering confirmed?:Confirmed > Fix ownership > Explore interleavings > Verify event order",
      "Ordering confirmed?:Unclear > Need a trace",
    ],
    {
      tip: "Describe an action that sometimes finishes out of order. A controlled experiment reproduces the sequence before edits and checks the fix against cancellation, stale results and independent requests.",
      example:
        "Typing a second search sometimes shows results from the first query. Keep the newest results even if earlier requests finish late.",
    },
  ),
  recipe(
    "code-sync",
    "Build",
    "Offline sync",
    "Protect local edits across retries and reconnects.",
    {
      "State transitions": reader(
        "Trace local edits into durable storage, the outbound queue, acknowledgements and reconciliation. Draw the record states and identify which fields survive restart.",
      ),
      "Failure cases": reviewCases(
        [
          "A write succeeds but its acknowledgement is lost",
          "Two offline edits share the same base revision",
          "The app closes halfway through a queued batch",
        ],
        "Trace {{item}} through this project. Identify a measurable invariant, an observable failure if it breaks, and an isolated fixture. Keep examples synthetic.",
      ),
      "Conflict policy": report(
        "Summarize current behavior with a concrete two-device timeline. Propose a rule for conflicting edits, duplicate deliveries and deletion. Identify potential data loss and any policy the user must choose.",
      ),
      "Choose policy": ask(
        "Which conflict policy should the local implementation follow?",
        "Keep both",
        "Ask the user",
        "Plan only",
      ),
      "Sync test plan": report(
        "Return a test matrix for each failure case with its input, expected durable state and unresolved policy choice. No implementation was requested.",
      ),
      "Preserve versions": reader(
        "Specify how to retain both versions and their lineage without repeatedly creating duplicates. Include one input and exact expected stored result.",
      ),
      "Queue conflicts": reader(
        "Specify a durable unresolved state for manual resolution. Define how to recover from closing the prompt, restarting and receiving another update. Include the expected record.",
      ),
      "Implement replay": model(
        "Apply the selected conflict rule and the smallest queue or persistence change needed. Add deterministic tests with a fake transport and temporary storage. Never use real accounts or sync data. Report the selected conflict rule, results and any change to stored formats.",
      ),
      "Simulate reconnect": trial(
        "Run the fake transport tests. Cover interrupted replay, repeated acknowledgements and a second reconnect with an empty queue. Compare final records with {{Conflict policy}} and the user's selected rule in the implementation report.",
      ),
      "Sync handoff": report(
        "Show before and after timelines, surviving data and known failure states. Separate simulated results from predictions.",
      ),
    },
    [
      "Request > State transitions > Conflict policy",
      "Request > Failure cases > Conflict policy > Choose policy",
      "Choose policy:Keep both > Preserve versions > Implement replay",
      "Choose policy:Ask the user > Queue conflicts > Implement replay",
      "Choose policy:Plan only > Sync test plan",
      "Implement replay > Simulate reconnect > Sync handoff",
    ],
    {
      tip: "Describe how records should sync. Choose how to handle competing edits before implementation. A fake transport checks that repeated deliveries and interrupted saves preserve data.",
      example:
        "Make offline edits to note titles survive restarts and reconnects. Keep both versions when a title changes on two devices.",
    },
  ),
  recipe(
    "code-accessibility",
    "Build",
    "Accessible interaction",
    "Repair one journey for keyboard and assistive input.",
    {
      "Focus sequence": reader(
        "Walk the requested interaction through its focus targets, keyboard handlers, default actions, dismissal and focus restoration. Give the expected keystroke sequence and cite each divergence.",
      ),
      "Names and states": reader(
        "Inspect names, roles, field labels, errors, selection announcements and live updates for the same journey. Trace how a person would discover each action without vision.",
      ),
      Magnification: reader(
        "Examine wrapping, clipping, scrolling, visible focus and reduced motion at the narrowest supported size. Identify controls hidden or displaced by long labels or enlarged text.",
      ),
      "Repair barriers": model(
        "Prioritize barriers that prevent completion. Use native controls and project conventions, preserve pointer behavior and add interaction tests for focus movement, names and escape routes. Record what is statically inferred.",
      ),
      "Keyboard replay": trial(
        "Use the local UI test harness if available. Complete the journey with keyboard alone, cancel it, reopen it and repeat. Record focus destinations and whether callbacks ran once.",
      ),
      "Inspect rendered state": trial(
        "With local fixtures, inspect accessible names, states and visible focus in the smallest view and with enlarged text. Record viewport, controls reached, clipping and any missing test capability. Never claim a screen reader was used unless it was.",
      ),
      "Can users finish?": decide(
        "Do the replays demonstrate completion and recovery with usable focus and labels? Distinguish an observed blocker from missing test infrastructure.",
        "Verified",
        "Barrier",
        "Unknown",
      ),
      "Correct barrier": model(
        "Fix the specific remaining barrier, add an assertion for it and report what needs retesting. Keep the same journey and avoid a general visual redesign.",
      ),
      "Access report": report(
        "Give the exact key sequence, observed result and any blocker still present. Separate automation from manual checks still needed with a screen reader or magnification.",
      ),
    },
    [
      "Request > Focus sequence > Repair barriers",
      "Request > Names and states > Repair barriers",
      "Request > Magnification > Repair barriers > Keyboard replay > Can users finish?",
      "Repair barriers > Inspect rendered state > Can users finish?",
      "Can users finish?:Barrier > Correct barrier x1 > Keyboard replay",
      "Correct barrier > Inspect rendered state",
      "Can users finish?:Verified > Access report",
      "Can users finish?:Barrier > Access report",
      "Can users finish?:Unknown > Access report",
    ],
    {
      tip: "Name one screen and an action someone must complete. Three readers check focus, announcements and magnification. Two fresh replays verify the repair and identify manual follow-up.",
      example:
        "Make the file picker usable by keyboard, including cancel, selecting a result and restoring focus after the sheet closes.",
    },
  ),
  recipe(
    "code-locale",
    "Build",
    "Localization pass",
    "Prepare a screen for long text and right-to-left layouts.",
    {
      "String inventory": reader(
        "Find the user-facing strings in the requested surface, including empty states, accessibility text and errors. Match existing keys and list duplicate or hard-coded copy by path.",
      ),
      "Formatting rules": reader(
        "Trace locale selection, plural rules, interpolation, bidirectional text and formatting of dates, numbers and units. Identify reusable helpers and any missing locale data.",
      ),
      "Extract messages": model(
        "Move scoped text into the existing localization mechanism, retaining complete messages and typed placeholders. Preserve source-language meaning and fallback. Avoid guessing translations. If no mechanism exists, provide a narrow proposal before adding dependencies.",
      ),
      "Stress strings": trial(
        "Use local pseudo-localization or small test fixtures. Exercise doubled-length text, a right-to-left locale, zero and multiple counts, fractions and a missing key. Record wrapping, direction, formatting and fallback results.",
      ),
      "Resource parity": reader(
        "Compare changed resources against source keys, placeholder names, plural branches and accessible labels. Distinguish missing translations from a broken fallback.\n{{changes}}",
      ),
      "Finish localization": model(
        "Resolve demonstrated formatting, layout and resource mismatches within scope. If no localization mechanism exists, return the proposal only. Rerun available local checks and list untranslated keys, tested locales and visual review still required.",
      ),
    },
    [
      "Request > String inventory > Extract messages",
      "Request > Formatting rules > Extract messages > Stress strings > Finish localization",
      "Extract messages > Resource parity > Finish localization",
    ],
    {
      tip: "Choose a screen and target locales. The workflow reuses existing resources, checks message placeholders and tries long or mirrored layouts. Untranslated text stays visible in the handoff.",
      example:
        "Prepare the checkout summary for French and Arabic. Cover zero items, discounted totals, validation errors and narrow windows.",
    },
  ),
  recipe(
    "code-memory",
    "Build",
    "Memory lifecycle",
    "Trace retained resources across repeated open and close.",
    {
      "Resource ledger": reader(
        "Trace creation, ownership transfer and cleanup of listeners, timers, subscriptions, background tasks and caches for the named lifecycle. Identify which counts should return to baseline and which can remain warm.",
      ),
      "Repeated cycles": trial(
        "Create a bounded local open-close or mount-unmount experiment. Warm up once, then sample live resource counts after up to ten identical cycles, allowing cleanup to finish. Compare to an idle control. Distinguish heap noise from retained objects.",
      ),
      "Retention evidence": reader(
        "Match increasing counts to a retaining path in the source, distinguishing intended pooling and delayed release. Give a testable explanation and a negative control.\n{{Resource ledger}}",
      ),
      "Retention shown?": decide(
        "Is there reproducible unintended growth backed by a concrete missing ownership or cleanup transition? A single memory reading is insufficient.\n{{Repeated cycles}}",
        "Shown",
        "Unclear",
      ),
      "Profile next": report(
        "Describe the most likely owners, the counts observed and what instrumentation would settle the question. Make no edits and avoid claiming a leak.",
      ),
      "Fix teardown": model(
        "Fix lifetime management at the owner. Keep repeated teardown, cancellation and partial setup safe. Add a regression test for resource counts after a full lifecycle.\n{{Repeated cycles}}",
      ),
      "Repeat experiment": trial(
        "Repeat the same bounded experiment and control. Also confirm that reopening registers exactly one working handler and that interrupted setup cleans up.\n{{Repeated cycles}}",
      ),
      "Lifetime report": report(
        "Compare matched before and after samples, cite owner and cleanup paths, and describe any residual growth. Distinguish measured counts from inferred heap behavior.",
      ),
    },
    [
      "Request > Resource ledger > Repeated cycles > Retention evidence > Retention shown?",
      "Retention shown?:Unclear > Profile next",
      "Retention shown?:Shown > Fix teardown > Repeat experiment > Lifetime report",
    ],
    {
      tip: "Describe a repeated action and the resource that seems to grow. The workflow checks ownership, tests a bounded sequence and compares counts after a targeted cleanup change.",
      example:
        "Opening and closing the preview seems to leave more resize listeners each time. Measure ten cycles and repair the owner if confirmed.",
    },
  ),
  recipe(
    "code-cli",
    "Build",
    "Command-line feature",
    "Build a command with stable output and exit codes.",
    {
      "Command conventions": reader(
        "Inspect neighboring commands for flag order, usage errors, exit codes, config precedence, stdout versus stderr and noninteractive behavior. Cite the parser and test helpers to reuse.",
      ),
      "Usage examples": report(
        "Draft a tiny manual with a normal invocation, a pipeline, an invalid option and an empty result. Specify exit status and output streams for each. Identify any operation that would modify user files.",
      ),
      "Safe by default?": decide(
        "Does the proposed command avoid destructive defaults and preserve existing scripts? If it could overwrite user data or change an existing output contract, request a design choice.",
        "Safe",
        "Choose",
      ),
      "Choose behavior": ask(
        "Allow an explicit opt-in for the new behavior or keep the proposal only?",
        "Require opt-in",
        "Plan only",
      ),
      "Command proposal": report(
        "Give the proposed invocations and help text, the compatibility issue and options for opt-in behavior. Label examples as planned and leave files untouched.",
      ),
      "Implement command": model(
        "Use the existing parser and help conventions. Preserve script compatibility and require explicit opt-in for side effects. Test only temporary fixture paths. Update usage examples and add process-level tests for exit codes and output streams.",
      ),
      "Replay examples": trial(
        "Run the documented invocations against temporary fixtures with spaces and non-ASCII names. Capture stdout, stderr and exit status separately, including a noninteractive pipeline.\n{{Usage examples}}",
      ),
      "Review scripts": reader(
        "Check existing scripts and completion definitions for changed flag behavior. Identify mismatches between help text, implementation and automation.\n{{changes}}",
      ),
      "Command guide": report(
        "Give copyable examples, expected outputs, failure codes and any differences observed.",
      ),
    },
    [
      "Request > Command conventions > Usage examples > Safe by default?",
      "Safe by default?:Safe > Implement command",
      "Safe by default?:Choose > Choose behavior",
      "Choose behavior:Require opt-in > Implement command",
      "Choose behavior:Plan only > Command proposal",
      "Implement command > Replay examples > Command guide",
      "Implement command > Review scripts > Command guide",
    ],
    {
      tip: "Name the command and expected behavior. The workflow designs examples, protects existing automation and checks real exit codes and output streams using temporary fixtures.",
      example:
        "Add a --json option to the tasks list command. Keep existing text output as the default and return a valid empty array when no tasks exist.",
    },
  ),
  recipe(
    "code-package",
    "Build",
    "Release rehearsal",
    "Check a local build and draft a release decision.",
    {
      "Release inputs": reader(
        "Locate the intended version, package roots, supported runtimes, build scripts and shipped entry points. Identify the local packaging command and any hooks that would sign, upload, publish or reach external services.",
      ),
      "Change summary": reader(
        "Use the user-specified comparison point or latest identifiable local release. Group visible changes, migration requirements and compatibility risks by audience. Cite evidence for each, and flag an uncertain baseline.",
      ),
      "Safe to rehearse?": decide(
        "Can packaging run entirely in a local copy using installed dependencies, without publishing, signing, notarizing, deploying or changing any shared state? Explain any uncertain hook.\n{{Release inputs}}",
        "Local",
        "Review only",
      ),
      "Build and unpack": trial(
        "Run only the verified local packaging path. Inspect the archive in a fresh temporary folder for expected metadata, version, resources, documentation and accidental development files. Report filenames without sensitive contents. Never publish, sign or install anything.",
      ),
      "Run smoke checks": trial(
        "Independently use the verified local build path and smoke-test the supported entry points with an isolated temporary home and synthetic input. Avoid deployment, signing, uploads and real user settings.",
      ),
      "Static manifest": reader(
        "Compare package include rules, runtime entry points and version sources without running any hooks. List exactly which release checks remain unverified.\n{{Release inputs}}",
      ),
      "Release decision": report(
        "Give a go or hold recommendation for the next review, with a row per artifact, smoke result, missing platform and blocker. Include short release notes from {{Change summary}}. Withhold readiness if packaging or smoke tests were unavailable. Nothing was published.",
      ),
    },
    [
      "Request > Release inputs > Safe to rehearse?",
      "Request > Change summary > Release decision",
      "Safe to rehearse?:Local > Build and unpack > Release decision",
      "Safe to rehearse?:Local > Run smoke checks > Release decision",
      "Safe to rehearse?:Review only > Static manifest > Release decision",
    ],
    {
      tip: "Supply the proposed version and comparison point. Isolated checks inspect the archive and smoke-test the build. Where local packaging is unavailable, the result lists unresolved checks. Nothing is published.",
      example:
        "Rehearse the next desktop release against the last local tag. Check that offline help and the app icon are included.",
    },
  ),
  recipe(
    "code-types",
    "Build",
    "Strict typing",
    "Tighten one module while preserving a clean type check.",
    {
      "Baseline check": { kind: "check" },
      "Baseline blocked": report(
        "The supplied type check already fails. Identify the first actionable diagnostic, explain any unrelated errors and propose a narrower baseline. Keep files unchanged.\n{{check}}",
      ),
      "Boundary inventory": reader(
        "Trace the chosen module's public and external data boundaries. Locate unchecked values, optional states and type escapes. Identify existing project types and runtime guards that describe them accurately.",
      ),
      "Caller expectations": reader(
        "Trace current callers and tests for accepted shapes, defaults, missing fields and error variants. Identify any tightening that would break documented behavior.",
      ),
      "Type the boundary": model(
        "Tighten the smallest useful boundary with precise types and existing runtime validation patterns. Preserve callers and add examples for missing or malformed values. Do not suppress diagnostics, relax compiler options or broaden the project scope.",
      ),
      "Type check": { kind: "check" },
      "Fix diagnostics": model(
        "Trace the new diagnostic to the specific mismatch. Correct the type or implementation at the boundary it belongs to, preserving the original check, configuration and accepted values.\n{{check}}",
      ),
      "Runtime comparison": trial(
        "Run focused behavior tests and compare representative valid, missing and invalid values with the old contract. Identify changes compiled successfully but observable to callers.\n{{Caller expectations}}",
      ),
      "Type report": report(
        "Show the new boundary and a before and after call. Include the final check output and runtime results separately. If compilation still fails, lead with the unresolved diagnostic and make no claim of success.\n{{Type check}}",
      ),
    },
    [
      "Request > Baseline check",
      "Baseline check:failed > Baseline blocked",
      "Baseline check:passed > Boundary inventory > Type the boundary",
      "Baseline check:passed > Caller expectations > Type the boundary > Type check",
      "Type check:failed > Fix diagnostics x2 > Type check",
      "Type check:failed > Type report",
      "Type check:passed > Runtime comparison > Type report",
    ],
    {
      tip: "Set Done when this passes to the project's local type check. Choose a narrow module. The same check runs before and after edits, with up to two repairs and a separate runtime comparison.",
      example:
        "Replace unchecked values at the profile settings boundary with precise types. Keep support for older profiles that omit optional fields.",
    },
  ),
  recipe(
    "code-test-gaps",
    "Build",
    "Tests that catch bugs",
    "Prove new tests detect realistic behavior changes.",
    {
      "Behavior list": reader(
        "List observable promises of the named component from its public contract and real callers. Include meaningful boundary and error cases. Rank by the cost of a silent regression.",
      ),
      "Current coverage": reader(
        "Map existing assertions and fixtures to behavior. Identify cases tested only incidentally, such as a call without a result assertion or a mock that bypasses the important logic.",
      ),
      "Select examples": report(
        "Select up to three missing behavior checks with distinct failure modes. For each, describe a minimal input, expected result and one plausible implementation mistake a useful test should catch.",
      ),
      "Write tests only": model(
        "Use existing test conventions and deterministic fixtures. Change only test files. Exercise the public entry point and preserve the current implementation. Report exact commands, assertion names and results for each example.",
      ),
      "Baseline sound?": decide(
        "Do the new tests pass against the current code with meaningful assertions? If the real behavior conflicts with a documented promise or the suite could not run, retain that evidence.",
        "Passing",
        "Review first",
      ),
      "Try a regression": trial(
        "Introduce one tiny behavior mistake from the proposed examples in this copy only, such as changing an inclusive boundary. Run the relevant new test before and after. Show whether it failed for the intended reason.\n{{Select examples}}",
      ),
      "Inspect assertions": reader(
        "Look for tautologies, fixture coupling, timing assumptions or dependence on private names. Confirm production code is unchanged and point out any unsupported expected value.\n{{changes}}",
      ),
      "Coverage handoff": report(
        "Give a behavior-to-test map with baseline results and which regression, if tried, was detected. Flag tests that failed for the wrong reason, real defects and untested cases. Leave production files untouched.",
      ),
    },
    [
      "Request > Behavior list > Select examples",
      "Request > Current coverage > Select examples > Write tests only > Baseline sound?",
      "Baseline sound?:Passing > Try a regression > Coverage handoff",
      "Baseline sound?:Passing > Inspect assertions > Coverage handoff",
      "Baseline sound?:Review first > Coverage handoff",
    ],
    {
      tip: "Point to a component whose tests feel weak. The workflow adds behavior tests, then makes a temporary mistake in a separate copy to check whether a new assertion catches it.",
      example:
        "Strengthen tests for the page range selector, especially empty input, inclusive endpoints and overlapping ranges.",
    },
  ),
  recipe(
    "code-tour",
    "Build",
    "Codebase tour",
    "Follow a real action through the code without edits.",
    {
      "Find entry points": reader(
        "Identify the smallest runnable application or package that owns the requested feature. Locate entry points, startup wiring and the first handler for the action. Cite exact symbols and paths.",
      ),
      "Follow data": reader(
        "Trace the input through validation, transformations, storage and output. Give a small representative value at each transition and mark any dynamic call you cannot resolve.",
      ),
      "Follow failures": reader(
        "Trace one realistic failure from origin to its visible outcome. Identify recovery behavior, retry boundaries and where a maintainer can inspect the result. Cite exact symbols and paths.",
      ),
      "Find test anchors": reader(
        "Map user-visible behavior to the closest tests and fixtures. Find the project's documented local command for a focused run and record prerequisites without running it.",
      ),
      "Draft a tour": report(
        "Write a short reading route for a new maintainer. Include a text diagram from input to output, file and symbol links, one failure path and a concrete exercise. Clearly label unverified links.",
      ),
      "Verify route": reader(
        "Open every file cited in the draft and follow each important handoff. Identify stale symbols, disconnected arrows, command prerequisites and ambiguous ownership with corrections.",
      ),
      "Onboarding guide": report(
        "Correct the draft using the verification notes. Deliver a five-stop reading list, a compact call diagram, where to add a test and a small first task with a clear success condition. Keep the project unchanged.",
      ),
    },
    [
      "Request > Find entry points > Follow data > Draft a tour",
      "Find entry points > Follow failures > Draft a tour",
      "Find entry points > Find test anchors > Draft a tour > Verify route > Onboarding guide",
    ],
    {
      tip: "Name a visible action or a subsystem you want to understand. Get a verified reading route from the entry point to data, failures and tests, plus a first exercise. No files change.",
      example:
        "Show a new teammate what happens when someone exports a document, from the menu command to the file writer and error banner.",
    },
  ),
  recipe(
    "code-docs",
    "Build",
    "Executable quickstart",
    "Verify instructions in a clean copy and fix the guide.",
    {
      "Read as a newcomer": reader(
        "List ordered actions in the current guide, implicit prerequisites, expected outputs and where a first-time reader must guess. Flag platform assumptions and commands that affect a user's machine.",
      ),
      "Check project facts": reader(
        "Verify documented entry points, package names, versions, flags and examples against the current source and manifests. Identify which operations can run offline with temporary data.",
      ),
      "Try existing guide": trial(
        "Follow only confirmed local steps with temporary state and installed tools. Avoid installs, account creation and publishing. Stop at the first missing prerequisite. Record the exact step, expected result and observed output.",
      ),
      "Rewrite instructions": model(
        "Change documentation and sample snippets only. Put prerequisites first, use an isolated example and give expected output after meaningful steps. Preserve platform-specific differences. Clearly mark anything requiring manual setup.\n{{Check project facts}}\n{{Read as a newcomer}}",
      ),
      "Follow revised guide": trial(
        "Read the revised guide from the beginning in this clean copy. Run documented safe local examples literally with temporary inputs. Record first divergence, missing files and unsupported claims. Do not fill in undocumented steps silently.",
      ),
      "Why did it fail?": decide(
        "Classify the replay. Distinguish an actionable documentation mistake, an unavailable prerequisite or product defect, and a fully successful local walkthrough.",
        "Verified",
        "Guide error",
        "Blocked",
      ),
      "Correct the guide": model(
        "Fix the specific missing step, incorrect command or expected output in the documentation. Do not change the product or claim unobserved results.",
      ),
      "Walkthrough status": report(
        "Give the revised guide location, what was actually run and the first remaining obstacle if any. Separate proven examples from manual steps. Mark the walkthrough incomplete if a replay failed.",
      ),
    },
    [
      "Request > Read as a newcomer > Try existing guide",
      "Request > Check project facts > Try existing guide > Rewrite instructions > Follow revised guide > Why did it fail?",
      "Why did it fail?:Guide error > Correct the guide x1 > Follow revised guide",
      "Why did it fail?:Guide error > Walkthrough status",
      "Why did it fail?:Blocked > Walkthrough status",
      "Why did it fail?:Verified > Walkthrough status",
    ],
    {
      tip: "Point to an installation guide or example page. A clean copy exposes missing steps, the guide gets updated, and another copy checks the revised instructions without changing product code.",
      example:
        "Fix the quickstart in docs/getting-started.md so a new contributor can run the sample project with the documented toolchain.",
    },
  ),
  recipe(
    "code-cache",
    "Build",
    "Incremental builds",
    "Compare warm builds with clean outputs after an edit.",
    {
      "Cache inputs": reader(
        "Trace task dependencies, tracked inputs, output directories and invalidation keys. Identify one edit that must invalidate a target and one unrelated edit that should leave it cached.",
      ),
      "Build protocol": reader(
        "Find safe local build commands and the smallest representative target. Plan a comparison that isolates build outputs in new temporary directories, avoids remote caches and accounts for timestamps and nondeterministic metadata.",
      ),
      "Clean reference": trial(
        "Using isolated directories and the proposed edit, build before and after from empty output roots. Keep project caches and shared directories untouched. Record normalized output changes and a meaningful comparison method.",
      ),
      "Warm build": trial(
        "Use one temporary cache for a cold run, unchanged rerun, proposed edit and unrelated edit. Record exactly which targets rebuilt and what output changed. Keep external caches disabled.",
      ),
      "Cache mismatch?": decide(
        "Are clean and warm results comparable, and do they prove stale output or unnecessary rebuilds? Explain the triggering input and identify irrelevant metadata.",
        "Stale",
        "Overbuild",
        "Unclear",
      ),
      "Restore invalidation": model(
        "Restore the missing dependency or input declaration at the narrowest correct target. Add a fixture proving the warm result updates. Preserve unrelated caching behavior.\n{{Cache inputs}}",
      ),
      "Narrow invalidation": model(
        "Narrow the demonstrated overly broad input or unstable metadata. Keep all real dependencies tracked and add a test that a relevant edit still invalidates the output.\n{{Cache inputs}}",
      ),
      "Replay builds": trial(
        "Repeat the clean and warm comparisons with the same relevant and unrelated edits. Check normalized output equivalence and target reuse alongside timing.\n{{Clean reference}}\n{{Warm build}}",
      ),
      "Build report": report(
        "Show the edit, affected target, expected rebuild and observed clean versus warm result. If the comparison was inconclusive, explain what to capture next and why no change was justified.",
      ),
    },
    [
      "Request > Cache inputs > Clean reference",
      "Request > Build protocol > Clean reference",
      "Cache inputs > Warm build",
      "Build protocol > Warm build",
      "Clean reference > Cache mismatch?",
      "Warm build > Cache mismatch?",
      "Cache mismatch?:Stale > Restore invalidation > Replay builds",
      "Cache mismatch?:Overbuild > Narrow invalidation > Replay builds",
      "Cache mismatch?:Unclear > Build report",
      "Replay builds > Build report",
    ],
    {
      tip: "Name a build target and a suspicious input change. Disposable builds distinguish stale outputs from unnecessary rebuilds and recheck both correctness and reuse after a focused patch.",
      example:
        "Editing an icon sometimes leaves the old asset in the bundle. Compare a clean build with the incremental web build.",
    },
  ),
  recipe(
    "code-tracing",
    "Build",
    "Trace one operation",
    "Add useful timing and outcome signals with clean logs.",
    {
      "Trace the operation": reader(
        "Locate start, completion, cancellation and retry points for the named operation. Identify the stable owner of elapsed time and any existing correlation mechanism or instrumentation hooks.",
      ),
      "Inventory signals": reader(
        "Find existing logs, metrics conventions and local test collectors. Identify duplicates, high-volume paths and data that must stay out of telemetry. Describe fields by category only.",
      ),
      "Define signals": report(
        "Specify the smallest event or metric set that answers the user's question. Give names, units, finite label values, expected frequency and what the signal cannot reveal. Use existing facilities and exclude user content, credentials and persistent identifiers.",
      ),
      "Local path exists?": decide(
        "Can these signals be implemented with existing code and a local test sink, without adding an external service, enabling export or collecting new personal data?",
        "Local",
        "Design only",
      ),
      "Add signals": model(
        "Instrument the agreed boundaries with the existing hooks. Preserve opt-outs and defaults. Add a local in-memory test collector for normal, cancelled and retried work. Avoid network calls and new telemetry destinations.",
      ),
      "Count events": trial(
        "Exercise normal completion, an early return, a retry and cancellation with synthetic data. Confirm a single final outcome per operation, correct units and the absence of raw input values in captured fields.",
      ),
      "Check overhead": reader(
        "Trace the disabled path and repeated calls. Check for expensive serialization, unbounded label growth, duplicate registration or extra work on failure. Cite the exact path.\n{{changes}}",
      ),
      "Reading the signals": report(
        "Give a small synthetic event example, how to interpret the timing and outcomes, measured overhead if available and verification gaps. For design-only results, explain the missing local facility and leave files unchanged.",
      ),
    },
    [
      "Request > Trace the operation > Define signals",
      "Request > Inventory signals > Define signals > Local path exists?",
      "Local path exists?:Design only > Reading the signals",
      "Local path exists?:Local > Add signals > Count events > Reading the signals",
      "Add signals > Check overhead > Reading the signals",
    ],
    {
      tip: "Name the operation and a question your logs should answer. The workflow designs small signals, checks them with a local collector and looks for duplicate events or expensive work.",
      example:
        "Measure how long document previews take and whether they succeed, fail or get cancelled. Keep document names and contents out of logs.",
    },
  ),
  recipe(
    "code-formats",
    "Build",
    "File format round trip",
    "Keep old files readable and preserve data on save.",
    {
      "Read the format": reader(
        "Trace the reader, writer and version handling for the named format. Identify preserved fields, defaults, optional metadata and normalization rules. Use project fixtures or synthetic data only.",
      ),
      "Compatibility cases": reviewCases(
        [
          "An older file missing new optional fields",
          "A newer file with fields the current version does not recognize",
          "A current file with empty, repeated and non-ASCII values",
        ],
        "For {{item}}, describe the minimum fixture and expected load, save and reopen result. Cite project evidence for which differences are allowed and where the behavior is unspecified.",
      ),
      "Round-trip contract": report(
        "Define equivalence for each fixture, distinguishing exact bytes, normalized fields and user-visible meaning. Identify changes that could silently discard data and a safe response when fidelity is impossible.",
      ),
      "Loss possible?": decide(
        "Could the requested behavior discard information on save or require an incompatible format change? Include uncertainty about unknown fields.",
        "Safe",
        "Needs policy",
      ),
      "Choose preservation": ask(
        "How should files that cannot be saved faithfully be handled?",
        "Read only",
        "Keep original",
        "Plan only",
      ),
      "Format proposal": report(
        "Return the proposed compatibility table, unresolved decisions and two-cycle fixture plan without editing files.",
      ),
      "Read-only fallback": reader(
        "Define how to expose unsupported files without allowing accidental saves. Give a clear recovery path and a fixture proving the original stays unchanged.",
      ),
      "Separate output": reader(
        "Define a separate-output workflow for lossy conversions, including how to warn before conversion and ensure the original is never overwritten.",
      ),
      "Update codec": model(
        "Implement the requested reader or writer change and any chosen fallback. Add synthetic round-trip fixtures for each contract case. Preserve unknown data where possible. Never rewrite existing user files.",
      ),
      "Two full cycles": trial(
        "Run load, save, reopen and repeat on synthetic fixtures. Compare normalized records after each cycle to catch drift and verify that declined conversions leave the source untouched.\n{{Round-trip contract}}",
      ),
      "Compatibility table": report(
        "Give the support table by file version, tolerated normalization, any lossy fields and fallback behavior. Distinguish planned handling from observed tests and call out unresolved risk to stored data.",
      ),
    },
    [
      "Request > Read the format > Compatibility cases > Round-trip contract > Loss possible?",
      "Loss possible?:Safe > Update codec",
      "Loss possible?:Needs policy > Choose preservation",
      "Choose preservation:Read only > Read-only fallback > Update codec",
      "Choose preservation:Keep original > Separate output > Update codec",
      "Choose preservation:Plan only > Format proposal",
      "Update codec > Two full cycles > Compatibility table",
    ],
    {
      tip: "Name the format and the new behavior. Decide how to handle possibly lossy saves, then compare two full read and write cycles using synthetic files from different versions.",
      example:
        "Add an optional highlight color to the annotation file format. Keep older files readable and preserve metadata created by newer editors.",
    },
  ),
  recipe(
    "code-platforms",
    "Build",
    "Cross-platform port",
    "Adapt one feature and separate tested OS support from gaps.",
    {
      "Platform assumptions": reviewCases(
        [
          "Path separators, case sensitivity, symlinks and spaces",
          "Line endings, text encoding and process argument boundaries",
          "User directories, lifecycle events and platform-specific APIs",
        ],
        "Check {{item}} for the requested port. List only relevant assumptions, with the exact path where each enters the feature and an example of user-visible impact.",
      ),
      "Existing adapters": reader(
        "Locate platform abstractions, supported runtime versions, conditional build flags and local fixtures. Identify the smallest seam for a port and where shared behavior can remain unchanged.",
      ),
      "Compatibility plan": report(
        "Make a matrix by supported OS and behavior. Choose the narrowest adapter, specify fallback on unsupported platforms and name the tests that can run locally versus those requiring a native runner.",
      ),
      "Port the feature": model(
        "Implement the requested platform behavior using the existing abstraction or a small isolated adapter. Keep platform checks at the boundary. Add portable fixture tests and platform-specific tests with precise skip reasons. Do not modify machine settings.",
      ),
      "Host checks": trial(
        "Run behavior tests on the current host with temporary fixtures, including spaces and Unicode. Record OS, runtime and any true native paths exercised.\n{{Compatibility plan}}",
      ),
      "Other platforms": reader(
        "Trace the changed code against each non-host platform's conventions using repository contracts. Flag differences a host-only mock could miss, and give the minimal native command for verification.\n{{changes}}",
      ),
      "Port handoff": model(
        "Fix concrete portability issues found, rerun applicable host checks and return the support matrix. Mark each row as native pass, fixture only, reviewed or untested. Include exact remaining native checks.",
      ),
    },
    [
      "Request > Platform assumptions > Compatibility plan",
      "Request > Existing adapters > Compatibility plan > Port the feature > Host checks > Port handoff",
      "Port the feature > Other platforms > Port handoff",
    ],
    {
      tip: "Name the feature and target systems. The port keeps platform-specific work at one boundary and reports which systems actually ran, which used fixtures and which still need a native check.",
      example:
        "Make project export paths work on macOS, Linux and Windows, including spaces and non-ASCII folder names.",
    },
  ),
  recipe(
    "code-time",
    "Build",
    "Time zones and schedules",
    "Pin down local time rules before fixing date behavior.",
    {
      "Trace dates": reader(
        "Trace parsing, storage, comparisons, scheduling and display. Classify each value as an instant, a calendar date or a local time in a named zone. Identify implicit host-zone conversions.",
      ),
      "Calendar examples": reader(
        "Use the project's date library and fixtures to propose concrete cases for a missing local hour, a repeated hour, a leap date and travel across midnight. State which ones matter and how expected values are derived.",
      ),
      "Rule established?": decide(
        "Do existing requirements specify how the ambiguous cases should behave? Identify conflicts between stored data, the interface and the requested scheduling rule.",
        "Defined",
        "Ambiguous",
      ),
      "Clarify semantics": ask(
        "Should the event follow local wall time or a fixed instant? Add how to handle a skipped or repeated hour.",
        "Wall time",
        "Fixed instant",
        "Cases only",
      ),
      "Calendar cases": report(
        "Return example timelines and expected results for each possible policy. Highlight the cases where the policies diverge, without changing files.",
      ),
      "Local rule": reader(
        "State the selected wall-clock behavior including the named zone. List unresolved gap or overlap choices and show how a user would recognize the resulting time.",
      ),
      "Instant rule": reader(
        "State the selected fixed-instant behavior. Show one example in two zones, what remains fixed and how to preserve existing stored instants.",
      ),
      "Calendar fix": model(
        "Apply the supported rule at the correct conversion boundary. If any policy remains ambiguous, leave that case unchanged and flag it. Add deterministic tests using named zones and fake clocks. Avoid changing system time, global settings or stored user records.\n{{Trace dates}}\n{{Calendar examples}}",
      ),
      "Replay transitions": trial(
        "Run relevant cases in at least two explicit zones where supported. Compare stored value, local display and next occurrence before and after a clock transition. Use the project library to verify offsets. Include the zone and date of each case.\n{{Calendar examples}}",
      ),
      "Time examples": report(
        "Show the chosen rule and a table of input, zone, expected result and observation. Mark untested cases and any policy still needed.",
      ),
    },
    [
      "Request > Trace dates > Rule established?",
      "Request > Calendar examples > Rule established?",
      "Rule established?:Defined > Calendar fix",
      "Rule established?:Ambiguous > Clarify semantics",
      "Clarify semantics:Wall time > Local rule > Calendar fix",
      "Clarify semantics:Fixed instant > Instant rule > Calendar fix",
      "Clarify semantics:Cases only > Calendar cases",
      "Calendar fix > Replay transitions > Time examples",
    ],
    {
      tip: "Describe the date or schedule that looks wrong. The workflow distinguishes local time from a fixed instant, asks about ambiguous cases and tests named zones with controlled clocks.",
      example:
        "A daily reminder drifts by one hour when daylight saving time changes. Keep the chosen local reminder time in its named time zone.",
    },
  ),
  recipe(
    "code-responsive",
    "Build",
    "Responsive layout",
    "Fix clipping, scroll traps and controls that overlap.",
    {
      "Layout chain": reader(
        "Trace available width and height from window to the affected element. Identify flex or grid minimums, overflow owners, overlays, hit regions and any parent intercepting input.",
      ),
      "Viewport baseline": trial(
        "Use the local rendering harness and synthetic content. Compare the minimum supported size, an intermediate size and a wide window. Include a long label and an empty state. Record bounds and scroll ranges, and identify where a visible control loses its hit target.",
      ),
      "Choose the fix": report(
        "Connect each observed symptom to a layout constraint. Select the smallest change that preserves normal spacing, focus and existing breakpoints. Identify what can be checked with measured geometry versus manual inspection.",
      ),
      "Adjust layout": model(
        "Implement scoped layout and input fixes, preserving the intended scroll owner and reachable actions. Add regression checks for clipping, scroll extent and the actual element receiving clicks. Avoid hiding overflow as a substitute for fixing it.",
      ),
      "Resize replay": trial(
        "Replay the baseline sizes and resize across each relevant breakpoint. Measure overlap, truncation and reachable first and last items with long and empty content.\n{{Viewport baseline}}",
      ),
      "Input replay": trial(
        "Check wheel or trackpad input on text, padding and blank space. Tab through visible controls and test the edges of the primary action. Record which element actually receives input and which viewport scrolls.\n{{Viewport baseline}}",
      ),
      "Layout confirmed?": decide(
        "Is there an observed remaining layout or hit-target failure? Choose verified only when the relevant sizes and input paths were actually exercised.",
        "Verified",
        "Fix again",
        "Unverified",
      ),
      "Refine layout": model(
        "Address only the specific remaining mismatch in the measured viewport. Add a regression assertion at that size and report the constraint changed.",
      ),
      "Viewport report": report(
        "Give a compact size-by-size checklist with the measured symptom, result and untested inputs. Clearly flag any remaining blocker and provide a short manual reproduction.",
      ),
    },
    [
      "Request > Layout chain > Choose the fix",
      "Request > Viewport baseline > Choose the fix > Adjust layout > Resize replay > Layout confirmed?",
      "Adjust layout > Input replay > Layout confirmed?",
      "Layout confirmed?:Fix again > Refine layout x1 > Resize replay",
      "Refine layout > Input replay",
      "Layout confirmed?:Fix again > Viewport report",
      "Layout confirmed?:Verified > Viewport report",
      "Layout confirmed?:Unverified > Viewport report",
    ],
    {
      tip: "Name the screen, window size and broken interaction. Independent replays check geometry and actual input targets after the fix. Results distinguish rendered checks from manual follow-up.",
      example:
        "Fix the sidebar menu at the smallest supported window. Wheel scrolling must work over headings and blank space, and long names must leave the action buttons clickable.",
    },
  ),
  recipe(
    "code-history",
    "Build",
    "Undo and redo",
    "Make edits reversible across grouped and nested actions.",
    {
      "Find the edit boundary": reader(
        "Trace where a user action starts and commits. Distinguish document state, selection, focus, transient overlays and persistent side effects. Locate history grouping and where redo is cleared.",
      ),
      "History examples": reviewCases(
        [
          "Several changes in a single drag or typing session",
          "Undo followed by a different edit, then redo",
          "A cancelled or failed edit between two successful edits",
        ],
        "For {{item}}, write an ordered action sequence with expected document state, selection and history depth after each action. Cite any existing rules or unresolved behavior.",
      ),
      "Choose grouping": report(
        "Define the atomic user action, grouping and cancellation rules. Identify state that should be restored and side effects that cannot safely be replayed. Give a short sequence with exact expected snapshots.\n{{Find the edit boundary}}",
      ),
      "Reversible?": decide(
        "Can the operation be represented by a reversible local state change without repeating external effects or losing unrelated user work?",
        "Reversible",
        "Unclear",
      ),
      "Design only": report(
        "Describe the irreversible effect or missing grouping decision and propose a boundary for a future change. Provide the test sequences without editing the project.",
      ),
      "Implement history": model(
        "Implement the smallest reversible transition using existing history primitives. Keep grouping and redo invalidation explicit. Add deterministic sequence tests for snapshots, cursor state and cancelled edits.",
      ),
      "Round-trip replay": trial(
        "Run the supplied action sequences, undo to the initial state, redo to the final state, then branch after undo. Compare document content, selection and history entries at each point.\n{{History examples}}",
      ),
      "Review side effects": reader(
        "Check for duplicated saves, stale references, unnecessary full-document copies and history growth from transient actions. Cite the path from replay to any unintended effect.\n{{changes}}",
      ),
      "History guide": model(
        "Fix demonstrated history regressions and rerun the affected tests. Give the gesture or shortcut sequence, what will be restored and any irreversible operations left outside history.",
      ),
    },
    [
      "Request > Find the edit boundary > History examples > Choose grouping > Reversible?",
      "Reversible?:Unclear > Design only",
      "Reversible?:Reversible > Implement history > Round-trip replay > History guide",
      "Implement history > Review side effects > History guide",
    ],
    {
      tip: "Name the edit that should undo as one action. The workflow distinguishes document state from transient UI state and checks full replay, cancellation and branching after undo.",
      example:
        "Dragging several selected shapes should produce one undo entry. Restore the selection on undo and clear redo when a new edit starts.",
    },
  ),
  recipe(
    "code-pagination",
    "Build",
    "Pagination integrity",
    "Find missing or duplicate records at page boundaries.",
    {
      "Ordering contract": reader(
        "Trace filtering, sorting, stable tie breakers, cursor encoding and termination conditions through storage, service and client. Identify the expected behavior for a list changing during traversal.",
      ),
      "Boundary fixtures": reader(
        "Design a tiny deterministic dataset with ties crossing a page boundary, empty and exact-size pages, a deleted item and a repeated page fetch. Give the expected ordered identifiers for stable snapshots.",
      ),
      "Compare traversals": trial(
        "Use a fake data source or temporary fixture. Compare a full ordered listing with the concatenation of pages at sizes one, two and a full page. Record the first mismatch, repeated cursor or early termination. Bound page requests to avoid an endless loop.",
      ),
      "Locate mismatch": decide(
        "Where is the first proven divergence from the contract? If client and service both appear wrong, identify the earlier source. Treat an unsupported consistency guarantee as unresolved.\n{{Ordering contract}}",
        "Source",
        "Client",
        "Unclear",
      ),
      "Fix the source": model(
        "Fix the ordering or boundary comparison at the data source while retaining supported cursor compatibility. Add a fixture exercising tied values and the final page. Never change live data.\n{{Ordering contract}}",
      ),
      "Fix the client": model(
        "Correct page accumulation, repeated requests or stale cursor handling at the consumer. Preserve valid rows and loading indicators. Add a deterministic test for a repeated fetch and resetting filters.\n{{Ordering contract}}",
      ),
      "Replay pages": trial(
        "Repeat the same traversals after the patch, verify that each expected record appears once and that the cursor terminates. Test a change between requests separately under the documented consistency rule.\n{{Compare traversals}}\n{{Boundary fixtures}}\n{{Ordering contract}}",
      ),
      "Listing report": report(
        "Give the smallest reproducing dataset, expected and actual sequences, first point of divergence and verified outcomes. If no defect was established, explain the missing consistency decision without changing files.",
      ),
    },
    [
      "Request > Ordering contract > Compare traversals",
      "Request > Boundary fixtures > Compare traversals > Locate mismatch",
      "Locate mismatch:Source > Fix the source > Replay pages",
      "Locate mismatch:Client > Fix the client > Replay pages",
      "Locate mismatch:Unclear > Listing report",
      "Replay pages > Listing report",
    ],
    {
      tip: "Describe the list, sort order and symptom. A small fixture compares whole-list and paged results to isolate service or client errors before editing either layer.",
      example:
        "The activity feed sometimes skips events with identical timestamps. Show the first missing ID, fix the responsible layer and test page sizes one and two.",
    },
  ),
  recipe(
    "code-roadmap",
    "Build",
    "Implementation roadmap",
    "Break a large change into independently testable patches.",
    {
      "Define outcomes": reader(
        "Turn the request into observable acceptance criteria, explicit exclusions and unsettled product decisions. Assign short stable IDs to the criteria so reviewers can refer to them.",
      ),
      "Find dependencies": reader(
        "Trace the relevant code, contracts, build steps and tests. List dependencies that constrain patch ordering, especially places where two versions need to coexist. Cite files and symbols.",
      ),
      "Outline milestones": report(
        "Design up to five small patches that each leave the tree usable. Give each an ID, prerequisites, acceptance IDs, files, demonstration, test command when known and a rollback point. Mark independent work that could proceed in parallel. On a second pass, resolve the review findings by splitting or reordering patches while keeping stable IDs.",
      ),
      "Review milestones": reviewCases(
        [
          "Can each patch be merged independently in the proposed order?",
          "Does every acceptance criterion have a demonstrable check?",
          "Can a maintainer stop or roll back after each patch without losing work?",
        ],
        "Answer {{item}} against the proposed milestones. Trace each concrete issue back to a patch ID and recommend the smallest change to scope or ordering.\n{{Define outcomes}}\n{{Find dependencies}}",
      ),
      "Check sequencing": decide(
        "Is there an unresolved dependency cycle, missing acceptance case or patch that cannot stand alone? Identify the blocking IDs.\n{{Outline milestones}}",
        "Ready",
        "Revise",
      ),
      "Development plan": report(
        "Return the latest plan with a dependency diagram, acceptance coverage, independently verifiable patch descriptions and a concrete first task. If review still finds a blocker, identify it before giving the plan. Keep the project unchanged.",
      ),
    },
    [
      "Request > Define outcomes > Outline milestones",
      "Request > Find dependencies > Outline milestones > Review milestones > Check sequencing",
      "Check sequencing:Revise > Outline milestones x1",
      "Check sequencing:Revise > Development plan",
      "Check sequencing:Ready > Development plan",
    ],
    {
      tip: "Describe a broad change and its constraints. Independent reviewers check sequencing, acceptance coverage and rollback. You get a practical patch order and a first task without changing files.",
      example:
        "Plan the move from one hard-coded workspace to multiple saved workspaces. Keep old projects usable and separate the migration from the interface rollout.",
    },
  ),
];
