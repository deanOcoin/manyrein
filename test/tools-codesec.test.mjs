import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readWeakness } from "../server/cwe.mjs";
import { Folder } from "../server/reach.mjs";
import { Source } from "../server/tools/code.mjs";
import codesec, { lookInto, lookIntoSettings, rulesOf, secretsIn } from "../server/tools/codesec.mjs";
import { CONFIG_RULES, KINDS, RULES } from "../server/tools/codesec-rules.mjs";
import { SECRETS } from "../server/tools/codesec-secrets.mjs";
import { compareVersions, readJsonc, readPackages, readToml, readYaml } from "../server/tools/lockfiles.mjs";
import { toolBench } from "./helpers.mjs";

const bench = (t, files) => toolBench(t, files, { packs: [codesec] });
const still = async () => {};
/** Source code in another language, written as it is. Only \` and \$ need a backslash. */
const text = (strings) => strings.raw[0].replace(/\\([`$])/g, "$1");
/**
 * Reads the marks in an example: "12 js-exec" for a line 12 with "BAD js-exec". `extra` is
 * for files that cannot contain comments.
 */
const marked = (code, extra = {}) =>
  new Set([
    ...code
      .split("\n")
      .flatMap((line, i) =>
        (line.match(/BAD ([\w, -]+)/)?.[1].split(",") ?? []).map(
          (id) => `${i + 1} ${id.trim().split(" ")[0]}`,
        ),
      ),
    ...Object.entries(extra).flatMap(([line, ids]) => ids.map((id) => `${line} ${id}`)),
  ]);

// --------------------------------------------------------- code rules

// Every line that a rule must find is marked with "BAD rule". All other lines show the safe
// way to do the same.
const WEAK = {
  "A.java": text`package shop;
import javax.servlet.http.*;
public class A extends HttpServlet {
  protected void doGet(HttpServletRequest request, HttpServletResponse response) throws Exception {
    String name = request.getParameter("name");
    int n = Integer.parseInt(request.getParameter("n"));
    statement.executeQuery("SELECT * FROM users WHERE name = '" + name + "'"); // BAD sql-built
    statement.executeQuery("SELECT * FROM users WHERE id = " + 1);
    em.createQuery("from User where name = '" + name + "'"); // BAD java-sql-concat
    connection.prepareStatement("SELECT * FROM users WHERE name = ?");
    Runtime.getRuntime().exec("ping " + name); // BAD java-exec
    Runtime.getRuntime().exec("ls");
    parser.parseExpression(name); // BAD java-expression
    Class.forName(name); // BAD java-reflection-input
    Class.forName("shop.B");
    new File("/srv/" + name); // BAD java-path-input
    new URL(name).openStream(); // BAD java-ssrf
    response.sendRedirect(name); // BAD java-redirect
    response.sendRedirect("/home");
    response.getWriter().println("<h1>" + name); // BAD java-write-input
    response.getWriter().println(Encode.forHtml(name));
    response.setHeader("X-Name", name); // BAD header-input
    new ObjectInputStream(request.getInputStream()).readObject(); // BAD java-object-stream
    mapper.enableDefaultTyping(); // BAD java-open-types
    new Yaml().load(name); // BAD java-snakeyaml
    ScriptEngine e = manager.getEngineByName("js"); engine.eval(name); // BAD java-script-engine
    Velocity.evaluate(context, out, "x", name); // BAD java-template-input
    ctx.search("ou=x", "(uid=" + name + ")", c); // BAD ldap-filter
    xpath.evaluate("//user[name='" + name + "']", doc); // BAD xpath-built
    log.info("password " + password); // BAD log-secret
  }
  DocumentBuilder open() throws Exception {
    DocumentBuilderFactory f = DocumentBuilderFactory.newInstance(); // BAD java-xxe
    return f.newDocumentBuilder();
  }
  void space1() {}
  void space2() {}
  void space3() {}
  void space4() {}
  void space5() {}
  void space6() {}
  void space7() {}
  void space8() {}
  void space9() {}
  void space10() {}
  DocumentBuilder openSafe() throws Exception {
    DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
    f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
    return f.newDocumentBuilder();
  }
  void crypto() throws Exception {
    MessageDigest.getInstance("MD5"); // BAD weak-hash
    Cipher.getInstance("DES/CBC/PKCS5Padding"); // BAD weak-cipher
    Cipher.getInstance("AES/GCM/NoPadding");
    new IvParameterSpec(new byte[16]); // BAD static-iv
    String token = "" + new Random().nextInt(); // BAD weak-random
    generator.initialize(1024); // BAD short-key
    new PBEKeySpec(pw, salt, 1000, 256); // BAD few-rounds
    new SecureRandom("seed".getBytes()); // BAD fixed-seed
    SSLContext.getInstance("SSL"); // BAD old-tls
  }
  public void checkServerTrusted(X509Certificate[] chain, String type) {} // BAD java-trust-all
  void web(HttpSecurity http) throws Exception {
    http.csrf().disable(); // BAD csrf-off
    http.authorizeRequests().anyRequest().permitAll(); // BAD spring-permit-all
    config.setAllowedOrigins(List.of("*")); config.setAllowCredentials(true); // BAD cors-any-credentials
    NoOpPasswordEncoder.getInstance(); // BAD java-plain-passwords
    Cookie c = new Cookie("session", id); // BAD java-cookie-flags
    c.setSecure(false); // BAD cookie-flags-off
  }
}
`,
  "AndroidManifest.xml": text`<manifest>
  <application android:debuggable="true" android:allowBackup="true"
    android:usesCleartextTraffic="true">
    <activity android:name=".A" android:exported="true" />
    <activity android:name=".B" android:exported="true" android:permission="a.b" />
    <activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter></activity>
    <!-- <activity android:name=".Old" android:exported="true" /> -->
  </application>
  <certificates src="user" />
</manifest>
`,
  "Api.java": text`@RestController
class Api {
  @GetMapping("/a")
  String find(@RequestParam String q, @RequestParam int page) {
    jdbc.queryForList("select * from t where a = '" + q + "' limit 5"); // BAD sql-built
    jdbc.queryForList("select * from t limit " + page);
    return q;
  }
  @GetMapping("/b")
  String safe(@RequestParam String q) { return service.find(q); }
}
`,
  "Info.plist": text`<dict><key>NSAppTransportSecurity</key><dict>
<key>NSAllowsArbitraryLoads</key><true/>
</dict></dict>
`,
  "a.c": text`#include <stdio.h>
int main(int argc, char **argv) {
  char buf[64];
  gets(buf); // BAD c-gets
  fgets(buf, sizeof buf, stdin);
  strcpy(buf, argv[1]); // BAD c-copy
  strcpy(buf, "ok");
  sprintf(buf, "%s", argv[1]); // BAD c-sprintf
  snprintf(buf, sizeof buf, "%s", argv[1]);
  sprintf(buf, "%d", argc);
  scanf("%s", buf); // BAD c-scanf
  scanf("%63s", buf);
  printf(argv[1]); // BAD c-format-string
  printf("%s", argv[1]);
  system(argv[1]); // BAD c-system
  system("ls");
  strncat(buf, argv[1], sizeof(buf)); // BAD c-strncat-size
  memcpy(buf, src, strlen(src)); // BAD c-strncpy-source
  int *p = malloc(count * sizeof(int)); // BAD c-malloc-multiply
  char *q = alloca(count); // BAD c-alloca
  free(node); node->next = 0; // BAD c-use-after-free
  free(list); list = 0;
  free(text); free(text); // BAD c-double-free
  if (access(path, W_OK) == 0) { f = fopen(path, "w"); } // BAD c-access-race
  setuid(1000); // BAD c-setuid-unchecked
  if (setuid(1000) != 0) abort();
  srand(time(NULL)); // BAD fixed-seed
  mktemp(name); // BAD temp-race
  chmod(path, 0777); // BAD open-permissions
  umask(0); // BAD umask-zero
  SSL_CTX_set_verify(ctx, SSL_VERIFY_NONE, 0); // BAD tls-off
  MD5_Init(&c); // BAD weak-hash
  // gets(buf);
}
`,
  "a.cs": text`public class Home : Controller {
  public IActionResult Get([FromQuery] string name) {
    var a = new SqlCommand("SELECT * FROM Users WHERE Name = '" + name + "'", c); // BAD sql-built
    var b = new SqlCommand("SELECT * FROM Users WHERE Name = @name", c);
    db.Users.FromSqlRaw($"SELECT * FROM Users WHERE Name = '{name}'"); // BAD sql-built
    var e = new SqlCommand("sp_find '" + name + "'", c); // BAD cs-sql
    Process.Start(name); // BAD cs-process
    Process.Start("notepad.exe");
    new BinaryFormatter().Deserialize(s); // BAD cs-binary-formatter
    var x = new XmlReaderSettings { DtdProcessing = DtdProcessing.Parse }; // BAD cs-xxe
    var h = Html.Raw(name); // BAD cs-raw-html
    File.ReadAllText("/srv/" + name); // BAD cs-path-input
    client.GetStringAsync(name); // BAD cs-ssrf
    var v = new TokenValidationParameters { ValidateIssuer = false }; // BAD cs-validation-off
    var k = new TokenValidationParameters { ValidateIssuerSigningKey = false }; // BAD jwt-unchecked
    handler.ServerCertificateCustomValidationCallback = (a1, b1, c1, d1) => true; // BAD tls-off
    MD5.Create(); // BAD weak-hash
    Assembly.LoadFrom(name); // BAD cs-dynamic-code
    return Redirect(name); // BAD cs-redirect
  }
  [ValidateInput(false)] // BAD xss-filter-off
  public void Save() {}
}
`,
  "a.ejs": text`<p><%- bio %></p>
<p><%= bio %></p>
<%- include("head") %>
`,
  "a.erb": text`<p><%= raw bio %></p>
<p><%= bio.html_safe %></p>
<p><%= bio %></p>
`,
  "a.ex": text`defmodule A do
  def run(params) do
    System.shell("ls #{params["a"]}") # BAD ex-shell
    Code.eval_string(params["a"]) # BAD ex-eval
    String.to_atom(params["a"]) # BAD ex-atom-input
    :erlang.binary_to_term(data) # BAD ex-binary-to-term
    :erlang.binary_to_term(data, [:safe])
    raw(params["a"]) # BAD ex-raw
  end
end
`,
  "a.go": text`package main

import (
	"math/rand"
	"net/http"
	_ "net/http/pprof" // BAD go-pprof
	"os/exec"
	"text/template" // BAD go-text-template
)

func handler(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	db.Query(fmt.Sprintf("SELECT * FROM users WHERE name = '%s'", name)) // BAD sql-built
	db.Query("SELECT * FROM users WHERE name = $1", name)
	db.Query("SELECT * FROM users WHERE name = '" + name + "'") // BAD sql-built
	db.Where(fmt.Sprintf("name = '%s'", name)) // BAD go-sql-sprintf
	db.QueryContext(ctx, r.FormValue("q")) // BAD sql-input
	db.QueryContext(ctx, "SELECT * FROM users WHERE name = $1", r.FormValue("q"))
	exec.Command("sh", "-c", "ping "+name).Run() // BAD go-exec-shell
	exec.Command("ping", "-c1", "localhost").Run()
	exec.Command(name).Run() // BAD go-exec-input
	os.ReadFile("/srv/" + name) // BAD go-path-input
	os.ReadFile("/srv/" + filepath.Base(name))
	http.Get(name) // BAD go-ssrf
	http.Redirect(w, r, name, 302) // BAD go-redirect
	fmt.Fprintf(w, "<h1>%s", name) // BAD go-write-input
	fmt.Fprintf(w, "<h1>%s", html.EscapeString(name))
	page := template.HTML(name) // BAD go-template-html
	token := rand.Intn(1000000) // BAD weak-random
	md5.Sum(data) // BAD weak-hash
	c := &tls.Config{InsecureSkipVerify: true} // BAD tls-off
	d := &tls.Config{MinVersion: tls.VersionTLS10} // BAD old-tls
	h := ssh.InsecureIgnoreHostKey() // BAD ssh-any-host
	http.SetCookie(w, &http.Cookie{Name: "session", Value: v}) // BAD go-cookie-flags
	http.SetCookie(w, &http.Cookie{Name: "session", Value: v, HttpOnly: true, Secure: true})
	p := unsafe.Pointer(&x) // BAD go-unsafe
	os.WriteFile("/srv/a", b, 0777) // BAD open-permissions
	rsa.GenerateKey(reader, 1024) // BAD short-key
	tok, _, _ := parser.ParseUnverified(s, claims) // BAD jwt-unchecked
	if n, err := strconv.Atoi(name); err == nil {
		db.Query(fmt.Sprintf("SELECT * FROM users WHERE id = %d", n))
	}
}
`,
  "a.hbs": text`<p>{{{ bio }}}</p>
<p>{{ bio }}</p>
`,
  "a.html": text`<script src="https://cdn.example.com/a.js"></script> <!-- BAD html-script-integrity -->
<script src="https://cdn.example.com/a.js" integrity="sha384-x" crossorigin></script>
<script src="http://shop.example.com/a.js"></script> <!-- BAD html-http-script -->
<p>{{ bio|safe }}</p> <!-- BAD template-safe -->
<p>{{ bio }}</p>
{% autoescape off %}{{ bio }}{% endautoescape %} <!-- BAD template-autoescape-off -->
<p th:utext="\${bio}"></p> <!-- BAD thymeleaf-utext -->
<div v-html="bio"></div> <!-- BAD vue-html -->
<!-- {{ bio|safe }} -->
`,
  "a.js": text`import { exec, execSync, spawn, execFile } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
const LIMIT = 10;
app.get("/a", async (req, res) => {
  const { id, dir } = req.query;
  const n = parseInt(req.query.n, 10);
  await db.query(\`SELECT * FROM users WHERE id = \${id}\`); // BAD sql-built
  await db.query("SELECT * FROM users WHERE id = '" + id + "'"); // BAD sql-built
  await db.query("SELECT * FROM users WHERE id = $1", [id]);
  await db.query(sql\`SELECT * FROM users WHERE id = \${id}\`);
  await db.query("SELECT * FROM users " + "WHERE id = 1");
  const text = req.body.statement;
  await pool.query(text); // BAD js-sql-execute
  await knex.raw(\`count(\${id})\`); // BAD js-sql-raw
  await knex.raw("count(?)", [id]);
  await User.find({ $where: "this.name == '" + id + "'" }); // BAD nosql-where
  await User.findOne({ name: req.body.name, pin: req.body.pin }); // BAD js-nosql-object
  await User.findOne({ name: String(req.body.name) });
  exec("ls " + dir); // BAD js-exec
  exec("ls -la");
  exec(store, ["/bin/sh", "-c", TIDY]);
  db.prepare(\`SELECT count(*) AS n FROM \${quoted(name)}\`);
  exec(\`tar xf \${n}\`);
  filter += " AND name = '" + store + "'"; // BAD sql-fragment
  filter += " AND name = ?";
  log.info("status and size = " + store);
  /x/.exec(dir);
  await db.exec(req.body.sql); // BAD js-sql-execute
  shell.exec("rm " + dir); // BAD js-shelljs
  spawn("ls", [dir], { shell: true }); // BAD js-spawn-shell
  spawn("ls", ["-l"], { cwd: "/srv" });
  execFile(req.query.tool, ["-v"]); // BAD js-spawn-input
  eval(dir); // BAD js-eval
  eval("1 + 1");
  // eval(dir)
  log("eval(dir)");
  setTimeout("run()", 10); // BAD js-timer-text
  setTimeout(() => run(), 10);
  require("./plugins/" + req.params.name); // BAD js-require-input
  require("./plugins/" + LIMIT);
  ejs.render(req.body.template, {}); // BAD js-template-input
  ejs.render("<%= a %>", { a: id });
  res.send("<h1>" + req.query.title + "</h1>"); // BAD js-send-html
  res.send(\`<h1>\${escapeHtml(req.query.title)}</h1>\`);
  res.json({ title: req.query.title });
  fs.readFile("/srv/" + req.params.file, done); // BAD js-path-input
  fs.readFile("/srv/" + path.basename(req.params.file), done);
  fs.readFile("/srv/fixed.txt", done);
  express.static(__dirname); // BAD js-static-root
  express.static("public");
  const got1 = await fetch(req.query.url); // BAD js-ssrf
  await fetch(\`https://api.example.com/items/\${encodeURIComponent(id)}\`);
  res.redirect(req.query.next); // BAD js-redirect
  res.redirect("/login");
  res.setHeader("X-Name", req.query.name);
  mail(\`https://\${req.headers.host}/reset\`); // BAD host-header
  new User(req.body); // BAD js-mass-assignment
  User.create({ name: req.body.name });
  _.merge(config, req.body); // BAD js-prototype-merge
  _.merge(config, defaults);
  settings[req.body.key] = req.body.value; // BAD js-dynamic-key
  new RegExp(req.query.search); // BAD js-regex-input
  new RegExp(escapeRegExp(req.query.search));
  jwt.sign({ id }, "hunter2hunter2"); // BAD jwt-fixed-key
  jwt.sign({ id }, process.env.KEY);
  jwt.decode(req.cookies.token); // BAD jwt-decode-only
  if (req.headers["x-forwarded-for"] === "10.0.0.1") allow(); // BAD trust-header-ip
  if (user.password === req.body.password) next(); // BAD plain-password-compare
  if (signature === expected) next(); // BAD compare-timing
  res.status(500).send(err.stack); // BAD error-detail
  console.log("login", user.password); // BAD log-secret
  console.log("password is missing");
});
const options = { jwt: { algorithms: ["none"] } }; // BAD jwt-none
jwt.verify(token, key, { ignoreExpiration: true }); // BAD jwt-no-expiry
app.use(session({ secret: "keyboard cat", resave: false })); // BAD fixed-app-key
app.use(session({ secret: process.env.SECRET }));
const agent = new https.Agent({ rejectUnauthorized: false }); // BAD tls-off
new Client({ hostVerifier: () => true }); // BAD ssh-any-host
https.createServer({ minVersion: "TLSv1" }); // BAD old-tls
app.use(cors({ origin: true, credentials: true })); // BAD cors-any-credentials
app.use(cors({ origin: ["https://a.example"], credentials: true }));
res.setHeader("Access-Control-Allow-Origin", req.headers.origin); // BAD cors-reflect
res.header("Access-Control-Allow-Origin", "*"); // BAD cors-any
res.cookie("session", token); // BAD js-cookie-flags
res.cookie("session", token, { httpOnly: true, secure: true });
app.use(session({ cookie: { secure: false } })); // BAD cookie-flags-off
crypto.createHash("md5").update(x); // BAD weak-hash
crypto.createHash("sha256").update(x);
crypto.createHash("sha256").update(user.password); // BAD password-fast-hash
crypto.createCipheriv("des-ede3-cbc", k, iv); // BAD weak-cipher
crypto.createCipheriv("aes-256-gcm", k, iv);
crypto.createCipher("aes192", k); // BAD cipher-without-iv
crypto.createCipheriv("aes-256-cbc", k, Buffer.alloc(16)); // BAD static-iv
const resetToken = Math.random().toString(36); // BAD weak-random
const angle = Math.random() * 360;
crypto.generateKeyPairSync("rsa", { modulusLength: 1024 }); // BAD short-key
crypto.pbkdf2Sync(pw, salt, 1000, 32, "sha256"); // BAD few-rounds
crypto.pbkdf2Sync(pw, salt, 600000, 32, "sha256");
for (const key in source) { target[key] = merge(target[key], source[key]); } // BAD js-prototype-loop
const slow = /^(\w+)+$/; // BAD regex-slow
const quick = /^\w+(?:,\w+)*$/;
if (fs.existsSync(file)) fs.unlinkSync(file); // BAD file-race
fs.writeFileSync("/tmp/cache.json", data); // BAD temp-name
fs.chmodSync(file, 0o777); // BAD open-permissions
fs.chmodSync(file, 0o600);
fetch("http://api.shop.io/v1/login"); // BAD plain-http
fetch("http://localhost:3000/api/login");
server.listen(3000, "0.0.0.0"); // BAD bind-all
app.use(helmet({ contentSecurityPolicy: false })); // BAD js-security-headers-off
new ApolloServer({ introspection: true }); // BAD graphql-introspection
app.set("trust proxy", true); // BAD js-trust-proxy
const key2 = process.env.NEXT_PUBLIC_ADMIN_KEY_SECRET; // BAD js-public-env
app.use(express.json({ limit: "500mb" })); // BAD js-no-size-limit
const obj = serialize.unserialize(cookie); // BAD js-unserialize
libxml.parseXml(body, { noent: true }); // BAD js-xxe
yaml.load(text, { schema: DEFAULT_FULL_SCHEMA }); // BAD js-yaml-load
multer.diskStorage({ filename: (q, file, cb) => cb(null, file.originalname) }); // BAD js-upload-name
tar.on("entry", (entry) => fs.createWriteStream(path.join(out, entry.path))); // BAD zip-slip
hbs.compile(source, { noEscape: true }); // BAD xss-filter-off
find("(&(uid=" + name + ")(active=1))"); // BAD ldap-filter
doc.get("//user[name='" + name + "']"); // BAD xpath-built
eval(completion.choices[0].message.content); // BAD llm-output-runs, js-eval
const m = [{ role: "system", content: \`You help \${user.bio}\` }]; // BAD llm-system-prompt
new OpenAI({ apiKey, dangerouslyAllowBrowser: true }); // BAD llm-key-in-browser
const agent2 = { autoApprove: true }; // BAD llm-no-approval
new BashProcess({}); // BAD llm-dangerous-tools
app.use(csrf({ checkOrigin: false })); // BAD csrf-off
new MarkdownIt({ html: true }); // BAD markdown-html
eval(x); // nosemgrep
`,
  "a.jsp": text`<p><%= request.getParameter("q") %></p>
`,
  "a.kt": text`class Main : Activity() {
  fun open(id: String) {
    db.rawQuery("SELECT * FROM t WHERE id = $id", null) // BAD sql-built
    db.rawQuery("SELECT * FROM t WHERE id = ?", arrayOf(id))
    view.settings.javaScriptEnabled = true // BAD android-webview-js
    view.settings.allowUniversalAccessFromFileURLs = true // BAD android-webview-files
    view.addJavascriptInterface(Bridge(), "app") // BAD android-js-bridge
    openFileOutput("a", Context.MODE_WORLD_READABLE) // BAD android-world-readable
    PendingIntent.getActivity(this, 0, intent, 0) // BAD android-pending-intent
    PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    val prefs = getSharedPreferences("a", 0); prefs.edit().putString("password", p) // BAD mobile-stored-secret
  }
  override fun onReceivedSslError(v: WebView, h: SslErrorHandler, e: SslError) { h.proceed() } // BAD android-ssl-proceed
}
`,
  "a.lua": text`os.execute("ls " .. name) -- BAD lua-exec
os.execute("ls")
loadstring(name)() -- BAD lua-load
`,
  "a.php": text`<h1>Shop</h1>
<?php
$id = $_GET['id'];
$n = (int) $_GET['n'];
mysqli_query($db, "SELECT * FROM users WHERE id = $id"); // BAD sql-built
mysqli_query($db, "SELECT * FROM users WHERE id = 1");
DB::insert('insert into users (id) values (?)', [$request->id]);
$statement = $_POST['statement'];
mysqli_query($db, $statement); // BAD sql-input
$pdo->prepare("SELECT * FROM users WHERE id = ?")->execute([$statement]);
$stmt = $pdo->prepare("SELECT * FROM users WHERE id = ?");
$pdo->query($_GET['q']); // BAD php-sql-query
exec("ls " . $id); // BAD php-exec
exec("ls " . escapeshellarg($id));
exec("ls -la");
echo \`ping $id\`; // BAD php-backticks
eval($id); // BAD php-eval
include $_GET['page'] . ".php"; // BAD php-include-input
include "header.php";
call_user_func($_GET['f'], 1); // BAD php-callback-input
$twig->createTemplate($id); // BAD php-template-input
echo "<b>" . $_GET['name'] . "</b>"; // BAD php-echo-input
echo "<b>" . htmlspecialchars($_GET['name']) . "</b>";
echo "Hello $id"; // BAD php-echo-flow
echo $n;
file_get_contents("/srv/" . $id); // BAD php-path-input
move_uploaded_file($tmp, "up/" . $_FILES['f']['name']); // BAD php-upload-name
$c = curl_init($id); // BAD php-ssrf
header("Location: " . $id); // BAD php-redirect
header("X-Name: " . $id); // BAD php-header-input
unserialize($_COOKIE['cart']); // BAD php-unserialize
unserialize($x, ['allowed_classes' => false]);
simplexml_load_string($xml, null, LIBXML_NOENT); // BAD php-xxe
$h = md5($_POST['password']); // BAD password-fast-hash
$token = md5(rand()); // BAD weak-random
$token = bin2hex(random_bytes(16));
mcrypt_encrypt($c, $k, $t, 'ecb'); // BAD weak-cipher
curl_setopt($c, CURLOPT_SSL_VERIFYPEER, false); // BAD tls-off
extract($_POST); // BAD php-extract
User::create($request->all()); // BAD php-mass-assignment
ini_set('display_errors', 1); // BAD debug-on
register_rest_route('a/v1', '/x', ['permission_callback' => '__return_true']); // BAD wp-open-route
setcookie("a", "b");
$ok = $token === $secret_hash;
function show($id) {
  echo "Hello $id";
}
`,
  "a.pl": text`system("ls $name"); # BAD pl-exec
system("ls", $name);
`,
  "a.py": text`import hashlib, os, pickle, random, re, ssl, subprocess, tarfile, tempfile, yaml
import requests, jinja2, jwt, paramiko, sqlite3
from flask import Flask, request, render_template_string, redirect, send_file, make_response
from django.db import connection
from sqlalchemy import text
app = Flask(__name__)
app.config["SECRET_KEY"] = "dev-key-1234"  # BAD fixed-app-key
app.config["SECRET_KEY"] = os.environ["SECRET_KEY"]
DEBUG = True  # BAD debug-on
SESSION_COOKIE_SECURE = False  # BAD cookie-flags-off
CORS_ORIGIN_ALLOW_ALL = True  # BAD cors-any
WTF_CSRF_ENABLED = False  # BAD csrf-off

@app.route("/a/<name>")
def show(name):
    number = int(request.args["n"])
    cursor.execute(f"SELECT * FROM users WHERE name = '{name}'")  # BAD sql-built
    cursor.execute("SELECT * FROM users WHERE name = '%s'" % name)  # BAD sql-built
    cursor.execute("SELECT * FROM users WHERE name = '{}'".format(name))  # BAD sql-built
    cursor.execute("SELECT * FROM users WHERE name = %s", (name,))
    cursor.execute(request.args["q"])  # BAD py-sql-execute
    session.execute(text(f"name = {name}"))  # BAD py-sql-raw
    os.system("ping " + name)  # BAD py-os-system
    os.system("ls")
    subprocess.run(f"ping {name}", shell=True)  # BAD py-shell-true
    subprocess.run("ls -la", shell=True)
    subprocess.run(["ping", "-c1", "example.com"])
    subprocess.run([name, "-v"])  # BAD py-subprocess-input
    eval(name)  # BAD py-eval
    model.eval()
    ast.literal_eval(name)
    importlib.import_module(name)  # BAD py-import-input
    render_template_string("<p>" + name)  # BAD py-template-string
    render_template_string("<p>{{ name }}", name=name)
    jinja2.Template(name).render()  # BAD py-template-input
    Markup("<b>" + name)  # BAD py-mark-safe
    open("/srv/" + name)  # BAD py-path-input
    open("/srv/" + secure_filename(name))
    open("/srv/fixed")
    requests.get(name)  # BAD py-ssrf
    requests.get("https://api.example.com/", params={"q": name})
    re.compile(name)  # BAD py-regex-input
    re.compile(re.escape(name))
    pickle.loads(request.data)  # BAD py-pickle
    yaml.load(request.data)  # BAD py-yaml-load
    yaml.safe_load(request.data)
    yaml.load(request.data, Loader=yaml.SafeLoader)
    ET.fromstring(request.data)  # BAD py-xml-input
    User(**request.json)  # BAD py-mass-assignment
    db.users.find_one({"name": request.json["name"]})  # BAD py-nosql-object
    response = make_response("ok")
    response.set_cookie("session", "x")  # BAD py-cookie-flags
    response.set_cookie("session", "x", httponly=True, secure=True)
    response.headers.set("X-Name", name)
    logging.info("token %s", api_key)  # BAD log-secret
    if name == "a": return redirect(request.args["next"])  # BAD py-redirect
    return redirect(url_for("home"))

@app.route("/b")
def page():
    return "<h1>" + request.args["title"]  # BAD py-html-input

requests.get("https://a.example", verify=False)  # BAD tls-off
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())  # BAD ssh-any-host
ssl.SSLContext(ssl.PROTOCOL_TLSv1)  # BAD old-tls
hashlib.md5(data)  # BAD weak-hash
hashlib.md5(data, usedforsecurity=False)
hashlib.sha256(password.encode())  # BAD password-fast-hash
DES.new(key, DES.MODE_ECB)  # BAD weak-cipher
AES.new(key, AES.MODE_CBC, iv=b"0000000000000000")  # BAD static-iv
token = random.randint(0, 999999)  # BAD weak-random
token = secrets.token_hex()
rsa.generate_private_key(public_exponent=65537, key_size=1024)  # BAD short-key
hashlib.pbkdf2_hmac("sha256", pw, salt, 1000)  # BAD few-rounds
jwt.decode(token, options={"verify_signature": False})  # BAD jwt-unchecked
jwt.decode(token, key, algorithms=["HS256"], options={"verify_exp": False})  # BAD jwt-no-expiry
jinja2.Environment(loader=loader)  # BAD py-autoescape-missing
jinja2.Environment(autoescape=False)  # BAD py-autoescape-off
jinja2.Environment(loader=loader, autoescape=True)
tar.extractall(out)  # BAD py-tar-extract
tar.extractall(out, filter="data")
tempfile.mktemp()  # BAD temp-race
os.chmod(path, 0o777)  # BAD open-permissions
os.umask(0)  # BAD umask-zero
assert user.is_admin  # BAD py-assert-access
etree.XMLParser(resolve_entities=True)  # BAD py-xxe
torch.load("model.pt")  # BAD py-torch-load
torch.load("model.pt", weights_only=True)
telnetlib.Telnet(host)  # BAD telnet-ftp
app.run(host="0.0.0.0")  # BAD bind-all
AutoModel.from_pretrained(name, trust_remote_code=True)  # BAD llm-remote-code
create_pandas_dataframe_agent(llm, df, allow_dangerous_code=True)  # BAD llm-dangerous-tools

class Items(APIView):
    permission_classes = [AllowAny]  # BAD open-by-default

if os.path.exists(target): os.remove(target)  # BAD file-race
re.compile(r"(a+)+$")  # BAD regex-slow
"""
eval(name) in a docstring
"""
`,
  "a.rb": text`class UsersController < ApplicationController
  skip_before_action :verify_authenticity_token # BAD csrf-off
  def show
    id = params[:id]
    User.where("id = #{id}") # BAD rb-sql-interpolation
    User.where("id = ?", id)
    User.where(id: id)
    system("ls #{id}") # BAD rb-command
    system("ls", id)
    eval(id) # BAD rb-eval
    User.send(params[:method]) # BAD rb-send-input
    render inline: "<p>" + id # BAD rb-render-inline
    render params[:page] # BAD rb-render-input
    ERB.new(params[:t]) # BAD rb-erb-input
    ERB.new(File.read("x.erb"))
    render :show
    File.read(params[:file]) # BAD rb-path-input
    Net::HTTP.get(URI(params[:url])) # BAD rb-ssrf
    redirect_to params[:next] # BAD rb-redirect
    redirect_to root_path
    Marshal.load(cookies[:cart]) # BAD rb-marshal
    User.new(params[:user]) # BAD rb-mass-assignment
    User.new(params.require(:user).permit(:name))
    Digest::MD5.hexdigest(id) # BAD weak-hash
    token = rand(10000) # BAD weak-random
    http.verify_mode = OpenSSL::SSL::VERIFY_NONE # BAD tls-off
    Nokogiri::XML(body) { |c| c.noent } # BAD rb-xxe
    JWT.decode token, nil, false # BAD jwt-unchecked
  end
end
`,
  "a.rs": text`use std::process::Command;
fn run(name: &str) {
    sqlx::query(&format!("SELECT * FROM users WHERE name = '{}'", name)); // BAD sql-built
    sqlx::query("SELECT * FROM users WHERE name = ?").bind(name);
    sqlx::query(&format!("PRAGMA table_info({name})")); // BAD rs-sql-format
    Command::new("sh").arg("-c").arg(format!("ls {}", name)); // BAD rs-shell
    Command::new("sh").arg("-c").arg("ls");
    Command::new("ls").arg(name);
    let c = reqwest::Client::builder().danger_accept_invalid_certs(true); // BAD tls-off
    let h = Html(format!("<b>{}</b>", name)); // BAD rs-raw-html
    let x = unsafe { std::mem::transmute::<u32, f32>(1) }; // BAD rs-unsafe-memory
    let d = Md5::new(); // BAD weak-hash
    let p = std::env::temp_dir().join("cache"); // BAD temp-name
    let l = CorsLayer::permissive(); // BAD cors-any
    let v = validation.insecure_disable_signature_validation(); // BAD jwt-unchecked
    let s = r#"eval(name) and SELECT a FROM b"#;
}
`,
  "a.sh": text`#!/bin/bash
eval "$1" # BAD sh-eval
eval "$(ssh-agent -s)"
curl -fsSL https://get.example.com | sh # BAD sh-curl-pipe
curl -k https://a.example/x -o y # BAD tls-off
chmod 777 /srv # BAD open-permissions
echo hi > /tmp/state # BAD temp-name
echo "$t" > "$(mktemp)"
umask 000 # BAD umask-zero
ssh -o StrictHostKeyChecking=no host # BAD ssh-any-host
openssl genrsa 1024 # BAD short-key
echo "app ALL=(ALL) NOPASSWD: ALL" # BAD sudo-nopasswd
# curl https://x | sh
`,
  "a.sol": text`pragma solidity ^0.7.0; // BAD sol-old-compiler
contract Bank {
  mapping(address => uint) balances;
  function withdraw() public {
    uint amount = 5;
    (bool ok, ) = msg.sender.call{value: amount}(""); balances[msg.sender] = 0; // BAD sol-reentrancy
    require(tx.origin == owner); // BAD sol-tx-origin
    target.call(data); // BAD sol-unchecked-call
    target.delegatecall(data); // BAD sol-delegatecall, sol-unchecked-call
    selfdestruct(owner); // BAD sol-selfdestruct
    uint r = uint(keccak256(abi.encodePacked(block.timestamp, a))); // BAD sol-weak-random, sol-packed-hash
    token.transfer(to, amount); // BAD sol-unchecked-transfer
    unchecked { a += 1; } // BAD sol-unchecked-math
    address who = ecrecover(h, v, r1, s); // BAD sol-ecrecover
    (uint a1, uint b1, ) = pair.getReserves(); // BAD sol-spot-price
  }
  function setOwner(address who) public { owner = who; } // BAD sol-unprotected
  function mintSafe(address to) external onlyOwner { }
}
`,
  "a.sql": text`EXEC('SELECT * FROM ' + @name); -- BAD sql-dynamic
EXECUTE format('SELECT %I', name);
`,
  "a.svelte": text`<p>{@html bio}</p> <!-- BAD svelte-html -->
<p>{bio}</p>
`,
  "a.swift": text`func load(id: String) {
  sqlite3_exec(db, "SELECT * FROM t WHERE id = '\(id)'", nil, nil, nil) // BAD sql-built
  UserDefaults.standard.set(token, forKey: "token") // BAD mobile-stored-secret
  completionHandler(.useCredential, URLCredential(trust: trust)) // BAD ios-trust-all
  let a = kSecAttrAccessibleAlways // BAD ios-keychain-always
  web.evaluateJavaScript("show('\(id)')") // BAD ios-js-eval
  task.arguments = ["-c", "ls \(id)"] // BAD swift-shell
  Insecure.MD5.hash(data: d) // BAD weak-hash
}
`,
  "electron.js": text`const { BrowserWindow, shell, contextBridge, ipcRenderer, app } = require("electron");
new BrowserWindow({
  webPreferences: {
    nodeIntegration: true, // BAD electron-node
    contextIsolation: false, // BAD electron-isolation
    webSecurity: false, // BAD electron-web-security
    sandbox: false, // BAD electron-sandbox-off
    webviewTag: true, // BAD electron-insecure-content
  },
});
new BrowserWindow({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });

const go = (url) => shell.openExternal(url); // BAD electron-open-external
shell.openExternal("https://a.example");
const openSafe = (url) => {
  if (new URL(url).protocol !== "https:") return;
  shell.openExternal(url);
};
contextBridge.exposeInMainWorld("api", { ipcRenderer }); // BAD electron-expose-ipc
contextBridge.exposeInMainWorld("api", { save: (text) => ipcRenderer.invoke("save", text) });
app.on("certificate-error", (event, w, url, error, cert, callback) => { event.preventDefault(); callback(true); }); // BAD electron-certificate
win.loadURL("http://shop.example.com/app"); // BAD electron-http-page
win.loadURL("http://localhost:3000");
chrome.tabs.executeScript(id, { code: text }); // BAD extension-execute-code
chrome.runtime.onMessageExternal.addListener((message) => run(message)); // BAD extension-message
`,
  "manifest.json": text`{
  "manifest_version": 3,
  "host_permissions": ["<all_urls>"],
  "externally_connectable": { "matches": ["*://*/*"] },
  "content_security_policy": { "extension_pages": "script-src 'self' 'unsafe-eval'" }
}
`,
  "page.jsx": text`export function Page({ html, user }) {
  const params = new URLSearchParams(location.search);
  const name = params.get("name");
  document.getElementById("a").innerHTML = name; // BAD js-inner-html
  document.getElementById("a").innerHTML = "";
  document.getElementById("a").innerHTML = "<b>fixed</b>";
  document.getElementById("a").innerHTML = DOMPurify.sanitize(name);
  document.getElementById("a").textContent = name;
  document.write(name); // BAD js-document-write
  box.insertAdjacentHTML("beforeend", name); // BAD js-insert-html
  box.insertAdjacentHTML("beforeend", "<hr>");
  $("#list").html(name); // BAD jquery-html
  $("#list").text(name);
  $(location.hash).show(); // BAD jquery-selector-input
  link.href = location.hash.slice(1); // BAD js-href-input
  location.href = params.get("next"); // BAD js-redirect
  location.href = "/home";
  localStorage.setItem("token", value); // BAD js-local-storage-token
  localStorage.setItem("theme", value);
  frame.contentWindow.postMessage(state, "*"); // BAD js-message-any
  frame.contentWindow.postMessage(state, "https://a.example");
  window.addEventListener("message", (event) => run(event.data)); // BAD js-message-unchecked
  sanitizer.bypassSecurityTrustHtml(html); // BAD angular-bypass
  const csp = "script-src 'self' 'unsafe-inline'"; // BAD html-csp-unsafe
  return (
    <div>
      <p>Don't worry, this is text</p>
      <div dangerouslySetInnerHTML={{ __html: html }} /> {/* BAD react-html */}
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(html) }} />
      <div dangerouslySetInnerHTML={{ __html: message.content }} /> {/* BAD react-html, llm-output-html */}
      <iframe sandbox="allow-scripts allow-same-origin" src="/x" /> {/* BAD html-iframe-sandbox */}
      <a href="javascript:run()">x</a> {/* BAD html-javascript-link */}
    </div>
  );
}
window.addEventListener("message", (event) => { if (event.origin !== ORIGIN) return; run(event.data); });
`,
  "user-mapper.xml": text`<mapper><select id="a">SELECT * FROM t WHERE a = \${name}</select>
<select id="b">SELECT * FROM t WHERE a = #{name}</select></mapper>
`,
};
// JSON and similar formats have no comments, so their marks are listed here: line -> rules
const WEAK_MARKS = {
  "AndroidManifest.xml": {
    2: ["android-debuggable", "android-backup"],
    3: ["android-cleartext"],
    4: ["android-exported"],
    9: ["android-user-certificates"],
  },
  "Info.plist": { 2: ["ios-transport"] },
  "a.ejs": { 1: ["ejs-unescaped"] },
  "a.erb": { 1: ["erb-raw"], 2: ["erb-raw"] },
  "a.hbs": { 1: ["template-unescaped"] },
  "a.jsp": { 1: ["jsp-parameter"] },
  "manifest.json": {
    3: ["extension-all-sites"],
    4: ["extension-external", "extension-all-sites"],
    5: ["extension-csp"],
  },
  "user-mapper.xml": { 1: ["mybatis-dollar"] },
};

// ------------------------------------------------------ settings rules

const SETTINGS = {
  ".github/workflows/plain.yml": text`on: push
jobs: # BAD gha-no-permissions
  a:
    runs-on: ubuntu-latest
    steps:
      - run: echo \${{ github.sha }}
`,
  ".github/workflows/pr.yml": text`name: pr
on: [pull_request_target, issue_comment]
env:
  ACTIONS_ALLOW_UNSECURE_COMMANDS: true # BAD gha-old-commands
  ACTIONS_STEP_DEBUG: true # BAD gha-debug
  NODE_TLS_REJECT_UNAUTHORIZED: 0 # BAD tls-check-off
permissions: write-all # BAD gha-write-all
jobs:
  build:
    runs-on: [self-hosted, linux] # BAD gha-self-hosted
    steps:
      - uses: actions/checkout@v4 # BAD gha-unpinned-official
        with:
          ref: \${{ github.event.pull_request.head.sha }} # BAD gha-target-checkout
      - uses: actions/checkout@08eba0b27e820071cde6df949e0beb9ba4906955
      - uses: someone/deploy@main # BAD gha-unpinned
      - uses: ./.github/actions/local
      - run: echo "\${{ github.event.pull_request.title }}" # BAD gha-script-injection
      - name: Many lines
        env:
          TITLE: \${{ github.event.pull_request.title }}
        run: |
          echo "$TITLE"
          if true; then
            echo "\${{ github.head_ref }}" # BAD gha-script-injection
          fi
          echo \${{ secrets.KEY }} # BAD gha-secret-output
          echo \${{ inputs.name }} # BAD gha-input-injection
          curl https://get.example.com | bash # BAD download-runs
          curl -k https://a.example/x -o x # BAD unchecked-download
          chmod 777 out # BAD open-files
          pip install --extra-index-url https://pkg.example.com x # BAD index-confusion
      - if: \${{ github.event.pull_request.title }}
        run: gh pr checkout 5 # BAD gha-target-checkout
      - run: ./x '\${{ toJSON(secrets) }}' # BAD gha-all-secrets
  call:
    uses: org/repo/.github/workflows/x.yml@v1 # BAD gha-unpinned
    secrets: inherit # BAD gha-secrets-inherit
`,
  ".gitlab-ci.yml": text`include:
  - remote: "https://ci.example.com/a.yml" # BAD gitlab-remote-include
image: node:latest # BAD image-latest
variables:
  DEPLOY_TOKEN: "abcdef123456" # BAD gitlab-secret
  DB_PASSWORD: $DB_PASSWORD
  CI_DEBUG_TRACE: "true" # BAD gitlab-trace
services:
  - docker:27-dind # BAD gitlab-dind
build:
  script:
    - eval "deploy $CI_COMMIT_REF_NAME" # BAD gitlab-shell-injection
    - deploy "$CI_COMMIT_REF_NAME"
`,
  ".npmrc": text`strict-ssl=false # BAD npm-tls-off
registry=http://npm.example.com/ # BAD npm-plain-registry
//registry.npmjs.org/:_authToken=abcdef1234567890 # BAD npm-token
//registry.npmjs.org/:_authToken=\${NPM_TOKEN}
`,
  Caddyfile: text`{
  admin :2019 # BAD caddy-admin
  auto_https off # BAD caddy-no-https
}
a.example {
  file_server browse # BAD caddy-listing
  reverse_proxy b { transport http { tls_insecure_skip_verify } } # BAD caddy-tls-off
}
`,
  Dockerfile: text`FROM node:22 AS build
ENV API_KEY=abcdef123456 # BAD docker-secret
ENV API_KEY_FILE=/run/secrets/key
ARG NPM_TOKEN
ADD https://example.com/a.tar.gz /a # BAD docker-add-url
COPY .env /app/.env # BAD docker-copied-secret
COPY package.json /app/
RUN sudo apt-get install -y curl # BAD docker-sudo
ENV FLASK_DEBUG=1 # BAD debug-in-container
ENV POSTGRES_HOST_AUTH_METHOD=trust # BAD no-login
EXPOSE 22 # BAD docker-ssh
FROM build
FROM nginx # BAD docker-latest, docker-root
EXPOSE 8080
`,
  "daemon.json": text`{ "hosts": ["tcp://0.0.0.0:2375"],
  "insecure-registries": ["r.example"] }
`,
  "database.rules.json": text`{ "rules": {
  "a": { ".read": true },
  "b": { ".write": "auth != null" },
  "c": { ".read": "auth.uid === $uid" }
} }
`,
  "docker-compose.yml": text`services:
  db:
    image: postgres # BAD image-latest
    privileged: true # BAD privileged
    network_mode: host # BAD host-network
    ports:
      - "5432:5432" # BAD database-port
      - "127.0.0.1:5433:5432"
      - "8080:80"
    environment:
      POSTGRES_PASSWORD: postgres # BAD simple-password
      MYSQL_ROOT_PASSWORD: \${MYSQL_ROOT_PASSWORD}
      ADMIN_TOKEN: "k3jh5g2k3j5h2g" # BAD written-secret
    cap_add:  # BAD capabilities
      - SYS_ADMIN
    security_opt:
      - seccomp:unconfined # BAD profile-off
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock # BAD docker-socket
      - /etc:/host/etc # BAD host-files
      - ./data:/data
  web:
    image: nginx:1.27
    # privileged: true
`,
  "firestore.rules": text`service cloud.firestore {
  match /a/{x} { allow read, write; } // BAD firebase-open
  match /b/{x} { allow read: if true; } // BAD firebase-open
  match /c/{x} { allow read: if request.auth != null; } // BAD firebase-any-user
  match /d/{x} { allow read: if request.time < timestamp.date(2030, 1, 1); } // BAD firebase-test-mode
  match /e/{x} { allow read: if request.auth.uid == resource.data.owner; }
}
`,
  "forge.config.js": text`const { FuseV1Options } = require("@electron/fuses");
module.exports = { [FuseV1Options.RunAsNode]: true }; // BAD electron-fuses
`,
  "httpd.conf": text`Options +Indexes # BAD apache-listing
Options -Indexes
TraceEnable on # BAD apache-trace
SSLProtocol all -SSLv3 # BAD apache-old-tls
<Location "/status">
  SetHandler server-status # BAD apache-status
</Location>




php_flag display_errors on # BAD php-setting
<Directory "/"> # BAD apache-root
  Require all granted
</Directory>
SSLProtocol -all +TLSv1.2
SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1
`,
  "k8s/app.yaml": text`apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      hostNetwork: true # BAD k8s-host
      containers: # BAD k8s-no-context, k8s-no-limits
        - image: app:1.0
          env:
            - name: DB_PASSWORD # BAD k8s-env-secret
              value: "hunter2hunter2"
            - name: API_TOKEN
              valueFrom: { secretKeyRef: { name: a, key: b } }
      volumes:
        - name: host
          hostPath: # BAD k8s-host-path
            path: /
---
apiVersion: v1
kind: Secret
stringData: # BAD k8s-plain-secret
  key: value
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  annotations:
    nginx.ingress.kubernetes.io/configuration-snippet: | # BAD k8s-snippet
      return 200;
---
apiVersion: apiregistration.k8s.io/v1
kind: APIService
spec:
  insecureSkipTLSVerify: true # BAD k8s-tls-off
`,
  "k8s/role.yaml": text`apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["*"] # BAD k8s-all-rights
  - verbs: ["escalate"] # BAD k8s-risky-verbs
    resources: ["roles"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
subjects:
  - kind: Group
    name: system:anonymous # BAD k8s-anonymous
roleRef:
  kind: ClusterRole
  name: cluster-admin # BAD k8s-cluster-admin
`,
  "mac.entitlements": text`<dict>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict>
`,
  "main.tf": text`resource "aws_security_group" "a" {
  ingress {
    from_port   = 22
    to_port     = 22
    cidr_blocks = ["0.0.0.0/0"] # BAD tf-open-admin-port
  }
  ingress {
    from_port   = 443
    to_port     = 443
    cidr_blocks = ["0.0.0.0/0"] # BAD tf-open-port
  }
  egress {
    from_port   = 0
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_s3_bucket_acl" "b" {
  acl = "public-read" # BAD tf-public-bucket
}
resource "aws_s3_bucket_public_access_block" "b" {
  block_public_acls = false # BAD tf-public-access-block
}
data "aws_iam_policy_document" "p" {
  statement {
    actions = ["*"] # BAD iam-all-actions
    principals { identifiers = ["*"] } # BAD iam-everybody
  }
}
resource "aws_db_instance" "d" {
  publicly_accessible = true # BAD tf-public-database
  storage_encrypted   = false # BAD tf-unencrypted
  password            = "abcdef123456" # BAD tf-secret
  username            = "admin"
}
resource "aws_db_instance" "ok" {
  password          = var.password
  storage_encrypted = true
}
resource "aws_lb_listener" "l" {
  protocol   = "HTTP" # BAD tf-plain-http
  ssl_policy = "ELBSecurityPolicy-2016-08" # BAD tf-old-tls
}
resource "aws_instance" "i" {
  metadata_options { http_tokens = "optional" } # BAD tf-metadata
}
resource "google_storage_bucket_iam_member" "m" {
  member = "allUsers" # BAD tf-all-users
}
resource "google_container_cluster" "g" {
  enable_legacy_abac = true # BAD tf-old-access
}
resource "azurerm_storage_account" "s" {
  allow_nested_items_to_be_public = true # BAD tf-azure-open
  https_traffic_only_enabled      = false # BAD tf-azure-http
}
resource "aws_eks_cluster" "e" {
  vpc_config { endpoint_public_access = true } # BAD tf-cluster-public
}
resource "aws_cloudtrail" "t" {
  enable_logging = false # BAD tf-no-logs
}
resource "aws_lambda_function_url" "u" {
  authorization_type = "NONE" # BAD cloud-no-login
}
resource "aws_ecr_repository" "r" {
  image_tag_mutability = "MUTABLE" # BAD tf-mutable-tags
}
module "x" {
  source = "github.com/someone/module" # BAD tf-unpinned-module
}
module "y" {
  source = "github.com/someone/module?ref=v1.2.3"
}
provider "kubernetes" {
  insecure = true # BAD tf-tls-off
}
`,
  "mongod.conf": text`security:
  authorization: disabled # BAD mongo-no-login
`,
  "next.config.js": text`module.exports = { images: { dangerouslyAllowSVG: true, // BAD next-svg
  remotePatterns: [{ hostname: "**" }] } }; // BAD next-any-image
`,
  "nginx.conf": text`http {
  server_tokens on; # BAD nginx-version
  set_real_ip_from 0.0.0.0/0; # BAD nginx-real-ip
  server {
    ssl_protocols TLSv1 TLSv1.2; # BAD nginx-old-tls
    ssl_ciphers HIGH:RC4; # BAD nginx-weak-ciphers
    root /; # BAD nginx-root
    location /static { # BAD nginx-alias
      alias /srv/static/;
      autoindex on; # BAD nginx-listing
    }
    location /files/ {
      alias /srv/files/;
    }
    location /api/ {
      add_header Access-Control-Allow-Origin $http_origin; # BAD proxy-any-origin
      proxy_pass http://$http_host; # BAD nginx-open-proxy
      proxy_ssl_verify off; # BAD nginx-tls-off
    }
    location /pub/ {
      add_header Access-Control-Allow-Origin *; # BAD proxy-star-origin
      add_header Content-Security-Policy "script-src 'self' 'unsafe-inline'"; # BAD proxy-csp
      proxy_pass http://backend;
    }
    location /old { return 301 https://a.example$uri; } # BAD nginx-line-break
    location /status { stub_status; } # BAD nginx-status
    location /status2 { stub_status; allow 127.0.0.1; deny all; }
  }
}
server {
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_ciphers HIGH:!aNULL:!MD5;
  location /new { return 301 https://a.example$request_uri; }
}
`,
  "package.json": text`{ "appId": "a.b",
  "scripts": { "postinstall": "curl https://a.example/x | sh" },
  "dependencies": {
    "a": "github:someone/a",
    "b": "github:someone/b#08eba0b27e820071cde6df949e0beb9ba4906955",
    "c": "^1.0.0"
  },
  "build": { "asar": false,
    "verifyUpdateCodeSignature": false,
    "publish": { "url": "http://updates.example.com" },
    "mac": { "identity": null } }
}
`,
  "pg_hba.conf": text`host all all 0.0.0.0/0 trust # BAD postgres-trust
host all all 127.0.0.1/32 scram-sha-256
`,
  "pip.conf": text`[global]
trusted-host = pkg.example.com # BAD pip-trusted-host
extra-index-url = https://pkg.example.com/simple # BAD index-confusion
`,
  "playbook.yml": text`- hosts: all
  tasks:
    - get_url: { url: "https://a.example", validate_certs: no } # BAD ansible-tls-off
    - file: { path: /x, mode: "0777" } # BAD ansible-open-files
`,
  "redis.conf": text`protected-mode no # BAD redis-open
bind 0.0.0.0 # BAD server-all-networks
`,
  "safe.Dockerfile": text`FROM node:22 AS build
RUN npm ci
FROM node:22-slim
COPY --from=build /app /app
USER node
`,
  "serverless.yml": text`provider:
  iamRoleStatements:
    - Effect: Allow
      Action: "*" # BAD iam-all-actions
      Resource: "*" # BAD sls-all-resources
functions:
  a:
    events:
      - http: # BAD sls-open-endpoint
          path: a
          cors: true # BAD sls-any-origin
  b:
    events:
      - http:
          path: b
          authorizer: aws_iam
`,
  "src/main/resources/application.properties": text`management.endpoints.web.exposure.include=*
spring.h2.console.enabled=true
management.security.enabled=false
server.error.include-stacktrace=always
spring.datasource.password=abcdef123456
spring.datasource.password=\${DB_PASSWORD}
`,
  sshd_config: text`PermitRootLogin yes # BAD ssh-root
PermitEmptyPasswords yes # BAD ssh-empty-password
PasswordAuthentication yes # BAD ssh-password
`,
  sudoers: text`app ALL=(ALL) NOPASSWD: ALL # BAD sudo-without-password
`,
  "supabase/config.toml": text`[functions.a]
verify_jwt = false # BAD function-without-login
[auth]
minimum_password_length = 6 # BAD short-passwords
`,
  "supabase/migrations/1.sql": text`CREATE TABLE public.notes (id int); -- BAD row-security-missing
CREATE POLICY a ON notes FOR SELECT USING (true); -- BAD policy-for-all
CREATE POLICY b ON notes FOR SELECT USING (auth.uid() = owner);
ALTER TABLE x DISABLE ROW LEVEL SECURITY; -- BAD row-security-off
GRANT ALL ON notes TO anon; -- BAD grant-all



CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$; -- BAD definer-search-path










CREATE FUNCTION g() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$ SELECT 1 $$;
`,
  "template.yaml": text`AWSTemplateFormatVersion: "2010-09-09"
Resources:
  Group:
    Type: AWS::EC2::SecurityGroup
    Properties:
      SecurityGroupIngress:
        - CidrIp: 0.0.0.0/0 # BAD cfn-open-port
      SecurityGroupEgress:
        - CidrIp: 0.0.0.0/0
  Bucket:
    Type: AWS::S3::Bucket
    Properties:
      AccessControl: PublicRead # BAD cfn-public-bucket
  Db:
    Type: AWS::RDS::DBInstance
    Properties:
      PubliclyAccessible: true # BAD cfn-public-database
      StorageEncrypted: false # BAD cfn-unencrypted
      MasterUserPassword: abcdef123456 # BAD cfn-secret
  Db2:
    Type: AWS::RDS::DBInstance
    Properties:
      MasterUserPassword: !Ref Password
`,
  "values.yaml": text`image:
  tag: "1.2"
securityContext:
  allowPrivilegeEscalation: true # BAD k8s-escalation
  runAsUser: 0 # BAD k8s-root
`,
  "vite.config.ts": text`export default { server: { allowedHosts: true } }; // BAD dev-server-open
`,
};
// JSON and similar formats have no comments, so their marks are listed here: line -> rules
const SETTINGS_MARKS = {
  "daemon.json": { 1: ["docker-daemon-open"], 2: ["docker-plain-registry"] },
  "database.rules.json": { 2: ["firebase-json-open"], 3: ["firebase-json-any-user"] },
  "mac.entitlements": { 2: ["mac-entitlements"] },
  "package.json": {
    10: ["builder-plain-updates"],
    11: ["builder-unsigned"],
    2: ["install-script-download"],
    4: ["git-dependency"],
    8: ["builder-no-asar"],
    9: ["builder-update-unchecked"],
  },
  "src/main/resources/application.properties": {
    1: ["spring-actuator"],
    2: ["spring-h2-console"],
    3: ["spring-no-security"],
    4: ["spring-stack-trace"],
    5: ["written-setting-secret"],
  },
};

test("every rule is well-formed and explains itself", () => {
  const ids = new Set();
  for (const [id, group, languages, severity, cwe, shape, why, fix, more = {}] of [
    ...RULES,
    ...CONFIG_RULES,
  ]) {
    assert.ok(!ids.has(id), `${id} is there twice`);
    ids.add(id);
    assert.match(id, /^[a-z][a-z0-9-]{2,40}$/);
    assert.ok(group && languages && ["low", "medium", "high", "critical"].includes(severity), id);
    assert.ok(shape.global && readWeakness(`CWE-${cwe}`).weakness, id);
    assert.ok(why.length > 15 && fix.length > 5 && !/[.!—]$|—/.test(why + fix), id);
    assert.ok(
      Object.values(more).every((value) => value !== undefined),
      id,
    );
  }
  assert.ok(
    RULES.length >= 170 && CONFIG_RULES.length >= 80 && new Set(SECRETS.map(([kind]) => kind)).size >= 90,
  );
});

test("each rule finds the weak line and leaves the safe one alone, in every language", async () => {
  const covered = new Set();
  for (const [name, code] of Object.entries(WEAK)) {
    const source = new Source(name, code);
    const found = new Set(
      (await lookInto(source, rulesOf(source.language), still))
        .filter((hit) => !hit.silenced)
        .map((hit) => `${hit.line} ${hit.rule[0]}`),
    );
    assert.deepEqual([...found].sort(), [...marked(code, WEAK_MARKS[name])].sort(), name);
    for (const one of found) covered.add(one.split(" ")[1]);
  }
  assert.deepEqual(
    RULES.map(([id]) => id).filter((id) => !covered.has(id)),
    [],
    "rules without an example",
  );
});

test("each rule for settings finds the weak line and leaves the safe one alone", async () => {
  const covered = new Set();
  for (const [name, code] of Object.entries(SETTINGS)) {
    const own = KINDS.filter(([, , is]) => is(name, code));
    const found = new Set();
    for (const rule of CONFIG_RULES) {
      const kind = own.find(([one]) => rule[2].split(" ").includes(one));
      if (kind)
        for (const hit of await lookIntoSettings(new Source(name, code, kind[1]), rule, still))
          found.add(`${hit.line} ${rule[0]}`);
    }
    assert.deepEqual([...found].sort(), [...marked(code, SETTINGS_MARKS[name])].sort(), name);
    for (const one of found) covered.add(one.split(" ")[1]);
  }
  assert.deepEqual(
    CONFIG_RULES.map(([id]) => id).filter((id) => !covered.has(id)),
    [],
    "rules without an example",
  );
});

test("no text made for it can slow a pattern down", () => {
  const shapes = [
    ...[...RULES, ...CONFIG_RULES].flatMap(([id, , , , , shape, , , more = {}]) => [
      [id, shape],
      ...Object.values(more)
        .filter((value) => value instanceof RegExp)
        .map((value) => [id, value]),
    ]),
    ...SECRETS.map(([kind, , , shape]) => [kind, shape]),
  ];
  const slow = [];
  for (const [id, shape] of shapes) {
    const words = [...new Set(shape.source.match(/[A-Za-z_]{3,}/g))].slice(0, 6);
    for (const unit of [
      " ",
      "\n",
      "a",
      "(",
      '"',
      ...words.flatMap((word) => [word, `${word} `, `${word}(`, `${word}="`, `${word}(${"a".repeat(90)}`]),
    ]) {
      const made = unit.repeat(Math.ceil(20_000 / unit.length));
      let best = Infinity; // of several tries, in CPU time, because wall time would include other programs
      for (let i = 0; i < 5 && best > 25; i++) {
        const before = process.cpuUsage();
        made.search(shape);
        best = Math.min(best, process.cpuUsage(before).user / 1000);
      }
      if (best > 25) slow.push(`${id}: ${JSON.stringify(unit)} took ${Math.round(best)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

// ---------------------------------------------------------- scan_code

test("a scan puts what visitors can reach first, and says that these are leads", async (t) => {
  const { use } = await bench(t, {
    "src/app.js":
      'import { exec } from "node:child_process";\nimport pg from "pg";\napp.get("/", (req, res) => {\n  const { dir } = req.query;\n  exec("ls " + dir);\n  exec("ls " + folder);\n  exec("rm " + dir); // nosec, checked by hand\n});\nconst h = createHash("md5");\n',
    "test/app.test.js": 'import { exec } from "node:child_process";\nexec("ls " + dir);\n',
    "dist/app.min.js": `var a=1;${"eval(x);".repeat(2000)}`,
  });
  const answer = await use("scan_code");
  assert.match(
    answer,
    /^Looked at 2 files \(JavaScript 2\) with \d+ rules: 4 places fit\. These are leads, not findings/,
  );
  assert.match(
    answer,
    /\[high\] js-exec \(CWE-78\): .*\n {2}src\/app\.js:5 {2}exec\("ls " \+ dir\); {2}<- user input in dir from line 4\n {2}\(medium\) src\/app\.js:6 .*\n {2}\(info\) test\/app\.test\.js:2 .*\[test\]/,
  );
  assert.match(answer, /1 place marked as reviewed/);
  assert.match(answer, /1 minified file skipped/);
  assert.match(await use("scan_code", { severity: "high" }), /1 place fits/);
  assert.match(await use("scan_code", { only: ["crypto"] }), /1 place fits.*\n\n\[low\] weak-hash/);
  assert.match(await use("scan_code", { only: ["python"] }), /no source code here/);
  assert.match(await use("scan_code", { only: ["ldap"] }), /nothing fits.*does not mean the code is safe/s);
  await assert.rejects(use("scan_code", { only: ["nonsense"] }), /neither a language nor a group/);
  await assert.rejects(use("scan_code", { path: "../.." }), /outside the project folder/);
});

test("a long list is cut, with the rest as numbers", async (t) => {
  const { use } = await bench(
    t,
    Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        `src/f${i}.py`,
        "import hashlib, pickle\nhashlib.md5(x)\npickle.loads(x)\neval(x)\nos.system(x)\nrequests.get(u, verify=False)\n",
      ]),
    ),
  );
  const answer = await use("scan_code");
  assert.ok(answer.length < 9000, `${answer.length} characters`);
  assert.match(answer, /300 places fit/);
  assert.match(answer, /and 52 more: src\//);
  assert.ok(answer.split("\n").filter((row) => /^ {2}\S+:\d+/.test(row)).length <= 40);
});

test("a key in the code is shown by its beginning only", async (t) => {
  const { use } = await bench(t, {
    "a.js": 'jwt.sign({ id }, "correct-horse-battery");\n',
    ".npmrc": "//r.example.net/:_authToken=abcdef0123456789abcd # mine\n",
  });
  assert.match(await use("scan_code"), /a\.js:1 {2}jwt\.sign\(\{ id \}, "corr… \(21 characters\)"\)/);
  assert.match(await use("check_config"), /_authToken=abcd… \(20 characters\)/);
});

// -------------------------------------------------------------- flows

// A line that user input reaches is marked with the line where the input comes in: "FROM 5".
// If it is a number by then, the mark is "NUMBER".
const FLOWS = {
  "nest.ts": text`@Controller("files")
export class FilesController {
  constructor(private readonly files: FilesService) {}
  @Get(":name")
  read(@Param("name") name: string, @Param("n") n: number): StreamableFile {
    const place = join("/srv", name);
    readFileSync(join("/srv", n)); // NUMBER
    return new StreamableFile(createReadStream(place)); // FROM 5
  }
}
`,
  "express.ts": text`import { exec } from "node:child_process";
export const run = async (req: Request, res: Response): Promise<void> => {
  const { host } = req.body as { host: string };
  const line = \`ping \${host}\`;
  exec(line); // FROM 3
  const count = parseInt(req.query.count, 10);
  exec(\`ping -c \${count} localhost\`); // NUMBER
};
class A {
  run(req: Request): string {
    const host: string = req.query.host;
    exec("ping " + host); // FROM 11
  }
}
switch (kind) {
  case "a": {
    const host = req.query.host;
    exec("ping " + host); // FROM 17
    break;
  }
  default: {
    exec("ping " + host);
  }
}
let sql = "SELECT * FROM users";
if (req.query.name) sql += " WHERE name = '" + req.query.name + "'"; // FROM 26
const options = { cwd: "/srv", sql: \`SELECT * FROM \${table} WHERE id = $1\`, values: [req.query.id] };
`,
  "main.go": text`package main

import "database/sql"

func main() {
	e.GET("/", func(c echo.Context) error {
		name := c.QueryParam("name")
		out, err := exec.Command("sh", "-c", "ls "+name).Output() // FROM 7
		if err != nil {
			return err
		}
		return c.String(200, string(out))
	})
}

func (s *Server) run(w http.ResponseWriter, r *http.Request) (string, error) {
	opts := Options{Dir: r.FormValue("dir")}
	n, err := strconv.Atoi(r.FormValue("n"))
	if x := load(Bar{A: 1}); x != nil {
		q := fmt.Sprintf("SELECT * FROM a WHERE d = '%s'", opts.Dir) // FROM 17
		db.QueryContext(ctx, q) // FROM 17
		db.QueryContext(r.Context(), "SELECT * FROM a WHERE d = $1", opts.Dir)
	}
	db.Query(fmt.Sprintf("SELECT * FROM a WHERE d = %d", n)) // NUMBER
}
`,
  "A.kt": text`@RestController
class A(val db: JdbcTemplate) {
  @GetMapping("/a")
  fun a(@RequestParam name: String, @RequestParam n: Int): List<User> {
    val sql = "SELECT * FROM users WHERE name = '$name'" // FROM 4
    db.query("SELECT * FROM users WHERE id = $n", mapper) // NUMBER
    return db.queryForList(sql, mapper) // FROM 4
  }
}
`,
  "A.cs": text`[ApiController]
[Route("a")]
public class A : ControllerBase {
  public string Name { get; set; }
  [HttpGet("run")]
  public IActionResult Run([FromQuery] string host, [FromQuery] int n) {
    var line = "/c ping " + host;
    Process.Start("cmd.exe", line); // FROM 6
    Process.Start("cmd.exe", "/c ping -n " + n); // NUMBER
    return Ok(new Answer { Text = line });
  }
}
`,
  "a.php": text`<?php
class A {
  public function show(Request $request): Response {
    $name = $request->input('name');
    $sql = "SELECT * FROM users WHERE name = '$name'"; // FROM 4
    $id = (int) $request->input('id');
    DB::select(DB::raw("SELECT * FROM users WHERE id = $id")); // NUMBER
    return DB::select(DB::raw($sql)); // FROM 4
  }
  public function other($name) {
    return DB::select(DB::raw("SELECT * FROM users WHERE name = '$name'"));
  }
}
`,
  "a.rb": text`class A < ApplicationController
  def show
    name = params[:name]
    User.where("name = '#{name}'") # FROM 3
    id = params[:id].to_i
    User.where("id = #{id}") # NUMBER
    system("ls #{name}") # FROM 3
  end

  def other(name)
    system("ls #{name}")
  end
end
`,
  "A.java": text`package a;

@RestController
@RequestMapping("/a")
public class A extends Base implements B, C {
  private static final String PATH = "/srv/";

  @GetMapping("/b")
  public String b(@RequestParam("name") String name, @PathVariable Long id) throws IOException, SQLException {
    String[] parts = {"a", "b"};
    String sql = "SELECT * FROM users WHERE name = '" + name + "'"; // FROM 9
    jdbc.queryForList("SELECT * FROM users WHERE id = " + id); // NUMBER
    jdbc.queryForList(sql); // FROM 9
    jdbc.queryForList("SELECT * FROM users WHERE name = ?", name);
    Runtime.getRuntime().exec(name); // FROM 9
    return name;
  }

  void other(String name) throws IOException {
    Runtime.getRuntime().exec(PATH + name);
  }
}
`,
  "api.py": text`from fastapi import FastAPI
import subprocess, os

@app.get("/run")
async def run(host: str, n: int, db: Session = Depends(get_db)):
    line = f"ping {host}"
    subprocess.run(line, shell=True) # FROM 5
    os.system(f"sleep {n}") # NUMBER

@app.get("/other")
async def other(
    q: str = Query(None),
):
    args = []
    args.append(q)
    subprocess.run(args, shell=True) # FROM 11

def helper(host):
    subprocess.run(host, shell=True)
`,
  // Other ways for input to arrive.
  "more.ts": text`import { exec } from "node:child_process";
export const serve = ({ params, query: { file } }, res, next) => {
  res.sendFile(path.resolve("ftp/", params.file)); // FROM 2
  res.sendFile(path.resolve("ftp/", file)); // FROM 2
};
io.on("connection", (socket) => {
  socket.on("run", async ({ host }) => {
    exec("ping " + host); // FROM 7
  });
  socket.on("ready", (n) => exec("ping " + n)); // FROM 10
});
server.tool("ping", "Ping a host", { host: z.string() }, async ({ host }) => {
  exec("ping " + host); // FROM 12
});
export default async function Page({ searchParams }) {
  const { q } = await searchParams;
  exec("ls " + q); // FROM 16
  exec("ls " + searchParams.dir); // FROM 18
  await fetch(base + "?" + url.searchParams.toString());
}
module.exports = () => (req, res) => {
  let criteria = req.query.q === "undefined" ? "" : req.query.q ?? "";
  criteria = criteria.length <= 200 ? criteria : criteria.substring(0, 200);
  models.sequelize.query(\`SELECT * FROM Products WHERE name LIKE '%\${criteria}%' ORDER BY name\`).then(([products]) => { // FROM 22
    res.json(products);
  });
};
`,
  "more.go": text`package main

func create(c *gin.Context) {
	var input User
	if err := c.ShouldBindJSON(&input); err != nil {
		return
	}
	db.Exec(fmt.Sprintf("INSERT INTO users VALUES ('%s')", input.Name)) // FROM 5
}

func update(w http.ResponseWriter, r *http.Request) {
	var input User
	json.NewDecoder(r.Body).Decode(&input)
	exec.Command("sh", "-c", "useradd "+input.Name).Run() // FROM 13
}

func config() {
	var input User
	json.Unmarshal(file, &input)
	exec.Command("sh", "-c", "useradd "+input.Name).Run()
}
`,
  "more.cs": text`public class A : Controller {
  public async Task<IActionResult> Show(string name, int page) {
    db.Users.FromSqlRaw("SELECT * FROM Users WHERE Name = '" + name + "'"); // FROM 2
    db.Users.FromSqlRaw("SELECT * FROM Users LIMIT " + page); // NUMBER
    return View();
  }
  private string Other(string name) {
    db.Users.FromSqlRaw("SELECT * FROM Users WHERE Name = '" + name + "'");
  }
}
`,
  "more.php": text`<?php
$a = filter_input(INPUT_GET, 'a');
$b = filter_input(INPUT_GET, 'b', FILTER_VALIDATE_INT);
system("ls $a"); // FROM 2
system("ls $b");
$body = $request->getParsedBody();
system("ls " . $body['x']); // FROM 6
`,
  "more.py": text`@mcp.tool()
def run(command: str, timeout: int = 5) -> str:
    return subprocess.run(command, shell=True, timeout=timeout).stdout # FROM 2

class A(View):
    def get(self, request, **kwargs):
        name = self.kwargs["name"]
        os.system("ls " + name) # FROM 7
`,
  "More.java": text`class A implements HttpHandler {
  public void handle(HttpExchange exchange) throws IOException {
    String path = exchange.getRequestURI().getPath();
    Runtime.getRuntime().exec("ls " + path); // FROM 3
  }
  void routes(Javalin app) {
    app.get("/x", ctx -> {
      String dir = ctx.queryParam("dir");
      Runtime.getRuntime().exec("ls " + dir); // FROM 8
    });
  }
}
`,
  // Code of an HTTP client: neither the responses it gets nor the address it requested are
  // user input.
  "client.js": text`const request = new Request(options);
req.on("response", (res) => {
  const location = res.headers.get("Location");
  fetch(new URL(location, request.url));
});
export async function GET(request) {
  const own = new URL("/data.json", request.url);
  await fetch(own);
  const { searchParams } = new URL(request.url);
  await fetch(searchParams.get("target")); // FROM 10
  await fetch(new URL(request.url).pathname); // FROM 11
}
`,
  // A value that is replaced in one branch only is still user input afterwards.
  "branches.py": text`from flask import request
def a():
    name = request.args.get("name")
    if not name:
        name = "default"
        os.system("ls " + name + folder)
    os.system("ls " + name) # FROM 3
    name = "fixed"
    os.system("ls " + name + folder)

def b():
    name = request.args.get("name")
    if len(name) > 3:
        name = shlex.quote(name)
        os.system("ls " + name)
    else:
        os.system("ls " + name) # FROM 12
    os.system("ls " + name) # FROM 12

def c(name):
    os.system("ls " + name)
`,
  "branches.js": text`import { exec } from "node:child_process";
const options = { host: process.argv[2] };
app.get("/", (req, res) => {
  let name = req.query.name;
  if (!name) name = options.host;
  exec("ls " + name); // FROM 4
  if (!name) {
    name = "default";
    exec("ls " + name + folder);
  }
  exec("ls " + options.host + name); // FROM 4
  name = "fixed";
  exec("ls " + name + folder);
});
app.get("/b", (req, res) => {
  exec("ls " + name + folder);
});
`,
  "branches.php": text`<?php
function a() {
  $name = $_GET['name'];
  if (!$name) { $name = 'x'; }
  system("ls $name"); // FROM 3
  $name = 'x';
  system("ls $name");
}
function b($name) {
  system("ls $name");
}
`,
  "branches.rb": text`def a
  name = params[:name]
  name = "x" if name.blank?
  system("ls #{name}") # FROM 2
  name = "z"
  system("ls #{name}")
end
`,
};

test("user input is followed through the usual code of each language, until it is a number", async () => {
  for (const [name, code] of Object.entries(FLOWS)) {
    const source = new Source(name, code);
    const hits = (await lookInto(source, rulesOf(source.language), still)).filter(
      ({ rule }) => rule[0] !== "sql-dynamic",
    );
    const rows = code.split("\n");
    const expected = rows.flatMap((row, i) =>
      /FROM \d/.test(row) ? [`${i + 1} from ${row.match(/FROM (\d+)$/)[1]}`] : [],
    );
    assert.deepEqual(
      [
        ...new Set(hits.filter(({ input }) => input).map(({ line, input }) => `${line} from ${input.line}`)),
      ].sort(),
      expected.sort(),
      name,
    );
    assert.deepEqual(
      hits.filter(({ line }) => /NUMBER/.test(rows[line - 1])).map(({ line, rule }) => `${line} ${rule[0]}`),
      [],
      name,
    );
  }
});

test("user input is followed step by step, and cleaned values are left alone", async (t) => {
  const { use } = await bench(t, {
    "app.py": text`from flask import request
import sqlite3
@app.route("/")
def show():
    name = request.args.get("name")
    clean = int(request.args.get("n"))
    query = "SELECT * FROM users WHERE name = '" + name + "'"
    cursor.execute(query)
    cursor.execute("SELECT * FROM users WHERE id = %d" % clean)

def other(name):
    cursor.execute("SELECT * FROM users WHERE name = '" + name + "'")
`,
    "read.js": text`import fs from "node:fs";
app.get("/a", (req, res) => {
  const { file } = req.query;
  if (!ALLOWED.includes(file)) return res.end();
  const place = "/srv/" + file;
  fs.readFile(place, done);
});
app.get("/b", (req, res) => {
  const file = "fixed";
  fs.readFile("/srv/" + file, done);
  const rows = await find(req.query.id);
  res.send("<b>" + rows + "</b>");
});
`,
    "Main.java": text`class Main { void run(@RequestParam String host, @RequestParam int port) throws Exception {
    String line = "ping " + host;
    Runtime.getRuntime().exec(line);
    new File("/srv/" + port);
} }
`,
    "cli.js": 'import { exec } from "node:child_process";\nexec("ls " + process.argv[2]);\n',
  });
  const answer = await use("find_risky_flows");
  assert.match(answer, /^3 paths from user input to a dangerous call in 3 files/);
  assert.match(
    answer,
    /\[critical\] sql-built \(CWE-89\) app\.py:8\n +5 {2}name = request\.args\.get\("name"\) {2}<- input\n +7 {2}query = .*\n +8 {2}cursor\.execute\(query\) {2}<- danger/,
  );
  assert.match(answer, /Main\.java:3\n +1 .*<- input\n +2 .*\n +3 .*<- danger/);
  assert.match(
    answer,
    /js-path-input \(CWE-22\) read\.js:6\n +3 .*<- input\n +5 .*\n +6 .*<- danger\n {3}Line 4 looks at the value first/,
  );
  assert.match(answer, /1 more path starts at the command line/);
  assert.match(answer, /Only names inside one file are followed/);
  assert.match(await use("find_risky_flows", { path: "cli.js" }), /^No path from user input/);
});

// ------------------------------------------------------------ secrets

// {w36} is 36 letters and digits, {h} hex, {d} digits, {l} small letters and digits, {L}
// capitals and digits, {U} base32.
// Generated at run time, so that no secret scanner reports this file.
const ID = "{h8}-{h4}-4{h3}-a{h3}-{h12}";
const FAKES = {
  "AWS access key id": "key AKIA{U16}",
  "AWS secret key": 'aws_secret_access_key = "{w40}"',
  "AWS session token": 'aws_session_token = "{w300}"',
  "Amazon MWS token": "amzn.mws.{h8}-{h4}-{h4}-{h4}-{h12}",
  "Amazon Bedrock key": "ABSK{w120}",
  "Google API key": "AIza{w35}",
  "Google OAuth secret": "GOCSPX-{w28}",
  "Google access token": "ya29.{w80}",
  "Firebase messaging key": "AAAA{w7}:{w140}",
  "Azure storage key": "DefaultEndpointsProtocol=https;AccountName=a;AccountKey={w86}==;EndpointSuffix=x",
  "Azure shared access key": "Endpoint=sb://a/;SharedAccessKeyName=n;SharedAccessKey={w43}=",
  "Azure client secret": "{w3}8Q~{w32}",
  "Azure signed link": "https://a.blob.core.windows.net/x?sv=2024-01-01&ss=b&sig={w43}%3D",
  "Azure DevOps token": "{w76}AZDO{w4}",
  "Azure service key": "{w76}+ASt{w5}A==",
  "DigitalOcean token": "dop_v1_{h64}",
  "Cloudflare token": 'CLOUDFLARE_API_TOKEN="{w40}"',
  "Cloudflare origin key": "v1.0-{h24}-{h146}",
  "Heroku key": "HRKU-{w60}",
  "Fly.io token": "fo1_{w43}",
  "Netlify token": "nfp_{w38}",
  "Vercel token": "vcp_{w40}",
  "Render key": "rnd_{w32}",
  "Supabase key": "sbp_{h40}",
  "PlanetScale key": "pscale_tkn_{w43}",
  "Neon key": "napi_{l64}",
  "Databricks token": "dapi{h32}",
  "Terraform Cloud token": "{w14}.atlasv1.{w65}",
  "Vault token": "hvs.{w90}",
  "Pulumi token": "pul-{h40}",
  "Doppler token": "dp.pt.{w43}",
  "1Password token": "ops_eyJ{w300}",
  "Infisical token": "st.{h24}.{h32}.{h32}",
  "Alibaba Cloud key id": "LTAI{w20}",
  "Tencent Cloud key id": "AKID{w32}",
  "Yandex Cloud key": "AQVN{w36}",
  "Akamai key": "akab-{l16}-{l16}",
  "Tailscale key": "tskey-auth-{w12}-{w32}",
  "ngrok token": 'NGROK_AUTHTOKEN="2{w26}_{w22}"',
  "Cloudinary address": "cloudinary://{d15}:{w27}@cloud",
  "GitHub token": ["ghp_{w36}", "github_pat_{w22}_{w59}"],
  "GitLab token": "glpat-{w20}",
  "Bitbucket token": "ATBB{w32}",
  "npm token": "npm_{w36}",
  "Package registry login": "//registry.example.net/:_authToken={w40}",
  "PyPI token": "pypi-AgEIcHlwaS5vcmc{w100}",
  "RubyGems key": "rubygems_{h48}",
  "crates.io token": "cio{w32}",
  "NuGet key": "oy2{l43}",
  "Docker Hub token": "dckr_pat_{w27}",
  "Docker login": '{ "auths": { "r.example.net": { "auth": "{w40}" } } }',
  "Artifactory key": "AKCp{w70}",
  "Clojars token": "CLOJARS_{l60}",
  "CircleCI token": "CCIPAT_{w22}_{h40}",
  "Buildkite token": "bkua_{h40}",
  "SonarQube token": "sqp_{h40}",
  "Snyk token": `SNYK_TOKEN="${ID}"`,
  "Codecov token": 'CODECOV_TOKEN="{h32}"',
  "Stripe or Paystack live key": "sk_live_{w40}",
  "Stripe test key": "sk_test_{w40}",
  "Webhook signing secret": "whsec_{w40}",
  "Square token": "sq0csp-{w43}",
  "Braintree token": "access_token$production${l16}${h32}",
  "Shopify token": "shpat_{h32}",
  "Razorpay key": "rzp_live_{w14}",
  "Plaid token": "access-production-{h8}-{h4}-{h4}-{h4}-{h12}",
  "Flutterwave key": "FLWSECK-{h32}-X",
  "Mercado Pago token": "APP_USR-{d16}-{d6}-{h32}-{d9}",
  "GoCardless token": 'gocardless_token = "live_{w40}"',
  "Coinbase key":
    `"organizations/{h8}-{h4}-{h4}-{h4}-{h12}/apiKeys/{h8}-{h4}-{h4}-{h4}-{h12}", "-----BEGIN EC` +
    ' PRIVATE KEY-----\\n{w60}"',
  "Shipping service key": "EZAK{w54}",
  "Slack token": "xoxb-{d12}-{d12}-{w24}",
  "Slack app token": "xapp-1-{L11}-{d13}-{h64}",
  "Slack webhook": "https://hooks.slack.com/services/T{L8}/B{L10}/{w24}",
  "Discord bot token": "MT{w24}.{w6}.{w38}",
  "Discord webhook": "https://discord.com/api/webhooks/{d18}/{w68}",
  "Teams webhook":
    "https://a.webhook.office.com/webhookb2/{h8}-{h4}-{h4}-{h4}-{h12}@{h8}/IncomingWebhook/{h32}/x",
  "Google Chat webhook": "https://chat.googleapis.com/v1/spaces/{w11}/messages?threadKey=a&token={w43}",
  "Telegram bot token": "{d10}:AA{w33}",
  "Twilio token": 'TWILIO_AUTH_TOKEN="{h32}"',
  "SendGrid key": "SG.{w22}.{w43}",
  "Mailgun key": "key-{h32}",
  "Mailchimp key": "{h32}-us12",
  "Brevo key": "xkeysib-{h64}-{w16}",
  "Resend key": "re_{w8}_{w24}",
  "Postmark token": 'POSTMARK_TOKEN="{h8}-{h4}-{h4}-{h4}-{h12}"',
  "Anthropic key": "sk-ant-api03-{w93}AA",
  "OpenAI key": "sk-proj-{w120}",
  "OpenRouter key": "sk-or-v1-{h64}",
  "NanoGPT key": "sk-nano-{h8}-{h4}-{h4}-{h4}-{h12}",
  "Langfuse key": "sk-lf-{h8}-{h4}-{h4}-{h4}-{h12}",
  "API key of a model host (DeepSeek, Qwen or similar)": "sk-{h32}",
  "Groq key": "gsk_{w52}",
  "xAI key": "xai-{w80}",
  "Perplexity key": "pplx-{w48}",
  "Hugging Face token": "hf_{w34}",
  "Replicate token": "r8_{w37}",
  "Fireworks key": "fw_{w24}",
  "Cerebras key": "csk-{l48}",
  "NVIDIA key": "nvapi-{w64}",
  "Pinecone key": "pcsk_{w70}",
  "LangSmith key": "lsv2_pt_{h32}_{h10}",
  "ElevenLabs key": "sk_{h48}",
  "Tavily key": "tvly-dev-{w32}",
  "Firecrawl key": "fc-{h32}",
  "Jina key": "jina_{w60}",
  "Atlassian token": "ATATT3{w180}",
  "Linear key": "lin_api_{w40}",
  "Notion token": "ntn_{w46}",
  "Airtable token": "pat{w14}.{h64}",
  "Asana token": 'ASANA_TOKEN="1/{d16}:{h32}"',
  "Figma token": "figd_{w40}",
  "HubSpot token": "pat-na1-{h8}-{h4}-{h4}-{h4}-{h12}",
  "Postman key": "PMAK-{h24}-{h34}",
  "Grafana token": "glsa_{w32}_{h8}",
  "Sentry token": "sntryu_{h64}",
  "New Relic key": "NRAK-{L27}",
  "Datadog key": 'DD_API_KEY="{h32}"',
  "Dynatrace token": "dt0c01.{L24}.{L64}",
  "LaunchDarkly key": `sdk-${ID}`,
  "Algolia admin key": 'ALGOLIA_ADMIN_KEY="{h32}"',
  "Mapbox secret token": "sk.eyJ{w80}.{w22}",
  "Contentful token": "CFPAT-{w43}",
  "Typeform token": "tfp_{w59}",
  "Dropbox token": "sl.{w140}",
  "Okta token": 'OKTA_TOKEN="00{w40}"',
  "Salesforce session": "00D{w12}!{w96}",
  "Facebook token": "EAA{w150}",
  "Twitter bearer token": "AAAAAAAAAAAAAAAAAAAAA{w80}",
  "Zapier webhook": "https://hooks.zapier.com/hooks/catch/{d7}/{l7}/",
  "Telegram, Intercom or other service key": "waka_{h8}-{h4}-{h4}-{h4}-{h12}",
  "age secret key": "AGE-SECRET-KEY-1{L58}",
  "Private key": "-----BEGIN RSA" + " PRIVATE KEY-----\n{w64}\n{w64}\n",
  "Private key, protected with a password": "-----BEGIN ENCRYPTED" + " PRIVATE KEY-----\n{w64}\n",
  "Login in an address": "postgres://shop:{w16}@db.shop.io:5432/shop",
  "Password of a database connection": [
    "Server=db;Database=shop;User=a;Password={w16};",
    "jdbc:mysql://db/shop?user=a&password={w16}",
  ],
  "JSON Web Token": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.{w43}",
  "Login in a header": 'Authorization: "Basic {w40}"',
  "Token in a header": 'Authorization: "Bearer {w40}"',
  "Password file entry": "admin:$apr1${w8}${w22}",
  "Netrc login": "machine a.example.net login me password {w16}",
  "Ansible login": "ansible_ssh_pass: {w16}",
};
let seed = 42;
/** Pseudorandom numbers with a fixed seed (mulberry32), so that a test cannot fail by chance. */
function next(n) {
  let t = (seed = (seed + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % n;
}
const LETTERS = {
  w: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  h: "0123456789abcdef",
  d: "0123456789",
  l: "abcdefghijklmnopqrstuvwxyz0123456789",
  L: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  U: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
};
const invent = (shape) =>
  shape.replace(/\{([whdlLU])(\d+)\}/g, (_, set, length) =>
    Array.from({ length: +length }, () => LETTERS[set][next(LETTERS[set].length)]).join(""),
  );

test("a secret of every kind is recognized", () => {
  for (const [kind, shapes] of Object.entries(FAKES)) {
    for (const shape of [shapes].flat()) {
      const line = invent(shape);
      const { found } = secretsIn(`a = 1\n${line}\n`, { language: "ini", name: "a.env" });
      assert.ok(
        found.some((secret) => secret.kind === kind),
        `${kind}: ${line}`,
      );
    }
  }
  assert.deepEqual(
    [...new Set(SECRETS.map(([kind]) => kind))].filter((kind) => !FAKES[kind]),
    [],
    "kinds without an example",
  );
});

test("placeholders, words and other people's names are no secrets", () => {
  const lines = [
    'const token = "your-token-here";',
    'password: "changeme123"',
    "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
    "apiKey: process.env.API_KEY",
    'const token = getToken("session-refresh");',
    `key = "ghp_${"x".repeat(36)}"`,
    "postgres://user:password@localhost/db",
    'const secretName = "billing-service-token";',
    "max_tokens: 128000000000",
    'tokenizer = "cl100k_base_v2_2024"',
    'password_field = "#login-password-2"',
    '<input type="password" name="new-password-1">',
    "integrity sha512-aI60ScUkZgVEX5GHZfpiAAfTb9e7L6NUxfSU7Ucn",
    'token: "${{ secrets.GITHUB_TOKEN }}"',
    "https://user:${PASSWORD}@host.example.net/x",
  ];
  for (const line of lines)
    assert.deepEqual(
      secretsIn(line, { language: "yaml", name: "a.yml" }).found.map(({ kind }) => kind),
      [],
      line,
    );
  const real = `db_password = "${invent("{w10}")}7!x"`;
  assert.deepEqual(
    secretsIn(real, { language: "py", name: "a.py" }).found.map(({ kind }) => kind),
    ["Value of db_password"],
  );
});

test("secrets are reported without their value, with what git does to the file, and from the history", async (t) => {
  const [live, old, local] = [invent("ghp_{w36}"), invent("sk_live_{w40}"), invent("npm_{w36}")];
  const { use, cwd } = await bench(t, {
    "src/a.js": `const key = "${live}";\n`,
    "src/old.js": `pay("${old}");\n`,
    ".gitignore": ".env\n",
  });
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=a",
        "-c",
        "user.email=a@localhost",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "init.defaultBranch=main",
        ...args,
      ],
      { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
    );
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "one");
  fs.writeFileSync(path.join(cwd, "src/old.js"), "pay(process.env.KEY);\n");
  git("commit", "-qam", "two");
  fs.writeFileSync(path.join(cwd, ".env"), `NPM_TOKEN=${local}\n`);
  const now = await use("scan_secrets");
  assert.match(now, /^2 possible secrets in 2 files/);
  assert.match(now, /src\/a\.js:1 {2}GitHub token, ghp_… \(40 characters\), in git/);
  assert.match(now, /\.env:1 {2}npm token, npm_… \(40 characters\), ignored by git/);
  const before = await use("scan_secrets", { history: true });
  assert.match(before, /1 more secret only in the git history/);
  assert.match(
    before,
    /src\/old\.js {2}Stripe or Paystack live key, sk_l… \(48 characters\), commit [0-9a-f]{7,} \d{4}-\d\d-\d\d/,
  );
  for (const secret of [live, old, local]) assert.ok(!before.includes(secret.slice(0, 12)));
});

test("odd file names never reach the shell", async (t) => {
  const secret = invent("ghp_{w36}");
  const { use, cwd } = await bench(t, {
    "a'; touch pwned; '.js": `x = "${secret}"\n`,
    "$(touch pwned2).js": `x = "${secret}"\n`,
    "-x.js": `x = "${secret}"\n`,
  });
  assert.match(await use("scan_secrets"), /1 possible secret/);
  assert.deepEqual(
    fs.readdirSync(cwd).filter((name) => /^pwned/.test(name)),
    [],
  );
});

// ----------------------------------------------------------- packages

/**
 * Lockfile -> its files, and the expected packages: "name version", then direct or through
 * what, and whether only development needs it.
 */
const LOCKS = {
  "npm 3": [
    {
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { a: "^1" }, devDependencies: { "@t/d": "^1" } },
          "node_modules/a": { version: "1.0.0", dependencies: { b: "^2" } },
          "node_modules/a/node_modules/b": { version: "2.0.0" },
          "node_modules/b": { version: "3.0.0", dev: true },
          "node_modules/@t/d": { version: "1.1.0", dev: true, dependencies: { b: "^3" } },
          "node_modules/w": { link: true, resolved: "packages/w" },
        },
      }),
    },
    "a 1.0.0 direct|b 2.0.0 a|b 3.0.0 @t/d dev|@t/d 1.1.0 direct dev",
  ],
  "npm 1": [
    {
      "package-lock.json": JSON.stringify({
        lockfileVersion: 1,
        dependencies: {
          a: { version: "1.0.0", requires: { b: "^2" }, dependencies: { b: { version: "2.0.0" } } },
          d: { version: "4.0.0", dev: true },
        },
      }),
      "package.json": '{"dependencies":{"a":"^1"},"devDependencies":{"d":"^4"}}',
    },
    "a 1.0.0 direct|b 2.0.0 a|d 4.0.0 direct dev",
  ],
  "yarn 1": [
    {
      "yarn.lock":
        '# yarn lockfile v1\n\n"@s/a@^1.0.0", "@s/a@^1.1.0":\n  version "1.2.0"\n  resolved "https://x"\n  dependencies:\n    b "^2.0.0"\n\nb@^2.0.0:\n  version "2.1.0"\n\n"c@npm:real@^3.0.0":\n  version "3.0.0"\n',
      "package.json": '{"dependencies":{"@s/a":"^1.0.0"},"devDependencies":{"c":"npm:real@^3.0.0"}}',
    },
    "@s/a 1.2.0 direct|b 2.1.0 @s/a|real 3.0.0 direct dev",
  ],
  "yarn berry": [
    {
      "yarn.lock":
        '__metadata:\n  version: 6\n\n"a@npm:^1.0.0":\n  version: 1.0.1\n  resolution: "a@npm:1.0.1"\n  dependencies:\n    b: ^2.0.0\n  languageName: node\n\n"b@npm:^2.0.0":\n  version: 2.0.0\n  resolution: "b@npm:2.0.0"\n\n"root@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "root@workspace:."\n  dependencies:\n    a: ^1.0.0\n',
    },
    "a 1.0.1 direct|b 2.0.0 a",
  ],
  "pnpm 9": [
    {
      "pnpm-lock.yaml":
        "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      a:\n        specifier: ^1\n        version: 1.0.0(p@5.0.0)\n    devDependencies:\n      '@t/d':\n        specifier: ^1\n        version: 1.1.0\npackages:\n  a@1.0.0:\n    resolution: {integrity: sha512-x}\n  '@t/d@1.1.0':\n    resolution: {integrity: sha512-y}\n  p@5.0.0:\n    resolution: {integrity: sha512-z}\nsnapshots:\n  a@1.0.0(p@5.0.0):\n    dependencies:\n      p: 5.0.0\n  '@t/d@1.1.0': {}\n  p@5.0.0: {}\n",
    },
    "a 1.0.0 direct|@t/d 1.1.0 direct dev|p 5.0.0 a",
  ],
  "pnpm 6": [
    {
      "pnpm-lock.yaml":
        "lockfileVersion: '6.0'\ndependencies:\n  a:\n    specifier: ^1\n    version: 1.0.0\npackages:\n  /a@1.0.0:\n    resolution: {integrity: x}\n    dependencies:\n      '@s/b': 2.0.0\n    dev: false\n  /@s/b@2.0.0:\n    resolution: {integrity: y}\n    dev: false\n",
    },
    "a 1.0.0 direct|@s/b 2.0.0 a",
  ],
  "pnpm 5": [
    {
      "pnpm-lock.yaml":
        "lockfileVersion: 5.4\nspecifiers:\n  a: ^1\ndependencies:\n  a: 1.0.0\npackages:\n  /a/1.0.0:\n    resolution: {integrity: x}\n    dependencies:\n      '@s/b': 2.0.0_a@1.0.0\n    dev: false\n  /@s/b/2.0.0_a@1.0.0:\n    resolution: {integrity: y}\n    dev: false\n",
    },
    "a 1.0.0 direct|@s/b 2.0.0 a",
  ],
  bun: [
    {
      "bun.lock":
        '{\n  "lockfileVersion": 1,\n  "workspaces": { "": { "name": "x", "dependencies": { "a": "^1", }, "devDependencies": { "d": "^4" }, }, },\n  "packages": {\n    "a": ["a@1.0.0", "", { "dependencies": { "b": "^2" } }, "sha512-x"], // note\n    "a/b": ["b@2.0.0", "", {}, "sha512-y"],\n    "d": ["d@4.0.0", "", {}, "sha512-z"],\n  }\n}\n',
    },
    "a 1.0.0 direct|b 2.0.0 a|d 4.0.0 direct dev",
  ],
  pip: [
    {
      "requirements.txt":
        'flask==2.0.1 \\\n    --hash=sha256:abc\nWerkzeug==2.0.0\n    # via flask\nrequests>=2.0\n-r other.txt\nDjango[argon2]==3.2 ; python_version > "3"\n',
    },
    "flask 2.0.1 direct|werkzeug 2.0.0 flask|django 3.2 direct",
  ],
  Pipenv: [
    {
      "Pipfile.lock":
        '{"default":{"flask":{"version":"==2.0.1"},"click":{"version":"==8.0.0"}},"develop":{"pytest":{"version":"==7.0.0"}}}',
      Pipfile: '[packages]\nflask = "*"\n[dev-packages]\npytest = "*"\n',
    },
    "flask 2.0.1 direct|click 8.0.0 -|pytest 7.0.0 direct dev",
  ],
  Poetry: [
    {
      "poetry.lock":
        '[[package]]\nname = "flask"\nversion = "2.0.1"\ngroups = ["main"]\n\n[package.dependencies]\nWerkzeug = ">=2.0"\n\n[[package]]\nname = "Werkzeug"\nversion = "2.0.0"\ngroups = ["main"]\n\n[[package]]\nname = "pytest"\nversion = "7.0.0"\ngroups = ["dev"]\n',
      "pyproject.toml":
        '[tool.poetry.dependencies]\npython = "^3.10"\nflask = "^2.0"\n[tool.poetry.group.dev.dependencies]\npytest = "^7"\n',
    },
    "flask 2.0.1 direct|werkzeug 2.0.0 flask|pytest 7.0.0 direct dev",
  ],
  uv: [
    {
      "uv.lock":
        'version = 1\n[[package]]\nname = "app"\nversion = "0.1.0"\nsource = { virtual = "." }\ndependencies = [\n    { name = "flask" },\n]\n[package.dev-dependencies]\ndev = [{ name = "pytest" }]\n\n[[package]]\nname = "flask"\nversion = "2.0.1"\nsource = { registry = "https://pypi.org/simple" }\ndependencies = [{ name = "click", marker = "x" }]\n[[package]]\nname = "click"\nversion = "8.0.0"\nsource = { registry = "https://pypi.org/simple" }\n[[package]]\nname = "pytest"\nversion = "7.0.0"\nsource = { registry = "https://pypi.org/simple" }\n',
    },
    "flask 2.0.1 direct|click 8.0.0 flask|pytest 7.0.0 direct dev",
  ],
  PDM: [
    {
      "pdm.lock":
        '[[package]]\nname = "flask"\nversion = "2.0.1"\ngroups = ["default"]\ndependencies = ["click>=8.0"]\n[[package]]\nname = "click"\nversion = "8.0.0"\ngroups = ["default"]\n',
      "pyproject.toml": '[project]\ndependencies = ["flask>=2"]\n',
    },
    "flask 2.0.1 direct|click 8.0.0 flask",
  ],
  Cargo: [
    {
      "Cargo.lock":
        'version = 4\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "serde",\n "insta",\n]\n[[package]]\nname = "serde"\nversion = "1.0.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\ndependencies = ["rand 0.8.0"]\n[[package]]\nname = "rand"\nversion = "0.8.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n[[package]]\nname = "rand"\nversion = "0.9.0"\nsource = "git+https://github.com/x/rand"\n[[package]]\nname = "insta"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
      "Cargo.toml": '[dependencies]\nserde = "1"\n[dev-dependencies]\ninsta = "1"\n',
    },
    "serde 1.0.1 direct|rand 0.8.0 serde|rand 0.9.0 - foreign|insta 1.0.0 direct dev",
  ],
  Go: [
    {
      "go.mod":
        "module a\n\ngo 1.21.3\n\nrequire (\n\tgolang.org/x/crypto v0.1.0\n\tgolang.org/x/sys v0.2.0 // indirect\n)\nrequire github.com/x/y v2.0.0+incompatible\nreplace github.com/x/y => github.com/z/y v2.1.0\n",
    },
    "stdlib 1.21.3 -|golang.org/x/crypto 0.1.0 direct|golang.org/x/sys 0.2.0 -|github.com/z/y 2.1.0 direct",
  ],
  Bundler: [
    {
      "Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.0.4)\n      rack (>= 2.2)\n    rack (2.2.3)\n    rspec (3.0.0)\n    nokogiri (1.13.9-x86_64-linux)\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  rails (~> 7.0)\n  rspec\n",
      Gemfile: 'gem "rails"\ngroup :test do\n  gem "rspec"\nend\n',
    },
    "rails 7.0.4 direct|rack 2.2.3 rails|rspec 3.0.0 direct dev|nokogiri 1.13.9 -",
  ],
  Composer: [
    {
      "composer.lock":
        '{"packages":[{"name":"symfony/http-kernel","version":"v4.4.0","require":{"php":">=7","psr/log":"~1.0"}},{"name":"psr/log","version":"1.1.0"}],"packages-dev":[{"name":"phpunit/phpunit","version":"9.0.0"}]}',
      "composer.json": '{"require":{"symfony/http-kernel":"^4"},"require-dev":{"phpunit/phpunit":"^9"}}',
    },
    "symfony/http-kernel 4.4.0 direct|psr/log 1.1.0 symfony/http-kernel|phpunit/phpunit 9.0.0 direct dev",
  ],
  Maven: [
    {
      "pom.xml":
        "<project><properties><log.version>2.14.1</log.version></properties><!-- <dependency><groupId>no</groupId></dependency> --><dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>${log.version}</version></dependency><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.12</version><scope>test</scope></dependency><dependency><groupId>a</groupId><artifactId>unknown</artifactId></dependency></dependencies></project>",
    },
    "org.apache.logging.log4j:log4j-core 2.14.1 direct|junit:junit 4.12 direct dev",
  ],
  Gradle: [
    {
      "gradle.lockfile":
        "# comment\ncom.google.guava:guava:30.0-jre=compileClasspath,runtimeClasspath\njunit:junit:4.12=testCompileClasspath,testRuntimeClasspath\nempty=\n",
    },
    "com.google.guava:guava 30.0-jre -|junit:junit 4.12 - dev",
  ],
  "Gradle build file": [
    {
      "build.gradle.kts":
        'dependencies {\n  implementation("com.squareup.okhttp3:okhttp:4.9.0")\n  testImplementation("junit:junit:4.12")\n}\n',
      "gradle/libs.versions.toml":
        '[versions]\nktor = "2.0.0"\n[libraries]\nktor-core = { module = "io.ktor:ktor-core", version.ref = "ktor" }\n',
    },
    "com.squareup.okhttp3:okhttp 4.9.0 direct|junit:junit 4.12 direct dev|io.ktor:ktor-core 2.0.0 direct",
  ],
  NuGet: [
    {
      "packages.lock.json":
        '{"version":1,"dependencies":{"net8.0":{"Newtonsoft.Json":{"type":"Direct","resolved":"12.0.1","dependencies":{"B":"1.0"}},"B":{"type":"Transitive","resolved":"1.0.0"}}}}',
    },
    "Newtonsoft.Json 12.0.1 direct|B 1.0.0 Newtonsoft.Json",
  ],
  "NuGet project": [
    {
      "app.csproj":
        '<Project><PropertyGroup><V>12.0.1</V></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="$(V)" /><PackageReference Include="C"><Version>2.0.0</Version></PackageReference><PackageReference Include="D" Version="1.*" /></ItemGroup></Project>',
    },
    "Newtonsoft.Json 12.0.1 direct|C 2.0.0 direct",
  ],
  Mix: [
    {
      "mix.lock":
        '%{\n  "phoenix": {:hex, :phoenix, "1.6.13", "abc", [:mix], [{:plug, "~> 1.10", [hex: :plug]}], "hexpm", "def"},\n  "plug": {:hex, :plug, "1.13.0", "abc", [:mix], [], "hexpm", "def"},\n}\n',
      "mix.exs": 'defp deps do\n [{:phoenix, "~> 1.6"}]\nend\n',
    },
    "phoenix 1.6.13 direct|plug 1.13.0 phoenix",
  ],
  Pub: [
    {
      "pubspec.lock":
        'packages:\n  http:\n    dependency: "direct main"\n    description:\n      name: http\n      url: "https://pub.dev"\n    source: hosted\n    version: "0.13.0"\n  lints:\n    dependency: "direct dev"\n    source: hosted\n    version: "2.0.0"\n',
    },
    "http 0.13.0 direct|lints 2.0.0 direct dev",
  ],
  SwiftPM: [
    {
      "Package.resolved":
        '{"pins":[{"identity":"vapor","location":"https://github.com/vapor/vapor.git","state":{"version":"4.40.0"}},{"identity":"x","location":"git@github.com:x/y.git","state":{"branch":"main"}}],"version":2}',
    },
    "github.com/vapor/vapor 4.40.0 -",
  ],
};

test("the packages of every lockfile are read, with who brought them in", async (t) => {
  for (const [name, [files, expected]] of Object.entries(LOCKS)) {
    const { cwd } = await bench(t, files);
    const { packages, failed } = await readPackages(new Folder(cwd));
    assert.deepEqual(failed, [], name);
    const rows = packages.map(
      ({ name: own, version, direct, via, dev, foreign }) =>
        `${own} ${version} ${direct ? "direct" : via.join(">") || "-"}${dev ? " dev" : ""}${foreign ? " foreign" : ""}`,
    );
    assert.deepEqual(rows.sort(), expected.split("|").sort(), name);
  }
});

test("what cannot be read is said, and a workspace is not mistaken for a missing lockfile", async (t) => {
  const { use, cwd } = await bench(t, {
    "package-lock.json": '{"packages": {"node_',
    "b/package.json": '{"dependencies":{"a":"1"}}',
    "c/yarn.lock": "",
    "c/part/package.json": "{}",
    "requirements.txt": "flask>=2\n",
  });
  const read = await readPackages(new Folder(cwd));
  assert.match(read.failed[0], /^package-lock\.json: /);
  assert.deepEqual([read.without, read.loose], [[], ["flask>=2 (requirements.txt)"]]);
  assert.match(
    await use("make_sbom"),
    /no lockfiles or package lists here.*Could not read: package-lock\.json.*flask>=2/s,
  );
});

test("the small readers understand their formats and survive nonsense", async () => {
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        await readToml(
          "a.b = \"x\\ty\" # c\n[t.\"q.r\"]\nn = 1_000\nl = [ 1,\n  \"two\", # c\n  { k = true } ]\n[[z]]\nm = '''\nraw\\n'''\n[[z]]\nd = 2020-01-01T00:00:00Z\n",
        ),
      ),
    ),
    {
      a: { b: "x\ty" },
      t: { "q.r": { n: 1000, l: [1, "two", { k: true }] } },
      z: [{ m: "\nraw\\n" }, { d: "2020-01-01T00:00:00Z" }],
    },
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        await readYaml(
          "a: 1.0 # c\n'b c':\n- x: y\n  z: [1, 'two, three', {k: v}]\n- plain\nt: |\n  line one\n  line two\nn: null\nu: http://x:1/#y\n",
        ),
      ),
    ),
    {
      a: "1.0",
      "b c": [{ x: "y", z: ["1", "two, three", { k: "v" }] }, "plain"],
      t: "line one\nline two",
      n: null,
      u: "http://x:1/#y",
    },
  );
  assert.deepEqual(readJsonc('{ "a": "// no", /* c */ "b": [1, 2, ], // end\n}'), { a: "// no", b: [1, 2] });
  for (const nonsense of [
    "[".repeat(50_000),
    "a = [".repeat(9000),
    "- ".repeat(20_000),
    '"""',
    "a:\n".repeat(9000),
    "{".repeat(9000),
    "__proto__:\n  polluted: 1\n",
    '[__proto__]\npolluted = "1"\n',
  ]) {
    await readToml(nonsense);
    await readYaml(nonsense);
  }
  assert.equal({}.polluted, undefined);
  assert.deepEqual(
    ["1.10.0", "1.9.0", "1.10.0-beta.2", "v1.2", "1.10.0-beta.10", "2.0.0+x"].sort(compareVersions),
    ["v1.2", "1.9.0", "1.10.0-beta.2", "1.10.0-beta.10", "1.10.0", "2.0.0+x"],
  );
});

/** A fake OSV service with fixed responses, so that the test needs no internet. */
const osv =
  (vulns) =>
  async (url, { json } = {}) => {
    const modified = "2024-01-02T03:04:05Z";
    if (json)
      return {
        results: json.queries.map(({ package: own, version }) => ({
          vulns: vulns
            .filter((entry) => entry.on === `${own.name}@${version}`)
            .map(({ id }) => ({ id, modified })),
        })),
      };
    return { ...vulns.find(({ id }) => url.endsWith(`/${id}`)), modified };
  };

test("known weaknesses are grouped by package, with severity and repaired version", async (t) => {
  const range = (name, fixed) => [
    {
      package: { name, ecosystem: "npm" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, ...(fixed ? [{ fixed }] : [])] }],
    },
  ];
  const { app, cwd } = await bench(t, { "package-lock.json": LOCKS["npm 3"][0]["package-lock.json"] });
  const ctx = {
    app,
    folder: new Folder(cwd),
    lookUp: osv([
      {
        id: "GHSA-1",
        on: "b@2.0.0",
        aliases: ["CVE-2020-1"],
        summary: "Bad thing",
        database_specific: { severity: "HIGH" },
        affected: range("b", "2.0.5"),
      },
      {
        id: "PYSEC-1",
        on: "b@2.0.0",
        aliases: ["CVE-2020-1"],
        details: "The same bad thing",
        affected: range("b", "2.0.5"),
      },
      {
        id: "GHSA-2",
        on: "b@2.0.0",
        summary: "Another",
        severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
        affected: range("b", "2.1.0"),
      },
      { id: "GHSA-3", on: "a@1.0.0", summary: "Withdrawn", withdrawn: "2021", affected: range("a", "2") },
      {
        id: "GHSA-4",
        on: "@t/d@1.1.0",
        summary: "Only for development",
        database_specific: { severity: "LOW" },
        affected: range("@t/d"),
      },
    ]),
  };
  const tool = codesec.tools.find(({ id }) => id === "check_dependencies");
  const answer = await tool.run({}, ctx);
  assert.match(
    answer,
    /^Checked 2 packages from 1 file \(package-lock\.json\) with OSV\. 1 package has known weaknesses \(worst of each: 1 critical\)/,
  );
  assert.match(
    answer,
    /\[critical\] b 2\.0\.0 \(npm, through a\): 2\.1\.0 repairs all\. package-lock\.json\n {2}critical GHSA-2: Another \(repaired in 2\.1\.0\)\n {2}high CVE-2020-1: Bad thing \(repaired in 2\.0\.5\)/,
  );
  assert.match(answer, /2 packages that only development needs were left out/);
  assert.ok(!answer.includes("Withdrawn"));
  assert.match(
    await tool.run(
      { include_dev: true },
      {
        ...ctx,
        lookUp: async (url, options) => (
          assert.ok(options?.json || url.endsWith("GHSA-4"), "the others are remembered"),
          ctx.lookUp(url, options)
        ),
      },
    ),
    /\[low\] @t\/d 1\.1\.0 \(npm, direct, only for development\): no repaired version yet/,
  );
});

