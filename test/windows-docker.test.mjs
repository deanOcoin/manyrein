import assert from "node:assert/strict";
import test from "node:test";
import { LinuxDocker } from "../server/linux-docker.mjs";

// No daemon or machine is needed on the test runner. Keep every argument and the
// binary input separate so the tests can tell which container received which data.
const app = { store: { dir: "C:/test data" } };
const local = {
  IsMachine: true,
  URI: "ssh://user@127.0.0.1:53489/run/user/1000/podman/podman.sock",
  Identity: "C:/home/owner's test/podman/machine",
};

function client(name = "docker", connections = [local]) {
  const calls = [];
  const images = new Map();
  const find = (id) => (id === name ? "C:/Program Files/" + name + ".exe" : undefined);
  const answer = (out = "", code = 0, err = "") => ({
    bytes: Buffer.from(out),
    code,
    stderr: Buffer.from(err),
  });
  const run = async (program, all, { input, env, signal }) => {
    const first = all.findIndex((arg) => !arg.startsWith("--"));
    const args = all.slice(first);
    calls.push({ flags: all.slice(0, first), args, input, env, program });
    if (signal) signal.throwIfAborted();
    const [op, sub, what] = args;
    if (op === "system") return answer(JSON.stringify(connections));
    if (op === "info")
      return answer(name === "docker" ? "linux\r\n" : JSON.stringify({ host: { os: "linux" } }));
    if (op === "image" && sub === "inspect") {
      if (!images.has(what)) return answer("", 1, "Error: No such image: " + what);
      const Labels = { "app.manyrein.windows": images.get(what) };
      return answer(JSON.stringify([name === "docker" ? { Config: { Labels } } : { Labels }]));
    }
    if (op === "commit") images.set(args.at(-1), what.split("=")[1]);
    if (op === "image" && sub === "rm") images.delete(what);
    if (op === "exec" && sub === "-i") {
      if (args.at(-1).endsWith("\nsleep")) throw new Error("stopped");
      if (args.at(-1).endsWith("\nfalse")) return answer("", 1, "failed");
      return answer(input);
    }
    return answer();
  };
  return { calls, images, docker: new LinuxDocker(app, { find, run }) };
}

const runs = (calls) => calls.map(({ args }) => args).filter(([op]) => op === "run");
const box = (args) => args[args.indexOf("--name") + 1];

test("a remote connection or a missing engine gives no machines", async () => {
  const absent = { engine: undefined, machines: [] };
  assert.deepEqual(await new LinuxDocker(app, { find: () => undefined }).status(), absent);
  const { docker, calls } = client("podman", [
    { ...local, URI: local.URI.replace("127.0.0.1", "example.org") },
    { ...local, URI: local.URI + "?other=yes" },
    { ...local, Identity: "//server/share" },
    { ...local, IsMachine: false },
  ]);
  assert.deepEqual(await docker.status(), absent);
  assert.deepEqual(
    calls.map(({ args }) => args),
    [["system", "connection", "list", "--format", "json"]],
  );
});

test("setup asks once, the command gets a copy and the installer gets no files", async () => {
  const { docker, calls, images } = client();
  await assert.rejects(
    docker.assertReady("ubuntu", () => false),
    /did not allow/,
  );
  assert.ok(!calls.some(({ args }) => args[0] === "pull"));
  await docker.assertReady("ubuntu", () => true);
  await docker.assertReady("ubuntu", () => assert.fail());
  assert.deepEqual(
    (await docker.status()).machines.filter((m) => m.ready).map((m) => m.id),
    ["ubuntu"],
  );
  const vm = await docker.start("ubuntu", false);
  const data = Buffer.from([0, 1, 255, 13, 10]);
  assert.deepEqual(await vm.must("cat", data), data);
  assert.equal((await vm.run("false")).code, 1);
  await assert.rejects(vm.must("false"), /failed/);
  await docker.add(vm, ["g++", "python3.12"]);
  assert.deepEqual(await vm.must("cat", data), data);
  const [installer, before, more, after] = runs(calls);
  for (const run of [before, after]) {
    assert.ok(run.includes("--network=none"));
    assert.ok(run.includes("--pull=never"));
    assert.ok(run.includes("--security-opt=no-new-privileges"));
  }
  for (const run of runs(calls))
    assert.ok(!run.some((arg) => /^(-v|--volume|--mount|--privileged|--publish)/.test(arg)));
  assert.deepEqual(
    calls.filter((c) => c.input?.length).map((c) => c.args[2]),
    [box(before), box(after)],
  );
  assert.deepEqual(
    calls.filter((c) => c.args[0] === "commit").map((c) => c.args.at(-2)),
    [box(installer), box(more)],
  );
  assert.ok(calls.every((c) => c.flags.includes("--host=npipe:////./pipe/docker_engine")));
  assert.ok(
    calls.every((c) => !Object.keys(c.env).some((key) => /docker|proxy|token|secret|key/i.test(key))),
  );
  vm.close();
  assert.equal(vm.stopped, true);
  await assert.rejects(vm.must("cat"), /closed/);
  await docker.remove("ubuntu");
  assert.equal(images.size, 0);
});

test("a local Podman machine uses its own connection, including for the empty shell", async () => {
  const { docker, calls } = client("podman", [{ ...local, Default: true, URI: "ssh://example.org" }, local]);
  await docker.prepare("fedora", ["basics"]);
  const vm = await docker.start("fedora", true);
  const shell = await docker.shellCommand("fedora");
  assert.match(shell, /owner''s test/);
  assert.match(shell, /--network=none/);
  assert.match(shell, /--user=worker/);
  assert.ok(!shell.includes("example.org"));
  const actions = calls.filter((c) => c.args[0] !== "system");
  assert.ok(actions.every((c) => c.flags.includes("--url=" + local.URI)));
  assert.ok(actions.some((c) => c.args.at(-1).includes("dnf install")));
  assert.ok(actions.some((c) => c.args.slice(-3).join(" ") === "chown root:root /work"));
  await assert.rejects(vm.run("sleep"), /stopped/);
  assert.equal(vm.stopped, true);
});

test("wrong names do not go to a shell and someone else's image is left alone", async () => {
  const { docker, calls, images } = client();
  await assert.rejects(docker.prepare("other"), /Choose/);
  await assert.rejects(docker.prepare("ubuntu", ["bad; command"]), /Choose/);
  assert.equal(calls.length, 0);
  await docker.prepare("debian", []);
  const vm = await docker.start("debian", false);
  const before = calls.length;
  for (const names of [
    [],
    ["--foo"],
    ["python-"],
    ["foo+"],
    ["a b"],
    ["a;id"],
    ["/etc/file"],
    [1],
    ["a\n"],
    Array(41).fill("a"),
  ])
    await assert.rejects(docker.add(vm, names), /package names/);
  assert.equal(calls.length, before);
  vm.close();
  const [tag] = images.keys();
  images.set(tag, "someone else");
  await assert.rejects(docker.remove("debian"), /another image/);
  await assert.rejects(docker.prepare("debian"), /another image/);
  assert.equal(images.get(tag), "someone else");
});
