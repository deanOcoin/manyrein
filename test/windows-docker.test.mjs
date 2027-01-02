import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { localEngine } from "../server/linux-docker.mjs";

const dir = path.resolve("data");
const PODMAN = {
  Name: "podman-machine-default",
  URI: "ssh://core@127.0.0.1:54321/run/user/1000/podman/podman.sock",
  Identity: "C:\\Users\\me\\.ssh\\podman-machine-default",
  IsMachine: true,
  Default: true,
};

/** Answers like the programs themselves, and keeps what they were asked. */
function engines({ docker, podman } = {}) {
  const asked = [];
  const find = (name) => ({ docker, podman })[name] && `C:\\Tools\\${name}.exe`;
  const run = async (program, args, options) => {
    asked.push({ program, args, options });
    const answer = program.includes("docker") ? docker : podman;
    if (answer.off) throw new Error("the engine is off");
    if (args.includes("connection")) return { stdout: JSON.stringify(answer.list) };
    return { stdout: answer.info };
  };
  return { asked, look: () => localEngine(dir, { find, run }) };
}

test("Docker on this computer is used without its saved logins, contexts and proxies", async (t) => {
  for (const [name, value] of [
    ["DOCKER_HOST", "tcp://elsewhere.example:2375"],
    ["DOCKER_CONTEXT", "remote"],
    ["HTTPS_PROXY", "http://proxy.example:80"],
    ["AWS_SECRET_ACCESS_KEY", "secret"],
  ]) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  const { look, asked } = engines({ docker: { info: "linux\n" } });
  const engine = await look();
  assert.deepEqual([engine.kind, engine.name], ["docker", "Docker"]);
  assert.deepEqual(engine.args, [
    "--host=npipe:////./pipe/docker_engine",
    `--config=${path.join(dir, "docker-client")}`,
  ]);
  for (const env of [engine.env, asked[0].options.env])
    assert.ok(!Object.keys(env).some((name) => /DOCKER|PROXY|SECRET/i.test(name)), Object.keys(env).join());
});

test("only a Podman machine on this computer counts", async () => {
  const info = JSON.stringify({ host: { os: "linux" } });
  const { look } = engines({ docker: { off: true }, podman: { info, list: [PODMAN] } });
  const engine = await look();
  assert.deepEqual([engine.kind, engine.name], ["podman", "Podman"]);
  assert.ok(engine.args.includes(`--url=${PODMAN.URI}`));
  for (const change of [
    { URI: "ssh://core@10.0.0.5:22/run/user/1000/podman/podman.sock" },
    { URI: "tcp://127.0.0.1:2375" },
    { IsMachine: false },
    { Identity: "" },
  ]) {
    const other = engines({ podman: { info, list: [{ ...PODMAN, ...change }] } });
    assert.equal(await other.look(), undefined, JSON.stringify(change));
  }
});

test("without an engine, or with one for Windows programs, there is none", async () => {
  assert.equal(await engines().look(), undefined);
  assert.equal(await engines({ docker: { off: true } }).look(), undefined);
  assert.equal(await engines({ docker: { info: "windows\n" } }).look(), undefined);
});