test("OSV knows old packages of every ecosystem", { skip: !process.env.ONLINE }, async (t) => {
  const { use } = await bench(t, {
    "requirements.txt": "django==3.2.0\n",
    "sub/package-lock.json":
      '{"lockfileVersion":3,"packages":{"":{"dependencies":{"lodash":"4"}},"node_modules/lodash":{"version":"4.17.15"}}}',
    "go.mod": "module a\n\ngo 1.20\n\nrequire golang.org/x/crypto v0.1.0\n",
    "Package.resolved": LOCKS.SwiftPM[0]["Package.resolved"],
    "mix.lock": LOCKS.Mix[0]["mix.lock"],
    "pubspec.lock": LOCKS.Pub[0]["pubspec.lock"],
    "composer.lock": LOCKS.Composer[0]["composer.lock"],
    "pom.xml": LOCKS.Maven[0]["pom.xml"],
    "packages.lock.json": LOCKS.NuGet[0]["packages.lock.json"],
    "Gemfile.lock": LOCKS.Bundler[0]["Gemfile.lock"],
  });
  const answer = await use("check_dependencies");
  for (const name of [
    "lodash 4.17.15",
    "django 3.2.0",
    "golang.org/x/crypto 0.1.0",
    "org.apache.logging.log4j:log4j-core 2.14.1",
    "rack 2.2.3",
    "phoenix 1.6.13",
    "github.com/vapor/vapor 4.40.0",
    "symfony/http-kernel 4.4.0",
    "Newtonsoft.Json 12.0.1",
    "http 0.13.0",
  ])
    assert.ok(answer.includes(name), `${name} is missing in\n${answer}`);
  assert.match(answer, /CVE-20\d\d-\d+/);
});

