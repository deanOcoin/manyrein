import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { Computer, readKeys } from "../server/computer.mjs";

const windows = process.platform === "win32";
const onlyWindows = { skip: !windows };

test("Windows shortcuts use virtual keys", onlyWindows, () => {
  assert.equal(readKeys("enter").code, 13);
  assert.equal(readKeys("Ctrl+s").code, 83);
  assert.equal(readKeys("Ctrl+s").flags, 0x40000);
  assert.equal(readKeys("F12").code, 123);
  assert.throws(() => readKeys("super+r"), /Use ctrl/);
  assert.throws(() => readKeys("alt+tab"), /choose a program/);
});

test("the Windows driver starts, and a refusal opens nothing", onlyWindows, async (t) => {
  const computer = new Computer({});
  t.after(() => computer.close());
  assert.ok(computer.isSupported);
  const [first, second] = await Promise.all([computer.status(), computer.status()]);
  assert.ok(Array.isArray(first.programs));
  assert.ok(Array.isArray(second.screens));
  const asked = [];
  const context = { task: { id: "one" }, leave: (q) => (asked.push(q), false) };
  await assert.rejects(computer.open(context, { what: "notepad" }), /did not allow/);
  await assert.rejects(computer.clipboard(context, {}), /did not allow/);
  assert.match(asked[0].detail, /notepad\.exe/i);
  assert.match(asked[1].title, /clipboard/);
  assert.equal(asked.length, 2);
});

// Opt in only on an interactive desktop. Use a little program of our own so
// the test cannot type in or close a window the user already had open.
const form = String.raw`
using System;
using System.Windows.Forms;
class Trial {
    [STAThread]
    static void Main(string[] args) {
        var window = new Form { Text = args[0], Width = 500, Height = 350, TopMost = true };
        var input = new TextBox { Left = 20, Top = 50, Width = 300, Text = "before", AccessibleName = "Notes" };
        var secret = new TextBox { Left = 20, Top = 90, Text = "hide-this", UseSystemPasswordChar = true };
        var button = new Button { Left = 20, Top = 135, Text = "Save" };
        button.Click += (s, e) => button.Text = button.Text == "Saved" ? "Again" : "Saved";
        window.MouseWheel += (s, e) => input.Text = "scrolled";
        window.MouseMove += (s, e) => { if (e.Button == MouseButtons.Left) input.Text = "dragged"; };
        var bar = new MenuStrip();
        var file = new ToolStripMenuItem("File");
        file.DropDownItems.Add("Reset", null, (s, e) => input.Text = "reset");
        bar.Items.Add(file);
        window.MainMenuStrip = bar;
        window.Controls.AddRange(new Control[] { input, secret, button, bar });
        window.Shown += (s, e) => { window.Activate(); input.Focus(); Console.WriteLine("ready"); };
        Application.Run(window);
    }
}
`;

test(
  "the model sees and uses just the allowed window",
  {
    skip: !windows || process.env.MANYREIN_TEST_DESKTOP !== "1",
  },
  async (t) => {
    const computer = new Computer({});
    t.after(() => computer.close());
    if (!(await computer.status()).control) {
      t.skip("Windows is locked or a system prompt is in front.");
      return;
    }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "Manyrein screen test-"));
    const source = path.join(root, "form.cs");
    const app = "Trial" + randomBytes(8).toString("hex");
    const file = path.join(root, app + ".exe");
    const compiler = path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
    fs.writeFileSync(source, form);
    execFileSync(compiler, ["/nologo", "/target:winexe", "/out:" + file, source], { windowsHide: true });
    const child = spawn(file, [app]);
    t.after(async () => {
      if (child.exitCode === null) {
        const closed = once(child, "exit");
        child.kill();
        await closed;
      }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    });
    await once(child.stdout, "data");
    await sleep(300);
    assert.ok(
      (await computer.status()).programs.some((entry) => entry.pid === child.pid),
      "Window did not open.",
    );
    const context = {
      task: { id: "trial" },
      leave: (question) => question.key === "computer " + file,
    };
    const start = await computer.look(context, { app });
    assert.match(start, /before/);
    assert.doesNotMatch(start, /hide-this/);
    const number = (name) => Number(start.match(new RegExp("\\[(\\d+)\\].*" + name))?.[1]);
    const field = number("Notes");
    const button = number("Save");
    assert.ok(field && button, start);
    const image = await computer.picture(context, { app });
    assert.match(image.images[0], /^data:image\/jpeg;base64,\/9j/);
    const crop = await computer.picture(context, { x: 40, y: 70, width: 100, height: 75 });
    assert.match(crop.text, /100 x 75/);
    await computer.type(context, { element: field, text: "two café" });
    assert.match(await computer.look(context, { app }), /two café/);
    await computer.click(context, { element: button });
    assert.match(await computer.look(context, { app }), /Saved/);
    await computer.type(context, { element: field, keep: true, text: "字" });
    assert.match(await computer.look(context, { app }), /字/);
    await computer.key(context, { keys: "ctrl+a" });
    await computer.type(context, { text: "last" });
    assert.match(await computer.look(context, { app }), /last/);
    await computer.menu(context, { app, path: "File > Reset" });
    assert.match(await computer.look(context, { app }), /reset/);
    await computer.click(context, { element: button, mouse: true });
    assert.match(await computer.look(context, { app }), /Again/);
    await computer.picture(context, { app });
    await computer.scroll(context, { x: 300, y: 240, direction: "down" });
    assert.match(await computer.look(context, { app }), /scrolled/);
    await computer.drag(context, { from_x: 300, from_y: 245, to_x: 350, to_y: 265 });
    assert.match(await computer.look(context, { app }), /dragged/);
  },
);