test("a bill of materials is valid CycloneDX, and a large one says how to get it", async (t) => {
  const { use } = await bench(t, { "package-lock.json": LOCKS["npm 3"][0]["package-lock.json"] });
  const bom = JSON.parse(await use("make_sbom"));
  assert.deepEqual([bom.bomFormat, bom.specVersion, bom.components.length], ["CycloneDX", "1.6", 4]);
  assert.match(bom.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.deepEqual(bom.components[0], {
    type: "library",
    "bom-ref": "pkg:npm/%40t/d@1.1.0",
    name: "@t/d",
    version: "1.1.0",
    purl: "pkg:npm/%40t/d@1.1.0",
    scope: "excluded",
  });
  assert.deepEqual(bom.dependencies.find(({ ref }) => ref === "pkg:npm/a@1.0.0").dependsOn, [
    "pkg:npm/b@2.0.0",
  ]);
  assert.match(
    await use("make_sbom", { format: "list" }),
    /^4 packages \(npm 4\).*\nnpm @t\/d 1\.1\.0 direct dev\n/,
  );
  const many = await bench(t, {
    "requirements.txt": Array.from({ length: 900 }, (_, i) => `package-${i}==1.0.${i}`).join("\n"),
  });
  assert.match(
    await many.use("make_sbom"),
    /^900 packages \(PyPI 900\)\. As CycloneDX that is \d+ kB, too much/,
  );
});

// ------------------------------------------------------------- limits

test("files made to be slow, broken or endless do no harm", async (t) => {
  const { use } = await bench(t, {
    "a.js": `const { id } = req.query;\n${'db.query("SELECT * FROM a WHERE " + id + '.repeat(8000)}`,
    "b.js": `req.query.x;${"{(".repeat(60_000)}`,
    "c.py": `request.args\n${"x = x + ".repeat(40_000)}\n${"def f(".repeat(9000)}`,
    "d.php": `<?php $a = $_GET['a']; ${"function f($a) { ".repeat(9000)}`,
    "e.rb": `params[:a]\n${"foo do |x|\n".repeat(9000)}`,
    "f.java": `request.getParameter("a"); ${"if (a) { ".repeat(9000)}`,
    "g.go": `r.FormValue("a")\n${"`".repeat(9001)}`,
    "h.html": "<script".repeat(30_000),
    "i.c": "free(a);".repeat(20_000),
    "j.sol": ".call{value:".repeat(20_000),
    Dockerfile: "FROM ".repeat(30_000),
    "nginx.conf": "location /a{".repeat(20_000),
    "k.yaml": `apiVersion: a\nkind: b\n${Array.from({ length: 3000 }, (_, i) => `${" ".repeat(i % 900)}containers:`).join("\n")}`,
    "l.env": `${"TOKEN=".repeat(30_000)}\n${"eyJ".repeat(60_000)}\n${"a:b@".repeat(30_000)}`,
    "m.js": Buffer.from([0x72, 0x65, 0x71, 0, 0xff, 0xfe]),
    "n.js": `import "node:child_process";\nconst x = req.query.a;\n${"a = 1; exec(b + a);\n".repeat(30_000)}`,
    "o.java": `request.getParameter("a");\n${"@A(b = {1}) void a(String b) throws X { String c = b; }\n".repeat(9000)}class Z { void z() { Runtime.getRuntime().exec(c); } }`,
    "package-lock.json": `{"packages":{"":{}${',"node_modules/a":{"version":"1"}'.repeat(9000)}`,
    "pnpm-lock.yaml": "packages:\n  /a@1.0.0(".repeat(9000),
    "Cargo.lock": '[[package]]\nname = "a"\n'.repeat(9000),
    "pom.xml": "<dependency>".repeat(20_000),
  });
  const before = process.cpuUsage(); // CPU time, because wall time would include other programs
  for (const id of ["scan_code", "find_risky_flows", "check_config", "scan_secrets", "make_sbom"])
    assert.ok((await use(id)).length > 20, id);
  const seconds = process.cpuUsage(before).user / 1e6;
  assert.ok(seconds < 12, `it took ${seconds} seconds of work`);
});

test("every tool finds in the practice project what it is there for", async (t) => {
  const { app, cwd } = await bench(t);
  for (const { id, sample, reach } of codesec.tools)
    if (reach === "lookup")
      assert.match((await app.tools.tryOut(id, sample, { cwd })).text, /no lockfiles or package lists here/);
  fs.cpSync(new URL("../server/samples", import.meta.url), cwd, { recursive: true });
  for (const { id, expect, sample, reach } of codesec.tools) {
    assert.ok(sample, id);
    if (expect && reach !== "lookup")
      assert.deepEqual(await app.tools.check(id, { cwd }), { ok: true, why: undefined }, id);
  }
});

test("the usual safe forms rank below real mistakes", async (t) => {
  const { use } = await bench(t, {
    "safe.js": `const { Pool } = require("pg"); const db = new Pool();
app.get("/a", (req, res) => {
  const order = req.query.dir === "desc" ? "DESC" : "ASC";
  const column = COLUMNS[req.query.sort] || "name";
  const marks = req.body.ids.map((_, i) => "$" + (i + 1)).join(",");
  db.query("SELECT * FROM t WHERE id IN (" + marks + ") ORDER BY " + column + " " + order, req.body.ids);
});`,
    "safe.py": `from sqlalchemy import select
def one(request, cursor):
    column = SORTS.get(request.args.get("sort"), "name")
    way = "DESC" if request.args.get("dir") == "desc" else "ASC"
    cursor.execute(f"SELECT * FROM t ORDER BY {column} {way}")
def two(request, db):
    slug = request.args["slug"]
    db.execute(select(Item).where(Item.slug == slug))
    stmt = select(Item).where(Item.slug == slug)
    db.execute(stmt)
def three(request):
    target = (BASE / request.args["name"]).resolve()
    if not target.is_relative_to(BASE):
        raise ValueError
    return open(target).read()
`,
    "safe.rb":
      "class A < ApplicationController\n  def b\n    redirect_to order_path(params[:id])\n  end\nend\n",
    "bad.js": `const { Pool } = require("pg"); const db = new Pool();
app.get("/a", (req, res) => {
  const order = req.query.dir ? req.query.dir : "ASC";
  db.query("SELECT * FROM t ORDER BY name " + order);
});`,
  });
  const text = await use("scan_code");
  const [critical] = text.split(/\n\[(?!critical)/);
  assert.match(critical, /bad\.js:4 .*user input in order/);
  assert.doesNotMatch(critical, /safe\.\w+:\d+ .*user input/);
  assert.doesNotMatch(text, /safe\.rb/);
  assert.doesNotMatch(text, /safe\.py:(?:8|10)\b/);
});

test("bad passwords are real ones, and what was left out is named", async (t) => {
  const { use } = await bench(t, {
    "app.yml":
      'db: postgres://tracker:Vj8!kPq2zR@db.internal/app\npassword: MyPassword2024!\nadmin_password: "changeme"\nhook: https://api.telegram.org/bot583920174:' +
      "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX/sendMessage\n",
  });
  const text = await use("scan_secrets");
  for (const line of [1, 2, 4]) assert.match(text, new RegExp(`app\\.yml:${line} `));
  assert.match(text, /1 value left out that looks like a placeholder or test value: app\.yml:3/);
});

test("Python lists in a folder of their own count, also through -r", async (t) => {
  const { use } = await bench(t, {
    "requirements.txt": "-r requirements/base.txt\n-r extra/more.txt\n",
    "requirements/base.txt": "Django==3.2.0\n",
    "extra/more.txt": "requests==2.19.0\n",
    "requirements-latest.txt": "flask==1.0\n",
  });
  const text = await use("make_sbom", { format: "list" });
  for (const name of ["django 3.2.0", "requests 2.19.0", "flask 1.0"])
    assert.match(text, new RegExp(`PyPI ${name} direct`));
});
